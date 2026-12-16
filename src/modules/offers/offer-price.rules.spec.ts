import { Prisma } from '../../generated/prisma/client.js';
import { MIN_PRICE_SAMPLE, comparePrice } from './offer-price.rules.js';

const bs = (value: string) => new Prisma.Decimal(value);
const AVERAGE = bs('200');

describe('comparePrice (precio frente al promedio de la categoria)', () => {
  it('ubica el precio por encima, dentro o por debajo del promedio', () => {
    expect(comparePrice(bs('260'), AVERAGE, 5)).toEqual({
      position: 'POR_ENCIMA',
      categoryAverage: '200.00',
      differencePercent: 30,
    });
    expect(comparePrice(bs('210'), AVERAGE, 5)).toEqual({
      position: 'DENTRO',
      categoryAverage: '200.00',
      differencePercent: 5,
    });
    expect(comparePrice(bs('150'), AVERAGE, 5)).toEqual({
      position: 'POR_DEBAJO',
      categoryAverage: '200.00',
      differencePercent: -25,
    });
  });

  it('los limites exactos del 10 % cuentan como dentro del promedio', () => {
    expect(comparePrice(bs('220'), AVERAGE, 5).position).toBe('DENTRO');
    expect(comparePrice(bs('180'), AVERAGE, 5).position).toBe('DENTRO');
    expect(comparePrice(bs('220.01'), AVERAGE, 5).position).toBe('POR_ENCIMA');
    expect(comparePrice(bs('179.99'), AVERAGE, 5).position).toBe('POR_DEBAJO');
  });

  it('sin suficientes servicios acordados en la categoria no compara', () => {
    const noData = {
      position: 'SIN_DATOS',
      categoryAverage: null,
      differencePercent: null,
    };
    expect(comparePrice(bs('200'), null, 0)).toEqual(noData);
    expect(comparePrice(bs('500'), AVERAGE, MIN_PRICE_SAMPLE - 1)).toEqual(
      noData,
    );
    expect(comparePrice(bs('500'), AVERAGE, MIN_PRICE_SAMPLE).position).toBe(
      'POR_ENCIMA',
    );
  });
});
