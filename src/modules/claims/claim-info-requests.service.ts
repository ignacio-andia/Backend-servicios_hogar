import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClaimInfoTarget,
  ClaimStatus,
  type Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { dbClock } from '../service-workflow/workflow-support.js';
import {
  type ClaimInfoRequestView,
  infoAnsweredNotification,
  infoRequestedNotification,
} from './claim-info.rules.js';
import { PENDING_CLAIM_STATUSES } from './claims.rules.js';
import { AnswerClaimInfoDto, AskClaimInfoDto } from './dto/claim-info.dto.js';

type Db = Prisma.TransactionClient;

const REQUEST_SELECT = {
  id: true,
  target: true,
  question: true,
  askedAt: true,
  answer: true,
  answeredAt: true,
} satisfies Prisma.ClaimInfoRequestSelect;

const RESOLVED =
  'El reclamo ya está resuelto: no admite más preguntas ni respuestas.';

/**
 * RF-38 (CU-38 paso 3): el administrador pide mas informacion a una parte
 * del reclamo y esa parte responde una vez. Solo con el reclamo pendiente: la
 * fila del reclamo se bloquea (FOR UPDATE), asi una pregunta o respuesta no
 * se cruza con la decision. Cada parte ve solo lo que le preguntaron a ella.
 */
@Injectable()
export class ClaimInfoRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly notifications: NotificationsService,
  ) {}

  async ask(
    adminId: string,
    claimId: string,
    dto: AskClaimInfoDto,
  ): Promise<ClaimInfoRequestView> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await this.lockPendingClaim(tx, claimId);
      const recipient =
        dto.target === ClaimInfoTarget.CLIENTE
          ? claim.clientId
          : claim.assignedWorkerId;
      if (!recipient) {
        throw new ConflictException('El pedido no tiene trabajador asignado.');
      }
      const created = await tx.claimInfoRequest.create({
        data: {
          claimId,
          target: dto.target,
          question: dto.question,
          askedById: adminId,
          askedAt: await dbClock(tx),
        },
        select: REQUEST_SELECT,
      });
      await this.notifications.create(
        recipient,
        infoRequestedNotification(claim.orderId),
        tx,
      );
      return created;
    });
  }

  /** Todas las preguntas del reclamo, de la mas antigua a la mas reciente. */
  async listForAdmin(claimId: string): Promise<ClaimInfoRequestView[]> {
    const exists = await this.prisma.claim.count({ where: { id: claimId } });
    if (!exists) {
      throw new NotFoundException('El reclamo no existe');
    }
    return this.prisma.claimInfoRequest.findMany({
      where: { claimId },
      select: REQUEST_SELECT,
      orderBy: [{ askedAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Solo las preguntas dirigidas al rol de quien consulta. */
  async listForParty(
    userId: string,
    orderId: string,
  ): Promise<ClaimInfoRequestView[]> {
    const { role, claimId } = await this.partyClaim(userId, orderId);
    return this.prisma.claimInfoRequest.findMany({
      where: { claimId, target: role },
      select: REQUEST_SELECT,
      orderBy: [{ askedAt: 'asc' }, { id: 'asc' }],
    });
  }

  async answer(
    userId: string,
    orderId: string,
    requestId: string,
    dto: AnswerClaimInfoDto,
  ): Promise<ClaimInfoRequestView> {
    const { role, claimId } = await this.partyClaim(userId, orderId);
    return this.prisma.$transaction(async (tx) => {
      await this.lockPendingClaim(tx, claimId);
      const request = await tx.claimInfoRequest.findFirst({
        where: { id: requestId, claimId, target: role },
        select: { answer: true, askedById: true },
      });
      if (!request) {
        throw new NotFoundException('La solicitud de información no existe');
      }
      if (request.answer !== null) {
        throw new ConflictException('Esta solicitud ya fue respondida.');
      }
      const updated = await tx.claimInfoRequest.update({
        where: { id: requestId },
        data: { answer: dto.answer, answeredAt: await dbClock(tx) },
        select: REQUEST_SELECT,
      });
      await this.notifications.create(
        request.askedById,
        infoAnsweredNotification(claimId, role),
        tx,
      );
      return updated;
    });
  }

  /** Cliente o trabajador asignado de un pedido con reclamo; si no, 404. */
  private async partyClaim(
    userId: string,
    orderId: string,
  ): Promise<{ role: ClaimInfoTarget; claimId: string }> {
    const participation = await this.orders.findParticipation(
      this.prisma,
      userId,
      orderId,
    );
    const claim = participation
      ? await this.prisma.claim.findUnique({
          where: { orderId },
          select: { id: true },
        })
      : null;
    if (!participation || !claim) {
      throw new NotFoundException('El pedido no tiene un reclamo');
    }
    return { role: participation.role, claimId: claim.id };
  }

  /** Bloquea el reclamo y exige que siga pendiente (ABIERTO o EN_REVISION). */
  private async lockPendingClaim(tx: Db, claimId: string) {
    const rows = await tx.$queryRaw<{ status: string; order_id: string }[]>`
      SELECT status::text AS status, order_id FROM claims
      WHERE id = ${claimId}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) {
      throw new NotFoundException('El reclamo no existe');
    }
    if (!PENDING_CLAIM_STATUSES.includes(row.status as ClaimStatus)) {
      throw new ConflictException(RESOLVED);
    }
    const order = await tx.order.findUniqueOrThrow({
      where: { id: row.order_id },
      select: { clientId: true, assignedWorkerId: true },
    });
    return { orderId: row.order_id, ...order };
  }
}