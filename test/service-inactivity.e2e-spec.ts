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

// Examen final SI1: indicador de inactividad de los servicios del trabajador.
// Esquema temporal con todas las migraciones: no toca los datos de public.
const RUN_ID = randomUUID().slice(0, 8);

interface ServiceView {
  categoryId: string;
  categoryName: string;
  categoryActive: boolean;
  requestsInWindow: number;
  lastRequestAt: string | null;
  daysWithoutRequests: number | null;
  inactive: boolean;
  message: string;
}

describe('Indicador de inactividad de servicios (e2e)', () => {
  let app: INestApplication<App>;
  let isolated: IsolatedSchema;
  let scoped: PrismaClient;
  let prisma: PrismaService;
  let jwt: JwtService;
  let storageDir: string;
  let jpeg: Buffer;

  let admin: PublicUser;
  let clientA: PublicUser;
  let clientB: PublicUser;
  /** Trabajador con tres especialidades. */
  let worker: PublicUser;
  /** Trabajador al que se le quitan las especialidades. */
  let workerWithoutSpecialties: PublicUser;
  /** Tiene el rol TRABAJADOR pero nunca registro su perfil. */
  let workerWithoutProfile: PublicUser;
  let zone: CatalogItem;
  let otherZone: CatalogItem;
  let plumbing: CatalogItem;
  let electricity: CatalogItem;
  let painting: CatalogItem;

  const http = () => request(app.getHttpServer());
  const auth = (user: PublicUser) =>
    `Bearer ${jwt.sign({ sub: user.id, email: user.email })}`;
  const getInactivity = (user: PublicUser) =>
    http()
      .get('/api/worker-profile/me/service-inactivity')
      .set('Authorization', auth(user));

  /** Publica un pedido por la API y, si se indica, lo mueve `daysAgo` dias atras. */
  const publishOrder = async (
    owner: PublicUser,
    category: CatalogItem,
    inZone: CatalogItem,
    daysAgo = 0,
  ): Promise<string> => {
    const created = await http()
      .post('/api/orders')
      .set('Authorization', auth(owner))
      .field('categoryId', category.id)
      .field('zoneId', inZone.id)
      .field(
        'description',
        'Trabajo de prueba para el indicador de inactividad',
      )
      .field('budgetAmount', '150.00')
      .field('addressLine', 'Av. Siempre Viva 742')
      .attach('images', jpeg, { filename: 'foto.jpg' })
      .expect(201);
    const orderId = created.body.order.id as string;
    if (daysAgo > 0) {
      await prisma.$executeRaw`
        UPDATE "orders"
        SET "published_at" = now() - make_interval(days => ${daysAgo}::int),
            "expires_at" = now() - make_interval(days => ${daysAgo}::int) + interval '7 days'
        WHERE "id" = ${orderId}::uuid`;
    }
    return orderId;
  };

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'service-inactivity-e2e-'));
    process.env.FILE_STORAGE_DIR = storageDir;
    isolated = await createIsolatedSchema('service_inactivity');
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
        email: `${name}-${RUN_ID}@service-inactivity-e2e.test`,
        passwordHash: 'hash',
        phone,
      });
    admin = await newUser('admin');
    clientA = await newUser('clienta');
    clientB = await newUser('clientb');
    worker = await newUser('worker', '71000021');
    workerWithoutSpecialties = await newUser('nospecialties', '71000022');
    workerWithoutProfile = await newUser('noprofile');
    await prisma.userRole.create({
      data: { userId: admin.id, role: RoleName.ADMINISTRADOR },
    });
    await prisma.userRole.create({
      data: { userId: workerWithoutProfile.id, role: RoleName.TRABAJADOR },
    });

    plumbing = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Plomeria ${RUN_ID}`,
    });
    electricity = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Electricidad ${RUN_ID}`,
    });
    painting = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Pintura ${RUN_ID}`,
    });
    zone = await catalogs.create(CatalogKind.ZONE, admin.id, {
      name: `Norte ${RUN_ID}`,
    });
    otherZone = await catalogs.create(CatalogKind.ZONE, admin.id, {
      name: `Sur ${RUN_ID}`,
    });

    const schedules = [
      { dayOfWeek: 'LUNES', startTime: '08:00', endTime: '18:00' },
    ] as never;
    const approvedWorker = async (user: PublicUser, categoryIds: string[]) => {
      const profile = await profiles.create(user.id, {
        yearsOfExperience: 5,
        zoneId: zone.id,
        categoryIds,
        schedules,
      });
      await profiles.submit(user.id);
      await profiles.changeStatusByAdmin(admin.id, profile.id, {
        status: WorkerProfileStatus.APROBADO,
      });
      return profile.id;
    };
    await approvedWorker(worker, [plumbing.id, electricity.id, painting.id]);
    const emptyProfileId = await approvedWorker(workerWithoutSpecialties, [
      plumbing.id,
    ]);
    await prisma.workerSpecialty.deleteMany({
      where: { profileId: emptyProfileId },
    });

    jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#3366aa' },
    })
      .jpeg()
      .toBuffer();

    // Plomeria: un pedido de hace 5 dias en su zona -> activa.
    await publishOrder(clientA, plumbing, zone, 5);
    // Electricidad: solo pedidos de hace 45 y 60 dias -> inactiva (45 dias).
    await publishOrder(clientA, electricity, zone, 45);
    await publishOrder(clientB, electricity, zone, 60);
    // Pintura: hay pedidos recientes, pero en otra zona o publicados por el
    // mismo trabajador como cliente: no cuentan -> inactiva, nunca recibio.
    await publishOrder(clientB, painting, otherZone, 2);
    await publishOrder(worker, painting, zone, 1);
  });

  afterAll(async () => {
    await app?.close();
    await scoped?.$disconnect();
    await isolated?.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('marca como inactivos los servicios sin solicitudes en su zona en los ultimos 30 dias', async () => {
    const res = await getInactivity(worker).expect(200);
    expect(res.body).toMatchObject({
      windowDays: 30,
      zone: { id: zone.id, name: zone.name },
      totalServices: 3,
      inactiveCount: 2,
      message:
        '2 de sus 3 servicios no recibieron solicitudes en los últimos 30 días.',
    });
    const services = res.body.services as ServiceView[];
    // Primero los inactivos (por nombre) y despues los activos.
    expect(services.map((s) => s.categoryId)).toEqual([
      electricity.id,
      painting.id,
      plumbing.id,
    ]);
    const [electricityView, paintingView, plumbingView] = services;
    expect(electricityView).toMatchObject({
      inactive: true,
      requestsInWindow: 0,
      daysWithoutRequests: 45,
      message:
        'Sin solicitudes en los últimos 30 días: la última fue hace 45 días.',
    });
    expect(paintingView).toMatchObject({
      inactive: true,
      requestsInWindow: 0,
      lastRequestAt: null,
      daysWithoutRequests: null,
      message: 'Todavía no recibió solicitudes en su zona.',
    });
    expect(plumbingView).toMatchObject({
      inactive: false,
      requestsInWindow: 1,
      daysWithoutRequests: 5,
      message: '1 solicitud en los últimos 30 días.',
    });
  });

  it('una categoria desactivada se indica en el mensaje', async () => {
    await prisma.serviceCategory.update({
      where: { id: painting.id },
      data: { isActive: false },
    });
    try {
      const res = await getInactivity(worker).expect(200);
      const paintingView = (res.body.services as ServiceView[]).find(
        (s) => s.categoryId === painting.id,
      );
      expect(paintingView).toMatchObject({
        categoryActive: false,
        inactive: true,
      });
      expect(paintingView?.message).toContain('La categoría está desactivada');
    } finally {
      await prisma.serviceCategory.update({
        where: { id: painting.id },
        data: { isActive: true },
      });
    }
  });

  it('sin especialidades responde una lista vacia con un mensaje', async () => {
    const res = await getInactivity(workerWithoutSpecialties).expect(200);
    expect(res.body).toMatchObject({
      services: [],
      totalServices: 0,
      inactiveCount: 0,
    });
    expect(res.body.message).toContain('Aún no registró especialidades');
  });

  it('404 si la cuenta aun no tiene perfil de trabajador', async () => {
    const res = await getInactivity(workerWithoutProfile).expect(404);
    expect(res.body.message).toBe('Aún no tiene un perfil de trabajador');
  });

  it('403 para un cliente y 401 sin sesion', async () => {
    await getInactivity(clientA).expect(403);
    await http().get('/api/worker-profile/me/service-inactivity').expect(401);
  });
});
