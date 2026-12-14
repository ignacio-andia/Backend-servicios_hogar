import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import {
  NotificationType,
  OrderStatus,
  PrismaClient,
  RoleName,
  WorkerProfileStatus,
} from '../src/generated/prisma/client.js';
import {
  CatalogItem,
  CatalogKind,
  CatalogsService,
} from '../src/modules/catalogs/catalogs.service.js';
import {
  PublicUser,
  UsersService,
} from '../src/modules/users/users.service.js';
import { WorkerProfileService } from '../src/modules/worker-profile/worker-profile.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createIsolatedSchema,
  IsolatedSchema,
} from './utils/isolated-schema.js';

// CU-27 A1: negociacion del presupuesto adicional. Esquema temporal con todas
// las migraciones: el cambio de parametros (RF-23) no afecta a otras pruebas.
const RUN_ID = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;

interface BudgetBody {
  id: string;
  amount: string;
  status: string;
  round: number;
  maxRounds: number;
  turn: string;
  respondedBy: string | null;
  rounds: {
    round: number;
    party: string;
    amount: string;
    note: string | null;
  }[];
}

describe('Negociacion del presupuesto adicional (CU-27 A1, e2e)', () => {
  let app: INestApplication<App>;
  let isolated: IsolatedSchema;
  let scoped: PrismaClient;
  let prisma: PrismaService;
  let jwt: JwtService;
  let storageDir: string;
  let jpeg: Buffer;

  let admin: PublicUser;
  let client: PublicUser;
  let otherClient: PublicUser;
  let worker: PublicUser;
  let zone: CatalogItem;
  let category: CatalogItem;

  const http = () => request(app.getHttpServer());
  const auth = (user: PublicUser) =>
    `Bearer ${jwt.sign({ sub: user.id, email: user.email })}`;
  const get = (user: PublicUser, url: string) =>
    http().get(`/api${url}`).set('Authorization', auth(user));
  const post = (user: PublicUser, url: string, body?: object) =>
    http().post(`/api${url}`).set('Authorization', auth(user)).send(body);
  const put = (user: PublicUser, url: string, body?: object) =>
    http().put(`/api${url}`).set('Authorization', auth(user)).send(body);

  let slot = 0;
  /** Pedido EN_EJECUCION de client con worker (oferta de Bs 200, sin visita). */
  const executingOrder = async (): Promise<string> => {
    const created = await http()
      .post('/api/orders')
      .set('Authorization', auth(client))
      .field('categoryId', category.id)
      .field('zoneId', zone.id)
      .field('description', 'El calefón no enciende y gotea por la base')
      .field('budgetAmount', '200.00')
      .field('addressLine', 'Av. Heroínas 456')
      .attach('images', jpeg, { filename: 'foto.jpg' })
      .expect(201);
    const orderId = created.body.order.id as string;
    const offer = await post(worker, `/offers/orders/${orderId}`, {
      amount: '200.00',
      requiresVisit: false,
      materialsIncluded: false,
      proposedStartAt: new Date(
        Date.now() + (30 + 2 * slot++) * HOUR,
      ).toISOString(),
      estimatedDurationMinutes: 60,
    }).expect(201);
    await post(client, `/offers/${offer.body.id as string}/accept`).expect(200);
    await post(worker, `/orders/${orderId}/payments/ANTICIPO/declarations`, {
      amount: '50.00',
      method: 'EFECTIVO',
    }).expect(201);
    await post(worker, `/orders/${orderId}/start`).expect(200);
    return orderId;
  };

  const propose = async (orderId: string, amount = '120.00') => {
    const res = await post(worker, `/orders/${orderId}/additional-budgets`, {
      amount,
      reason: 'La resistencia está quemada y hay que cambiarla',
      materials: 'Resistencia de 2000 W',
    }).expect(201);
    return res.body.budget as BudgetBody;
  };

  const budgetUrl = (orderId: string, budgetId: string, action: string) =>
    `/orders/${orderId}/additional-budgets/${budgetId}/${action}`;

  const statusOf = async (orderId: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;

  const lastNotification = (user: PublicUser) =>
    prisma.notification.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'budget-negotiation-e2e-'));
    process.env.FILE_STORAGE_DIR = storageDir;
    isolated = await createIsolatedSchema('budget_negotiation');
    scoped = new PrismaClient({
      adapter: new PrismaPg(
        {
          connectionString: process.env.DATABASE_URL!,
          options: `-c TimeZone=UTC -c search_path=${isolated.schema},public`,
        },
        { schema: isolated.schema },
      ),
    });
    await scoped.$connect();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(scoped)
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    const catalogs = app.get(CatalogsService);
    const users = app.get(UsersService);
    const profiles = app.get(WorkerProfileService);

    const newUser = (name: string, phone?: string) =>
      users.create({
        firstName: name,
        lastName: 'E2E',
        email: `${name}-${RUN_ID}@budget-negotiation-e2e.test`,
        passwordHash: 'hash',
        phone,
      });
    admin = await newUser('admin');
    client = await newUser('client');
    otherClient = await newUser('client2');
    worker = await newUser('worker', '71000031');
    await prisma.userRole.create({
      data: { userId: admin.id, role: RoleName.ADMINISTRADOR },
    });
    category = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Gasfiteria ${RUN_ID}`,
    });
    zone = await catalogs.create(CatalogKind.ZONE, admin.id, {
      name: `Sud ${RUN_ID}`,
    });
    const profile = await profiles.create(worker.id, {
      yearsOfExperience: 6,
      zoneId: zone.id,
      categoryIds: [category.id],
      schedules: [
        { dayOfWeek: 'MARTES', startTime: '08:00', endTime: '18:00' },
      ] as never,
    });
    await profiles.submit(worker.id);
    await profiles.changeStatusByAdmin(admin.id, profile.id, {
      status: WorkerProfileStatus.APROBADO,
    });
    jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#33aa66' },
    })
      .jpeg()
      .toBuffer();
  });

  afterAll(async () => {
    await app?.close();
    await scoped?.$disconnect();
    await isolated?.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('la propuesta queda en la ronda 1 de 3, con el turno del cliente', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);
    expect(budget).toMatchObject({
      amount: '120.00',
      status: 'PENDIENTE',
      round: 1,
      maxRounds: 3,
      turn: 'CLIENTE',
      respondedBy: null,
      rounds: [{ round: 1, party: 'TRABAJADOR', amount: '120.00', note: null }],
    });
    const workflow = await get(client, `/orders/${orderId}/workflow`).expect(
      200,
    );
    expect(workflow.body.additionalBudgets[0]).toMatchObject({
      round: 1,
      turn: 'CLIENTE',
    });
    // El trabajador no puede responder su propia propuesta.
    for (const action of ['accept', 'reject', 'counteroffer']) {
      const res = await post(
        worker,
        budgetUrl(orderId, budget.id, action),
        action === 'counteroffer' ? { amount: '110.00' } : undefined,
      ).expect(409);
      expect(res.body.message).toContain('le toca responder al cliente');
    }
  });

  it('negocian hasta la ronda 3 y el cliente acepta el ultimo monto', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);

    const second = await post(
      client,
      budgetUrl(orderId, budget.id, 'counteroffer'),
      { amount: '80', note: '  Yo compro la resistencia  ' },
    ).expect(200);
    expect(second.body.status).toBe(
      OrderStatus.PRESUPUESTO_ADICIONAL_PENDIENTE,
    );
    expect(second.body.budget).toMatchObject({
      amount: '80.00',
      round: 2,
      turn: 'TRABAJADOR',
      status: 'PENDIENTE',
    });
    expect(second.body.budget.rounds[1]).toMatchObject({
      round: 2,
      party: 'CLIENTE',
      amount: '80.00',
      note: 'Yo compro la resistencia',
    });
    expect(await lastNotification(worker)).toMatchObject({
      type: NotificationType.PRESUPUESTO_ADICIONAL_CONTRAOFERTA,
    });
    // Fuera de turno: el cliente ya no puede aceptar.
    await post(client, budgetUrl(orderId, budget.id, 'accept')).expect(409);

    const third = await post(
      worker,
      budgetUrl(orderId, budget.id, 'counteroffer'),
      { amount: '100.00' },
    ).expect(200);
    expect(third.body.budget).toMatchObject({
      amount: '100.00',
      round: 3,
      turn: 'CLIENTE',
    });
    expect(await lastNotification(client)).toMatchObject({
      type: NotificationType.PRESUPUESTO_ADICIONAL_CONTRAOFERTA,
    });

    const blocked = await post(
      client,
      budgetUrl(orderId, budget.id, 'counteroffer'),
      { amount: '90.00' },
    ).expect(409);
    expect(blocked.body.message).toContain('máximo de 3 rondas');

    const accepted = await post(
      client,
      budgetUrl(orderId, budget.id, 'accept'),
    ).expect(200);
    expect(accepted.body).toMatchObject({
      status: OrderStatus.EN_EJECUCION,
      budget: { status: 'ACEPTADO', amount: '100.00', respondedBy: 'CLIENTE' },
    });
    expect(accepted.body.budget.rounds).toHaveLength(3);
    expect(await statusOf(orderId)).toBe(OrderStatus.EN_EJECUCION);

    // La linea de tiempo muestra la propuesta, las contraofertas y la aceptacion.
    const timeline = await get(client, `/orders/${orderId}/timeline`).expect(
      200,
    );
    const summaries = (
      timeline.body.data as { type: string; summary: string }[]
    )
      .filter((event) => event.type.startsWith('ADICIONAL'))
      .map((event) => event.summary);
    expect(summaries).toEqual(
      expect.arrayContaining([
        'Presupuesto adicional propuesto: Bs 120.00',
        'Contraoferta del presupuesto adicional (ronda 2): Bs 80.00',
        'Contraoferta del presupuesto adicional (ronda 3): Bs 100.00',
        'Presupuesto adicional aceptado: Bs 100.00',
      ]),
    );
  });

  it('el trabajador acepta la contraoferta del cliente: el trabajo sigue', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);
    await post(client, budgetUrl(orderId, budget.id, 'counteroffer'), {
      amount: '90.00',
    }).expect(200);

    const accepted = await post(
      worker,
      budgetUrl(orderId, budget.id, 'accept'),
    ).expect(200);
    expect(accepted.body).toMatchObject({
      status: OrderStatus.EN_EJECUCION,
      budget: {
        status: 'ACEPTADO',
        amount: '90.00',
        respondedBy: 'TRABAJADOR',
      },
    });
    expect(await lastNotification(client)).toMatchObject({
      type: NotificationType.PRESUPUESTO_ADICIONAL_ACEPTADO,
      title: 'Contraoferta aceptada',
    });
    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId, toStatus: OrderStatus.EN_EJECUCION },
      orderBy: { createdAt: 'desc' },
    });
    expect(history.reason).toBe(
      'Presupuesto adicional acordado en la ronda 2: Bs 90.00',
    );
  });

  it('el trabajador rechaza la contraoferta: el trabajo se detiene y el pedido se cierra', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);
    await post(client, budgetUrl(orderId, budget.id, 'counteroffer'), {
      amount: '30.00',
    }).expect(200);

    const rejected = await post(
      worker,
      budgetUrl(orderId, budget.id, 'reject'),
      { reason: 'Con ese monto no cubro la resistencia' },
    ).expect(200);
    expect(rejected.body).toMatchObject({
      status: OrderStatus.CERRADO,
      budget: { status: 'RECHAZADO', respondedBy: 'TRABAJADOR' },
    });
    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId, toStatus: OrderStatus.CERRADO },
    });
    expect(history.reason).toBe(
      'Contraoferta del presupuesto adicional rechazada por el trabajador: Con ese monto no cubro la resistencia',
    );
    expect(await lastNotification(client)).toMatchObject({
      type: NotificationType.PRESUPUESTO_ADICIONAL_RECHAZADO,
      title: 'Contraoferta rechazada',
    });
  });

  it('validaciones, participantes y roles', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);
    const url = budgetUrl(orderId, budget.id, 'counteroffer');
    for (const [body, message] of [
      [{ amount: '0' }, 'mayor a cero'],
      [{ amount: 'abc' }, 'amount'],
      [{ amount: '50.123' }, 'amount'],
      [{}, 'amount'],
      [{ amount: '50.00', note: 'x'.repeat(501) }, 'note'],
      [{ amount: '50.00', reason: 'otra cosa' }, 'reason'],
    ] as const) {
      const res = await post(client, url, body).expect(400);
      expect(JSON.stringify(res.body.message)).toContain(message);
    }
    // Quien no es parte del pedido recibe 404 (el administrador tambien tiene
    // el rol CLIENTE en esta prueba).
    await post(otherClient, url, { amount: '50.00' }).expect(404);
    await post(admin, url, { amount: '50.00' }).expect(404);
    await post(client, budgetUrl(orderId, randomUUID(), 'counteroffer'), {
      amount: '50.00',
    }).expect(404);
    // Nada cambio: sigue en la ronda 1.
    const workflow = await get(client, `/orders/${orderId}/workflow`).expect(
      200,
    );
    expect(workflow.body.additionalBudgets[0]).toMatchObject({
      round: 1,
      amount: '120.00',
    });
  });

  it('RF-23: el adicional guarda el maximo de rondas vigente al proponerlo', async () => {
    const before = await executingOrder();
    const oldBudget = await propose(before);

    await put(admin, '/admin/negotiation-settings', {
      offerValidityHours: 24,
      maxRounds: 1,
      orderValidityDays: 7,
    }).expect(200);
    try {
      const orderId = await executingOrder();
      const budget = await propose(orderId);
      expect(budget.maxRounds).toBe(1);
      const blocked = await post(
        client,
        budgetUrl(orderId, budget.id, 'counteroffer'),
        { amount: '100.00' },
      ).expect(409);
      expect(blocked.body.message).toContain('máximo de 1 rondas');
      // Se puede aceptar o rechazar como antes.
      await post(client, budgetUrl(orderId, budget.id, 'accept')).expect(200);

      // El adicional anterior conserva sus 3 rondas.
      const counter = await post(
        client,
        budgetUrl(before, oldBudget.id, 'counteroffer'),
        { amount: '100.00' },
      ).expect(200);
      expect(counter.body.budget).toMatchObject({ round: 2, maxRounds: 3 });
    } finally {
      await put(admin, '/admin/negotiation-settings', {
        offerValidityHours: 24,
        maxRounds: 3,
        orderValidityDays: 7,
      }).expect(200);
    }
  });

  it('la BD protege los datos del adicional y el historial de rondas', async () => {
    const orderId = await executingOrder();
    const budget = await propose(orderId);
    await expect(
      prisma.additionalBudget.update({
        where: { id: budget.id },
        data: { reason: 'Otro motivo' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.additionalBudget.update({
        where: { id: budget.id },
        data: { round: 5 },
      }),
    ).rejects.toThrow();
    const round = await prisma.additionalBudgetRound.findFirstOrThrow({
      where: { budgetId: budget.id },
    });
    await expect(
      prisma.additionalBudgetRound.update({
        where: { id: round.id },
        data: { amount: '1.00' },
      }),
    ).rejects.toThrow();
    // Una ronda par tiene que ser del cliente.
    await expect(
      prisma.additionalBudgetRound.create({
        data: {
          budgetId: budget.id,
          round: 2,
          party: 'TRABAJADOR',
          amount: '10.00',
          createdById: worker.id,
        },
      }),
    ).rejects.toThrow();
  });
});
