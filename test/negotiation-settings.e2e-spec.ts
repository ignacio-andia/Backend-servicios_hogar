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
  AuditEntityType,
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

// RF-23: vigencia de las ofertas y maximo de rondas configurables. Esquema
// temporal con TODAS las migraciones (la de parametros crea la version 1: 24 h
// y 3 rondas): cambiar los parametros aqui no afecta a otras pruebas.
const RUN_ID = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;

describe('Parametros de negociacion (RF-23, e2e)', () => {
  let app: INestApplication<App>;
  let isolated: IsolatedSchema;
  let scoped: PrismaClient;
  let prisma: PrismaService;
  let jwt: JwtService;
  let storageDir: string;
  let jpeg: Buffer;

  let admin: PublicUser;
  let client: PublicUser;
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

  /** Un cuerpo valido con los valores de la version 1. */
  const VALID = { offerValidityHours: 24, maxRounds: 3, orderValidityDays: 7 };

  let slot = 0;
  const offerBody = () => ({
    amount: '200.00',
    requiresVisit: false,
    materialsIncluded: false,
    proposedStartAt: new Date(
      Date.now() + (48 + 2 * slot++) * HOUR,
    ).toISOString(),
    estimatedDurationMinutes: 60,
  });

  const createOrder = async (): Promise<string> => {
    const created = await http()
      .post('/api/orders')
      .set('Authorization', auth(client))
      .field('categoryId', category.id)
      .field('zoneId', zone.id)
      .field('description', 'Se rompió la llave de paso del baño principal')
      .field('budgetAmount', '200.00')
      .field('addressLine', 'Calle Jordán 123')
      .attach('images', jpeg, { filename: 'foto.jpg' })
      .expect(201);
    return created.body.order.id as string;
  };

  const createOffer = async () => {
    const orderId = await createOrder();
    const res = await post(
      worker,
      `/offers/orders/${orderId}`,
      offerBody(),
    ).expect(201);
    return res.body as {
      id: string;
      orderId: string;
      round: number;
      validityHours: number;
      maxRounds: number;
      expiresAt: string;
      createdAt: string;
    };
  };

  /** Publicacion y vencimiento del pedido, leidos de la BD (RF-35). */
  const orderOf = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      select: { id: true, publishedAt: true, expiresAt: true },
    });

  /** Horas entre dos instantes, redondeadas a 2 decimales. */
  const hoursBetween = (from: string | number | Date, to: string | Date) =>
    Math.round(
      ((new Date(to).getTime() - new Date(from).getTime()) / HOUR) * 100,
    ) / 100;

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'negotiation-e2e-'));
    process.env.FILE_STORAGE_DIR = storageDir;
    isolated = await createIsolatedSchema('negotiation');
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
        email: `${name}-${RUN_ID}@negotiation-e2e.test`,
        passwordHash: 'hash',
        phone,
      });
    admin = await newUser('admin');
    client = await newUser('client');
    worker = await newUser('worker', '71000021');
    await prisma.userRole.create({
      data: { userId: admin.id, role: RoleName.ADMINISTRADOR },
    });
    category = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Plomeria ${RUN_ID}`,
    });
    zone = await catalogs.create(CatalogKind.ZONE, admin.id, {
      name: `Centro ${RUN_ID}`,
    });
    const profile = await profiles.create(worker.id, {
      yearsOfExperience: 4,
      zoneId: zone.id,
      categoryIds: [category.id],
      schedules: [
        { dayOfWeek: 'LUNES', startTime: '08:00', endTime: '18:00' },
      ] as never,
    });
    await profiles.submit(worker.id);
    await profiles.changeStatusByAdmin(admin.id, profile.id, {
      status: WorkerProfileStatus.APROBADO,
    });
    jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#aa6633' },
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

  describe('Consulta', () => {
    it('cualquier usuario con sesion lee los parametros vigentes: 24 h, 3 rondas y 7 dias', async () => {
      for (const user of [client, worker, admin]) {
        const res = await get(user, '/negotiation-settings').expect(200);
        expect(res.body).toEqual({
          version: 1,
          offerValidityHours: 24,
          maxRounds: 3,
          orderValidityDays: 7,
        });
      }
      await http().get('/api/negotiation-settings').expect(401);
    });

    it('el administrador ve la version vigente y el historial; otro rol recibe 403', async () => {
      const res = await get(admin, '/admin/negotiation-settings').expect(200);
      expect(res.body.current).toMatchObject({
        version: 1,
        offerValidityHours: 24,
        maxRounds: 3,
        orderValidityDays: 7,
        createdBy: null,
      });
      expect(res.body.history).toHaveLength(1);
      await get(client, '/admin/negotiation-settings').expect(403);
      await get(worker, '/admin/negotiation-settings').expect(403);
    });
  });

  describe('Validacion', () => {
    it.each([
      [{ ...VALID, offerValidityHours: 0 }, 'offerValidityHours'],
      [{ ...VALID, offerValidityHours: 169 }, 'offerValidityHours'],
      [{ ...VALID, offerValidityHours: 1.5 }, 'offerValidityHours'],
      [{ ...VALID, maxRounds: 0 }, 'maxRounds'],
      [{ ...VALID, maxRounds: 11 }, 'maxRounds'],
      [{ offerValidityHours: 24, orderValidityDays: 7 }, 'maxRounds'],
      [{ ...VALID, orderValidityDays: 0 }, 'orderValidityDays'],
      [{ ...VALID, orderValidityDays: 31 }, 'orderValidityDays'],
      [{ ...VALID, orderValidityDays: 2.5 }, 'orderValidityDays'],
      [{ offerValidityHours: 24, maxRounds: 3 }, 'orderValidityDays'],
      [{ ...VALID, extra: 1 }, 'extra'],
    ])('400 con %j', async (body, field) => {
      const res = await put(admin, '/admin/negotiation-settings', body).expect(
        400,
      );
      expect(JSON.stringify(res.body.message)).toContain(field);
    });

    it('409 si los valores son los vigentes; 403 para otro rol', async () => {
      await put(admin, '/admin/negotiation-settings', VALID).expect(409);
      await put(client, '/admin/negotiation-settings', {
        ...VALID,
        offerValidityHours: 48,
        maxRounds: 2,
      }).expect(403);
      const res = await get(admin, '/admin/negotiation-settings').expect(200);
      expect(res.body.current.version).toBe(1);
    });
  });

  describe('Cambio de parametros y ofertas', () => {
    let oldOffer: Awaited<ReturnType<typeof createOffer>>;
    let oldOrder: Awaited<ReturnType<typeof orderOf>>;

    it('una oferta creada con la version 1 guarda 24 h y 3 rondas; su pedido vence a los 7 dias', async () => {
      oldOffer = await createOffer();
      oldOrder = await orderOf(oldOffer.orderId);
      expect(hoursBetween(oldOrder.publishedAt!, oldOrder.expiresAt)).toBe(
        7 * 24,
      );
      expect(oldOffer).toMatchObject({
        round: 1,
        validityHours: 24,
        maxRounds: 3,
      });
      expect(hoursBetween(oldOffer.createdAt, oldOffer.expiresAt)).toBe(24);
    });

    it('crea la version 2 y la registra en la bitacora con los valores anteriores y nuevos', async () => {
      const res = await put(admin, '/admin/negotiation-settings', {
        offerValidityHours: 48,
        maxRounds: 2,
        orderValidityDays: 3,
      }).expect(200);
      expect(res.body.current).toMatchObject({
        version: 2,
        offerValidityHours: 48,
        maxRounds: 2,
        orderValidityDays: 3,
        createdBy: { id: admin.id },
      });
      expect(
        res.body.history.map((v: { version: number }) => v.version),
      ).toEqual([2, 1]);

      const log = await prisma.adminAuditLog.findFirstOrThrow({
        where: {
          entityType: AuditEntityType.CONFIGURACION_NEGOCIACION,
          entityId: res.body.current.id,
        },
      });
      expect(log).toMatchObject({ actorId: admin.id, action: 'EDICION' });
      expect(log.details).toEqual({
        version: 2,
        previousVersion: 1,
        before: { offerValidityHours: 24, maxRounds: 3, orderValidityDays: 7 },
        after: { offerValidityHours: 48, maxRounds: 2, orderValidityDays: 3 },
      });
      const current = await get(client, '/negotiation-settings').expect(200);
      expect(current.body).toEqual({
        version: 2,
        offerValidityHours: 48,
        maxRounds: 2,
        orderValidityDays: 3,
      });
    });

    it('RF-35: un pedido publicado con la version 2 vence a los 3 dias; el anterior conserva sus 7', async () => {
      const order = await orderOf(await createOrder());
      expect(hoursBetween(order.publishedAt!, order.expiresAt)).toBe(3 * 24);
      const again = await orderOf(oldOrder.id);
      expect(again.expiresAt).toEqual(oldOrder.expiresAt);
    });

    it('una oferta nueva usa 48 h y 2 rondas: la contraoferta del trabajador ya no cabe', async () => {
      const offer = await createOffer();
      expect(offer).toMatchObject({ validityHours: 48, maxRounds: 2 });
      expect(hoursBetween(offer.createdAt, offer.expiresAt)).toBe(48);

      const before = Date.now();
      const counter = await post(client, `/offers/${offer.id}/counter`, {
        amount: '180.00',
      }).expect(200);
      expect(counter.body).toMatchObject({ round: 2, maxRounds: 2 });
      // La vigencia vuelve a empezar con las horas de la oferta.
      expect(hoursBetween(before, counter.body.expiresAt)).toBeCloseTo(48, 1);

      const blocked = await post(worker, `/offers/${offer.id}/counter`, {
        amount: '190.00',
      }).expect(409);
      expect(blocked.body.message).toContain('máximo de 2 rondas');
    });

    it('la oferta anterior conserva 24 h y 3 rondas aunque los parametros cambiaron', async () => {
      const before = Date.now();
      const second = await post(client, `/offers/${oldOffer.id}/counter`, {
        amount: '180.00',
      }).expect(200);
      expect(hoursBetween(before, second.body.expiresAt)).toBeCloseTo(24, 1);
      const third = await post(worker, `/offers/${oldOffer.id}/counter`, {
        amount: '190.00',
      }).expect(200);
      expect(third.body).toMatchObject({ round: 3, maxRounds: 3 });
      const blocked = await post(client, `/offers/${oldOffer.id}/counter`, {
        amount: '185.00',
      }).expect(409);
      expect(blocked.body.message).toContain('máximo de 3 rondas');
    });

    it('con 1 ronda no se admite contraoferta, pero el cliente puede aceptar', async () => {
      await put(admin, '/admin/negotiation-settings', {
        offerValidityHours: 48,
        maxRounds: 1,
        orderValidityDays: 3,
      }).expect(200);
      const offer = await createOffer();
      expect(offer.maxRounds).toBe(1);
      await post(client, `/offers/${offer.id}/counter`, {
        amount: '150.00',
      }).expect(409);
      await post(client, `/offers/${offer.id}/accept`).expect(200);
    });

    it('la BD no deja cambiar los parametros de una oferta ni editar una version', async () => {
      await expect(
        prisma.offer.update({
          where: { id: oldOffer.id },
          data: { maxRounds: 5 },
        }),
      ).rejects.toThrow();
      const version1 = await prisma.negotiationSettings.findFirstOrThrow({
        where: { version: 1 },
      });
      await expect(
        prisma.negotiationSettings.update({
          where: { id: version1.id },
          data: { maxRounds: 9 },
        }),
      ).rejects.toThrow();
    });
  });
});
