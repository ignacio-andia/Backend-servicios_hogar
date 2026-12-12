import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';

/** Bolivia no usa horario de verano: America/La_Paz es siempre UTC-4. */
const LA_PAZ_OFFSET = '-04:00';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Inicio del dia AAAA-MM-DD en Bolivia, o null si la fecha no existe (2026-02-30). */
function boliviaDay(value: string): Date | null {
  const date = new Date(`${value}T00:00:00${LA_PAZ_OFFSET}`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date
    : null;
}

/**
 * RF-50: filtro por dia de publicacion, en dias de Bolivia y con ambos dias
 * incluidos (mismo criterio que los reportes). Cualquiera de los dos puede
 * faltar. undefined si no hay fechas; 400 si una no existe o from > to.
 */
export function publishedRange(
  from?: string,
  to?: string,
): Prisma.DateTimeFilter | undefined {
  if (!from && !to) {
    return undefined;
  }
  const start = from ? boliviaDay(from) : undefined;
  const last = to ? boliviaDay(to) : undefined;
  if (start === null || last === null) {
    throw new BadRequestException(
      'from y to deben ser fechas reales con el formato AAAA-MM-DD',
    );
  }
  if (start && last && start > last) {
    throw new BadRequestException('from no puede ser posterior a to');
  }
  return {
    ...(start ? { gte: start } : {}),
    ...(last ? { lt: new Date(last.getTime() + DAY_MS) } : {}),
  };
}