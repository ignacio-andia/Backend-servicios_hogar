import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Cuantos servicios se muestran como tendencia. */
export const TRENDING_SERVICES_LIMIT = 3;

/** Ventana de tiempo que se cuenta, hacia atras desde ahora. */
export const TRENDING_WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrendingService {
  categoryId: string;
  name: string;
  /** Pedidos publicados en la ventana. */
  requests: number;
}

/**
 * Servicios en tendencia: las categorias con mas pedidos publicados en los
 * ultimos 7 dias. Cuenta todos los pedidos, sin importar como terminaron,
 * porque mide cuanto se solicito el servicio. Las categorias desactivadas no
 * aparecen. Solo devuelve totales: ningun dato del cliente ni del pedido.
 */
@Injectable()
export class TrendingServicesService {
  constructor(private readonly prisma: PrismaService) {}

  async findTrending(now: Date = new Date()): Promise<TrendingService[]> {
    const since = new Date(now.getTime() - TRENDING_WINDOW_DAYS * DAY_MS);
    const counts = await this.prisma.order.groupBy({
      by: ['categoryId'],
      where: { createdAt: { gte: since }, category: { isActive: true } },
      _count: { _all: true },
    });
    if (counts.length === 0) {
      return [];
    }
    const categories = await this.prisma.serviceCategory.findMany({
      where: { id: { in: counts.map(({ categoryId }) => categoryId) } },
      select: { id: true, name: true },
    });
    const names = new Map(categories.map(({ id, name }) => [id, name]));
    return counts
      .map(({ categoryId, _count }) => ({
        categoryId,
        name: names.get(categoryId) ?? '',
        requests: _count._all,
      }))
      .sort(
        (a, b) => b.requests - a.requests || a.name.localeCompare(b.name, 'es'),
      )
      .slice(0, TRENDING_SERVICES_LIMIT);
  }
}
