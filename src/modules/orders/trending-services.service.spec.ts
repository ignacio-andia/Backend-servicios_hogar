import { vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { TrendingServicesService } from './trending-services.service.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');

function setup(counts: [string, number][]) {
  const groupBy = vi.fn().mockResolvedValue(
    counts.map(([categoryId, total]) => ({
      categoryId,
      _count: { _all: total },
    })),
  );
  const findMany = vi
    .fn()
    .mockResolvedValue(counts.map(([id]) => ({ id, name: `Servicio ${id}` })));
  const prisma = {
    order: { groupBy },
    serviceCategory: { findMany },
  } as unknown as PrismaService;
  return { service: new TrendingServicesService(prisma), groupBy, findMany };
}

describe('TrendingServicesService', () => {
  it('devuelve los tres mas solicitados, de mayor a menor', async () => {
    const { service } = setup([
      ['a', 1],
      ['b', 5],
      ['c', 3],
      ['d', 4],
    ]);

    await expect(service.findTrending(NOW)).resolves.toEqual([
      { categoryId: 'b', name: 'Servicio b', requests: 5 },
      { categoryId: 'd', name: 'Servicio d', requests: 4 },
      { categoryId: 'c', name: 'Servicio c', requests: 3 },
    ]);
  });

  it('desempata por nombre', async () => {
    const { service } = setup([
      ['b', 2],
      ['a', 2],
    ]);

    const result = await service.findTrending(NOW);

    expect(result.map(({ categoryId }) => categoryId)).toEqual(['a', 'b']);
  });

  it('cuenta solo los ultimos 7 dias y categorias activas', async () => {
    const { service, groupBy } = setup([]);

    await service.findTrending(NOW);

    expect(groupBy.mock.calls[0][0].where).toEqual({
      createdAt: { gte: new Date('2026-12-09T12:00:00.000Z') },
      category: { isActive: true },
    });
  });

  it('sin pedidos devuelve una lista vacia', async () => {
    const { service, findMany } = setup([]);

    await expect(service.findTrending(NOW)).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
