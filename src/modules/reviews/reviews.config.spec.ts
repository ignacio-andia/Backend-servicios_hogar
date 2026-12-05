import { ConfigService } from '@nestjs/config';
import { OrderStatus } from '../../generated/prisma/enums.js';
import { REVIEW_NOT_FINISHED_MESSAGE } from './review-eligibility.policy.js';
import {
  DEFAULT_ELIGIBLE_STATUSES,
  ReviewsConfig,
  parseEligibleStatuses,
} from './reviews.config.js';

describe('ReviewsConfig (estados que habilitan calificar)', () => {
  it('sin configurar, se califican los pedidos TERMINADO o CERRADO (CU-45)', () => {
    const { policy } = new ReviewsConfig(new ConfigService({}));
    expect(policy.eligibleStatuses).toEqual(DEFAULT_ELIGIBLE_STATUSES);
    expect(policy.denialReason({ status: OrderStatus.TERMINADO })).toBeNull();
    expect(policy.denialReason({ status: OrderStatus.CERRADO })).toBeNull();
    for (const status of [
      OrderStatus.EN_EJECUCION,
      OrderStatus.CANCELADO,
      OrderStatus.EN_RECLAMO,
    ]) {
      expect(policy.denialReason({ status })).toBe(REVIEW_NOT_FINISHED_MESSAGE);
    }
  });

  it('vacia o con solo espacios y comas, tambien usa los de CU-45', () => {
    for (const raw of ['', ' , ']) {
      const { policy } = new ReviewsConfig(
        new ConfigService({ REVIEWS_ELIGIBLE_STATUSES: raw }),
      );
      expect(policy.eligibleStatuses).toEqual(DEFAULT_ELIGIBLE_STATUSES);
    }
  });

  it('usa exactamente los estados configurados', () => {
    const { policy } = new ReviewsConfig(
      new ConfigService({ REVIEWS_ELIGIBLE_STATUSES: 'cerrado, TERMINADO' }),
    );
    expect(policy.denialReason({ status: OrderStatus.CERRADO })).toBeNull();
    expect(policy.denialReason({ status: OrderStatus.TERMINADO })).toBeNull();
    expect(policy.denialReason({ status: OrderStatus.EN_RECLAMO })).toBe(
      REVIEW_NOT_FINISHED_MESSAGE,
    );
    expect(policy.denialReason({ status: OrderStatus.CANCELADO })).toBe(
      REVIEW_NOT_FINISHED_MESSAGE,
    );
  });

  it('ignora vacios y repetidos y rechaza estados desconocidos', () => {
    expect(parseEligibleStatuses(' , TERMINADO,TERMINADO ,')).toEqual([
      'TERMINADO',
    ]);
    expect(parseEligibleStatuses(undefined)).toEqual([]);
    expect(() => parseEligibleStatuses('TERMINADO,FINALIZADO')).toThrow(
      /FINALIZADO/,
    );
  });
});
