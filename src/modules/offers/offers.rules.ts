import { OfferEventType, OfferStatus } from '../../generated/prisma/enums.js';

// Reglas centrales de OffersModule (T6.1, decisiones aprobadas). La BD
// refuerza las que puede (CHECK, indices parciales y triggers de la
// migracion 20261124000000_create_offers).

/**
 * RF-23: la vigencia de una oferta (reiniciada con cada contraoferta) y el
 * maximo de rondas los configura el administrador (NegotiationSettingsService).
 * RF-35: tambien los dias que un pedido sigue publicado antes de vencer.
 * Valores de la version 1, que crean las migraciones 20261207000000 y
 * 20261213010000 (los 7 dias de la especificacion v1.0).
 */
export const NEGOTIATION_DEFAULTS = {
  offerValidityHours: 24,
  maxRounds: 3,
  orderValidityDays: 7,
} as const;

/**
 * Limites de los parametros, iguales a los CHECK de la BD: una semana de
 * vigencia de una oferta como maximo, hasta 10 rondas y de 1 a 30 dias de
 * vigencia de un pedido (RF-35). Con 1 ronda no se admiten contraofertas.
 */
export const NEGOTIATION_LIMITS = {
  offerValidityHours: { min: 1, max: 168 },
  maxRounds: { min: 1, max: 10 },
  orderValidityDays: { min: 1, max: 30 },
} as const;

/** Unico estado abierto: se puede contraofertar, aceptar, rechazar o retirar. */
export const OFFER_OPEN_STATUS = OfferStatus.VIGENTE;

/**
 * Estados finales. Una oferta cerrada no se reabre ni se modifica (trigger
 * offers_guard). RETIRADA ademas impide volver a ofertar por el mismo pedido.
 */
export const OFFER_CLOSED_STATUSES: readonly OfferStatus[] = [
  OfferStatus.ACEPTADA,
  OfferStatus.RECHAZADA,
  OfferStatus.RETIRADA,
  OfferStatus.VENCIDA,
  OfferStatus.SIN_EFECTO,
];

/** Eventos que abren una ronda y llevan monto. */
export const OFFER_ROUND_EVENTS: readonly OfferEventType[] = [
  OfferEventType.PROPUESTA,
  OfferEventType.CONTRAOFERTA,
];

/** Evento del historial que registra cada cierre (uno por oferta). */
export const OFFER_CLOSING_EVENT: Readonly<
  Record<Exclude<OfferStatus, 'VIGENTE'>, OfferEventType>
> = {
  [OfferStatus.ACEPTADA]: OfferEventType.ACEPTADA,
  [OfferStatus.RECHAZADA]: OfferEventType.RECHAZADA,
  [OfferStatus.RETIRADA]: OfferEventType.RETIRADA,
  [OfferStatus.VENCIDA]: OfferEventType.VENCIDA,
  [OfferStatus.SIN_EFECTO]: OfferEventType.SIN_EFECTO,
};

/**
 * Monto propuesto: mayor que 0, con hasta 8 digitos enteros y 2 decimales
 * (precision de la columna Decimal(10,2), igual que el presupuesto del pedido).
 */
export const OFFER_AMOUNT_PATTERN =
  /^(?!0+(?:\.0{1,2})?$)\d{1,8}(?:\.\d{1,2})?$/;
export const OFFER_AMOUNT_MESSAGE =
  'amount debe ser un monto mayor que 0, con hasta 8 dígitos enteros y 2 decimales';

/** Costo de la visita: 0 (gratis) o mayor, con la misma precision. */
export const OFFER_VISIT_COST_PATTERN = /^\d{1,8}(?:\.\d{1,2})?$/;
export const OFFER_VISIT_COST_MESSAGE =
  'visitCost debe ser 0 (visita gratis) o un monto con hasta 8 dígitos enteros y 2 decimales';

/**
 * Maximo representable de la duracion estimada: la columna
 * estimated_duration_minutes es INTEGER (int4). No es una regla de negocio:
 * solo evita un error de la BD.
 */
export const OFFER_MAX_DURATION_MINUTES = 2_147_483_647;

/**
 * G1 (T6.7): fecha y hora con zona horaria explicita ("Z" o +-hh:mm). Sin
 * zona, JavaScript interpreta la hora con el reloj del servidor (o una fecha
 * sola como medianoche UTC): se rechaza con 400.
 */
export const OFFER_DATETIME_WITH_ZONE_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
export const OFFER_DATETIME_WITH_ZONE_MESSAGE =
  'proposedStartAt debe incluir fecha, hora y zona horaria, por ejemplo 2026-11-30T10:00:00-04:00 o 2026-11-30T14:00:00Z';

/** Proceso del sistema que registra el vencimiento de una oferta. */
export const OFFER_EXPIRATION_PROCESS = 'VENCIMIENTO_OFERTA';

/**
 * Ofertas anteriores del mismo trabajador en el mismo pedido que impiden
 * volver a ofertar (decision aprobada). Solo VENCIDA lo permite.
 */
export const OFFER_REOFFER_BLOCKING_STATUSES: readonly OfferStatus[] = [
  OfferStatus.ACEPTADA,
  OfferStatus.RECHAZADA,
  OfferStatus.RETIRADA,
  OfferStatus.SIN_EFECTO,
];

/**
 * Proceso del sistema que deja SIN_EFECTO las demas ofertas del pedido al
 * aceptar una (decision aprobada 6), y su motivo en el historial.
 */
export const OFFER_ACCEPTANCE_PROCESS = 'ACEPTACION_OFERTA';
export const OFFER_SUPERSEDED_REASON =
  'El cliente aceptó otra oferta para este pedido.';

/**
 * T6.5.2: cierres por cambios externos (pedido cancelado o vencido, cuenta o
 * perfil suspendidos). Proceso del sistema y motivos identificables que se
 * guardan en el evento (OfferEvent.reason).
 */
export const OFFER_CLOSURE_PROCESS = 'CIERRE_OFERTAS';
export const OfferClosureReason = {
  PEDIDO_CANCELADO: 'PEDIDO_CANCELADO',
  PEDIDO_VENCIDO: 'PEDIDO_VENCIDO',
  CLIENTE_SUSPENDIDO: 'CLIENTE_SUSPENDIDO',
  TRABAJADOR_SUSPENDIDO: 'TRABAJADOR_SUSPENDIDO',
  PERFIL_SUSPENDIDO: 'PERFIL_SUSPENDIDO',
} as const;
export type OfferClosureReason =
  (typeof OfferClosureReason)[keyof typeof OfferClosureReason];
