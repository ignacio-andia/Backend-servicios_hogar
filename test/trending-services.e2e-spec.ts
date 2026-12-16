import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import { UsersService } from '../src/modules/users/users.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { deleteOrderData } from './utils/orders-cleanup.js';

const RUN_ID = randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;

describe('Servicios en tendencia (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let clientId: string;
  let zoneId: string;
  const categoryIds: string[] = [];

  async function createCategory(name: string, isActive = true) {
    const category = await prisma.serviceCategory.create({
      data: { name: `${name} ${RUN_ID}`, isActive },
    });
    categoryIds.push(category.id);
    return category;
  }

  async function createOrders(
    categoryId: string,
    total: number,
    daysAgo: number,
  ) {
    await prisma.order.createMany({
      data: Array.from({ length: total }, () => ({
        clientId,
        categoryId,
        zoneId,
        description: 'Pedido de prueba de tendencia',
        budgetAmount: 100,
        createdAt: new Date(Date.now() - daysAgo * DAY_MS),
        expiresAt: new Date(Date.now() + DAY_MS),
      })),
    });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const client = await app.get(UsersService).create({
      firstName: 'Tendencia',
      lastName: 'E2E',
      email: `tendencia-${RUN_ID}@trending-e2e.test`,
      passwordHash: 'hash',
    });
    clientId = client.id;
    const zone = await prisma.zone.create({
      data: { name: `Zona ${RUN_ID}` },
    });
    zoneId = zone.id;
  });

  afterAll(async () => {
    await deleteOrderData(prisma, [clientId]);
    await prisma.serviceCategory.deleteMany({
      where: { id: { in: categoryIds } },
    });
    await prisma.zone.delete({ where: { id: zoneId } });
    await prisma.user.delete({ where: { id: clientId } });
    await app.close();
  });

  it('responde sin sesion con como maximo tres servicios de los ultimos 7 dias', async () => {
    const first = await createCategory('Primera');
    const second = await createCategory('Segunda');
    const old = await createCategory('Antigua');
    const inactive = await createCategory('Inactiva', false);
    // Muchos pedidos para quedar por delante de los que creen otras pruebas.
    await createOrders(first.id, 60, 1);
    await createOrders(second.id, 50, 6);
    await createOrders(old.id, 70, 8);
    await createOrders(inactive.id, 80, 1);

    const res = await request(app.getHttpServer())
      .get('/api/services/trending')
      .expect(200);

    const body = res.body as { categoryId: string; requests: number }[];
    expect(body.length).toBeLessThanOrEqual(3);
    expect(body.slice(0, 2)).toEqual([
      { categoryId: first.id, name: first.name, requests: 60 },
      { categoryId: second.id, name: second.name, requests: 50 },
    ]);
    const ids = body.map(({ categoryId }) => categoryId);
    expect(ids).not.toContain(old.id);
    expect(ids).not.toContain(inactive.id);
  });
});
