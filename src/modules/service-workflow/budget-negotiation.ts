import { ConflictException } from '@nestjs/common';
import {
  AdditionalBudgetStatus,
  OfferParty,
} from '../../generated/prisma/enums.js';

// CU-27 A1: reglas puras de la negociacion de un presupuesto adicional. Como
// en las ofertas: turnos alternos (tras la propuesta del trabajador responde
// el cliente) y un maximo de rondas (RF-23), guardado en el adicional.

export interface NegotiatedBudget {
  status: AdditionalBudgetStatus;
  round: number;
  turn: OfferParty;
  maxRounds: number;
}

export type BudgetAction = 'aceptar' | 'rechazar' | 'contraofertar';

/** Parte del pedido que corresponde al usuario, o null si no participa. */
export function budgetPartyOf(
  order: { clientId: string; assignedWorkerId: string | null },
  userId: string,
): OfferParty | null {
  if (order.clientId === userId) {
    return OfferParty.CLIENTE;
  }
  if (order.assignedWorkerId === userId) {
    return OfferParty.TRABAJADOR;
  }
  return null;
}

export function otherBudgetParty(party: OfferParty): OfferParty {
  return party === OfferParty.CLIENTE
    ? OfferParty.TRABAJADOR
    : OfferParty.CLIENTE;
}

/**
 * Aceptar, rechazar o contraofertar exige el adicional PENDIENTE y que sea el
 * turno de quien responde. 409 si no.
 */
export function assertBudgetTurn(
  budget: NegotiatedBudget,
  party: OfferParty,
  action: BudgetAction,
): void {
  if (budget.status === AdditionalBudgetStatus.SIN_EFECTO_POR_CANCELACION) {
    throw new ConflictException(
      'El presupuesto adicional quedó sin efecto porque el trabajo se canceló.',
    );
  }
  if (budget.status !== AdditionalBudgetStatus.PENDIENTE) {
    throw new ConflictException('El presupuesto adicional ya fue respondido.');
  }
  if (budget.turn !== party) {
    throw new ConflictException(
      budget.turn === OfferParty.CLIENTE
        ? `Ahora le toca responder al cliente: no puede ${action} todavía.`
        : `Ahora le toca responder al trabajador: no puede ${action} todavía.`,
    );
  }
}

/** Ademas del turno, una contraoferta necesita que quede una ronda. */
export function assertCanCounterBudget(
  budget: NegotiatedBudget,
  party: OfferParty,
): void {
  assertBudgetTurn(budget, party, 'contraofertar');
  if (budget.round >= budget.maxRounds) {
    throw new ConflictException(
      `Se alcanzó el máximo de ${budget.maxRounds} rondas: el presupuesto adicional ya no admite contraofertas.`,
    );
  }
}
