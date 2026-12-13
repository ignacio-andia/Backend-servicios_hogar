import type { Prisma } from '../../generated/prisma/client.js';

// RF-23 y RF-35: vistas de los parametros de negociacion.

export const NEGOTIATION_SETTINGS_SELECT = {
  id: true,
  version: true,
  offerValidityHours: true,
  maxRounds: true,
  orderValidityDays: true,
  createdAt: true,
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.NegotiationSettingsSelect;

export type NegotiationSettingsRecord = Prisma.NegotiationSettingsGetPayload<{
  select: typeof NEGOTIATION_SETTINGS_SELECT;
}>;

/** Parametros vigentes, para cualquier usuario con sesion. */
export interface NegotiationRulesView {
  version: number;
  offerValidityHours: number;
  maxRounds: number;
  /** RF-35: dias que un pedido sigue publicado antes de vencer. */
  orderValidityDays: number;
}

/** Una version, para el administrador. */
export interface NegotiationSettingsView extends NegotiationRulesView {
  id: string;
  createdAt: Date;
  /** null en la version 1 (la creo la migracion). */
  createdBy: { id: string; firstName: string; lastName: string } | null;
}

export interface NegotiationSettingsOverview {
  current: NegotiationSettingsView;
  /** Todas las versiones, de la mas reciente a la mas antigua. */
  history: NegotiationSettingsView[];
}

export function toNegotiationSettingsView(
  settings: NegotiationSettingsRecord,
): NegotiationSettingsView {
  return {
    id: settings.id,
    version: settings.version,
    offerValidityHours: settings.offerValidityHours,
    maxRounds: settings.maxRounds,
    orderValidityDays: settings.orderValidityDays,
    createdAt: settings.createdAt,
    createdBy: settings.createdBy,
  };
}

export function toNegotiationRulesView(
  settings: NegotiationRulesView,
): NegotiationRulesView {
  return {
    version: settings.version,
    offerValidityHours: settings.offerValidityHours,
    maxRounds: settings.maxRounds,
    orderValidityDays: settings.orderValidityDays,
  };
}
