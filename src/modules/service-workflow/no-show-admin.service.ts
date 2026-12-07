import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditAction,
  AuditEntityType,
  NoShowMeasure,
  type Prisma,
  WorkerProfileStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { WorkerProfileService } from '../worker-profile/worker-profile.service.js';
import {
  ListNoShowsQueryDto,
  RecordNoShowMeasureDto,
} from './dto/no-show-admin.dto.js';
import { measureNotification } from './no-show.rules.js';
import { dbClock } from './workflow-support.js';

export interface PersonView {
  id: string;
  firstName: string;
  lastName: string;
}

/** Inasistencia vista por el administrador (RF-36). */
export interface NoShowAdminView {
  id: string;
  orderId: string;
  description: string | null;
  reportedAt: Date;
  worker: PersonView | null;
  client: PersonView | null;
  /** Total de inasistencias reportadas del trabajador: su historial. */
  workerNoShows: number;
  measure: NoShowMeasure | null;
  measureNote: string | null;
  measuredAt: Date | null;
  measuredBy: PersonView | null;
}

export interface PaginatedNoShows {
  data: NoShowAdminView[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}

const REPORT_SELECT = {
  id: true,
  orderId: true,
  description: true,
  reportedAt: true,
  measure: true,
  measureNote: true,
  measuredAt: true,
  measuredById: true,
  order: { select: { clientId: true, assignedWorkerId: true } },
} satisfies Prisma.NoShowReportSelect;

type ReportRow = Prisma.NoShowReportGetPayload<{
  select: typeof REPORT_SELECT;
}>;

const ALREADY_MEASURED = 'Esta inasistencia ya tiene una medida registrada.';

/**
 * RF-36: historial de inasistencias del trabajador y medidas del
 * administrador. Separado de ServiceWorkflowService a proposito: el reporte
 * lo hace el cliente; la revision, el administrador.
 */
@Injectable()
export class NoShowAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly workerProfiles: WorkerProfileService,
  ) {}

  /** Listado paginado, de la mas reciente a la mas antigua. */
  async list(query: ListNoShowsQueryDto): Promise<PaginatedNoShows> {
    const { page, limit, workerId, state } = query;
    const where: Prisma.NoShowReportWhereInput = {
      ...(workerId ? { order: { assignedWorkerId: workerId } } : {}),
      ...(state === 'PENDIENTE' ? { measure: null } : {}),
      ...(state === 'CON_MEDIDA' ? { measure: { not: null } } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.noShowReport.findMany({
        where,
        select: REPORT_SELECT,
        orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.noShowReport.count({ where }),
    ]);
    return {
      data: await this.toViews(rows),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Registra la medida, una sola por reporte. La SUSPENSION reutiliza la
   * suspension del perfil que ya existe (con su historial, su bitacora y su
   * aviso); si el perfil ya estaba suspendido no se repite.
   */
  async recordMeasure(
    adminId: string,
    reportId: string,
    dto: RecordNoShowMeasureDto,
  ): Promise<NoShowAdminView> {
    const report = await this.prisma.noShowReport.findUnique({
      where: { id: reportId },
      select: REPORT_SELECT,
    });
    if (!report) {
      throw new NotFoundException('El reporte de inasistencia no existe');
    }
    if (report.measure !== null) {
      throw new ConflictException(ALREADY_MEASURED);
    }
    const workerId = report.order.assignedWorkerId;
    if (workerId === null) {
      throw new ConflictException('El pedido no tiene trabajador asignado.');
    }

    if (dto.measure === NoShowMeasure.SUSPENSION) {
      await this.suspendWorker(adminId, workerId, dto.note);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // Dos administradores a la vez: el segundo espera y ve la medida.
      const locked = await tx.$queryRaw<{ measure: string | null }[]>`
        SELECT measure::text AS measure FROM no_show_reports
        WHERE id = ${reportId}::uuid FOR UPDATE`;
      if (locked[0]?.measure != null) {
        throw new ConflictException(ALREADY_MEASURED);
      }
      const row = await tx.noShowReport.update({
        where: { id: reportId },
        data: {
          measure: dto.measure,
          measureNote: dto.note,
          measuredById: adminId,
          measuredAt: await dbClock(tx),
        },
        select: REPORT_SELECT,
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: AuditAction.CAMBIO_ESTADO,
          entityType: AuditEntityType.INASISTENCIA,
          entityId: reportId,
          details: { orderId: report.orderId, workerId, measure: dto.measure },
        },
        tx,
      );
      const notice = measureNotification(dto.measure, report.orderId);
      if (notice) {
        await this.notifications.create(workerId, notice, tx);
      }
      return row;
    });
    const [view] = await this.toViews([updated]);
    return view as NoShowAdminView;
  }

  private async suspendWorker(
    adminId: string,
    workerId: string,
    note: string,
  ): Promise<void> {
    const profile = await this.prisma.workerProfile.findUnique({
      where: { userId: workerId },
      select: { id: true, status: true },
    });
    if (!profile) {
      throw new ConflictException('El trabajador no tiene perfil para suspender.');
    }
    if (profile.status === WorkerProfileStatus.SUSPENDIDO) {
      return;
    }
    await this.workerProfiles.changeStatusByAdmin(adminId, profile.id, {
      status: WorkerProfileStatus.SUSPENDIDO,
      reason: `Inasistencia: ${note}`,
    });
  }

  /** Nombres y totales por trabajador en dos consultas, sin N+1. */
  private async toViews(rows: ReportRow[]): Promise<NoShowAdminView[]> {
    const workerIds = [
      ...new Set(
        rows
          .map((row) => row.order.assignedWorkerId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const peopleIds = new Set<string>(workerIds);
    for (const row of rows) {
      peopleIds.add(row.order.clientId);
      if (row.measuredById) peopleIds.add(row.measuredById);
    }
    const [people, counts] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: [...peopleIds] } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.prisma.order.groupBy({
        by: ['assignedWorkerId'],
        where: {
          assignedWorkerId: { in: workerIds },
          noShowReport: { isNot: null },
        },
        _count: { _all: true },
      }),
    ]);
    const byId = new Map(people.map((person) => [person.id, person]));
    const totals = new Map(
      counts.map((group) => [group.assignedWorkerId, group._count._all]),
    );
    const personOf = (id: string | null) => (id ? (byId.get(id) ?? null) : null);
    return rows.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      description: row.description,
      reportedAt: row.reportedAt,
      worker: personOf(row.order.assignedWorkerId),
      client: personOf(row.order.clientId),
      workerNoShows: row.order.assignedWorkerId
        ? (totals.get(row.order.assignedWorkerId) ?? 0)
        : 0,
      measure: row.measure,
      measureNote: row.measureNote,
      measuredAt: row.measuredAt,
      measuredBy: personOf(row.measuredById),
    }));
  }
}