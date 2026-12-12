import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import {
  readPositiveInt,
  scheduledJobsEnabled,
} from '../../common/config-values.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { dbClock } from '../service-workflow/workflow-support.js';
import {
  isOverdue,
  overdueNotification,
  PENDING_CLAIM_STATUSES,
} from './claims.rules.js';

const OVERDUE_INTERVAL_NAME = 'claim-overdue-notice';
const OVERDUE_BATCH_SIZE = 50;

/**
 * RN-10: avisa al responsable cuando su reclamo pendiente supera la fecha
 * limite. Una sola vez por vencimiento: overdueNotifiedAt marca el aviso y
 * updateAssignment la borra si cambia el responsable o la fecha limite.
 *
 * Concurrencia: cada reclamo se revisa con su fila bloqueada (FOR UPDATE), la
 * misma que bloquea updateAssignment; si un administrador lo reasigna al mismo
 * tiempo, uno espera al otro y la decision se toma con datos actuales. El aviso
 * y la marca se guardan en la misma transaccion: o quedan ambos o ninguno. Es
 * idempotente y puede correr en varias instancias.
 */
@Injectable()
export class ClaimOverdueNotifierService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ClaimOverdueNotifierService.name);
  private readonly intervalMinutes: number;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {
    this.intervalMinutes = readPositiveInt(
      config,
      'CLAIM_OVERDUE_CHECK_INTERVAL_MINUTES',
      15,
      { max: 1440 },
    );
  }

  onApplicationBootstrap(): void {
    if (!scheduledJobsEnabled(this.config)) {
      return;
    }
    this.scheduler.addInterval(
      OVERDUE_INTERVAL_NAME,
      setInterval(
        () => void this.runScheduled(),
        this.intervalMinutes * 60_000,
      ),
    );
    void this.runScheduled();
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', OVERDUE_INTERVAL_NAME)) {
      this.scheduler.deleteInterval(OVERDUE_INTERVAL_NAME);
    }
  }

  /** Avisa todos los reclamos vencidos sin aviso. Devuelve cuantos aviso. */
  async notifyDue(batchSize = OVERDUE_BATCH_SIZE): Promise<number> {
    let notified = 0;
    const skipped = new Set<string>();
    for (;;) {
      const now = await dbClock(this.prisma);
      const due = await this.prisma.claim.findMany({
        where: {
          status: { in: PENDING_CLAIM_STATUSES },
          dueAt: { lt: now },
          assignedToId: { not: null },
          overdueNotifiedAt: null,
          id: { notIn: [...skipped] },
        },
        select: { id: true },
        orderBy: { dueAt: 'asc' },
        take: batchSize,
      });
      if (due.length === 0) {
        return notified;
      }
      for (const { id } of due) {
        try {
          if (await this.notifyOne(id)) {
            notified += 1;
          } else {
            // Cambio mientras tanto (reasignado, resuelto): no insistir.
            skipped.add(id);
          }
        } catch (error) {
          skipped.add(id);
          this.logger.error(
            `No se pudo avisar el vencimiento del reclamo ${claimLabel(id)}`,
            error,
          );
        }
      }
      if (due.length < batchSize) {
        return notified;
      }
    }
  }

  /**
   * Avisa un reclamo si, con su fila bloqueada, SIGUE pendiente, vencido, con
   * responsable y sin aviso. Devuelve false si no habia nada que hacer.
   */
  async notifyOne(claimId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM claims WHERE id = ${claimId}::uuid FOR UPDATE`;
      if (locked.length === 0) {
        return false;
      }
      const claim = await tx.claim.findUniqueOrThrow({
        where: { id: claimId },
        select: {
          status: true,
          priority: true,
          dueAt: true,
          assignedToId: true,
          overdueNotifiedAt: true,
        },
      });
      const now = await dbClock(tx);
      if (
        claim.assignedToId === null ||
        claim.overdueNotifiedAt !== null ||
        !isOverdue(claim, now)
      ) {
        return false;
      }
      await this.notifications.create(
        claim.assignedToId,
        overdueNotification(claimId, claim.priority),
        tx,
      );
      await tx.claim.update({
        where: { id: claimId },
        data: { overdueNotifiedAt: now },
      });
      return true;
    });
  }

  private async runScheduled(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.notifyDue();
    } catch (error) {
      this.logger.error('Fallo el aviso de reclamos vencidos', error);
    } finally {
      this.running = false;
    }
  }
}

function claimLabel(id: string): string {
  return id.slice(0, 8);
}