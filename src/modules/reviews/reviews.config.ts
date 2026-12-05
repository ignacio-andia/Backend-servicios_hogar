import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus } from '../../generated/prisma/enums.js';
import {
  type ReviewEligibilityPolicy,
  statusEligibilityPolicy,
} from './review-eligibility.policy.js';

/**
 * Estados del pedido que habilitan calificar si no se configura otra cosa:
 * CU-45 paso 2, "el sistema verifica que el pedido este Terminado o Cerrado".
 */
export const DEFAULT_ELIGIBLE_STATUSES: readonly OrderStatus[] = [
  OrderStatus.TERMINADO,
  OrderStatus.CERRADO,
];

/**
 * Estados que habilitan calificar (RF-45). REVIEWS_ELIGIBLE_STATUSES es una
 * lista separada por comas (por ejemplo "CERRADO"); sin valor (ausente o
 * vacia, como el resto de la configuracion del proyecto) se usan los de CU-45:
 * TERMINADO y CERRADO. Un estado desconocido detiene el arranque.
 */
@Injectable()
export class ReviewsConfig {
  readonly policy: ReviewEligibilityPolicy;

  constructor(config: ConfigService) {
    const configured = parseEligibleStatuses(
      config.get<string>('REVIEWS_ELIGIBLE_STATUSES'),
    );
    this.policy = statusEligibilityPolicy(
      configured.length > 0 ? configured : DEFAULT_ELIGIBLE_STATUSES,
    );
  }
}

export function parseEligibleStatuses(raw: string | undefined): OrderStatus[] {
  const values = (raw ?? '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => value.length > 0);
  const known = Object.values(OrderStatus) as string[];
  const unknown = values.filter((value) => !known.includes(value));
  if (unknown.length > 0) {
    throw new Error(
      `REVIEWS_ELIGIBLE_STATUSES tiene estados desconocidos: ${unknown.join(', ')}`,
    );
  }
  return [...new Set(values)] as OrderStatus[];
}
