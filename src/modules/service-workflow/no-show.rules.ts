import {
  NoShowMeasure,
  NotificationResourceType,
  NotificationType,
} from '../../generated/prisma/client.js';
import type { NewNotification } from '../notifications/notifications.service.js';

/** RF-36: medidas posibles del administrador ante una inasistencia. */
export const NO_SHOW_MEASURES = Object.values(NoShowMeasure);


/**
 * RF-36 criterio 2: una inasistencia esta "confirmada" cuando el
 * administrador registro una advertencia o una suspension. Las desestimadas
 * y las que aun no se revisan no afectan la reputacion del trabajador.
 */
export const CONFIRMED_NO_SHOW_MEASURES: readonly NoShowMeasure[] = [
  NoShowMeasure.ADVERTENCIA,
  NoShowMeasure.SUSPENSION,
];

/** Filtro del listado: sin medida todavia o ya revisadas. */
export const NO_SHOW_STATES = ['PENDIENTE', 'CON_MEDIDA'] as const;
export type NoShowState = (typeof NO_SHOW_STATES)[number];

/**
 * RF-36: aviso al trabajador segun la medida. Solo la ADVERTENCIA genera este
 * aviso: la SUSPENSION ya avisa con PERFIL_SUSPENDIDO (WorkerProfileModule) y
 * una inasistencia DESESTIMADA no tiene nada que corregir.
 */
export function measureNotification(
  measure: NoShowMeasure,
  orderId: string,
): NewNotification | null {
  if (measure !== NoShowMeasure.ADVERTENCIA) {
    return null;
  }
  return {
    type: NotificationType.INASISTENCIA_MEDIDA,
    title: 'Advertencia por inasistencia',
    message:
      'El equipo revisó el reporte de que no llegaste a un trabajo acordado y registró una advertencia. Si se repite, tu perfil puede ser suspendido.',
    resource: { type: NotificationResourceType.PEDIDO, id: orderId },
  };
}