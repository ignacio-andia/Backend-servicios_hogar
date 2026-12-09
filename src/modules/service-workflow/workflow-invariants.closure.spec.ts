import { ConflictException } from '@nestjs/common';
import {
  OfferParty,
  OrderStatus,
  RoleName,
} from '../../generated/prisma/enums.js';
import type { OrderActor } from '../orders/order-history.js';
import { OrderLifecycleRegistry } from '../orders/order-lifecycle.registry.js';
import { WorkflowInvariantHooks } from './workflow-invariants.hooks.js';
import { CONFORMITY_CLOSURE_PROCESS } from './workflow-support.js';

// Quien puede declarar terminado un trabajo y cerrarlo (RF-28), cualquiera
// que sea el modulo que llame a OrdersService.transition().

const ORDER = 'pedido';
const NOW = new Date('2026-11-25T12:00:00.000Z');
const PAST = new Date('2026-11-24T12:00:00.000Z');
const FUTURE = new Date('2026-11-30T12:00:00.000Z');

const user = (userId: string, role: RoleName): OrderActor => ({
  type: 'USUARIO',
  userId,
  role,
});
const client = user('cliente', RoleName.CLIENTE);
const worker = user('trabajador', RoleName.TRABAJADOR);
const system = (process: string): OrderActor => ({ type: 'SISTEMA', process });

function setup(execution: {
  conformedAt?: Date | null;
  conformityDeadline?: Date;
}) {
  const lifecycle = new OrderLifecycleRegistry();
  const orders = {
    findOrderSummary: vi.fn().mockResolvedValue({
      clientId: 'cliente',
      assignedWorkerId: 'trabajador',
    }),
  };
  new WorkflowInvariantHooks(
    lifecycle,
    {} as never,
    orders as never,
  ).onModuleInit();
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ now: NOW }]),
    orderExecution: {
      findUnique: vi.fn().mockResolvedValue({
        finishedAt: PAST,
        conformityDeadline: FUTURE,
        conformedAt: null,
        ...execution,
      }),
    },
    additionalBudget: { count: vi.fn().mockResolvedValue(0) },
  };
  const attempt = (toStatus: OrderStatus, actor: OrderActor) =>
    lifecycle.runBeforeTransition(
      {
        orderId: ORDER,
        fromStatus:
          toStatus === OrderStatus.CERRADO
            ? OrderStatus.TERMINADO
            : OrderStatus.EN_EJECUCION,
        toStatus,
        actor,
      },
      tx as never,
    );
  return { attempt };
}

describe('TERMINADO: solo lo declara el trabajador asignado', () => {
  it('el trabajador asignado puede', async () => {
    await expect(
      setup({}).attempt(OrderStatus.TERMINADO, worker),
    ).resolves.not.toThrow();
  });

  it.each([
    ['el cliente', client],
    ['otro trabajador', user('otro', RoleName.TRABAJADOR)],
    ['el sistema', system('OTRO_MODULO')],
  ])('%s no (409)', async (_who, actor) => {
    await expect(
      setup({}).attempt(OrderStatus.TERMINADO, actor),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('CERRADO desde TERMINADO: conformidad o cierre automatico', () => {
  const close = (
    actor: OrderActor,
    execution: Parameters<typeof setup>[0] = {},
  ) => setup(execution).attempt(OrderStatus.CERRADO, actor);

  it('el cliente con su conformidad registrada', async () => {
    await expect(close(client, { conformedAt: NOW })).resolves.not.toThrow();
  });

  it('el sistema con el plazo vencido y sin conformidad', async () => {
    await expect(
      close(system(CONFORMITY_CLOSURE_PROCESS), { conformityDeadline: PAST }),
    ).resolves.not.toThrow();
  });

  it.each<[string, OrderActor, Parameters<typeof setup>[0]]>([
    ['el cliente sin conformidad', client, {}],
    ['el trabajador aunque haya conformidad', worker, { conformedAt: NOW }],
    ['otro cliente', user('otro', RoleName.CLIENTE), { conformedAt: NOW }],
    [
      'el cierre automatico antes del plazo',
      system(CONFORMITY_CLOSURE_PROCESS),
      {},
    ],
    [
      'otro proceso del sistema con el plazo vencido',
      system('OTRO_MODULO'),
      { conformityDeadline: PAST },
    ],
  ])('rechaza %s (409)', async (_case, actor, execution) => {
    await expect(close(actor, execution)).rejects.toThrow(
      /conformidad del cliente o el cierre automatico/,
    );
  });
});

describe('CERRADO desde PRESUPUESTO_ADICIONAL_PENDIENTE: rechazo de una parte (RF-27, CU-27 A1)', () => {
  /** El adicional rechazado y quien lo rechazo; `pending` cuenta los PENDIENTE. */
  const close = (
    actor: OrderActor,
    rejectedBy: OfferParty | null,
    pending = 0,
  ) => {
    const lifecycle = new OrderLifecycleRegistry();
    new WorkflowInvariantHooks(
      lifecycle,
      {} as never,
      {
        findOrderSummary: vi.fn().mockResolvedValue({
          clientId: 'cliente',
          assignedWorkerId: 'trabajador',
        }),
      } as never,
    ).onModuleInit();
    const count = vi.fn(
      ({ where }: { where: { status: string; respondedBy?: OfferParty } }) =>
        Promise.resolve(
          where.status === 'PENDIENTE'
            ? pending
            : rejectedBy !== null && where.respondedBy === rejectedBy
              ? 1
              : 0,
        ),
    );
    return lifecycle.runBeforeTransition(
      {
        orderId: ORDER,
        fromStatus: OrderStatus.PRESUPUESTO_ADICIONAL_PENDIENTE,
        toStatus: OrderStatus.CERRADO,
        actor,
      },
      { additionalBudget: { count } } as never,
    );
  };

  it('el cliente dueno que rechazo la propuesta', async () => {
    await expect(close(client, OfferParty.CLIENTE)).resolves.not.toThrow();
  });

  it('el trabajador asignado que rechazo la contraoferta', async () => {
    await expect(close(worker, OfferParty.TRABAJADOR)).resolves.not.toThrow();
  });

  it.each<[string, OrderActor, OfferParty | null, number]>([
    ['el trabajador si rechazo el cliente', worker, OfferParty.CLIENTE, 0],
    ['el cliente si rechazo el trabajador', client, OfferParty.TRABAJADOR, 0],
    [
      'otro trabajador',
      user('otro', RoleName.TRABAJADOR),
      OfferParty.TRABAJADOR,
      0,
    ],
    ['otro cliente', user('otro', RoleName.CLIENTE), OfferParty.CLIENTE, 0],
    ['el sistema', system('PRUEBA'), OfferParty.CLIENTE, 0],
    ['sin rechazo registrado', client, null, 0],
    ['con otro adicional pendiente', client, OfferParty.CLIENTE, 1],
  ])('rechaza %s (409)', async (_case, actor, rejectedBy, pending) => {
    await expect(close(actor, rejectedBy, pending)).rejects.toThrow(
      /falta el rechazo del presupuesto adicional/,
    );
  });
});
