import type {
  AdditionalBudget,
  AdditionalBudgetRound,
  AdditionalBudgetStatus,
  NoShowReport,
  OfferParty,
  OrderExecution,
  OrderVisit,
  Prisma,
} from '../../generated/prisma/client.js';

// Vistas HTTP del ciclo de vida del trabajo. Montos como texto decimal; nunca
// incluyen direccion, telefono ni datos privados.

export interface VisitView {
  orderId: string;
  performedAt: Date;
  /** Costo acordado en la oferta (null o "0.00": visita sin costo). */
  visitCost: string | null;
}

/** CU-27 A1: la propuesta (ronda 1) o una contraoferta del adicional. */
export interface AdditionalBudgetRoundView {
  round: number;
  party: OfferParty;
  amount: string;
  note: string | null;
  createdAt: Date;
}

export interface AdditionalBudgetView {
  id: string;
  orderId: string;
  /** Monto vigente: el de la ultima ronda (el acordado si se acepto). */
  amount: string;
  reason: string;
  materials: string;
  status: AdditionalBudgetStatus;
  /** CU-27 A1: ronda actual, maximo de rondas y a quien le toca responder. */
  round: number;
  maxRounds: number;
  turn: OfferParty;
  /** Quien acepto o rechazo (null si sigue pendiente o quedo sin efecto). */
  respondedBy: OfferParty | null;
  respondedAt: Date | null;
  createdAt: Date;
  /** Propuesta y contraofertas, de la primera a la ultima. */
  rounds: AdditionalBudgetRoundView[];
}

/** Incluir siempre las rondas al leer un adicional para la vista. */
export const BUDGET_INCLUDE = {
  rounds: { orderBy: { round: 'asc' } },
} satisfies Prisma.AdditionalBudgetInclude;

export type BudgetWithRounds = AdditionalBudget & {
  rounds: AdditionalBudgetRound[];
};

export interface ExecutionView {
  orderId: string;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** Fin del plazo de 7 dias para confirmar o reclamar (RN-10). */
  conformityDeadline: Date | null;
  conformedAt: Date | null;
}

export interface NoShowView {
  id: string;
  orderId: string;
  description: string | null;
  reportedAt: Date;
}

export function toVisitView(visit: OrderVisit): VisitView {
  return {
    orderId: visit.orderId,
    performedAt: visit.performedAt,
    visitCost: visit.visitCost?.toFixed(2) ?? null,
  };
}

export function toBudgetView(budget: BudgetWithRounds): AdditionalBudgetView {
  return {
    id: budget.id,
    orderId: budget.orderId,
    amount: budget.amount.toFixed(2),
    reason: budget.reason,
    materials: budget.materials,
    status: budget.status,
    round: budget.round,
    maxRounds: budget.maxRounds,
    turn: budget.turn,
    respondedBy: budget.respondedBy,
    respondedAt: budget.respondedAt,
    createdAt: budget.createdAt,
    rounds: budget.rounds.map((round) => ({
      round: round.round,
      party: round.party,
      amount: round.amount.toFixed(2),
      note: round.note,
      createdAt: round.createdAt,
    })),
  };
}

export function toExecutionView(execution: OrderExecution): ExecutionView {
  return {
    orderId: execution.orderId,
    startedAt: execution.startedAt,
    finishedAt: execution.finishedAt,
    conformityDeadline: execution.conformityDeadline,
    conformedAt: execution.conformedAt,
  };
}

export function toNoShowView(report: NoShowReport): NoShowView {
  return {
    id: report.id,
    orderId: report.orderId,
    description: report.description,
    reportedAt: report.reportedAt,
  };
}
