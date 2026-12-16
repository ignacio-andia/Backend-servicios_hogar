import { Injectable } from '@nestjs/common';
import { OfferStatus, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { offerNotFound } from './offer-negotiation.js';
import {
  MIN_PRICE_SAMPLE,
  PRICE_TOLERANCE_PERCENT,
  type PricePosition,
  comparePrice,
} from './offer-price.rules.js';

/** Precio de una oferta frente al promedio de su categoria. */
export interface OfferPriceComparisonView {
  offerId: string;
  amount: string;
  category: { id: string; name: string };
  /** Servicios acordados (ofertas ACEPTADA) de la categoria, sin este pedido. */
  sampleSize: number;
  /** Minimo de servicios acordados para comparar. */
  minimumSample: number;
  /** Margen (+/-) en el que el precio esta "dentro del promedio". */
  tolerancePercent: number;
  /** Promedio con 2 decimales; null si no hay servicios suficientes. */
  categoryAverage: string | null;
  /** Diferencia con el promedio en % (positiva = mas caro). */
  differencePercent: number | null;
  position: PricePosition;
}

const OFFER_PRICE_SELECT = {
  id: true,
  orderId: true,
  amount: true,
  order: { select: { category: { select: { id: true, name: true } } } },
} satisfies Prisma.OfferSelect;

/**
 * Compara el precio de una oferta con el promedio de los servicios acordados
 * de la misma categoria. El promedio sale de las ofertas ACEPTADA (el precio
 * que realmente se acordo), no de las que siguen en negociacion, y no incluye
 * el pedido de la oferta consultada. Una oferta ajena responde 404, igual que
 * las demas consultas de ofertas.
 */
@Injectable()
export class OfferPriceComparisonService {
  constructor(private readonly prisma: PrismaService) {}

  /** El cliente dueno del pedido. */
  forClient(
    clientId: string,
    offerId: string,
  ): Promise<OfferPriceComparisonView> {
    return this.compare({ id: offerId, order: { clientId } });
  }

  /** El trabajador dueno de la oferta. */
  forWorker(
    workerUserId: string,
    offerId: string,
  ): Promise<OfferPriceComparisonView> {
    return this.compare({ id: offerId, workerId: workerUserId });
  }

  private async compare(
    where: Prisma.OfferWhereInput,
  ): Promise<OfferPriceComparisonView> {
    const offer = await this.prisma.offer.findFirst({
      where,
      select: OFFER_PRICE_SELECT,
    });
    if (!offer) {
      throw offerNotFound();
    }
    const { category } = offer.order;
    // Una sola consulta: promedio y cantidad de la categoria en la BD.
    const stats = await this.prisma.offer.aggregate({
      where: {
        status: OfferStatus.ACEPTADA,
        order: { categoryId: category.id, id: { not: offer.orderId } },
      },
      _avg: { amount: true },
      _count: { _all: true },
    });
    const sampleSize = stats._count._all;
    return {
      offerId: offer.id,
      amount: offer.amount.toFixed(2),
      category,
      sampleSize,
      minimumSample: MIN_PRICE_SAMPLE,
      tolerancePercent: PRICE_TOLERANCE_PERCENT,
      ...comparePrice(offer.amount, stats._avg.amount, sampleSize),
    };
  }
}
