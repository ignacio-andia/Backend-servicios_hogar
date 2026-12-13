import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditAction, AuditEntityType } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { UpdateNegotiationSettingsDto } from './dto/update-negotiation-settings.dto.js';
import {
  NEGOTIATION_SETTINGS_SELECT,
  toNegotiationRulesView,
  toNegotiationSettingsView,
  type NegotiationRulesView,
  type NegotiationSettingsOverview,
  type NegotiationSettingsRecord,
} from './negotiation-settings.views.js';

type Db = Prisma.TransactionClient | PrismaService;

const PRISMA_UNIQUE_VIOLATION = 'P2002';

export const SAME_NEGOTIATION_SETTINGS_MESSAGE =
  'Los parámetros ya tienen esos valores: no se creó una versión nueva.';
export const CONCURRENT_NEGOTIATION_SETTINGS_MESSAGE =
  'Otro administrador cambió los parámetros al mismo tiempo. Vuelve a intentarlo.';

/** Valores que guarda cada version (y la bitacora en before/after). */
type NegotiationValues = Pick<
  UpdateNegotiationSettingsDto,
  'offerValidityHours' | 'maxRounds' | 'orderValidityDays'
>;

/**
 * RF-23: vigencia de las ofertas y maximo de rondas; RF-35: dias que un
 * pedido sigue publicado. Cada cambio del administrador crea una version nueva
 * (las anteriores no se modifican) y queda en la bitacora. Las ofertas, los
 * presupuestos adicionales y los pedidos guardan los valores vigentes al
 * crearse: un cambio no altera una negociacion ni un pedido ya publicado.
 */
@Injectable()
export class NegotiationSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Parametros vigentes (la version de numero mayor). */
  current(db: Db = this.prisma): Promise<NegotiationRulesView> {
    return currentNegotiationRules(db);
  }

  /** Version vigente y todas las anteriores, para el administrador. */
  async getOverview(): Promise<NegotiationSettingsOverview> {
    const versions = await this.prisma.negotiationSettings.findMany({
      orderBy: { version: 'desc' },
      select: NEGOTIATION_SETTINGS_SELECT,
    });
    if (versions.length === 0) {
      throw missingSettings();
    }
    const history = versions.map(toNegotiationSettingsView);
    return { current: history[0], history };
  }

  /**
   * Crea una version nueva y la registra en la bitacora en la misma
   * transaccion. 409 si los valores son iguales a los vigentes o si otro
   * administrador creo la misma version al mismo tiempo.
   */
  async update(
    adminId: string,
    dto: UpdateNegotiationSettingsDto,
  ): Promise<NegotiationSettingsOverview> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const current = await currentSettings(tx);
        const after = pickValues(dto);
        if (
          current.offerValidityHours === after.offerValidityHours &&
          current.maxRounds === after.maxRounds &&
          current.orderValidityDays === after.orderValidityDays
        ) {
          throw new ConflictException(SAME_NEGOTIATION_SETTINGS_MESSAGE);
        }
        const created = await tx.negotiationSettings.create({
          data: {
            ...after,
            version: current.version + 1,
            createdById: adminId,
          },
          select: { id: true, version: true },
        });
        await this.audit.record(
          {
            actorId: adminId,
            action: AuditAction.EDICION,
            entityType: AuditEntityType.CONFIGURACION_NEGOCIACION,
            entityId: created.id,
            details: {
              version: created.version,
              previousVersion: current.version,
              before: pickValues(current),
              after,
            },
          },
          tx,
        );
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === PRISMA_UNIQUE_VIOLATION
      ) {
        throw new ConflictException(CONCURRENT_NEGOTIATION_SETTINGS_MESSAGE);
      }
      throw error;
    }
    return this.getOverview();
  }
}

/**
 * Parametros vigentes. Funcion publica para leerlos dentro de una transaccion
 * de otro servicio (OffersService, ServiceWorkflowService, OrdersService) sin
 * inyectar este.
 */
export async function currentNegotiationRules(
  db: Db,
): Promise<NegotiationRulesView> {
  return toNegotiationRulesView(await currentSettings(db));
}

async function currentSettings(db: Db): Promise<NegotiationSettingsRecord> {
  const settings = await db.negotiationSettings.findFirst({
    orderBy: { version: 'desc' },
    select: NEGOTIATION_SETTINGS_SELECT,
  });
  if (!settings) {
    throw missingSettings();
  }
  return settings;
}

function pickValues(values: NegotiationValues): NegotiationValues {
  return {
    offerValidityHours: values.offerValidityHours,
    maxRounds: values.maxRounds,
    orderValidityDays: values.orderValidityDays,
  };
}

function missingSettings(): Error {
  // Solo pasa si no se aplico la migracion: es un error de instalacion.
  return new Error(
    'Faltan los parámetros de negociación: aplica las migraciones (npx prisma migrate deploy).',
  );
}
