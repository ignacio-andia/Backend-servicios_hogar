import { OfferEventType, OfferStatus } from '../../generated/prisma/enums.js';
import {
  NEGOTIATION_DEFAULTS,
  NEGOTIATION_LIMITS,
  OFFER_CLOSED_STATUSES,
  OFFER_CLOSING_EVENT,
  OFFER_OPEN_STATUS,
  OFFER_ROUND_EVENTS,
} from './offers.rules.js';

describe('offers.rules (T6.1)', () => {
  it('RF-23 y RF-35: por defecto 24 horas, 3 rondas y 7 dias, dentro de los limites', () => {
    expect(NEGOTIATION_DEFAULTS).toEqual({
      offerValidityHours: 24,
      maxRounds: 3,
      orderValidityDays: 7,
    });
    for (const key of [
      'offerValidityHours',
      'maxRounds',
      'orderValidityDays',
    ] as const) {
      expect(NEGOTIATION_DEFAULTS[key]).toBeGreaterThanOrEqual(
        NEGOTIATION_LIMITS[key].min,
      );
      expect(NEGOTIATION_DEFAULTS[key]).toBeLessThanOrEqual(
        NEGOTIATION_LIMITS[key].max,
      );
    }
  });

  it('VIGENTE es el unico estado abierto y todos los demas son finales', () => {
    expect([OFFER_OPEN_STATUS, ...OFFER_CLOSED_STATUSES].sort()).toEqual(
      Object.values(OfferStatus).sort(),
    );
    expect(OFFER_CLOSED_STATUSES).not.toContain(OfferStatus.VIGENTE);
  });

  it('cada cierre tiene su evento y los eventos cubren rondas y cierres', () => {
    for (const status of OFFER_CLOSED_STATUSES) {
      expect(
        OFFER_CLOSING_EVENT[status as keyof typeof OFFER_CLOSING_EVENT],
      ).toBe(status);
    }
    expect(
      [...OFFER_ROUND_EVENTS, ...Object.values(OFFER_CLOSING_EVENT)].sort(),
    ).toEqual(Object.values(OfferEventType).sort());
  });
});
