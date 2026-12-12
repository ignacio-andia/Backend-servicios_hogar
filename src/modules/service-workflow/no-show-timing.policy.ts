// RF-36: CUANDO se puede reportar la inasistencia. Definido por el docente:
// desde la hora de inicio acordada en la oferta MAS la tolerancia (30 minutos
// por defecto, NO_SHOW_TOLERANCE_MINUTES). Antes de eso el trabajador todavia
// puede llegar. Funciones puras: se prueban sin base de datos.

export interface NoShowTimingContext {
  now: Date;
  /** Inicio propuesto de la oferta aceptada. */
  proposedStartAt: Date;
  toleranceMinutes: number;
}

/** Momento desde el que se puede reportar: inicio acordado + tolerancia. */
export function noShowReportableFrom(
  proposedStartAt: Date,
  toleranceMinutes: number,
): Date {
  return new Date(proposedStartAt.getTime() + toleranceMinutes * 60_000);
}

export function isNoShowReportAllowedAt({
  now,
  proposedStartAt,
  toleranceMinutes,
}: NoShowTimingContext): boolean {
  return (
    now.getTime() >=
    noShowReportableFrom(proposedStartAt, toleranceMinutes).getTime()
  );
}