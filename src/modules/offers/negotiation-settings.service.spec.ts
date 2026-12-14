import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import {
  CONCURRENT_NEGOTIATION_SETTINGS_MESSAGE,
  NegotiationSettingsService,
  SAME_NEGOTIATION_SETTINGS_MESSAGE,
} from './negotiation-settings.service.js';

type Fn = ReturnType<typeof vi.fn>;

const CREATED_AT = new Date('2026-12-07T12:00:00.000Z');

const version = (
  number: number,
  offerValidityHours: number,
  maxRounds: number,
  orderValidityDays = 7,
) => ({
  id: `parametros-${number}`,
  version: number,
  offerValidityHours,
  maxRounds,
  orderValidityDays,
  createdAt: CREATED_AT,
  createdBy:
    number === 1
      ? null
      : { id: 'admin-1', firstName: 'Ana', lastName: 'Rojas' },
});

describe('NegotiationSettingsService (RF-23 y RF-35)', () => {
  let tx: { negotiationSettings: { findFirst: Fn; create: Fn } };
  let prisma: {
    $transaction: Fn;
    negotiationSettings: { findFirst: Fn; findMany: Fn };
  };
  let audit: { record: Fn };
  let service: NegotiationSettingsService;

  beforeEach(() => {
    tx = {
      negotiationSettings: {
        findFirst: vi.fn().mockResolvedValue(version(1, 24, 3)),
        create: vi.fn().mockResolvedValue({ id: 'parametros-2', version: 2 }),
      },
    };
    prisma = {
      $transaction: vi.fn((work: (client: typeof tx) => unknown) => work(tx)),
      negotiationSettings: {
        findFirst: vi.fn().mockResolvedValue(version(1, 24, 3)),
        findMany: vi
          .fn()
          .mockResolvedValue([version(2, 48, 5, 10), version(1, 24, 3)]),
      },
    };
    audit = { record: vi.fn().mockResolvedValue(undefined) };
    service = new NegotiationSettingsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
    );
  });

  it('lee los parametros vigentes: la version de numero mayor', async () => {
    await expect(service.current()).resolves.toEqual({
      version: 1,
      offerValidityHours: 24,
      maxRounds: 3,
      orderValidityDays: 7,
    });
    expect(prisma.negotiationSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { version: 'desc' } }),
    );
  });

  it('muestra la version vigente y el historial, de la mas reciente a la mas antigua', async () => {
    const overview = await service.getOverview();

    expect(overview.current).toMatchObject({
      version: 2,
      offerValidityHours: 48,
      maxRounds: 5,
      orderValidityDays: 10,
      createdBy: { firstName: 'Ana' },
    });
    expect(overview.history.map((item) => item.version)).toEqual([2, 1]);
    expect(overview.history[1].createdBy).toBeNull();
  });

  it('crea la version siguiente y la registra en la bitacora en la misma transaccion', async () => {
    await service.update('admin-1', {
      offerValidityHours: 48,
      maxRounds: 5,
      orderValidityDays: 10,
    });

    expect(tx.negotiationSettings.create).toHaveBeenCalledWith({
      data: {
        offerValidityHours: 48,
        maxRounds: 5,
        orderValidityDays: 10,
        version: 2,
        createdById: 'admin-1',
      },
      select: { id: true, version: true },
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        actorId: 'admin-1',
        action: 'EDICION',
        entityType: 'CONFIGURACION_NEGOCIACION',
        entityId: 'parametros-2',
        details: {
          version: 2,
          previousVersion: 1,
          before: {
            offerValidityHours: 24,
            maxRounds: 3,
            orderValidityDays: 7,
          },
          after: {
            offerValidityHours: 48,
            maxRounds: 5,
            orderValidityDays: 10,
          },
        },
      },
      tx,
    );
  });

  it('responde 409 si los valores son los vigentes, sin crear version ni bitacora', async () => {
    await expect(
      service.update('admin-1', {
        offerValidityHours: 24,
        maxRounds: 3,
        orderValidityDays: 7,
      }),
    ).rejects.toThrow(new ConflictException(SAME_NEGOTIATION_SETTINGS_MESSAGE));
    expect(tx.negotiationSettings.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('RF-35: cambiar solo los dias de vigencia del pedido tambien crea una version', async () => {
    await service.update('admin-1', {
      offerValidityHours: 24,
      maxRounds: 3,
      orderValidityDays: 14,
    });

    expect(tx.negotiationSettings.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderValidityDays: 14, version: 2 }),
      }),
    );
  });

  it('responde 409 si otro administrador creo la misma version al mismo tiempo', async () => {
    tx.negotiationSettings.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('version repetida', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.update('admin-1', {
        offerValidityHours: 12,
        maxRounds: 3,
        orderValidityDays: 7,
      }),
    ).rejects.toThrow(
      new ConflictException(CONCURRENT_NEGOTIATION_SETTINGS_MESSAGE),
    );
  });

  it('avisa como error de instalacion si falta la version 1', async () => {
    prisma.negotiationSettings.findFirst.mockResolvedValue(null);

    await expect(service.current()).rejects.toThrow('aplica las migraciones');
  });
});
