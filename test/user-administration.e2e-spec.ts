import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import {
  AuditAction,
  AuditEntityType,
  RoleName,
  UserStatus,
} from '../src/generated/prisma/client.js';
import {
  PublicUser,
  UsersService,
} from '../src/modules/users/users.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { deleteAuditLogs } from './utils/audit-maintenance.js';

const RUN_ID = randomUUID().slice(0, 8);
const EMAIL_DOMAIN = '@user-admin-e2e.test';
const email = (name: string) => `${name}-${RUN_ID}${EMAIL_DOMAIN}`;
const PASSWORD = 'Inicial2026';

/**
 * Gestión de usuarios del administrador: búsqueda y filtros del listado
 * (GET /users) y creación de administradores (POST /users/administrators,
 * RF-04 y CU-04), con su registro en la bitácora (RF-53).
 */
describe('Gestión de usuarios del administrador (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwt: JwtService;
  let admin: PublicUser;
  let client: PublicUser;
  let worker: PublicUser;

  const http = () => request(app.getHttpServer());
  const bearer = (user: Pick<PublicUser, 'id' | 'email'>) =>
    `Bearer ${jwt.sign({ sub: user.id, email: user.email })}`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    const users = app.get(UsersService);
    const newUser = (name: string, lastName: string) =>
      users.create({
        firstName: name,
        lastName,
        email: email(name),
        passwordHash: `hash-${name}`,
      });

    admin = await newUser('admin', 'Principal');
    client = await newUser('carla', 'Quiroga');
    worker = await newUser('tomas', 'Quiroga');
    await prisma.userRole.create({
      data: { userId: admin.id, role: RoleName.ADMINISTRADOR },
    });
    await prisma.userRole.create({
      data: { userId: worker.id, role: RoleName.TRABAJADOR },
    });
    await prisma.user.update({
      where: { id: worker.id },
      data: { status: UserStatus.SUSPENDIDO },
    });
  });

  afterAll(async () => {
    await deleteAuditLogs(prisma, {
      actor: { email: { endsWith: `-${RUN_ID}${EMAIL_DOMAIN}` } },
    });
    await prisma.user.deleteMany({
      where: { email: { endsWith: `-${RUN_ID}${EMAIL_DOMAIN}` } },
    });
    await app.close();
  });

  describe('GET /api/users (búsqueda y filtros)', () => {
    const list = (query: Record<string, string>) =>
      http()
        .get('/api/users')
        .query({ limit: '100', ...query })
        .set('Authorization', bearer(admin));

    it('busca por cada palabra en el nombre, el apellido o el correo', async () => {
      const response = await list({ search: `quiroga ${RUN_ID}` }).expect(200);

      const ids = response.body.data.map((user: PublicUser) => user.id);
      expect(ids).toEqual(expect.arrayContaining([client.id, worker.id]));
      expect(ids).not.toContain(admin.id);
      expect(response.body.meta.total).toBe(2);
    });

    it('combina la búsqueda con el rol y el estado', async () => {
      const byRole = await list({
        search: RUN_ID,
        role: RoleName.TRABAJADOR,
      }).expect(200);
      expect(byRole.body.data.map((user: PublicUser) => user.id)).toEqual([
        worker.id,
      ]);

      const byStatus = await list({
        search: RUN_ID,
        status: UserStatus.ACTIVO,
      }).expect(200);
      const active = byStatus.body.data.map((user: PublicUser) => user.id);
      expect(active).toEqual(expect.arrayContaining([admin.id, client.id]));
      expect(active).not.toContain(worker.id);
    });

    it('rechaza un rol o un estado desconocidos (400)', async () => {
      await list({ role: 'SUPERUSUARIO' }).expect(400);
      await list({ status: 'BORRADO' }).expect(400);
      await list({ search: 'x'.repeat(101) }).expect(400);
    });

    it('solo el administrador lista cuentas (403)', async () => {
      await http()
        .get('/api/users')
        .set('Authorization', bearer(client))
        .expect(403);
    });
  });

  describe('POST /api/users/administrators (RF-04)', () => {
    const create = (body: object, actor: PublicUser = admin) =>
      http()
        .post('/api/users/administrators')
        .set('Authorization', bearer(actor))
        .send(body);
    const newAdmin = {
      firstName: 'Lucía',
      lastName: 'Rojas',
      email: email('lucia').toUpperCase(),
      password: PASSWORD,
      phone: '70712345',
    };
    let created: PublicUser;

    it('crea una cuenta activa con rol ADMINISTRADOR, sin devolver el hash', async () => {
      const response = await create(newAdmin).expect(201);
      created = response.body;

      expect(created).toMatchObject({
        firstName: 'Lucía',
        lastName: 'Rojas',
        email: email('lucia'),
        phone: '70712345',
        status: UserStatus.ACTIVO,
        roles: [RoleName.ADMINISTRADOR],
      });
      expect(created).not.toHaveProperty('passwordHash');
    });

    it('guarda quién asignó el rol y registra la creación en la bitácora', async () => {
      const role = await prisma.userRole.findUniqueOrThrow({
        where: {
          userId_role: { userId: created.id, role: RoleName.ADMINISTRADOR },
        },
      });
      expect(role.assignedById).toBe(admin.id);

      const entries = await prisma.adminAuditLog.findMany({
        where: { entityId: created.id },
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorId: admin.id,
        action: AuditAction.CREACION,
        entityType: AuditEntityType.USUARIO,
        details: {
          operation: 'CREACION_ADMINISTRADOR',
          before: null,
          after: {
            firstName: 'Lucía',
            lastName: 'Rojas',
            email: email('lucia'),
            roles: [RoleName.ADMINISTRADOR],
          },
        },
      });
    });

    it('la nueva cuenta inicia sesión con su contraseña inicial y tiene acceso de administrador', async () => {
      const login = await http()
        .post('/api/auth/login')
        .send({ email: email('lucia'), password: PASSWORD })
        .expect(200);
      expect(login.body.user.roles).toEqual([RoleName.ADMINISTRADOR]);

      await http()
        .get('/api/users')
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);
    });

    it('un correo ya registrado responde 409 y no deja nada en la bitácora', async () => {
      const before = await prisma.adminAuditLog.count({
        where: { actorId: admin.id },
      });

      const response = await create({
        ...newAdmin,
        email: email('carla'),
      }).expect(409);

      expect(response.body.message).toBe(
        'El correo electrónico ya está registrado',
      );
      expect(
        await prisma.adminAuditLog.count({ where: { actorId: admin.id } }),
      ).toBe(before);
    });

    it('valida los datos con las reglas del registro y no admite elegir el rol (400)', async () => {
      await create({
        ...newAdmin,
        email: email('d1'),
        password: 'corta',
      }).expect(400);
      await create({
        ...newAdmin,
        email: email('d2'),
        password: 'solo-letras',
      }).expect(400);
      await create({ ...newAdmin, email: 'no-es-correo' }).expect(400);
      await create({
        ...newAdmin,
        email: email('d3'),
        roles: [RoleName.CLIENTE],
      }).expect(400);
    });

    it('solo un administrador crea administradores (401 y 403)', async () => {
      await http()
        .post('/api/users/administrators')
        .send({ ...newAdmin, email: email('anon') })
        .expect(401);
      await create({ ...newAdmin, email: email('intruso') }, client).expect(
        403,
      );
      expect(
        await prisma.user.count({
          where: { email: { in: [email('anon'), email('intruso')] } },
        }),
      ).toBe(0);
    });
  });
});
