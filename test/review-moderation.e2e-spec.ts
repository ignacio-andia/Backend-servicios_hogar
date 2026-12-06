import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import {
  AuditAction,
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
import { ReviewsConfig } from '../src/modules/reviews/reviews.config.js';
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

// Esquema temporal con TODAS las migraciones (incluida la de moderacion de
// calificaciones): no toca los datos de public.
const RUN_ID = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const ADDRESS = 'Av. Siempre Viva 742';

/** Inicio a "horas" desde ahora, redondeado a la hora. */
const hoursFromNow = (hours: number): Date => {
  const date = new Date(Date.now() + hours * HOUR);
  date.setUTCMinutes(0, 0, 0);
  return date;
};

interface AdminReview {
  id: string;
  rating: number;
  comment: string | null;
  hidden: boolean;
  pendingReview: boolean;
  author: { id: string; firstName: string; lastName: string };
  target: { id: string; firstName: string; lastName: string };
  flaggedTerms: string[];
  flaggedAt: string | null;
  flagReviewedAt: string | null;
  flagReviewedById: string | null;
}

describe('Calificaciones: habilitadas por defecto y moderacion del lenguaje ofensivo (RF-44 a RF-46, e2e)', () => {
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
  const post = (user: PublicUser, url: string, body?: object) =>
    http().post(`/api${url}`).set('Authorization', auth(user)).send(body);
  const get = (user: PublicUser, url: string) =>
    http().get(`/api${url}`).set('Authorization', auth(user));
  const patch = (user: PublicUser, url: string) =>
    http().patch(`/api${url}`).set('Authorization', auth(user));

  let slot = 0;
  const nextStart = () => hoursFromNow(26 + 2 * slot++);

  const createOrder = async (): Promise<string> => {
    const created = await http()
      .post('/api/orders')
      .set('Authorization', auth(client))
      .field('categoryId', category.id)
      .field('zoneId', zone.id)
      .field('description', 'Fuga de agua debajo del lavaplatos de la cocina')
      .field('budgetAmount', '150.00')
      .field('addressLine', ADDRESS)
      .attach('images', jpeg, { filename: 'foto.jpg' })
      .expect(201);
    return created.body.order.id as string;
  };

  /** Pedido ACORDADO con el trabajador (trabajo de 30 minutos). */
  const agreedOrder = async (): Promise<string> => {
    const orderId = await createOrder();
    const offer = await post(worker, `/offers/orders/${orderId}`, {
      amount: '120.50',
      requiresVisit: false,
      materialsIncluded: false,
      proposedStartAt: nextStart().toISOString(),
      estimatedDurationMinutes: 30,
    }).expect(201);
    await post(client, `/offers/${offer.body.id as string}/accept`).expect(200);
    return orderId;
  };

  /** Trabajo TERMINADO por el trabajador. */
  const finishedOrder = async (): Promise<string> => {
    const orderId = await agreedOrder();
    await post(worker, `/orders/${orderId}/payments/ANTICIPO/declarations`, {
      amount: '30.13',
      method: 'EFECTIVO',
    }).expect(201);
    await post(worker, `/orders/${orderId}/start`).expect(200);
    await post(worker, `/orders/${orderId}/finish`).expect(200);
    return orderId;
  };

  const pendingInbox = async (): Promise<AdminReview[]> =>
    (await get(admin, '/admin/reviews?pendingReview=true').expect(200)).body
      .data as AdminReview[];

  const auditOf = (reviewId: string) =>
    prisma.adminAuditLog.findMany({
      where: { entityType: AuditEntityType.CALIFICACION, entityId: reviewId },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'review-moderation-e2e-'));
    process.env.FILE_STORAGE_DIR = storageDir;
    isolated = await createIsolatedSchema('review_moderation');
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
      // Sin REVIEWS_ELIGIBLE_STATUSES: la configuracion por defecto (CU-45).
      .overrideProvider(ReviewsConfig)
      .useValue(new ReviewsConfig(new ConfigService({})))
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
        lastName: 'Moderacion',
        email: `${name}-${RUN_ID}@review-moderation-e2e.test`,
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
      name: `Norte ${RUN_ID}`,
    });
    const profile = await profiles.create(worker.id, {
      yearsOfExperience: 5,
      zoneId: zone.id,
      categoryIds: [category.id],
      schedules: (
        [
          'LUNES',
          'MARTES',
          'MIERCOLES',
          'JUEVES',
          'VIERNES',
          'SABADO',
          'DOMINGO',
        ] as const
      ).map((dayOfWeek) => ({
        dayOfWeek,
        startTime: '00:00',
        endTime: '23:59',
      })) as never,
    });
    await profiles.submit(worker.id);
    await profiles.changeStatusByAdmin(admin.id, profile.id, {
      status: WorkerProfileStatus.APROBADO,
    });

    jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#3366aa' },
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

  describe('Habilitadas por defecto (RF-45, CU-45)', () => {
    it('sin configuracion, las dos partes califican un trabajo TERMINADO y no uno sin terminar', async () => {
      const unfinished = await agreedOrder();
      const notYet = await get(
        client,
        `/orders/${unfinished}/reviews/mine`,
      ).expect(200);
      expect(notYet.body).toMatchObject({
        canReview: false,
        reason: 'Solo se puede calificar un trabajo terminado.',
      });
      await post(client, `/orders/${unfinished}/reviews`, {
        rating: 5,
      }).expect(409);

      const orderId = await finishedOrder();
      const mine = await get(client, `/orders/${orderId}/reviews/mine`).expect(
        200,
      );
      expect(mine.body).toMatchObject({ canReview: true, reason: null });

      const byClient = await post(client, `/orders/${orderId}/reviews`, {
        rating: 5,
        comment: 'Excelente trabajo, llegó puntual',
      }).expect(201);
      expect(byClient.body).toMatchObject({
        rating: 5,
        authorRole: 'CLIENTE',
        hidden: false,
        pendingReview: false,
      });
      await post(worker, `/orders/${orderId}/reviews`, { rating: 4 }).expect(
        201,
      );
      // Una vez por parte (RF-45).
      await post(client, `/orders/${orderId}/reviews`, {
        rating: 1,
      }).expect(409);

      const received = await get(client, '/reviews/received').expect(200);
      expect(received.body.data).toEqual([
        expect.objectContaining({ rating: 4, authorRole: 'TRABAJADOR' }),
      ]);
    });
  });

  describe('Marcado de lenguaje ofensivo (RF-44 A1)', () => {
    let flaggedId: string;

    it('un comentario ofensivo se guarda marcado, sigue visible y entra en la bandeja del administrador', async () => {
      const orderId = await finishedOrder();
      const created = await post(client, `/orders/${orderId}/reviews`, {
        rating: 1,
        comment: 'Un IDIOTA, dejó todo sucio. ¡Estafador!',
      }).expect(201);
      expect(created.body).toMatchObject({
        hidden: false,
        pendingReview: true,
      });
      flaggedId = created.body.id as string;

      const inbox = await pendingInbox();
      expect(inbox.map((review) => review.id)).toEqual([flaggedId]);
      expect(inbox[0]).toMatchObject({
        flaggedTerms: ['idiota', 'estafador'],
        flagReviewedAt: null,
        author: { id: client.id, firstName: 'client' },
        target: { id: worker.id, firstName: 'worker' },
      });
      expect(inbox[0].flaggedAt).not.toBeNull();

      // Hasta que el administrador decida, la opinion se sigue mostrando.
      const opinions = await http()
        .get(`/api/workers/${worker.id}/reviews`)
        .expect(200);
      expect(opinions.body.data.map((o: { id: string }) => o.id)).toContain(
        flaggedId,
      );
      // El listado completo trae todas, con y sin marca.
      const all = await get(admin, '/admin/reviews').expect(200);
      expect(all.body.meta.total).toBe(3);
    });

    it('mantenerla visible la saca de la bandeja, queda en la bitacora y repetirlo no cambia nada', async () => {
      const kept = await patch(
        admin,
        `/admin/reviews/${flaggedId}/keep`,
      ).expect(200);
      expect(kept.body).toMatchObject({
        hidden: false,
        pendingReview: false,
        flagReviewedById: admin.id,
      });
      expect(kept.body.flagReviewedAt).not.toBeNull();
      expect(await pendingInbox()).toEqual([]);

      const again = await patch(
        admin,
        `/admin/reviews/${flaggedId}/keep`,
      ).expect(200);
      expect(again.body.flagReviewedAt).toBe(kept.body.flagReviewedAt);

      const audit = await auditOf(flaggedId);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorId: admin.id,
        action: AuditAction.APROBACION,
        details: {
          decision: 'Se mantiene visible',
          rating: 1,
          flaggedTerms: ['idiota', 'estafador'],
        },
      });
    });

    it('ocultar una marcada resuelve la marca, recalcula el promedio y queda en la bitacora', async () => {
      const orderId = await finishedOrder();
      const created = await post(client, `/orders/${orderId}/reviews`, {
        rating: 1,
        comment: 'Es un tarado',
      }).expect(201);
      const id = created.body.id as string;
      const before = await http()
        .get(`/api/workers/${worker.id}/public-profile`)
        .expect(200);
      expect(before.body.rating.count).toBe(3);

      const hidden = await patch(admin, `/admin/reviews/${id}/hide`).expect(
        200,
      );
      expect(hidden.body).toMatchObject({
        hidden: true,
        pendingReview: false,
        flaggedTerms: ['tarado'],
        flagReviewedById: admin.id,
      });
      // Ocultar de nuevo es idempotente y no repite la bitacora.
      await patch(admin, `/admin/reviews/${id}/hide`).expect(200);
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: AuditAction.DESACTIVACION,
        details: { decision: 'Ocultada', rating: 1, flaggedTerms: ['tarado'] },
      });

      const after = await http()
        .get(`/api/workers/${worker.id}/public-profile`)
        .expect(200);
      expect(after.body.rating.count).toBe(2);
      expect(
        after.body.recentOpinions.map((o: { id: string }) => o.id),
      ).not.toContain(id);
      // Una oculta ya no se puede mantener visible.
      await patch(admin, `/admin/reviews/${id}/keep`).expect(409);
    });

    it('valida los permisos, la existencia y que haya una marca que revisar', async () => {
      const all = (await get(admin, '/admin/reviews?limit=50').expect(200)).body
        .data as AdminReview[];
      const unflagged = all.find((review) => review.flaggedTerms.length === 0)!;
      const conflict = await patch(
        admin,
        `/admin/reviews/${unflagged.id}/keep`,
      ).expect(409);
      expect(conflict.body.message).toMatch(/no está marcada/);
      await patch(admin, `/admin/reviews/${randomUUID()}/keep`).expect(404);
      await patch(client, `/admin/reviews/${unflagged.id}/keep`).expect(403);
      await get(client, '/admin/reviews?pendingReview=true').expect(403);
      await get(admin, '/admin/reviews?pendingReview=quizas').expect(400);
    });
  });

  describe('Reglas en la base de datos', () => {
    it('la marca no se quita ni se agrega, y su revision no se reescribe', async () => {
      const [flagged] = await prisma.review.findMany({
        where: { flaggedAt: { not: null }, hiddenAt: null },
      });
      await expect(
        prisma.review.update({
          where: { id: flagged.id },
          data: { flaggedTerms: [], flaggedAt: null },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.review.update({
          where: { id: flagged.id },
          data: { flagReviewedAt: new Date() },
        }),
      ).rejects.toThrow();

      const [clean] = await prisma.review.findMany({
        where: { flaggedAt: null },
      });
      // CHECK: no se puede revisar una marca que no existe.
      await expect(
        prisma.review.update({
          where: { id: clean.id },
          data: { flagReviewedAt: new Date(), flagReviewedById: admin.id },
        }),
      ).rejects.toThrow();
    });
  });
});
