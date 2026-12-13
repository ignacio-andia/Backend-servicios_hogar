import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditAction,
  AuditEntityType,
  Prisma,
  RoleName,
  UserStatus,
  WorkerProfileStatus,
  ZoneChangeRequestStatus,
} from '../../generated/prisma/client.js';
import type { WeekDay } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  CatalogItem,
  CatalogKind,
  CatalogsService,
} from '../catalogs/catalogs.service.js';
import { PublicUser, UsersService } from '../users/users.service.js';
import { CreateWorkerProfileDto } from './dto/create-worker-profile.dto.js';
import { ListAdminWorkerProfilesQueryDto } from './dto/list-admin-worker-profiles-query.dto.js';
import { ReassignRejectedProfileZoneDto } from './dto/reassign-rejected-profile-zone.dto.js';
import { UpdateSchedulesDto } from './dto/update-schedules.dto.js';
import { UpdateSpecialtiesDto } from './dto/update-specialties.dto.js';
import { UpdateWorkerProfileDto } from './dto/update-worker-profile.dto.js';
import {
  ActiveWorkKind,
  WorkerActiveWorkRegistry,
} from './active-work.registry.js';
import { WorkerProfileStatusRegistry } from './profile-status.registry.js';
import {
  isWithinSchedules,
  normalizeSchedules,
  SCHEDULE_TIME_ZONE,
  toTime,
} from './schedules.js';
import {
  decisionNotification,
  submissionNotification,
  zoneReassignedNotification,
} from './worker-profile.notifications.js';
import {
  ADMIN_TRANSITIONS,
  EDITABLE_STATUSES,
  NOT_APPROVED_MESSAGES,
  PENDING_ZONE_CHANGE_BLOCKS_NEW_WORK_MESSAGE,
  PROFILE_REVIEW_INDICATION,
  STATUSES_REQUIRING_REASON,
  SUBMITTABLE_STATUSES,
  ZONE_DIRECTLY_EDITABLE_STATUS,
  ZONE_REASSIGNMENT_STATUSES,
} from './worker-profile.rules.js';
import {
  assertActiveAdmin,
  CatalogRef,
  isPrismaError,
  normalizeText,
  PRISMA_UNIQUE_VIOLATION,
  toRef,
} from './worker-profile.utils.js';
import { ZoneChangeRequestsService } from './zone-change-requests.service.js';

export type { CatalogRef };

type Db = Prisma.TransactionClient;

const PROFILE_SELECT = {
  id: true,
  userId: true,
  yearsOfExperience: true,
  description: true,
  zoneId: true,
  status: true,
  submittedAt: true,
  createdAt: true,
  updatedAt: true,
  photoUpdatedAt: true,
  specialties: { select: { categoryId: true } },
  schedules: {
    select: {
      id: true,
      dayOfWeek: true,
      startMinutes: true,
      endMinutes: true,
      isActive: true,
    },
    orderBy: [{ dayOfWeek: 'asc' }, { startMinutes: 'asc' }],
  },
} satisfies Prisma.WorkerProfileSelect;

// Listado administrativo: perfil, especialidades y datos basicos de la cuenta.
const ADMIN_PROFILE_SELECT = {
  id: true,
  userId: true,
  zoneId: true,
  status: true,
  submittedAt: true,
  createdAt: true,
  updatedAt: true,
  specialties: { select: { categoryId: true } },
  user: {
    select: {
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      status: true,
    },
  },
} satisfies Prisma.WorkerProfileSelect;

type ProfileRecord = Prisma.WorkerProfileGetPayload<{
  select: typeof PROFILE_SELECT;
}>;

export interface ScheduleView {
  id: string;
  dayOfWeek: WeekDay;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

/** Horario de atencion activo, tal como lo ve el publico. No es una reserva. */
export interface PublicWorkerSchedule {
  dayOfWeek: WeekDay;
  startTime: string;
  endTime: string;
}

/** Datos publicos del trabajador (RF-11, RF-46). Sin contacto ni datos de verificacion. */
export interface PublicWorkerProfile {
  workerId: string;
  firstName: string;
  lastName: string;
  yearsOfExperience: number;
  description: string | null;
  zone: CatalogRef | null;
  specialties: CatalogRef[];
  /** RF-11 (CU-11 paso 3): horarios de atencion activos, por dia y hora. */
  schedules: PublicWorkerSchedule[];
  /**
   * RF-11: fecha de la foto vigente (null sin foto). La foto se pide a
   * `GET /api/workers/:workerId/photo`; la fecha sirve para refrescarla.
   */
  photoUpdatedAt: Date | null;
  /** RF-12: que reviso el equipo antes de publicar el perfil. */
  review: { title: string; detail: string };
}

/**
 * Resultado de la busqueda de trabajadores (RF-16, CU-16 paso 4): los datos del
 * perfil publico. La indicacion de RF-12 solo va al ver el perfil.
 */
export type SearchableWorker = Omit<PublicWorkerProfile, 'review'>;

/** Horarios activos del perfil publico, ordenados por dia y hora de inicio. */
const PUBLIC_SCHEDULES_SELECT = {
  where: { isActive: true },
  select: { dayOfWeek: true, startMinutes: true, endMinutes: true },
  orderBy: [{ dayOfWeek: 'asc' }, { startMinutes: 'asc' }],
} satisfies Prisma.WorkerProfile$schedulesArgs;

function toPublicSchedules(
  rows: { dayOfWeek: WeekDay; startMinutes: number; endMinutes: number }[],
): PublicWorkerSchedule[] {
  return rows.map((row) => ({
    dayOfWeek: row.dayOfWeek,
    startTime: toTime(row.startMinutes),
    endTime: toTime(row.endMinutes),
  }));
}

/** Candidato a la recomendacion de trabajadores de un pedido. */
export interface RecommendationCandidate {
  workerId: string;
  firstName: string;
  lastName: string;
  yearsOfExperience: number;
  /** Minutos de atencion por semana (suma de los horarios activos). */
  weeklyScheduleMinutes: number;
}

export interface PendingRequirement {
  field: 'phone' | 'specialties' | 'zone' | 'schedules';
  message: string;
}

export interface WorkerProfileView {
  id: string;
  userId: string;
  status: WorkerProfileStatus;
  yearsOfExperience: number;
  description: string | null;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  zone: CatalogRef;
  /** La zona fue desactivada (RF-49): debe solicitar o elegir otra. */
  zoneRequiresChange: boolean;
  specialties: CatalogRef[];
  schedules: ScheduleView[];
  /** Lo que falta para poder enviar el perfil a revision (CU-06 A1). */
  pendingRequirements: PendingRequirement[];
  /** RF-11: fecha de la foto vigente; null si no tiene foto. */
  photoUpdatedAt: Date | null;
  canEdit: boolean;
  canSubmit: boolean;
}

export interface StatusHistoryEntry {
  id: string;
  fromStatus: WorkerProfileStatus | null;
  toStatus: WorkerProfileStatus;
  reason: string | null;
  createdAt: Date;
  /** Quien hizo el cambio, sin exponer datos del administrador. */
  changedBy: 'TRABAJADOR' | 'ADMINISTRADOR';
}

export interface WorkerStatusView {
  status: WorkerProfileStatus;
  /** Comentario u observacion asociado al estado vigente, si existe. */
  statusReason: string | null;
  history: StatusHistoryEntry[];
}

/** Solicitud de cambio de zona pendiente, resumida para la elegibilidad. */
export interface PendingZoneChangeSummary {
  id: string;
  toZone: CatalogRef;
  createdAt: Date;
}

export interface WorkerEligibility {
  eligible: boolean;
  status: WorkerProfileStatus | null;
  message: string;
  reason: string | null;
  /**
   * T4-F4: solicitud de cambio de zona PENDIENTE, o null. Mientras exista no
   * puede asumir trabajos nuevos, aunque su perfil este APROBADO.
   */
  pendingZoneChangeRequest: PendingZoneChangeSummary | null;
  /**
   * T4-F4: si puede asumir trabajos nuevos (ofertar, recibir asignaciones):
   * `eligible` y sin solicitud de cambio de zona pendiente (con ella tampoco se
   * le muestran pedidos nuevos). `eligible` sigue indicando solo el acceso a las
   * funciones de trabajador.
   */
  canTakeNewWork: boolean;
}

/** Datos de la cuenta que ve un administrador (nunca el hash). */
export interface AdminAccountSummary {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: UserStatus;
}

/** Fila del listado administrativo de perfiles. */
export interface AdminWorkerProfileSummary {
  id: string;
  userId: string;
  status: WorkerProfileStatus;
  account: AdminAccountSummary;
  zone: CatalogRef;
  specialties: CatalogRef[];
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedAdminWorkerProfiles {
  data: AdminWorkerProfileSummary[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}

/** Entrada del historial vista por un administrador: incluye quien decidio. */
export interface AdminStatusHistoryEntry extends StatusHistoryEntry {
  changedByUser: { id: string; firstName: string; lastName: string };
}

/** Detalle de un perfil para revisarlo (RF-10, RF-47). */
export interface AdminWorkerProfileView {
  profile: WorkerProfileView;
  account: AdminAccountSummary & { roles: RoleName[] };
  /** Motivo del cambio mas reciente al estado vigente (privado). */
  statusReason: string | null;
  history: AdminStatusHistoryEntry[];
  /** Estados a los que puede pasar ahora (ADMIN_TRANSITIONS). */
  allowedDecisions: WorkerProfileStatus[];
  /**
   * RF-47 A1: trabajo en curso del trabajador, para que el administrador lo
   * vea antes de suspenderlo. `orders`: pedidos asignados activos; `offers`:
   * ofertas vigentes. Null si algun modulo no informa su conteo.
   */
  activeWork: { orders: number; offers: number } | null;
}

export interface ApprovedWorker {
  profileId: string;
  userId: string;
  zoneId: string;
  categoryIds: string[];
}

export interface AffectedProfile {
  profileId: string;
  userId: string;
  status: WorkerProfileStatus;
  zone: { id: string; name: string };
  hasPendingZoneChangeRequest: boolean;
}

export interface AdminStatusChange {
  status: WorkerProfileStatus;
  reason?: string;
}

// Cuentas que pueden registrar un perfil de trabajador (y recibir el rol).
const WORKER_PROFILE_CREATOR_ROLES: readonly RoleName[] = [
  RoleName.CLIENTE,
  RoleName.TRABAJADOR,
];

/**
 * Perfil del trabajador: registro (RF-06), estados e historial (RF-08),
 * elegibilidad (RF-09) y zona fija (RF-13). Los documentos (RF-07) estan en
 * WorkerDocumentsService y las solicitudes de cambio de zona en
 * ZoneChangeRequestsService.
 */
@Injectable()
export class WorkerProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly catalogs: CatalogsService,
    private readonly audit: AuditService,
    private readonly activeWork: WorkerActiveWorkRegistry,
    private readonly notifications: NotificationsService,
    private readonly zoneRequests: ZoneChangeRequestsService,
    private readonly profileStatus: WorkerProfileStatusRegistry,
  ) {}

  // ---------------------------------------------------------------------
  // Autogestion del trabajador
  // ---------------------------------------------------------------------

  /**
   * Cualquier cuenta de cliente o trabajador puede registrar su perfil; al
   * hacerlo recibe el rol TRABAJADOR en la misma transaccion. El rol no
   * habilita funciones de trabajador: eso exige el perfil APROBADO (RF-03).
   */
  async create(
    userId: string,
    dto: CreateWorkerProfileDto,
  ): Promise<WorkerProfileView> {
    const user = await this.users.findById(userId);
    if (user.status !== UserStatus.ACTIVO) {
      throw new ForbiddenException('La cuenta no está activa');
    }
    if (
      !WORKER_PROFILE_CREATOR_ROLES.some((role) => user.roles.includes(role))
    ) {
      throw new ForbiddenException(
        'Solo una cuenta de cliente o de trabajador puede registrar un perfil de trabajador',
      );
    }
    if (await this.prisma.workerProfile.findUnique({ where: { userId } })) {
      throw duplicateProfile();
    }
    await this.catalogs.assertActive(CatalogKind.ZONE, dto.zoneId);
    await this.assertCategoriesActive(dto.categoryIds);
    const schedules = normalizeSchedules(dto.schedules ?? []);

    try {
      const record = await this.prisma.$transaction(async (tx) => {
        const { id } = await tx.workerProfile.create({
          data: {
            userId,
            yearsOfExperience: dto.yearsOfExperience,
            description: normalizeText(dto.description),
            zoneId: dto.zoneId,
            specialties: {
              createMany: {
                data: dto.categoryIds.map((categoryId) => ({ categoryId })),
              },
            },
            schedules: { createMany: { data: schedules } },
          },
          select: { id: true },
        });
        await this.users.grantWorkerRole(userId, tx);
        await tx.workerProfileStatusHistory.create({
          data: {
            profileId: id,
            fromStatus: null,
            toStatus: WorkerProfileStatus.BORRADOR,
            changedById: userId,
          },
        });
        return tx.workerProfile.findUniqueOrThrow({
          where: { id },
          select: PROFILE_SELECT,
        });
      });
      return this.buildView(record, user);
    } catch (error) {
      if (isPrismaError(error, PRISMA_UNIQUE_VIOLATION)) {
        throw duplicateProfile();
      }
      throw error;
    }
  }

  async getOwn(userId: string): Promise<WorkerProfileView> {
    return this.buildView(await this.getOwnRecord(this.prisma, userId));
  }

  async updateOwn(
    userId: string,
    dto: UpdateWorkerProfileDto,
  ): Promise<WorkerProfileView> {
    if (
      dto.yearsOfExperience === undefined &&
      dto.description === undefined &&
      dto.zoneId === undefined
    ) {
      throw new BadRequestException('Debe enviar al menos un dato a modificar');
    }
    const profile = await this.getOwnRecord(this.prisma, userId);
    const changesZone =
      dto.zoneId !== undefined && dto.zoneId !== profile.zoneId;
    if (changesZone && profile.status !== ZONE_DIRECTLY_EDITABLE_STATUS) {
      throw new ForbiddenException(
        'La zona de atención es fija. Para cambiarla, envíe una solicitud de cambio de zona.',
      );
    }
    assertEditable(profile.status);

    const data: Prisma.WorkerProfileUncheckedUpdateManyInput = {};
    if (dto.yearsOfExperience !== undefined) {
      data.yearsOfExperience = dto.yearsOfExperience;
    }
    if (dto.description !== undefined) {
      data.description = normalizeText(dto.description);
    }
    if (changesZone) {
      await this.catalogs.assertActive(CatalogKind.ZONE, dto.zoneId!);
      data.zoneId = dto.zoneId;
    }

    await this.prisma.$transaction(async (tx) => {
      await lockStatus(tx, profile, data);
    });
    return this.getOwn(userId);
  }

  async replaceSpecialties(
    userId: string,
    dto: UpdateSpecialtiesDto,
  ): Promise<WorkerProfileView> {
    const profile = await this.getOwnRecord(this.prisma, userId);
    assertEditable(profile.status);
    await this.assertCategoriesActive(dto.categoryIds);

    await this.prisma.$transaction(async (tx) => {
      await lockStatus(tx, profile, {});
      await tx.workerSpecialty.deleteMany({ where: { profileId: profile.id } });
      await tx.workerSpecialty.createMany({
        data: dto.categoryIds.map((categoryId) => ({
          profileId: profile.id,
          categoryId,
        })),
      });
    });
    return this.getOwn(userId);
  }

  /**
   * Los horarios de atencion (no las reservas de trabajos) se pueden
   * actualizar en cualquier estado: no forman parte de lo que se verifica.
   */
  async replaceSchedules(
    userId: string,
    dto: UpdateSchedulesDto,
  ): Promise<WorkerProfileView> {
    const profile = await this.getOwnRecord(this.prisma, userId);
    const schedules = normalizeSchedules(dto.schedules);

    await this.prisma.$transaction(async (tx) => {
      await tx.workerSchedule.deleteMany({ where: { profileId: profile.id } });
      await tx.workerSchedule.createMany({
        data: schedules.map((row) => ({ ...row, profileId: profile.id })),
      });
      await tx.workerProfile.update({
        where: { id: profile.id },
        data: { updatedAt: new Date() },
      });
    });
    return this.getOwn(userId);
  }

  /**
   * Envia (o reenvia tras una observacion o un rechazo) el perfil: pasa a
   * PENDIENTE. En la misma transaccion avisa a los administradores activos,
   * salvo a quien envia (no se notifica a si mismo).
   */
  async submit(userId: string): Promise<WorkerProfileView> {
    const profile = await this.getOwnRecord(this.prisma, userId);
    if (!SUBMITTABLE_STATUSES.includes(profile.status)) {
      throw new ConflictException(
        `No se puede enviar a revisión un perfil en estado ${profile.status}`,
      );
    }
    const view = await this.buildView(profile);
    if (view.pendingRequirements.length > 0) {
      throw new BadRequestException(
        view.pendingRequirements.map((item) => item.message),
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await lockStatus(tx, profile, {
        status: WorkerProfileStatus.PENDIENTE,
        submittedAt: new Date(),
      });
      await tx.workerProfileStatusHistory.create({
        data: {
          profileId: profile.id,
          fromStatus: profile.status,
          toStatus: WorkerProfileStatus.PENDIENTE,
          changedById: userId,
        },
      });
      await this.notifications.createForRole(
        RoleName.ADMINISTRADOR,
        submissionNotification(profile.id, profile.status),
        { excludeUserIds: [userId] },
        tx,
      );
    });
    return this.getOwn(userId);
  }

  async getOwnStatus(userId: string): Promise<WorkerStatusView> {
    const profile = await this.getOwnRecord(this.prisma, userId);
    const history = await this.prisma.workerProfileStatusHistory.findMany({
      where: { profileId: profile.id },
      orderBy: { createdAt: 'desc' },
    });
    return {
      status: profile.status,
      statusReason:
        history.find((entry) => entry.toStatus === profile.status)?.reason ??
        null,
      history: history.map((entry) => ({
        id: entry.id,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        reason: entry.reason,
        createdAt: entry.createdAt,
        changedBy:
          entry.changedById === profile.userId ? 'TRABAJADOR' : 'ADMINISTRADOR',
      })),
    };
  }

  // ---------------------------------------------------------------------
  // RF-09: elegibilidad, para pedidos, ofertas y busquedas futuras
  // ---------------------------------------------------------------------

  async getEligibility(userId: string): Promise<WorkerEligibility> {
    const user = await this.users.findById(userId).catch((error: unknown) => {
      if (error instanceof NotFoundException) return null;
      throw error;
    });
    if (!user || user.status !== UserStatus.ACTIVO) {
      return notEligible(null, 'La cuenta no está activa.');
    }
    if (!user.roles.includes(RoleName.TRABAJADOR)) {
      return notEligible(null, 'La cuenta no tiene el rol de trabajador.');
    }
    const profile = await this.prisma.workerProfile.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (!profile) {
      return notEligible(null, 'Aún no registró su perfil de trabajador.');
    }
    const pendingZoneChangeRequest = await this.findPendingZoneChange(
      profile.id,
    );
    if (profile.status === WorkerProfileStatus.APROBADO) {
      return {
        eligible: true,
        status: profile.status,
        message: NOT_APPROVED_MESSAGES.APROBADO,
        reason: null,
        pendingZoneChangeRequest,
        canTakeNewWork: pendingZoneChangeRequest === null,
      };
    }
    const latest = await this.prisma.workerProfileStatusHistory.findFirst({
      where: { profileId: profile.id, toStatus: profile.status },
      orderBy: { createdAt: 'desc' },
      select: { reason: true },
    });
    return {
      ...notEligible(
        profile.status,
        NOT_APPROVED_MESSAGES[profile.status],
        latest?.reason ?? null,
      ),
      pendingZoneChangeRequest,
    };
  }

  /** T4-F4: la solicitud de cambio de zona pendiente del perfil, si existe. */
  private async findPendingZoneChange(
    profileId: string,
  ): Promise<PendingZoneChangeSummary | null> {
    const pending = await this.prisma.zoneChangeRequest.findFirst({
      where: { profileId, status: ZoneChangeRequestStatus.PENDIENTE },
      select: { id: true, toZoneId: true, createdAt: true },
    });
    if (!pending) {
      return null;
    }
    const zone = await this.catalogs.findById(
      CatalogKind.ZONE,
      pending.toZoneId,
    );
    return {
      id: pending.id,
      toZone: toRef(zone),
      createdAt: pending.createdAt,
    };
  }

  /**
   * Bloquea funciones de trabajador (ofertar, recibir pedidos) a quien no
   * tenga perfil APROBADO y cuenta activa. Lanza 403 con el motivo (CU-03).
   */
  async assertWorkerApproved(userId: string): Promise<ApprovedWorker> {
    const eligibility = await this.getEligibility(userId);
    if (!eligibility.eligible) {
      throw notApprovedError(eligibility);
    }
    const profile = await this.prisma.workerProfile.findUniqueOrThrow({
      where: { userId },
      select: PROFILE_SELECT,
    });
    return toApprovedWorker(profile);
  }

  /**
   * Version transaccional de assertWorkerApproved para operaciones que crean
   * o cambian trabajo del trabajador (ofertas, asignacion de pedidos). Dentro
   * de la transaccion `tx` del llamador bloquea la fila del perfil y lo
   * vuelve a leer con ese bloqueo: zona, especialidades y aprobacion no
   * cambian hasta que la transaccion termine. Los datos del guard
   * (ApprovedWorkerGuard) se leyeron antes y no sirven para decidir aqui.
   *
   * Orden de bloqueos del proyecto: primero el trabajador (este metodo),
   * despues el pedido. Lanza 403 con el mismo mensaje que assertWorkerApproved.
   *
   * RF-13 (T4.3): con una solicitud de cambio de zona PENDIENTE lanza 409.
   * Es la validacion de las NUEVAS OPORTUNIDADES (ofertar por un pedido). Se lee con
   * el bloqueo tomado, asi que una solicitud, un retiro o una decision
   * simultanea esperan su turno. Las negociaciones ya abiertas y los trabajos
   * acordados usan lockApprovedWorkerForAgreedWork.
   */
  async lockApprovedWorker(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<ApprovedWorker> {
    const worker = await this.lockApprovedWorkerForAgreedWork(tx, userId);
    await this.assertNoPendingZoneChange(tx, worker.profileId);
    return worker;
  }

  /**
   * RF-13: validacion para continuar compromisos que ya existen: negociaciones
   * abiertas (contraofertar y aceptar) y trabajos acordados (visita, cobro,
   * ejecucion, finalizacion y declaracion de pagos).
   * Mismo bloqueo de la fila y mismas comprobaciones que lockApprovedWorker
   * (perfil APROBADO, cuenta activa y rol de trabajador; 403 si no), pero SIN
   * mirar solicitudes de cambio de zona. No usar para trabajo nuevo.
   */
  async lockApprovedWorkerForAgreedWork(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<ApprovedWorker> {
    await this.activeWork.lockWorker(tx, userId);
    const profile = await tx.workerProfile.findUnique({
      where: { userId },
      select: {
        ...PROFILE_SELECT,
        user: {
          select: { status: true, roles: { select: { role: true } } },
        },
      },
    });
    const approved =
      profile !== null &&
      profile.status === WorkerProfileStatus.APROBADO &&
      profile.user.status === UserStatus.ACTIVO &&
      profile.user.roles.some((item) => item.role === RoleName.TRABAJADOR);
    if (!approved) {
      // Solo para armar el mensaje; la decision ya se tomo con el bloqueo.
      const eligibility = await this.getEligibility(userId);
      throw notApprovedError(
        eligibility.eligible
          ? notEligible(null, 'La cuenta no está habilitada como trabajador.')
          : eligibility,
      );
    }
    return toApprovedWorker(profile);
  }

  /**
   * RF-13: si el perfil tiene una solicitud de cambio de zona PENDIENTE. Solo
   * lectura, para consultas (que pedidos se le ofrecen); las operaciones que
   * escriben usan assertNoPendingZoneChange con el trabajador bloqueado.
   */
  async hasPendingZoneChange(profileId: string): Promise<boolean> {
    return (await this.findPendingZoneChange(profileId)) !== null;
  }

  /**
   * 409 si el perfil tiene una solicitud PENDIENTE. El llamador ya bloqueo al
   * trabajador (lockApprovedWorkerForAgreedWork).
   */
  async assertNoPendingZoneChange(
    tx: Prisma.TransactionClient,
    profileId: string,
  ): Promise<void> {
    const pendingZoneChange = await tx.zoneChangeRequest.count({
      where: { profileId, status: ZoneChangeRequestStatus.PENDIENTE },
    });
    if (pendingZoneChange > 0) {
      throw new ConflictException(PENDING_ZONE_CHANGE_BLOCKS_NEW_WORK_MESSAGE);
    }
  }

  /**
   * RF-29 (disponible para la agenda; NO se usa al ofertar: el trabajador
   * oferta a cualquier hora y negocia el horario, aclaracion del docente).
   * El trabajo [start, start + duracion) debe
   * quedar dentro de los horarios de atencion activos del trabajador, en hora
   * de America/La_Paz. Lee con `tx`, la transaccion del llamador, que ya
   * bloqueo al trabajador (lockApprovedWorker): los horarios no cambian
   * mientras se decide. No valida cruces con otros trabajos (RF-30).
   * Fuera del horario: 400.
   */
  async assertWithinSchedule(
    tx: Prisma.TransactionClient,
    userId: string,
    start: Date,
    durationMinutes: number,
  ): Promise<void> {
    const rows = await tx.workerSchedule.findMany({
      where: { profile: { userId }, isActive: true },
      select: {
        dayOfWeek: true,
        startMinutes: true,
        endMinutes: true,
        isActive: true,
      },
    });
    if (!isWithinSchedules(rows, start, durationMinutes)) {
      throw new BadRequestException(
        `La disponibilidad propuesta debe quedar completa dentro de su horario de atención (hora de Bolivia, ${SCHEDULE_TIME_ZONE}).`,
      );
    }
  }

  /**
   * Trabajadores elegibles para una categoria y zona: perfil APROBADO,
   * cuenta activa, rol de trabajador vigente y sin una solicitud de cambio de
   * zona pendiente (T4.3: no son candidatos para trabajos nuevos). Si la categoria o la zona
   * estan inactivas no hay elegibles (no se aceptan registros nuevos).
   */
  async findApprovedWorkers(filter: {
    categoryId: string;
    zoneId: string;
  }): Promise<ApprovedWorker[]> {
    const [category, zone] = await Promise.all([
      this.catalogs.findById(CatalogKind.CATEGORY, filter.categoryId),
      this.catalogs.findById(CatalogKind.ZONE, filter.zoneId),
    ]);
    if (!category.isActive || !zone.isActive) {
      return [];
    }
    const profiles = await this.prisma.workerProfile.findMany({
      where: candidateWhere(category.id, zone.id),
      select: PROFILE_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    return profiles.map(toApprovedWorker);
  }

  /** Registros para los reportes (RF-52): perfiles creados en el rango, con su estado actual. Sin datos personales. */
  async listForReport({
    start,
    end,
  }: {
    start: Date;
    end: Date;
  }): Promise<{ zoneId: string; status: WorkerProfileStatus }[]> {
    return this.prisma.workerProfile.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: { zoneId: true, status: true },
    });
  }

  /**
   * Busqueda de trabajadores para un cliente (RF-16): los mismos candidatos que
   * findApprovedWorkers (APROBADO, cuenta activa, rol, sin cambio de zona
   * pendiente, zona y categoria activas), sin el propio cliente (RN-14). Solo
   * datos publicos y horarios: nunca correo, telefono, documentos ni estado. Una
   * categoria o zona inexistente responde 404.
   */
  async searchApprovedWorkers(
    filter: { categoryId: string; zoneId: string },
    excludeUserId: string,
    { page, limit }: { page: number; limit: number },
  ): Promise<{ data: SearchableWorker[]; total: number }> {
    const [category, zone] = await Promise.all([
      this.catalogs.findById(CatalogKind.CATEGORY, filter.categoryId),
      this.catalogs.findById(CatalogKind.ZONE, filter.zoneId),
    ]);
    if (!category.isActive || !zone.isActive) {
      return { data: [], total: 0 };
    }
    const where: Prisma.WorkerProfileWhereInput = {
      ...candidateWhere(category.id, zone.id),
      userId: { not: excludeUserId },
    };
    const [profiles, total] = await Promise.all([
      this.prisma.workerProfile.findMany({
        where,
        select: {
          userId: true,
          yearsOfExperience: true,
          description: true,
          specialties: { select: { categoryId: true } },
          schedules: PUBLIC_SCHEDULES_SELECT,
          photoUpdatedAt: true,
          user: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.workerProfile.count({ where }),
    ]);
    const categories = await this.catalogs.findByIds(CatalogKind.CATEGORY, [
      ...new Set(
        profiles.flatMap((p) => p.specialties.map((item) => item.categoryId)),
      ),
    ]);
    const refs = new Map(categories.map((item) => [item.id, toRef(item)]));
    return {
      data: profiles.map((profile) => ({
        workerId: profile.userId,
        firstName: profile.user.firstName,
        lastName: profile.user.lastName,
        yearsOfExperience: profile.yearsOfExperience,
        description: profile.description,
        zone: toRef(zone),
        specialties: profile.specialties.flatMap(
          (item) => refs.get(item.categoryId) ?? [],
        ),
        schedules: toPublicSchedules(profile.schedules),
        photoUpdatedAt: profile.photoUpdatedAt,
      })),
      total,
    };
  }

  /**
   * Candidatos a la recomendacion de trabajadores de un pedido: los mismos
   * filtros que la busqueda (RF-16; aprobados, de la zona y la categoria, con
   * cuenta activa y sin cambio de zona pendiente), sin paginar y con los
   * minutos de atencion semanales. Una categoria o zona desactivada no tiene
   * candidatos.
   */
  async findRecommendationCandidates(
    db: Prisma.TransactionClient,
    filter: { categoryId: string; zoneId: string },
    excludeUserId: string,
  ): Promise<RecommendationCandidate[]> {
    const [category, zone] = await Promise.all([
      this.catalogs.findById(CatalogKind.CATEGORY, filter.categoryId),
      this.catalogs.findById(CatalogKind.ZONE, filter.zoneId),
    ]);
    if (!category.isActive || !zone.isActive) {
      return [];
    }
    const profiles = await db.workerProfile.findMany({
      where: {
        ...candidateWhere(category.id, zone.id),
        userId: { not: excludeUserId },
      },
      select: {
        userId: true,
        yearsOfExperience: true,
        schedules: {
          where: { isActive: true },
          select: { startMinutes: true, endMinutes: true },
        },
        user: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return profiles.map((profile) => ({
      workerId: profile.userId,
      firstName: profile.user.firstName,
      lastName: profile.user.lastName,
      yearsOfExperience: profile.yearsOfExperience,
      weeklyScheduleMinutes: profile.schedules.reduce(
        (total, row) => total + (row.endMinutes - row.startMinutes),
        0,
      ),
    }));
  }

  /**
   * Perfil PUBLICO de un trabajador (RF-11, RF-46): solo perfiles APROBADOS de
   * cuentas activas con rol de trabajador. Expone unicamente nombre,
   * experiencia, descripcion, zona, especialidades y horarios de atencion
   * activos (CU-11 paso 3; ya se mostraban en la busqueda, RF-16): nunca
   * correo, telefono, documentos, estado de verificacion ni historial.
   * Cualquier otro caso (no existe, no esta aprobado, suspendido, cuenta
   * inactiva) responde 404 sin distinguirlos.
   */
  async getPublicProfile(workerUserId: string): Promise<PublicWorkerProfile> {
    const profile = await this.prisma.workerProfile.findFirst({
      where: {
        userId: workerUserId,
        status: WorkerProfileStatus.APROBADO,
        user: {
          status: UserStatus.ACTIVO,
          roles: { some: { role: RoleName.TRABAJADOR } },
        },
      },
      select: {
        userId: true,
        yearsOfExperience: true,
        description: true,
        zoneId: true,
        specialties: { select: { categoryId: true } },
        schedules: PUBLIC_SCHEDULES_SELECT,
        photoUpdatedAt: true,
        user: { select: { firstName: true, lastName: true } },
      },
    });
    if (!profile) {
      throw new NotFoundException('El trabajador no existe');
    }
    const [zones, categories] = await Promise.all([
      this.catalogs.findByIds(CatalogKind.ZONE, [profile.zoneId]),
      this.catalogs.findByIds(
        CatalogKind.CATEGORY,
        profile.specialties.map((item) => item.categoryId),
      ),
    ]);
    return {
      workerId: profile.userId,
      firstName: profile.user.firstName,
      lastName: profile.user.lastName,
      yearsOfExperience: profile.yearsOfExperience,
      description: profile.description,
      zone: zones.length > 0 ? toRef(zones[0]) : null,
      specialties: categories.map(toRef),
      schedules: toPublicSchedules(profile.schedules),
      photoUpdatedAt: profile.photoUpdatedAt ?? null,
      review: PROFILE_REVIEW_INDICATION,
    };
  }

  // ---------------------------------------------------------------------
  // Integracion con RF-49 y con el futuro modulo de verificacion (modulo 4)
  // ---------------------------------------------------------------------

  /** Perfiles cuya zona fue desactivada; la zona no se cambia sola. */
  async findProfilesWithInactiveZone(
    zoneId?: string,
  ): Promise<AffectedProfile[]> {
    const inactiveZones = (
      await this.catalogs.findAll(CatalogKind.ZONE, { isActive: false })
    ).filter((zone) => !zoneId || zone.id === zoneId);
    if (inactiveZones.length === 0) {
      return [];
    }
    const zonesById = new Map(inactiveZones.map((zone) => [zone.id, zone]));
    const profiles = await this.prisma.workerProfile.findMany({
      where: { zoneId: { in: [...zonesById.keys()] } },
      select: {
        id: true,
        userId: true,
        status: true,
        zoneId: true,
        zoneChangeRequests: {
          where: { status: ZoneChangeRequestStatus.PENDIENTE },
          select: { id: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return profiles.map((profile) => {
      const zone = zonesById.get(profile.zoneId)!;
      return {
        profileId: profile.id,
        userId: profile.userId,
        status: profile.status,
        zone: { id: zone.id, name: zone.name },
        hasPendingZoneChangeRequest: profile.zoneChangeRequests.length > 0,
      };
    });
  }

  /**
   * Cambio de estado administrativo (aprobar, observar, rechazar, suspender,
   * reactivar). Endpoint #55 (PATCH /admin/profiles/:profileId/status).
   * Registra historial, bitacora y la notificacion al trabajador en la misma
   * transaccion: si alguno falla, el cambio de estado se revierte. Al
   * suspender, cancela tambien la solicitud de cambio de zona pendiente (T4.2).
   */
  async changeStatusByAdmin(
    adminId: string,
    profileId: string,
    { status, reason }: AdminStatusChange,
  ): Promise<WorkerProfileView> {
    await assertActiveAdmin(this.users, adminId);
    const profile = await this.prisma.workerProfile.findUnique({
      where: { id: profileId },
      select: PROFILE_SELECT,
    });
    if (!profile) {
      throw new NotFoundException('El perfil de trabajador no existe');
    }
    // Un administrador no revisa ni decide sobre su propio perfil (v1.0 §5).
    // La identidad sale del token, nunca del cuerpo de la peticion.
    if (profile.userId === adminId) {
      throw new ForbiddenException(
        'No puede revisar ni decidir sobre su propio perfil de trabajador',
      );
    }
    if (!ADMIN_TRANSITIONS[profile.status]?.includes(status)) {
      throw new ConflictException(
        `No se puede pasar un perfil de ${profile.status} a ${status}`,
      );
    }
    const cleanReason = normalizeText(reason);
    if (STATUSES_REQUIRING_REASON.includes(status) && !cleanReason) {
      throw new BadRequestException(
        `Debe indicar el motivo para el estado ${status}`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      if (status === WorkerProfileStatus.APROBADO) {
        // T4-F1 y T4-F5: aprobar o reactivar exige los requisitos vigentes,
        // comprobados con bloqueos y en el orden del proyecto: la cuenta
        // (FOR SHARE: telefono y estado), el perfil (FOR UPDATE) y despues
        // la zona y las especialidades (FOR SHARE).
        const account = await this.users.findByIdForShare(tx, profile.userId);
        await this.activeWork.lockWorker(tx, profile.userId);
        const current = await tx.workerProfile.findUniqueOrThrow({
          where: { id: profileId },
          select: PROFILE_SELECT,
        });
        if (current.status !== profile.status) {
          throw new ConflictException(
            'El perfil cambió de estado mientras se procesaba la solicitud. Vuelva a intentarlo.',
          );
        }
        await this.assertMeetsApprovalRequirements(tx, current, account);
      }
      await lockStatus(tx, profile, { status });
      await tx.workerProfileStatusHistory.create({
        data: {
          profileId,
          fromStatus: profile.status,
          toStatus: status,
          changedById: adminId,
          reason: cleanReason,
        },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: AuditAction.CAMBIO_ESTADO,
          entityType: AuditEntityType.PERFIL_TRABAJADOR,
          entityId: profileId,
          details: { from: profile.status, to: status, reason: cleanReason },
        },
        tx,
      );
      await this.notifications.create(
        profile.userId,
        decisionNotification(profileId, profile.status, status, cleanReason),
        tx,
      );
      // La fila del perfil ya esta bloqueada por el UPDATE de lockStatus: una
      // decision de zona simultanea espera y luego la encuentra resuelta.
      if (status === WorkerProfileStatus.SUSPENDIDO) {
        await this.zoneRequests.cancelPendingOnSuspension(tx, adminId, {
          id: profileId,
          userId: profile.userId,
        });
        // T6.5.2: efectos de otros modulos (ofertas), en esta transaccion.
        await this.profileStatus.runSuspended(tx, {
          profileId,
          userId: profile.userId,
          actorId: adminId,
        });
      }
    });
    return this.buildView(
      await this.prisma.workerProfile.findUniqueOrThrow({
        where: { id: profileId },
        select: PROFILE_SELECT,
      }),
    );
  }

  /**
   * T4.4 y T4-F2: reasignacion administrativa de zona de un perfil
   * RECHAZADO, OBSERVADO, PENDIENTE o SUSPENDIDO (T4-F7) cuya zona fue
   * desactivada. Ninguno puede
   * pedir un cambio de zona ni editarla (RF-13), y sin una zona activa no se
   * puede reenviar ni aprobar: esta operacion le asigna otra zona activa. No es un mecanismo general de cambio
   * de zona: exige que la zona actual este inactiva.
   *
   * No cambia el estado (lo conserva) ni otros datos del perfil, y no crea
   * una solicitud de cambio de zona. En una sola transaccion: cambia la zona,
   * deja constancia en la bitacora (EDICION sobre PERFIL_TRABAJADOR, con zona
   * anterior, nueva y justificacion) y avisa al trabajador.
   *
   * Concurrencia: bloquea la fila del perfil (como las decisiones, el envio y
   * las solicitudes) y despues lee ambas zonas con FOR SHARE (orden del
   * proyecto: trabajador y luego catalogos). Estado y zonas se validan con
   * esos bloqueos: una desactivacion o un cambio de estado simultaneo espera
   * o ya se ve aplicado.
   */
  async reassignZoneForRejected(
    adminId: string,
    profileId: string,
    { zoneId, justification }: ReassignRejectedProfileZoneDto,
  ): Promise<AdminWorkerProfileView> {
    await assertActiveAdmin(this.users, adminId);
    const owner = await this.prisma.workerProfile.findUnique({
      where: { id: profileId },
      select: { userId: true },
    });
    if (!owner) {
      throw new NotFoundException('El perfil de trabajador no existe');
    }
    // La identidad sale del token: el administrador no modifica su propio perfil.
    if (owner.userId === adminId) {
      throw new ForbiddenException(
        'No puede modificar su propio perfil de trabajador',
      );
    }
    const cleanJustification = normalizeText(justification);
    if (!cleanJustification) {
      throw new BadRequestException(
        'justification es obligatoria y no puede estar vacía',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.activeWork.lockWorker(tx, owner.userId);
      const profile = await tx.workerProfile.findUniqueOrThrow({
        where: { id: profileId },
        select: { id: true, userId: true, status: true, zoneId: true },
      });
      if (!ZONE_REASSIGNMENT_STATUSES.includes(profile.status)) {
        throw new ConflictException(
          `Solo se puede reasignar la zona de un perfil RECHAZADO, OBSERVADO, PENDIENTE o SUSPENDIDO (estado actual: ${profile.status})`,
        );
      }
      if (zoneId === profile.zoneId) {
        throw new BadRequestException(
          'La zona nueva debe ser distinta de la zona actual',
        );
      }
      const zones = await this.catalogs.findByIdsForShare(
        tx,
        CatalogKind.ZONE,
        [profile.zoneId, zoneId],
      );
      const current = zones.find((zone) => zone.id === profile.zoneId);
      const target = zones.find((zone) => zone.id === zoneId);
      if (current?.isActive) {
        throw new ConflictException(
          `La zona actual "${current.name}" sigue activa: la reasignación administrativa solo se usa cuando la zona del perfil fue desactivada`,
        );
      }
      if (!target) {
        throw new NotFoundException('La zona no existe');
      }
      if (!target.isActive) {
        throw new BadRequestException('La zona seleccionada no está activa');
      }
      // Solo cambia la zona, y solo si nada cambio desde la lectura bloqueada.
      const { count } = await tx.workerProfile.updateMany({
        where: {
          id: profileId,
          status: profile.status,
          zoneId: profile.zoneId,
        },
        data: { zoneId },
      });
      if (count === 0) {
        throw new ConflictException(
          'El perfil cambió mientras se procesaba la reasignación. Vuelva a intentarlo.',
        );
      }
      await this.audit.record(
        {
          actorId: adminId,
          action: AuditAction.EDICION,
          entityType: AuditEntityType.PERFIL_TRABAJADOR,
          entityId: profileId,
          details: {
            operation: 'REASIGNACION_ZONA',
            workerUserId: profile.userId,
            profileStatus: profile.status,
            fromZoneId: profile.zoneId,
            toZoneId: zoneId,
            justification: cleanJustification,
          },
        },
        tx,
      );
      await this.notifications.create(
        profile.userId,
        zoneReassignedNotification(
          profileId,
          {
            fromZone: current?.name ?? '',
            toZone: target.name,
          },
          profile.status,
        ),
        tx,
      );
    });
    return this.getForAdmin(adminId, profileId);
  }

  // ---------------------------------------------------------------------
  // RF-10 y RF-47: revision administrativa (listado y detalle)
  // ---------------------------------------------------------------------

  /**
   * Listado paginado de perfiles para revisar. Excluye el perfil del propio
   * administrador: no puede revisar su propio perfil (v1.0 §5). Orden de
   * cola: primero los enviados hace mas tiempo; los nunca enviados al final.
   * RF-47: tambien busca por nombre, apellido o correo de la cuenta.
   */
  async listForAdmin(
    adminId: string,
    {
      status,
      zoneId,
      categoryId,
      search,
      page,
      limit,
    }: ListAdminWorkerProfilesQueryDto,
  ): Promise<PaginatedAdminWorkerProfiles> {
    await assertActiveAdmin(this.users, adminId);
    const where: Prisma.WorkerProfileWhereInput = {
      userId: { not: adminId },
      ...(status ? { status } : {}),
      ...(zoneId ? { zoneId } : {}),
      ...(categoryId ? { specialties: { some: { categoryId } } } : {}),
      ...accountSearchWhere(search),
    };
    const [profiles, total] = await this.prisma.$transaction([
      this.prisma.workerProfile.findMany({
        where,
        select: ADMIN_PROFILE_SELECT,
        orderBy: [
          { submittedAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.workerProfile.count({ where }),
    ]);
    const [zones, categories] = await Promise.all([
      this.catalogs.findByIds(
        CatalogKind.ZONE,
        profiles.map((profile) => profile.zoneId),
      ),
      this.catalogs.findByIds(
        CatalogKind.CATEGORY,
        profiles.flatMap((profile) =>
          profile.specialties.map((item) => item.categoryId),
        ),
      ),
    ]);
    const zoneRefs = new Map(zones.map((zone) => [zone.id, toRef(zone)]));
    const categoryRefs = new Map(
      categories.map((category) => [category.id, toRef(category)]),
    );
    return {
      data: profiles.map((profile) => ({
        id: profile.id,
        userId: profile.userId,
        status: profile.status,
        account: toAccountSummary(profile.user),
        zone: zoneRefs.get(profile.zoneId)!,
        specialties: profile.specialties
          .map((item) => categoryRefs.get(item.categoryId)!)
          .sort((a, b) => a.name.localeCompare(b.name)),
        submittedAt: profile.submittedAt,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Detalle de un perfil para revisarlo: datos del perfil, cuenta, motivo
   * vigente, historial completo y decisiones posibles. Un administrador no
   * puede revisar su propio perfil (403). No incluye los documentos: su
   * consulta y descarga administrativa es una tarea aparte (con bitacora).
   */
  async getForAdmin(
    adminId: string,
    profileId: string,
  ): Promise<AdminWorkerProfileView> {
    await assertActiveAdmin(this.users, adminId);
    const record = await this.prisma.workerProfile.findUnique({
      where: { id: profileId },
      select: PROFILE_SELECT,
    });
    if (!record) {
      throw new NotFoundException('El perfil de trabajador no existe');
    }
    if (record.userId === adminId) {
      throw new ForbiddenException(
        'No puede revisar ni decidir sobre su propio perfil de trabajador',
      );
    }
    const [account, history, work] = await Promise.all([
      this.users.findById(record.userId),
      this.prisma.workerProfileStatusHistory.findMany({
        where: { profileId },
        orderBy: { createdAt: 'desc' },
        include: {
          changedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      // Solo informativo (sin bloqueo): la suspension vuelve a decidir con
      // sus propios bloqueos.
      this.activeWork.check(
        record.userId,
        [ActiveWorkKind.PEDIDOS, ActiveWorkKind.OFERTAS],
        this.prisma,
      ),
    ]);
    return {
      profile: await this.buildView(record, account),
      account: {
        firstName: account.firstName,
        lastName: account.lastName,
        email: account.email,
        phone: account.phone,
        status: account.status,
        roles: account.roles,
      },
      statusReason:
        history.find((entry) => entry.toStatus === record.status)?.reason ??
        null,
      history: history.map((entry) => ({
        id: entry.id,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        reason: entry.reason,
        createdAt: entry.createdAt,
        changedBy:
          entry.changedById === record.userId ? 'TRABAJADOR' : 'ADMINISTRADOR',
        changedByUser: entry.changedBy,
      })),
      allowedDecisions: [...(ADMIN_TRANSITIONS[record.status] ?? [])],
      activeWork: work.verifiable
        ? {
            orders: work.counts[ActiveWorkKind.PEDIDOS],
            offers: work.counts[ActiveWorkKind.OFERTAS],
          }
        : null,
    };
  }

  // ---------------------------------------------------------------------
  // Auxiliares
  // ---------------------------------------------------------------------

  private async getOwnRecord(db: Db, userId: string): Promise<ProfileRecord> {
    const profile = await db.workerProfile.findUnique({
      where: { userId },
      select: PROFILE_SELECT,
    });
    if (!profile) {
      throw new NotFoundException('Aún no tiene un perfil de trabajador');
    }
    return profile;
  }

  private async assertCategoriesActive(categoryIds: string[]): Promise<void> {
    const found = await this.catalogs.findByIds(
      CatalogKind.CATEGORY,
      categoryIds,
    );
    const foundIds = new Set(found.map((item) => item.id));
    const problems = [
      ...categoryIds
        .filter((id) => !foundIds.has(id))
        .map((id) => `La categoría ${id} no existe`),
      ...found
        .filter((item) => !item.isActive)
        .map((item) => `La categoría "${item.name}" no está activa`),
    ];
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }
  }

  /**
   * Requisitos vigentes para aprobar (PENDIENTE -> APROBADO) o reactivar
   * (SUSPENDIDO -> APROBADO, T4-F1): telefono en la cuenta, especialidades
   * activas, zona activa y al menos un horario activo (pendingRequirementsFor,
   * los mismos del envio). Se evalua dentro de la transaccion de la decision
   * (T4-F5): la cuenta ya esta bloqueada con FOR SHARE y el perfil con FOR
   * UPDATE; aqui se leen la zona y las especialidades con FOR SHARE (orden del
   * proyecto: cuenta, trabajador y catalogos). Una edicion, una suspension o
   * una desactivacion simultanea espera o ya se ve aplicada. Si falta algo,
   * 409 con la lista.
   */
  private async assertMeetsApprovalRequirements(
    tx: Db,
    profile: ProfileRecord,
    account: PublicUser,
  ): Promise<void> {
    const [zone] = await this.catalogs.findByIdsForShare(tx, CatalogKind.ZONE, [
      profile.zoneId,
    ]);
    const categories = await this.catalogs.findByIdsForShare(
      tx,
      CatalogKind.CATEGORY,
      profile.specialties.map((item) => item.categoryId),
    );
    if (!zone) {
      throw new ConflictException('La zona del perfil no existe');
    }
    const pending = pendingRequirementsFor(profile, account, zone, categories);
    if (pending.length > 0) {
      throw new ConflictException([
        profile.status === WorkerProfileStatus.SUSPENDIDO
          ? 'El perfil no cumple los requisitos para ser reactivado. Deben corregirse antes de reactivarlo.'
          : 'El perfil no cumple los requisitos para ser aprobado. Obsérvelo para que el trabajador lo corrija.',
        ...pending.map((item) => item.message),
      ]);
    }
  }

  private async buildView(
    profile: ProfileRecord,
    knownUser?: PublicUser,
  ): Promise<WorkerProfileView> {
    const [zone, categories, user] = await Promise.all([
      this.catalogs.findById(CatalogKind.ZONE, profile.zoneId),
      this.catalogs.findByIds(
        CatalogKind.CATEGORY,
        profile.specialties.map((item) => item.categoryId),
      ),
      knownUser ?? this.users.findById(profile.userId),
    ]);
    const schedules = profile.schedules.map((row) => ({
      id: row.id,
      dayOfWeek: row.dayOfWeek,
      startTime: toTime(row.startMinutes),
      endTime: toTime(row.endMinutes),
      isActive: row.isActive,
    }));
    const pendingRequirements = pendingRequirementsFor(
      profile,
      user,
      zone,
      categories,
    );
    const canEdit = EDITABLE_STATUSES.includes(profile.status);
    return {
      id: profile.id,
      userId: profile.userId,
      status: profile.status,
      yearsOfExperience: profile.yearsOfExperience,
      description: profile.description,
      submittedAt: profile.submittedAt,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      zone: toRef(zone),
      zoneRequiresChange: !zone.isActive,
      specialties: categories.map(toRef),
      schedules,
      pendingRequirements,
      photoUpdatedAt: profile.photoUpdatedAt ?? null,
      canEdit,
      canSubmit:
        SUBMITTABLE_STATUSES.includes(profile.status) &&
        pendingRequirements.length === 0,
    };
  }
}

/**
 * Aplica `data` solo si el estado no cambio desde que se leyo el perfil
 * (control optimista ante envios o decisiones simultaneas).
 */
async function lockStatus(
  tx: Db,
  profile: ProfileRecord,
  data: Prisma.WorkerProfileUncheckedUpdateManyInput,
): Promise<void> {
  const { count } = await tx.workerProfile.updateMany({
    where: { id: profile.id, status: profile.status },
    data: { ...data, updatedAt: new Date() },
  });
  if (count === 0) {
    throw new ConflictException(
      'El perfil cambió de estado mientras se procesaba la solicitud. Vuelva a intentarlo.',
    );
  }
}

function pendingRequirementsFor(
  profile: ProfileRecord,
  user: PublicUser,
  zone: CatalogItem,
  categories: CatalogItem[],
): PendingRequirement[] {
  const missing: PendingRequirement[] = [];
  if (!user.phone) {
    missing.push({
      field: 'phone',
      message: 'Registre un teléfono de contacto en su cuenta',
    });
  }
  const inactive = categories.filter((item) => !item.isActive);
  if (inactive.length > 0) {
    missing.push({
      field: 'specialties',
      message: `Quite las especialidades inactivas: ${inactive.map((item) => item.name).join(', ')}`,
    });
  } else if (categories.length === 0) {
    missing.push({
      field: 'specialties',
      message: 'Seleccione al menos una especialidad',
    });
  }
  if (!zone.isActive) {
    missing.push({
      field: 'zone',
      message:
        profile.status === ZONE_DIRECTLY_EDITABLE_STATUS
          ? `La zona "${zone.name}" fue desactivada: elija otra zona`
          : `La zona "${zone.name}" fue desactivada: solicite un cambio de zona`,
    });
  }
  if (!profile.schedules.some((row) => row.isActive)) {
    missing.push({
      field: 'schedules',
      message: 'Defina al menos un horario de atención activo',
    });
  }
  return missing;
}

function assertEditable(status: WorkerProfileStatus): void {
  if (!EDITABLE_STATUSES.includes(status)) {
    throw new ConflictException(
      `No se puede modificar el perfil en estado ${status}`,
    );
  }
}

function toAccountSummary(user: {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: UserStatus;
}): AdminAccountSummary {
  const { firstName, lastName, email, phone, status } = user;
  return { firstName, lastName, email, phone, status };
}

/** Candidatos a trabajo nuevo en una categoria y zona (RF-09, RF-13, RF-16). */
function candidateWhere(
  categoryId: string,
  zoneId: string,
): Prisma.WorkerProfileWhereInput {
  return {
    status: WorkerProfileStatus.APROBADO,
    zoneId,
    specialties: { some: { categoryId } },
    zoneChangeRequests: {
      none: { status: ZoneChangeRequestStatus.PENDIENTE },
    },
    user: {
      status: UserStatus.ACTIVO,
      roles: { some: { role: RoleName.TRABAJADOR } },
    },
  };
}

function notApprovedError(eligibility: WorkerEligibility): ForbiddenException {
  return new ForbiddenException(
    eligibility.reason
      ? `${eligibility.message} Motivo: ${eligibility.reason}`
      : eligibility.message,
  );
}

function notEligible(
  status: WorkerProfileStatus | null,
  message: string,
  reason: string | null = null,
): WorkerEligibility {
  return {
    eligible: false,
    status,
    message,
    reason,
    pendingZoneChangeRequest: null,
    canTakeNewWork: false,
  };
}

function toApprovedWorker(profile: ProfileRecord): ApprovedWorker {
  return {
    profileId: profile.id,
    userId: profile.userId,
    zoneId: profile.zoneId,
    categoryIds: profile.specialties.map((item) => item.categoryId),
  };
}

function duplicateProfile(): ConflictException {
  return new ConflictException('Esta cuenta ya tiene un perfil de trabajador');
}

/**
 * RF-47: cada palabra de la busqueda debe aparecer en el nombre, el apellido
 * o el correo de la cuenta (sin distinguir mayusculas), igual que el listado
 * de usuarios. Sin palabras no filtra.
 */
export function accountSearchWhere(
  search: string | undefined,
): Prisma.WorkerProfileWhereInput {
  const words = (search ?? '').split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) {
    return {};
  }
  return {
    user: {
      AND: words.map((word) => ({
        OR: [
          { firstName: { contains: word, mode: 'insensitive' as const } },
          { lastName: { contains: word, mode: 'insensitive' as const } },
          { email: { contains: word, mode: 'insensitive' as const } },
        ],
      })),
    },
  };
}
