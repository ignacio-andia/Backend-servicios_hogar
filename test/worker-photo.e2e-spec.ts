import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import {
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
import { WORKER_PHOTOS_NAMESPACE } from '../src/modules/worker-profile/worker-photo.service.js';
import { WorkerProfileService } from '../src/modules/worker-profile/worker-profile.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { deleteWorkerData } from './utils/worker-profile-cleanup.js';

const RUN_ID = randomUUID().slice(0, 8);
const EMAIL_DOMAIN = '@worker-photo-e2e.test';
const ME = '/api/worker-profile/me/photo';
const PUBLIC = (id: string) => `/api/workers/${id}/photo`;

describe('Foto del perfil publico del trabajador (RF-11, e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwt: JwtService;
  let profiles: WorkerProfileService;
  let storageDir: string;
  let worker: PublicUser;
  let client: PublicUser;
  let admin: PublicUser;
  let zone: CatalogItem;
  let category: CatalogItem;
  let profileId: string;
  let jpeg: Buffer;

  const http = () => request(app.getHttpServer());
  const auth = (user: PublicUser) =>
    `Bearer ${jwt.sign({ sub: user.id, email: user.email })}`;
  const upload = (user: PublicUser, content: Buffer, name = 'foto.jpg') =>
    http()
      .put(ME)
      .set('Authorization', auth(user))
      .attach('file', content, { filename: name });
  const storedPhotos = async () =>
    readdir(path.join(storageDir, WORKER_PHOTOS_NAMESPACE)).catch(() => []);
  const binary = (req: request.Test) =>
    req.buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'worker-photo-e2e-'));
    process.env.FILE_STORAGE_DIR = storageDir;
    process.env.WORKER_DOCUMENT_MAX_MB = '1';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    profiles = app.get(WorkerProfileService);

    const users = app.get(UsersService);
    const newUser = (name: string) =>
      users.create({
        firstName: name,
        lastName: 'E2E',
        email: `${name}-${RUN_ID}${EMAIL_DOMAIN}`,
        passwordHash: 'hash',
        phone: '70000020',
      });
    worker = await newUser('trabajador');
    client = await newUser('cliente');
    admin = await newUser('admin');
    await prisma.userRole.create({
      data: { userId: admin.id, role: RoleName.ADMINISTRADOR },
    });
    const catalogs = app.get(CatalogsService);
    zone = await catalogs.create(CatalogKind.ZONE, admin.id, {
      name: `Zona foto ${RUN_ID}`,
    });
    category = await catalogs.create(CatalogKind.CATEGORY, admin.id, {
      name: `Categoria foto ${RUN_ID}`,
    });
    const profile = await profiles.create(worker.id, {
      yearsOfExperience: 3,
      zoneId: zone.id,
      categoryIds: [category.id],
      schedules: [
        { dayOfWeek: 'MARTES', startTime: '09:00', endTime: '13:00' },
      ],
    });
    profileId = profile.id;
    worker = await users.findById(worker.id);
    admin = await users.findById(admin.id);

    // Foto con EXIF (orientacion y un comentario) que no debe conservarse.
    jpeg = await sharp({
      create: { width: 900, height: 600, channels: 3, background: '#2f6f4f' },
    })
      .jpeg()
      .withMetadata({
        orientation: 6,
        exif: { IFD0: { Copyright: 'secreto' } },
      })
      .toBuffer();
  });

  afterAll(async () => {
    const userIds = [worker.id, client.id, admin.id];
    await deleteWorkerData(prisma, userIds);
    await prisma.pendingFileDeletion.deleteMany({
      where: { reason: { contains: 'foto-perfil' } },
    });
    await prisma.serviceCategory.deleteMany({ where: { id: category.id } });
    await prisma.zone.deleteMany({ where: { id: zone.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
    delete process.env.FILE_STORAGE_DIR;
    delete process.env.WORKER_DOCUMENT_MAX_MB;
  });

  it('exige sesion (401) y el rol de trabajador (403)', async () => {
    await http().put(ME).expect(401);
    await http().get(ME).expect(401);
    await http().delete(ME).expect(401);
    await upload(client, jpeg).expect(403);
    await http().get(ME).set('Authorization', auth(client)).expect(403);
  });

  it('sin foto: 404 propio y publico, y el perfil lo indica con null', async () => {
    await http().get(ME).set('Authorization', auth(worker)).expect(404);
    await http().get(PUBLIC(worker.id)).expect(404);
    const me = await http()
      .get('/api/worker-profile/me')
      .set('Authorization', auth(worker))
      .expect(200);
    expect(me.body.photoUpdatedAt).toBeNull();
  });

  it.each([
    ['sin archivo', null, 'Debe adjuntar una foto'],
    [
      'un archivo que no es imagen',
      Buffer.from('%PDF-1.7 hola'),
      'no es una imagen válida',
    ],
    [
      'un formato no permitido (GIF)',
      Buffer.from(
        'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
        'base64',
      ),
      'Formatos aceptados: JPG, PNG, WebP',
    ],
  ])('rechaza %s (400)', async (_label, content, message) => {
    const req = content
      ? upload(worker, content)
      : http().put(ME).set('Authorization', auth(worker));
    const res = await req.expect(400);
    expect(JSON.stringify(res.body.message)).toContain(message);
    expect(await storedPhotos()).toEqual([]);
  });

  it('rechaza una foto de mas de 1 MB (413)', async () => {
    const res = await upload(worker, Buffer.alloc(1024 * 1024 + 1, 1)).expect(
      413,
    );
    expect(res.body.message).toContain('tamaño máximo');
  });

  it('guarda la foto como WebP cuadrado de 400 px sin metadatos', async () => {
    const res = await upload(worker, jpeg).expect(200);
    expect(new Date(res.body.photoUpdatedAt).getTime()).not.toBeNaN();
    expect(await storedPhotos()).toHaveLength(1);

    const own = await binary(
      http().get(ME).set('Authorization', auth(worker)),
    ).expect(200);
    expect(own.headers['content-type']).toBe('image/webp');
    expect(own.headers['cache-control']).toBe('private, no-store');
    const meta = await sharp(own.body as Buffer).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 400, height: 400 });
    expect(meta.exif).toBeUndefined();
    expect((own.body as Buffer).includes(Buffer.from('secreto'))).toBe(false);

    const me = await http()
      .get('/api/worker-profile/me')
      .set('Authorization', auth(worker))
      .expect(200);
    expect(me.body.photoUpdatedAt).toBe(res.body.photoUpdatedAt);
  });

  it('solo es publica con el perfil aprobado; el perfil publico trae la fecha', async () => {
    await http().get(PUBLIC(worker.id)).expect(404);

    await profiles.submit(worker.id);
    await profiles.changeStatusByAdmin(admin.id, profileId, {
      status: WorkerProfileStatus.APROBADO,
    });
    const photo = await binary(http().get(PUBLIC(worker.id))).expect(200);
    expect(photo.headers['content-type']).toBe('image/webp');
    expect(photo.headers['x-content-type-options']).toBe('nosniff');

    const pub = await http()
      .get(`/api/workers/${worker.id}/public-profile`)
      .expect(200);
    expect(pub.body.profile.photoUpdatedAt).not.toBeNull();
    expect(pub.body.profile.schedules).toEqual([
      { dayOfWeek: 'MARTES', startTime: '09:00', endTime: '13:00' },
    ]);

    await profiles.changeStatusByAdmin(admin.id, profileId, {
      status: WorkerProfileStatus.SUSPENDIDO,
      reason: 'Prueba de la foto',
    });
    await http().get(PUBLIC(worker.id)).expect(404);
    await profiles.changeStatusByAdmin(admin.id, profileId, {
      status: WorkerProfileStatus.APROBADO,
    });
    await http().get(PUBLIC(worker.id)).expect(200);
    await http().get(PUBLIC('no-es-uuid')).expect(400);
  });

  it('reemplazar la foto borra el archivo anterior', async () => {
    const [before] = await storedPhotos();
    const png = await sharp({
      create: { width: 300, height: 500, channels: 4, background: '#ffffff' },
    })
      .png()
      .toBuffer();

    await upload(worker, png, 'otra.png').expect(200);

    const after = await storedPhotos();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before);
  });

  it('quitar la foto borra el archivo; quitarla otra vez no falla', async () => {
    await http().delete(ME).set('Authorization', auth(worker)).expect(204);
    expect(await storedPhotos()).toEqual([]);
    await http().get(PUBLIC(worker.id)).expect(404);
    await http().delete(ME).set('Authorization', auth(worker)).expect(204);

    const pub = await http()
      .get(`/api/workers/${worker.id}/public-profile`)
      .expect(200);
    expect(pub.body.profile.photoUpdatedAt).toBeNull();
  });

  it('la base de datos exige las tres columnas de la foto juntas', async () => {
    await expect(
      prisma.workerProfile.update({
        where: { id: profileId },
        data: { photoKey: 'worker-photos/x.webp' },
      }),
    ).rejects.toThrow();
    // Sin el tamano tampoco: un NULL no debe pasar el CHECK.
    await expect(
      prisma.workerProfile.update({
        where: { id: profileId },
        data: {
          photoKey: 'worker-photos/x.webp',
          photoUpdatedAt: new Date(),
        },
      }),
    ).rejects.toThrow(/worker_profiles_photo_check/);
  });
});
