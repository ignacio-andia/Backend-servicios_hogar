import { describe, expect, it } from 'vitest';
import { ClaimPriority, ClaimStatus } from '../../generated/prisma/client.js';
import {
  historyChanges,
  assigneeToNotify,
  assignmentNotification,
  defaultDueAt,
  dueAtError,
  overdueNotification,
  isOverdue,
  situationWhere,
  countByPriority,
} from './claims.rules.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const HOUR = 3_600_000;

describe('claims.rules', () => {
  it('calcula el plazo segun la prioridad (RN-2)', () => {
    expect(defaultDueAt(ClaimPriority.URGENTE, NOW).getTime() - NOW.getTime()).toBe(24 * HOUR);
    expect(defaultDueAt(ClaimPriority.ALTA, NOW).getTime() - NOW.getTime()).toBe(48 * HOUR);
    expect(defaultDueAt(ClaimPriority.MEDIA, NOW).getTime() - NOW.getTime()).toBe(72 * HOUR);
    expect(defaultDueAt(ClaimPriority.BAJA, NOW).getTime() - NOW.getTime()).toBe(120 * HOUR);
  });

  it('rechaza fechas pasadas o a mas de 30 dias (RN-4)', () => {
    expect(dueAtError(new Date(NOW.getTime() - HOUR), NOW)).not.toBeNull();
    expect(dueAtError(new Date(NOW.getTime() + 31 * 24 * HOUR), NOW)).not.toBeNull();
    expect(dueAtError(new Date('fecha-invalida'), NOW)).not.toBeNull();
    expect(dueAtError(new Date(NOW.getTime() + HOUR), NOW)).toBeNull();
  });

  it('solo un pendiente con fecha pasada esta vencido (RN-6)', () => {
    const past = new Date(NOW.getTime() - HOUR);
    const future = new Date(NOW.getTime() + HOUR);
    expect(isOverdue({ status: ClaimStatus.ABIERTO, dueAt: past }, NOW)).toBe(true);
    expect(isOverdue({ status: ClaimStatus.EN_REVISION, dueAt: past }, NOW)).toBe(true);
    expect(isOverdue({ status: ClaimStatus.RESUELTO, dueAt: past }, NOW)).toBe(false);
    expect(isOverdue({ status: ClaimStatus.ABIERTO, dueAt: future }, NOW)).toBe(false);
  });

  it('traduce la situacion a filtros de Prisma (RN-6)', () => {
    const pending = { status: { in: [ClaimStatus.ABIERTO, ClaimStatus.EN_REVISION] } };
    expect(situationWhere('PENDIENTE', NOW)).toEqual(pending);
    expect(situationWhere('VENCIDO', NOW)).toEqual({ ...pending, dueAt: { lt: NOW } });
    expect(situationWhere('EN_PLAZO', NOW)).toEqual({ ...pending, dueAt: { gte: NOW } });
  });
});

describe('aviso al responsable (RN-9)', () => {
  const ADMIN = 'admin-que-asigna';
  const OTHER = 'otro-admin';

  it('lista solo los campos que cambiaron en la bitacora (RN-7)', () => {
    expect(
      historyChanges('EDICION', {
        orderId: 'o1',
        before: { priority: 'MEDIA', assignedToId: null, dueAt: '2026-12-10T12:00:00.000Z' },
        after: { priority: 'URGENTE', assignedToId: 'a1', dueAt: '2026-12-10T12:00:00.000Z' },
      }),
    ).toEqual([
      { field: 'priority', from: 'MEDIA', to: 'URGENTE' },
      { field: 'assignedToId', from: null, to: 'a1' },
    ]);
    expect(
      historyChanges('CAMBIO_ESTADO', { fromStatus: 'ABIERTO', toStatus: 'EN_REVISION' }),
    ).toEqual([{ field: 'status', from: 'ABIERTO', to: 'EN_REVISION' }]);
  });

  it('ignora registros con una forma inesperada (RN-7)', () => {
    expect(historyChanges('EDICION', null)).toEqual([]);
    expect(historyChanges('EDICION', { before: 'x' })).toEqual([]);
    expect(historyChanges('CAMBIO_ESTADO', { fromStatus: 1 })).toEqual([]);
  });

  it('avisa al nuevo responsable', () => {
    expect(assigneeToNotify(null, OTHER, ADMIN)).toBe(OTHER);
    expect(assigneeToNotify('anterior', OTHER, ADMIN)).toBe(OTHER);
  });

  it('arma el aviso de vencimiento con la prioridad y el reclamo (RN-10)', () => {
    const notification = overdueNotification('claim-1', ClaimPriority.ALTA);
    expect(notification.type).toBe('RECLAMO_VENCIDO');
    expect(notification.title).toBe('Reclamo vencido');
    expect(notification.message).toContain('prioridad alta');
    expect(notification.resource).toEqual({ type: 'RECLAMO', id: 'claim-1' });
  });

  it('no avisa si queda sin responsable, no cambia o se lo asigna a si mismo', () => {
    expect(assigneeToNotify(OTHER, null, ADMIN)).toBeNull();
    expect(assigneeToNotify(OTHER, OTHER, ADMIN)).toBeNull();
    expect(assigneeToNotify(null, ADMIN, ADMIN)).toBeNull();
  });

  it('arma el aviso con la prioridad y el reclamo, sin datos del cliente', () => {
    const notification = assignmentNotification('claim-1', ClaimPriority.URGENTE);
    expect(notification.type).toBe('RECLAMO_ASIGNADO');
    expect(notification.title).toBe('Reclamo asignado');
    expect(notification.message).toContain('prioridad urgente');
    expect(notification.resource).toEqual({ type: 'RECLAMO', id: 'claim-1' });
  });

  it('cuenta por prioridad y deja en 0 las que no tienen reclamos (RF-51)', () => {
    expect(
      countByPriority([
        { priority: ClaimPriority.URGENTE, _count: { _all: 2 } },
        { priority: ClaimPriority.BAJA, _count: { _all: 5 } },
      ]),
    ).toEqual({ URGENTE: 2, ALTA: 0, MEDIA: 0, BAJA: 5 });
    expect(countByPriority([])).toEqual({ URGENTE: 0, ALTA: 0, MEDIA: 0, BAJA: 0 });
  });
});