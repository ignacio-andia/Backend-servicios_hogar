import { publishedRange } from './admin-orders.rules.js';

describe('rango de publicacion del listado del administrador (RF-50)', () => {
  it('sin fechas no filtra', () => {
    expect(publishedRange()).toBeUndefined();
  });

  it('usa dias de Bolivia con ambos dias incluidos', () => {
    expect(publishedRange('2026-12-01', '2026-12-10')).toEqual({
      gte: new Date('2026-12-01T04:00:00.000Z'),
      lt: new Date('2026-12-11T04:00:00.000Z'),
    });
  });

  it('acepta solo desde o solo hasta', () => {
    expect(publishedRange('2026-12-01')).toEqual({
      gte: new Date('2026-12-01T04:00:00.000Z'),
    });
    expect(publishedRange(undefined, '2026-12-10')).toEqual({
      lt: new Date('2026-12-11T04:00:00.000Z'),
    });
  });

  it('rechaza fechas que no existen o un rango al reves', () => {
    expect(() => publishedRange('2026-02-30')).toThrow(/fechas reales/);
    expect(() => publishedRange('2026-12-10', '2026-12-01')).toThrow(/posterior/);
  });
});