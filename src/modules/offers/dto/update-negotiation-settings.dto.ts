import { IsInt, Max, Min } from 'class-validator';
import { NEGOTIATION_LIMITS } from '../offers.rules.js';

const INTEGER = { message: '$property debe ser un número entero' };
const { offerValidityHours: HOURS, maxRounds: ROUNDS } = NEGOTIATION_LIMITS;
const range = (limits: { min: number; max: number }) => ({
  message: `$property debe estar entre ${limits.min} y ${limits.max}`,
});

/**
 * RF-23: nueva version de los parametros de negociacion. Los limites son los
 * mismos que el CHECK negotiation_settings_values_check de la BD.
 */
export class UpdateNegotiationSettingsDto {
  /** Horas que dura una oferta desde la ultima propuesta o contraoferta. */
  @IsInt(INTEGER)
  @Min(HOURS.min, range(HOURS))
  @Max(HOURS.max, range(HOURS))
  offerValidityHours: number;

  /** Rondas de una negociacion: la propuesta y las contraofertas. */
  @IsInt(INTEGER)
  @Min(ROUNDS.min, range(ROUNDS))
  @Max(ROUNDS.max, range(ROUNDS))
  maxRounds: number;
}
