import {
  type AuditAction,
  ClaimPriority,
  ClaimStatus,
  NotificationResourceType,
  NotificationType,
  type Prisma,
} from '../../generated/prisma/client.js';
import type { NewNotification } from '../notifications/notifications.service.js';

const HOUR_MS = 60 * 60 * 1000;

/** RN-2: horas de plazo por prioridad. */
export const PRIORITY_SLA_HOURS: Readonly<Record<ClaimPriority, number>> = {
  URGENTE: 24,
  ALTA: 48,
  MEDIA: 72,
  BAJA: 120,
};

/** RN-4: tope de una fecha limite manual. */
export const MAX_DUE_DAYS = 30;

/** RN-6: estados que cuentan como pendientes. */
export const PENDING_CLAIM_STATUSES: ClaimStatus[] = [
  ClaimStatus.ABIERTO,
  ClaimStatus.EN_REVISION,
];

export const CLAIM_SITUATIONS = ['PENDIENTE', 'VENCIDO', 'EN_PLAZO'] as const;
export type ClaimSituation = (typeof CLAIM_SITUATIONS)[number];

export function defaultDueAt(priority: ClaimPriority, from: Date): Date {
  return new Date(from.getTime() + PRIORITY_SLA_HOURS[priority] * HOUR_MS);
}

/** RN-4: null si la fecha es valida; si no, el mensaje de error. */
export function dueAtError(dueAt: Date, now: Date): string | null {
  if (Number.isNaN(dueAt.getTime())) {
    return 'dueAt no es una fecha valida.';
  }
  if (dueAt.getTime() <= now.getTime()) {
    return 'La fecha limite debe ser posterior a la fecha actual.';
  }
  if (dueAt.getTime() > now.getTime() + MAX_DUE_DAYS * 24 * HOUR_MS) {
    return `La fecha limite no puede superar los ${MAX_DUE_DAYS} dias.`;
  }
  return null;
}

/** RN-6: un reclamo resuelto nunca esta vencido. */
export function isOverdue(
  claim: { status: ClaimStatus; dueAt: Date },
  now: Date,
): boolean {
  return (
    PENDING_CLAIM_STATUSES.includes(claim.status) &&
    claim.dueAt.getTime() < now.getTime()
  );
}

/** RN-6 traducida a un filtro de Prisma. */
export function situationWhere(
  situation: ClaimSituation,
  now: Date,
): Prisma.ClaimWhereInput {
  const pending = { status: { in: PENDING_CLAIM_STATUSES } };
  switch (situation) {
    case 'PENDIENTE':
      return pending;
    case 'VENCIDO':
      return { ...pending, dueAt: { lt: now } };
    case 'EN_PLAZO':
      return { ...pending, dueAt: { gte: now } };
  }
}
/** Un campo del reclamo que cambio en un registro de la bitacora (RN-7). */
export type ClaimFieldChange =
  | { field: 'priority'; from: string; to: string }
  | { field: 'assignedToId'; from: string | null; to: string | null }
  | { field: 'dueAt'; from: string; to: string }
  | { field: 'status'; from: string; to: string };

/**
 * RN-7: traduce un registro de la bitacora del reclamo a la lista de campos
 * que cambiaron. EDICION trae { before, after } (prioridad, responsable y
 * fecha limite); CAMBIO_ESTADO trae { fromStatus, toStatus }. Los campos que no
 * cambiaron no aparecen. details es JSON: se valida antes de usarlo.
 */
export function historyChanges(
  action: AuditAction,
  details: unknown,
): ClaimFieldChange[] {
  if (!isRecord(details)) {
    return [];
  }
  if (action === 'CAMBIO_ESTADO') {
    const { fromStatus, toStatus } = details;
    return typeof fromStatus === 'string' &&
      typeof toStatus === 'string' &&
      fromStatus !== toStatus
      ? [{ field: 'status', from: fromStatus, to: toStatus }]
      : [];
  }
  const { before, after } = details;
  if (!isRecord(before) || !isRecord(after)) {
    return [];
  }
  const changes: ClaimFieldChange[] = [];
  if (
    typeof before.priority === 'string' &&
    typeof after.priority === 'string' &&
    before.priority !== after.priority
  ) {
    changes.push({ field: 'priority', from: before.priority, to: after.priority });
  }
  const fromAssignee = asId(before.assignedToId);
  const toAssignee = asId(after.assignedToId);
  if (fromAssignee !== toAssignee) {
    changes.push({ field: 'assignedToId', from: fromAssignee, to: toAssignee });
  }
  if (
    typeof before.dueAt === 'string' &&
    typeof after.dueAt === 'string' &&
    before.dueAt !== after.dueAt
  ) {
    changes.push({ field: 'dueAt', from: before.dueAt, to: after.dueAt });
  }
  return changes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asId(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
const PRIORITY_LABELS: Readonly<Record<ClaimPriority, string>> = {
  URGENTE: 'urgente',
  ALTA: 'alta',
  MEDIA: 'media',
  BAJA: 'baja',
};

/** RN-10: aviso al responsable cuando su reclamo supera la fecha limite. Sin datos del cliente. */
export function overdueNotification(
  claimId: string,
  priority: ClaimPriority,
): NewNotification {
  return {
    type: NotificationType.RECLAMO_VENCIDO,
    title: 'Reclamo vencido',
    message: `Un reclamo a tu cargo, con prioridad ${PRIORITY_LABELS[priority]}, superó su fecha límite. Revísalo o ajusta su plazo en el panel de reclamos.`,
    resource: { type: NotificationResourceType.RECLAMO, id: claimId },
  };
}

/**
 * RN-9: a quien avisar al cambiar el responsable. Solo al NUEVO responsable,
 * y nunca a quien hizo la asignacion (asignarse a uno mismo no avisa).
 * Devuelve null si no hay a quien avisar.
 */
export function assigneeToNotify(
  previousAssigneeId: string | null,
  newAssigneeId: string | null,
  actorId: string,
): string | null {
  if (newAssigneeId === null) {
    return null; // quedo sin responsable
  }
  if (newAssigneeId === previousAssigneeId) {
    return null; // el mismo responsable: ya sabia del reclamo
  }
  if (newAssigneeId === actorId) {
    return null; // se lo asigno a si mismo
  }
  return newAssigneeId;
}

/** Texto del aviso al nuevo responsable. Sin datos personales del cliente. */
export function assignmentNotification(
  claimId: string,
  priority: ClaimPriority,
): NewNotification {
  return {
    type: NotificationType.RECLAMO_ASIGNADO,
    title: 'Reclamo asignado',
    message: `Te asignaron un reclamo con prioridad ${PRIORITY_LABELS[priority]}. Revisa su fecha límite en el panel de reclamos.`,
    resource: { type: NotificationResourceType.RECLAMO, id: claimId },
  };
}

/**
 * RF-51: convierte el resultado de un groupBy por prioridad en un objeto con
 * las cuatro prioridades. Las que no aparecen (sin reclamos) quedan en 0.
 */
export function countByPriority(
  groups: { priority: ClaimPriority; _count: { _all: number } }[],
): Record<ClaimPriority, number> {
  const counts: Record<ClaimPriority, number> = {
    URGENTE: 0,
    ALTA: 0,
    MEDIA: 0,
    BAJA: 0,
  };
  for (const group of groups) {
    counts[group.priority] = group._count._all;
  }
  return counts;
}