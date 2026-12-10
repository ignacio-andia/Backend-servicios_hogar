import {
  ClaimInfoTarget,
  NotificationResourceType,
  NotificationType,
} from '../../generated/prisma/client.js';
import type { NewNotification } from '../notifications/notifications.service.js';

export const CLAIM_INFO_TARGETS = Object.values(ClaimInfoTarget);
export const CLAIM_INFO_QUESTION_MAX_LENGTH = 1000;
export const CLAIM_INFO_ANSWER_MAX_LENGTH = 2000;

/** RF-38: una pregunta del administrador y su respuesta. */
export interface ClaimInfoRequestView {
  id: string;
  target: ClaimInfoTarget;
  question: string;
  askedAt: Date;
  answer: string | null;
  answeredAt: Date | null;
}

/** Aviso a la parte: lleva al pedido, donde responde. */
export function infoRequestedNotification(orderId: string): NewNotification {
  return {
    type: NotificationType.RECLAMO_INFO_SOLICITADA,
    title: 'Te pedimos más información sobre un reclamo',
    message:
      'El equipo que atiende el reclamo de uno de tus pedidos necesita más información. Puedes responder desde el detalle del pedido.',
    resource: { type: NotificationResourceType.PEDIDO, id: orderId },
  };
}

/** Aviso al administrador que pregunto. */
export function infoAnsweredNotification(
  claimId: string,
  target: ClaimInfoTarget,
): NewNotification {
  const who = target === ClaimInfoTarget.CLIENTE ? 'El cliente' : 'El trabajador';
  return {
    type: NotificationType.RECLAMO_INFO_RESPONDIDA,
    title: 'Respondieron tu pregunta sobre un reclamo',
    message: `${who} respondió la información que pediste. Puedes verla en el detalle del reclamo.`,
    resource: { type: NotificationResourceType.RECLAMO, id: claimId },
  };
}