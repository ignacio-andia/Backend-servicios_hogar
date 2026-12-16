import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  inactivityWindowStart,
  SERVICE_INACTIVITY_DAYS,
  ServiceActivityRow,
  ServiceInactivityView,
  summarizeServiceActivity,
} from './service-inactivity.js';

/**
 * Indicador de inactividad de los servicios del trabajador autenticado
 * (examen final SI1). Solo lee: no guarda nada ni cambia estados. Las reglas
 * estan en service-inactivity.ts.
 */
@Injectable()
export class ServiceInactivityService {
  constructor(private readonly prisma: PrismaService) {}

  async getOwn(userId: string): Promise<ServiceInactivityView> {
    const profile = await this.prisma.workerProfile.findUnique({
      where: { userId },
      select: { id: true, zone: { select: { id: true, name: true } } },
    });
    if (!profile) {
      throw new NotFoundException('Aún no tiene un perfil de trabajador');
    }

    // La hora es la de la base, como en el resto de los plazos del sistema.
    const [{ now }] = await this.prisma.$queryRaw<
      { now: Date }[]
    >`SELECT now() AS "now"`;
    const since = inactivityWindowStart(now, SERVICE_INACTIVITY_DAYS);

    // Una fila por especialidad, aunque no tenga ningun pedido (LEFT JOIN).
    // Solo cuentan los pedidos de la misma categoria y de la zona actual del
    // trabajador, sin los que el mismo publico como cliente.
    const rows = await this.prisma.$queryRaw<ServiceActivityRow[]>`
      SELECT ws."category_id" AS "categoryId",
             sc."name"::text AS "categoryName",
             sc."is_active" AS "categoryActive",
             (COUNT(o."id") FILTER (WHERE o."published_at" >= ${since}))::int AS "recentRequests",
             MAX(o."published_at") AS "lastRequestAt"
      FROM "worker_specialties" ws
      JOIN "service_categories" sc ON sc."id" = ws."category_id"
      LEFT JOIN "orders" o
        ON o."category_id" = ws."category_id"
       AND o."zone_id" = ${profile.zone.id}::uuid
       AND o."client_id" <> ${userId}::uuid
      WHERE ws."profile_id" = ${profile.id}::uuid
      GROUP BY ws."category_id", sc."name", sc."is_active"`;

    return summarizeServiceActivity(rows, now, profile.zone);
  }
}
