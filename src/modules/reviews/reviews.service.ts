import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AuditAction,
  AuditEntityType,
  NotificationResourceType,
  NotificationType,
  RoleName,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OrdersService, lockOrder } from '../orders/orders.service.js';
import { WorkflowQueryService } from '../service-workflow/workflow-query.service.js';
import { CONFIRMED_NO_SHOW_MEASURES } from '../service-workflow/no-show.rules.js';
import { WorkerProfileService } from '../worker-profile/worker-profile.service.js';
import { CreateReviewDto } from './dto/create-review.dto.js';
import type { ListAdminReviewsQueryDto } from './dto/review-queries.dto.js';
import type { SearchWorkersQueryDto } from './dto/search-workers-query.dto.js';
import { findOffensiveTerms } from './review-moderation.js';
import { resolveReviewTarget, summarizeRatings } from './review-rules.js';
import {
  type AdminReviewView,
  type MyReviewStatus,
  type Paginated,
  type PublicOpinionView,
  type PublicWorkerProfileView,
  type ReviewView,
  type WorkerSearchPage,
  authorLabel,
} from './review-views.js';
import { ReviewsConfig } from './reviews.config.js';

type Db = Prisma.TransactionClient;

const PRISMA_UNIQUE_VIOLATION = 'P2002';
const RECENT_OPINIONS = 5;
// RF-16: sin prometer disponibilidad (RNF-08).
export const NO_WORKERS_MESSAGE =
  'No encontramos trabajadores para esa categoría y zona. Puede publicar su pedido igualmente.';
const UNFINISHED_WORK_MESSAGE =
  'El trabajo se cerró sin terminarse (presupuesto adicional rechazado): no se puede calificar.';

const REVIEW_SELECT = {
  id: true,
  orderId: true,
  authorRole: true,
  rating: true,
  comment: true,
  createdAt: true,
  hiddenAt: true,
  flaggedAt: true,
  flagReviewedAt: true,
} satisfies Prisma.ReviewSelect;

type ReviewRecord = Prisma.ReviewGetPayload<{ select: typeof REVIEW_SELECT }>;

const toReviewView = (review: ReviewRecord): ReviewView => ({
  id: review.id,
  orderId: review.orderId,
  authorRole: review.authorRole,
  rating: review.rating,
  comment: review.comment,
  createdAt: review.createdAt,
  hidden: review.hiddenAt !== null,
  pendingReview:
    review.flaggedAt !== null &&
    review.flagReviewedAt === null &&
    review.hiddenAt === null,
});

const PERSON_SELECT = {
  select: { id: true, firstName: true, lastName: true },
} as const;

const ADMIN_REVIEW_SELECT = {
  ...REVIEW_SELECT,
  authorId: true,
  targetId: true,
  hiddenById: true,
  flaggedTerms: true,
  flagReviewedById: true,
  author: PERSON_SELECT,
  target: PERSON_SELECT,
} satisfies Prisma.ReviewSelect;

type AdminReviewRecord = Prisma.ReviewGetPayload<{
  select: typeof ADMIN_REVIEW_SELECT;
}>;

const toAdminReviewView = (review: AdminReviewRecord): AdminReviewView => ({
  ...toReviewView(review),
  authorId: review.authorId,
  targetId: review.targetId,
  author: review.author,
  target: review.target,
  hiddenAt: review.hiddenAt,
  hiddenById: review.hiddenById,
  flaggedTerms: review.flaggedTerms,
  flaggedAt: review.flaggedAt,
  flagReviewedAt: review.flagReviewedAt,
  flagReviewedById: review.flagReviewedById,
});

/** Marcadas por lenguaje ofensivo que nadie reviso y siguen visibles (RF-44 A1). */
const PENDING_REVIEW_WHERE = {
  flaggedAt: { not: null },
  flagReviewedAt: null,
  hiddenAt: null,
} satisfies Prisma.ReviewWhereInput;

const REVIEW_NOT_FOUND = 'La calificación no existe';
const NOT_FLAGGED_MESSAGE =
  'La calificación no está marcada para revisión: no hay nada que revisar.';
const ALREADY_HIDDEN_MESSAGE =
  'La calificación ya está oculta: no se puede mantener visible.';

/**
 * Calificaciones mutuas (RF-44 a RF-46). Reglas inmutables: solo el cliente y
 * el trabajador asignado califican, a la otra parte, una vez por pedido (la BD
 * lo respalda con un indice unico y un CHECK de autocalificacion). Que estados
 * del pedido habilitan calificar lo decide la politica configurable
 * (ReviewsConfig: por defecto TERMINADO y CERRADO).
 *
 * Moderacion (RF-44 A1 y RF-46 A1): un comentario con lenguaje ofensivo se
 * guarda marcado para revision; el administrador lo mantiene visible o lo
 * oculta, y las dos acciones quedan en la bitacora (RF-53).
 *
 * Privacidad: las vistas publicas solo muestran puntaje, comentario, fecha y el
 * nombre con la inicial del apellido del autor, nunca ids, correo ni telefono.
 * Las opiniones ocultas por un administrador no se muestran ni cuentan.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly workerProfiles: WorkerProfileService,
    private readonly notifications: NotificationsService,
    private readonly config: ReviewsConfig,
    private readonly workflow: WorkflowQueryService,
    private readonly audit: AuditService,
  ) {}

  /** Califica a la otra parte del pedido (RF-44, RF-45). */
  async create(
    authorId: string,
    orderId: string,
    dto: CreateReviewDto,
  ): Promise<ReviewView> {
    const summary = await this.orders.findOrderSummary(this.prisma, orderId);
    if (!summary || !isParticipant(summary, authorId)) {
      throw orderNotFound();
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const order = await lockOrder(tx, orderId);
        if (!order || !isParticipant(order, authorId)) {
          throw orderNotFound();
        }
        const alreadyReviewed =
          (await tx.review.count({ where: { orderId, authorId } })) > 0;
        const { targetId, authorRole } = resolveReviewTarget({
          authorId,
          order,
          alreadyReviewed,
          policy: this.config.policy,
        });
        // RF-45: un trabajo detenido por rechazar un adicional no se termino.
        if (await this.workflow.hasRejectedBudget(orderId, tx)) {
          throw new ConflictException(UNFINISHED_WORK_MESSAGE);
        }
        // RF-44 A1: con lenguaje ofensivo se guarda marcada para revision.
        const flaggedTerms = findOffensiveTerms(dto.comment);
        const review = await tx.review.create({
          data: {
            orderId,
            authorId,
            targetId,
            authorRole,
            rating: dto.rating,
            comment: dto.comment ?? null,
            flaggedTerms,
            flaggedAt: flaggedTerms.length > 0 ? new Date() : null,
          },
          select: REVIEW_SELECT,
        });
        await this.notifications.create(
          targetId,
          {
            type: NotificationType.CALIFICACION_RECIBIDA,
            title: 'Nueva calificación',
            message:
              authorRole === 'CLIENTE'
                ? 'El cliente calificó tu trabajo.'
                : 'El trabajador te calificó.',
            resource: { type: NotificationResourceType.PEDIDO, id: orderId },
          },
          tx,
        );
        return toReviewView(review);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === PRISMA_UNIQUE_VIOLATION
      ) {
        throw new ConflictException('Ya calificó este pedido.');
      }
      throw error;
    }
  }

  /**
   * Si el usuario puede calificar este pedido y, si ya lo hizo, su
   * calificacion (CU-45 paso 5: "si no, muestra el motivo").
   */
  async getMine(userId: string, orderId: string): Promise<MyReviewStatus> {
    const order = await this.orders.findOrderSummary(this.prisma, orderId);
    if (!order || !isParticipant(order, userId)) {
      throw orderNotFound();
    }
    const review = await this.prisma.review.findUnique({
      where: { orderId_authorId: { orderId, authorId: userId } },
      select: REVIEW_SELECT,
    });
    let reason: string | null = null;
    if (!review) {
      if (order.assignedWorkerId === null) {
        reason = 'El pedido no tiene otra parte a la que calificar.';
      } else {
        reason =
          this.config.policy.denialReason(order) ??
          ((await this.workflow.hasRejectedBudget(orderId))
            ? UNFINISHED_WORK_MESSAGE
            : null);
      }
    }
    return {
      orderId,
      canReview: !review && reason === null,
      reason,
      alreadyReviewed: review !== null,
      review: review ? toReviewView(review) : null,
    };
  }

  /** Calificaciones que el usuario recibio (por ejemplo, el historial del cliente). */
  async listReceived(
    userId: string,
    page: number,
    limit: number,
  ): Promise<Paginated<ReviewView>> {
    const where: Prisma.ReviewWhereInput = { targetId: userId, hiddenAt: null };
    const [reviews, total] = await this.prisma.$transaction([
      this.prisma.review.findMany({
        where,
        select: REVIEW_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.review.count({ where }),
    ]);
    return paginated(reviews.map(toReviewView), page, limit, total);
  }

  // ---------------------------------------------------------------------
  // Perfil publico del trabajador (RF-46)
  // ---------------------------------------------------------------------

  /** Registros para los reportes (RF-52): calificaciones creadas en el rango. Sin datos personales. */
  async listForReport({
    start,
    end,
  }: {
    start: Date;
    end: Date;
  }): Promise<{ authorRole: RoleName; rating: number; hidden: boolean }[]> {
    const reviews = await this.prisma.review.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: { authorRole: true, rating: true, hiddenAt: true },
    });
    return reviews.map(({ hiddenAt, ...review }) => ({
      ...review,
      hidden: hiddenAt !== null,
    }));
  }

  /**
   * Busqueda de trabajadores por categoria y zona (RF-16): perfil publico,
   * horarios y promedio de las opiniones de clientes visibles.
   */
  async searchWorkers(
    clientId: string,
    { categoryId, zoneId, page, limit }: SearchWorkersQueryDto,
  ): Promise<WorkerSearchPage> {
    const { data, total } = await this.workerProfiles.searchApprovedWorkers(
      { categoryId, zoneId },
      clientId,
      { page, limit },
    );
    const reviews = await this.prisma.review.findMany({
      where: {
        targetId: { in: data.map((worker) => worker.workerId) },
        authorRole: RoleName.CLIENTE,
        hiddenAt: null,
      },
      select: { targetId: true, rating: true },
    });
       const noShows = await this.confirmedNoShows(
      data.map((worker) => worker.workerId),
    );
    const results = data.map((worker) => ({
      ...worker,
      rating: {
        ...summarizeRatings(
          reviews
            .filter((review) => review.targetId === worker.workerId)
            .map((review) => ({ rating: review.rating, hidden: false })),
        ),
        confirmedNoShows: noShows.get(worker.workerId) ?? 0,
      },
    }));
    return {
      ...paginated(results, page, limit, total),
      message: total === 0 ? NO_WORKERS_MESSAGE : null,
    };
  }

  /** Perfil publico, promedio y opiniones recientes de un trabajador aprobado. */
  async getPublicProfile(workerId: string): Promise<PublicWorkerProfileView> {
    const profile = await this.workerProfiles.getPublicProfile(workerId);
    const [rating, recent, noShows] = await Promise.all([
      this.ratingSummary(this.prisma, workerId),
      this.listPublicOpinions(workerId, 1, RECENT_OPINIONS),
      this.confirmedNoShows([workerId]),
    ]);
    return {
      profile,
      rating: {
        ...rating,
        confirmedNoShows: noShows.get(workerId) ?? 0,
        message:
          rating.count === 0
            ? 'Este trabajador aún no tiene calificaciones.'
            : null,
      },
      recentOpinions: recent.data,
    };
  }

  /** Opiniones visibles de los clientes sobre un trabajador aprobado, paginadas. */
  async listPublicOpinions(
    workerId: string,
    page: number,
    limit: number,
  ): Promise<Paginated<PublicOpinionView>> {
    // 404 si el trabajador no es publico (mismo criterio que el perfil).
    await this.workerProfiles.getPublicProfile(workerId);
    const where: Prisma.ReviewWhereInput = {
      targetId: workerId,
      authorRole: RoleName.CLIENTE,
      hiddenAt: null,
    };
    const [reviews, total] = await this.prisma.$transaction([
      this.prisma.review.findMany({
        where,
        select: {
          id: true,
          rating: true,
          comment: true,
          createdAt: true,
          author: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.review.count({ where }),
    ]);
    return paginated(
      reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt,
        author: authorLabel(review.author.firstName, review.author.lastName),
      })),
      page,
      limit,
      total,
    );
  }

  /**
   * RF-36 criterio 2: inasistencias confirmadas (advertencia o suspension)
   * de cada trabajador, en una sola consulta para toda la pagina.
   */
  private async confirmedNoShows(
    workerIds: string[],
  ): Promise<Map<string, number>> {
    if (workerIds.length === 0) {
      return new Map();
    }
    const groups = await this.prisma.order.groupBy({
      by: ['assignedWorkerId'],
      where: {
        assignedWorkerId: { in: workerIds },
        noShowReport: {
          is: { measure: { in: [...CONFIRMED_NO_SHOW_MEASURES] } },
        },
      },
      _count: { _all: true },
    });
    return new Map(
      groups.map((group) => [group.assignedWorkerId ?? '', group._count._all]),
    );
  }

  /** Promedio y cantidad de las opiniones de clientes visibles (sin ocultas). */
  private async ratingSummary(db: Db | PrismaService, workerId: string) {
    const rows = await db.review.findMany({
      where: { targetId: workerId, authorRole: RoleName.CLIENTE },
      select: { rating: true, hiddenAt: true },
    });
    return summarizeRatings(
      rows.map((row) => ({
        rating: row.rating,
        hidden: row.hiddenAt !== null,
      })),
    );
  }

  // ---------------------------------------------------------------------
  // Moderacion (RF-46 A1)
  // ---------------------------------------------------------------------

  /**
   * Todas las calificaciones, de la mas reciente a la mas antigua; con
   * `pendingReview` solo las marcadas sin revisar, de la mas antigua a la mas
   * reciente (la bandeja de revision).
   */
  async listForAdmin({
    page,
    limit,
    pendingReview,
  }: ListAdminReviewsQueryDto): Promise<Paginated<AdminReviewView>> {
    const where: Prisma.ReviewWhereInput = pendingReview
      ? PENDING_REVIEW_WHERE
      : {};
    const direction = pendingReview ? 'asc' : 'desc';
    const [reviews, total] = await this.prisma.$transaction([
      this.prisma.review.findMany({
        where,
        select: ADMIN_REVIEW_SELECT,
        orderBy: [{ createdAt: direction }, { id: direction }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.review.count({ where }),
    ]);
    return paginated(reviews.map(toAdminReviewView), page, limit, total);
  }

  /**
   * El administrador oculta una opinion que incumple las reglas: no se borra,
   * deja de mostrarse y el promedio se recalcula sin ella. Si estaba marcada,
   * su marca queda revisada. Ocultar una ya oculta es idempotente (conserva
   * quien y cuando, y no repite el registro en la bitacora).
   */
  async hide(adminId: string, reviewId: string): Promise<AdminReviewView> {
    return this.prisma.$transaction(async (tx) => {
      const review = await lockReview(tx, reviewId);
      if (review.hiddenAt === null) {
        const now = new Date();
        const resolvesFlag =
          review.flaggedAt !== null && review.flagReviewedAt === null;
        await tx.review.update({
          where: { id: reviewId },
          data: {
            hiddenAt: now,
            hiddenById: adminId,
            ...(resolvesFlag
              ? { flagReviewedAt: now, flagReviewedById: adminId }
              : {}),
          },
        });
        await this.audit.record(
          {
            actorId: adminId,
            action: AuditAction.DESACTIVACION,
            entityType: AuditEntityType.CALIFICACION,
            entityId: reviewId,
            details: moderationDetails(review, 'Ocultada'),
          },
          tx,
        );
      }
      return this.findForAdmin(tx, reviewId);
    });
  }

  /**
   * El administrador revisa una calificacion marcada por lenguaje ofensivo y
   * decide mantenerla visible (RF-44 A1). Sale de la bandeja de revision y
   * queda en la bitacora. Repetirlo es idempotente.
   */
  async keep(adminId: string, reviewId: string): Promise<AdminReviewView> {
    return this.prisma.$transaction(async (tx) => {
      const review = await lockReview(tx, reviewId);
      if (review.flaggedAt === null) {
        throw new ConflictException(NOT_FLAGGED_MESSAGE);
      }
      if (review.hiddenAt !== null) {
        throw new ConflictException(ALREADY_HIDDEN_MESSAGE);
      }
      if (review.flagReviewedAt === null) {
        await tx.review.update({
          where: { id: reviewId },
          data: { flagReviewedAt: new Date(), flagReviewedById: adminId },
        });
        await this.audit.record(
          {
            actorId: adminId,
            action: AuditAction.APROBACION,
            entityType: AuditEntityType.CALIFICACION,
            entityId: reviewId,
            details: moderationDetails(review, 'Se mantiene visible'),
          },
          tx,
        );
      }
      return this.findForAdmin(tx, reviewId);
    });
  }

  private async findForAdmin(db: Db, reviewId: string) {
    return toAdminReviewView(
      await db.review.findUniqueOrThrow({
        where: { id: reviewId },
        select: ADMIN_REVIEW_SELECT,
      }),
    );
  }
}

interface LockedReview {
  id: string;
  rating: number;
  hiddenAt: Date | null;
  flaggedTerms: string[];
  flaggedAt: Date | null;
  flagReviewedAt: Date | null;
}

/**
 * Bloquea la fila de la calificacion hasta el fin de la transaccion: dos
 * administradores no pueden ocultarla y mantenerla a la vez.
 */
async function lockReview(tx: Db, reviewId: string): Promise<LockedReview> {
  const [review] = await tx.$queryRaw<LockedReview[]>`
    SELECT "id", "rating",
           "hidden_at" AS "hiddenAt",
           "flagged_terms" AS "flaggedTerms",
           "flagged_at" AS "flaggedAt",
           "flag_reviewed_at" AS "flagReviewedAt"
      FROM "reviews"
     WHERE "id" = ${reviewId}::uuid
       FOR UPDATE`;
  if (!review) {
    throw new NotFoundException(REVIEW_NOT_FOUND);
  }
  return review;
}

/** Lo que queda en la bitacora de una decision de moderacion. */
function moderationDetails(
  review: LockedReview,
  decision: string,
): Prisma.InputJsonValue {
  return {
    decision,
    rating: review.rating,
    ...(review.flaggedTerms.length > 0
      ? { flaggedTerms: review.flaggedTerms }
      : {}),
  };
}

function isParticipant(
  order: { clientId: string; assignedWorkerId: string | null },
  userId: string,
): boolean {
  return (
    order.clientId === userId ||
    (order.assignedWorkerId !== null && order.assignedWorkerId === userId)
  );
}

function orderNotFound(): NotFoundException {
  return new NotFoundException('El pedido no existe');
}

function paginated<T>(
  data: T[],
  page: number,
  limit: number,
  total: number,
): Paginated<T> {
  return {
    data,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}
