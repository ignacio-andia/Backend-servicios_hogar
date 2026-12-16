import { Prisma } from '../../generated/prisma/client.js';

/**
 * Comparacion con el precio promedio: un precio esta "dentro del promedio" si
 * no se aleja mas de este porcentaje (hacia arriba o hacia abajo) del promedio
 * de su categoria. Los limites exactos cuentan como dentro.
 */
export const PRICE_TOLERANCE_PERCENT = 10;

/**
 * Con menos servicios acordados en la categoria el promedio no es
 * representativo y no se compara.
 */
export const MIN_PRICE_SAMPLE = 3;

export type PricePosition =
  'POR_DEBAJO' | 'DENTRO' | 'POR_ENCIMA' | 'SIN_DATOS';

export interface PriceComparison {
  position: PricePosition;
  /** Promedio de la categoria con 2 decimales; null si no se compara. */
  categoryAverage: string | null;
  /** Diferencia con el promedio en %, con 1 decimal (positiva = mas caro). */
  differencePercent: number | null;
}

/**
 * Regla de negocio pura (sin base de datos): ubica un precio frente al
 * promedio de los servicios acordados de su categoria.
 */
export function comparePrice(
  amount: Prisma.Decimal,
  average: Prisma.Decimal | null,
  sampleSize: number,
): PriceComparison {
  if (average === null || sampleSize < MIN_PRICE_SAMPLE || average.lte(0)) {
    return {
      position: 'SIN_DATOS',
      categoryAverage: null,
      differencePercent: null,
    };
  }
  const difference = amount.minus(average).div(average).times(100);
  let position: PricePosition = 'DENTRO';
  if (difference.gt(PRICE_TOLERANCE_PERCENT)) {
    position = 'POR_ENCIMA';
  } else if (difference.lt(-PRICE_TOLERANCE_PERCENT)) {
    position = 'POR_DEBAJO';
  }
  return {
    position,
    categoryAverage: average.toFixed(2),
    differencePercent: Number(difference.toFixed(1)),
  };
}
