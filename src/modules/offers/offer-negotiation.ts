import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  OfferParty,
  OfferStatus,
  type Prisma,
} from '../../generated/prisma/client.js';

// Reglas de la negociacion sobre una oferta ya bloqueada (T6.3).

export interface LockedOffer {
  status: OfferStatus;
  round: number;
  turn: OfferParty;
  expiresAt: Date;
  /** RF-23: parametros guardados al crear la oferta. */
  validityHours: number;
  maxRounds: number;
}

/**
 * Bloquea la fila de la oferta (SELECT ... FOR UPDATE). Orden de bloqueos:
 * despues de la cuenta, el trabajador y el pedido; antes de los catalogos.
 */
export async function lockOffer(
  tx: Prisma.TransactionClient,
  offerId: string,
): Promise<LockedOffer | null> {
  const [offer] = await tx.$queryRaw<LockedOffer[]>`
    SELECT "status", "round", "turn", "expires_at" AS "expiresAt",
           "validity_hours" AS "validityHours", "max_rounds" AS "maxRounds"
    FROM "offers"
    WHERE "id" = ${offerId}::uuid
    FOR UPDATE`;
  return offer ?? null;
}

/** Parte de la negociacion que corresponde al usuario, o null si no participa. */
export function partyOf(
  offer: { workerId: string; order: { clientId: string } },
  userId: string,
): OfferParty | null {
  if (offer.workerId === userId) {
    return OfferParty.TRABAJADOR;
  }
  if (offer.order.clientId === userId) {
    return OfferParty.CLIENTE;
  }
  return null;
}

export function otherParty(party: OfferParty): OfferParty {
  return party === OfferParty.CLIENTE
    ? OfferParty.TRABAJADOR
    : OfferParty.CLIENTE;
}

/**
 * Una contraoferta exige oferta VIGENTE y sin vencer (reloj de la BD), que
 * sea el turno de quien responde y que quede una ronda (el maximo que guardo
 * la oferta al crearse, RF-23). 409 si no.
 */
export function assertCanCounter(
  offer: LockedOffer,
  party: OfferParty,
  now: Date,
): void {
  if (offer.status !== OfferStatus.VIGENTE) {
    throw new ConflictException(
      `La oferta está cerrada (${offer.status}) y no admite contraofertas.`,
    );
  }
  if (offer.expiresAt <= now) {
    throw new ConflictException('La oferta venció y no admite contraofertas.');
  }
  if (offer.turn !== party) {
    throw new ConflictException(
      offer.turn === OfferParty.CLIENTE
        ? 'Ahora le toca responder al cliente.'
        : 'Ahora le toca responder al trabajador.',
    );
  }
  if (offer.round >= offer.maxRounds) {
    throw new ConflictException(
      `Se alcanzó el máximo de ${offer.maxRounds} rondas: la oferta ya no admite contraofertas.`,
    );
  }
}

/**
 * Rechazo o retiro (T6.4.1): la oferta debe estar VIGENTE y sin vencer
 * (reloj de la BD). El rechazo ademas exige el turno del cliente; el retiro
 * no depende del turno. 409 si no.
 */
export function assertCanClose(
  offer: LockedOffer,
  party: OfferParty,
  now: Date,
  action: 'rechazar' | 'retirar' | 'aceptar' = party === OfferParty.CLIENTE
    ? 'rechazar'
    : 'retirar',
): void {
  if (offer.status !== OfferStatus.VIGENTE) {
    throw new ConflictException(
      `La oferta ya está cerrada (${offer.status}): no se puede ${action}.`,
    );
  }
  if (offer.expiresAt <= now) {
    throw new ConflictException(`La oferta venció: no se puede ${action}.`);
  }
  if (party === OfferParty.CLIENTE && offer.turn !== OfferParty.CLIENTE) {
    throw new ConflictException(
      `Ahora le toca responder al trabajador: no puede ${action} la oferta todavía.`,
    );
  }
}

/** Intervalo ocupado por un trabajo: [inicio, inicio + duracion). */
export interface JobSlot {
  proposedStartAt: Date;
  estimatedDurationMinutes: number;
}

/**
 * RF-30 y RF-31: dos trabajos se cruzan si sus intervalos [inicio, inicio +
 * duracion estimada) se superponen. Uno que termina justo cuando empieza el
 * otro no se cruza.
 */
export function slotsOverlap(a: JobSlot, b: JobSlot): boolean {
  const end = (slot: JobSlot) =>
    slot.proposedStartAt.getTime() + slot.estimatedDurationMinutes * 60_000;
  return (
    a.proposedStartAt.getTime() < end(b) && b.proposedStartAt.getTime() < end(a)
  );
}

export function offerNotFound(): NotFoundException {
  return new NotFoundException('Oferta no encontrada');
}
