import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/common/setup-app.js';
import { BEARER_SCHEME, setupSwagger } from '../src/common/swagger.js';

interface OpenApiBody {
  openapi: string;
  info: { title: string };
  paths: Record<string, Record<string, { security?: unknown; responses: Record<string, unknown> }>>;
  components: { securitySchemes: Record<string, { type: string; scheme: string }> };
}

describe('Swagger (e2e)', () => {
  let app: INestApplication<App>;
  let doc: OpenApiBody;

  beforeAll(async () => {
    vi.stubEnv('SWAGGER_ENABLED', 'true');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    expect(setupSwagger(app)).toBe(true);
    await app.init();

    const res = await request(app.getHttpServer()).get('/api/docs-json').expect(200);
    doc = res.body as OpenApiBody;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });

  it('publica la especificación OpenAPI con el título del proyecto', () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe('ArreglaloYA API');
  });

  it('declara el esquema Bearer JWT', () => {
    expect(doc.components.securitySchemes[BEARER_SCHEME]).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });

  it('el login es público y no pide token', () => {
    expect(doc.paths['/api/auth/login'].post.security).toBeUndefined();
  });

  it('los endpoints con @Auth() llevan el candado y la respuesta 401', () => {
    const op = doc.paths['/api/notifications/unread-count'].get;
    expect(op.security).toEqual([{ [BEARER_SCHEME]: [] }]);
    expect(op.responses['401']).toBeDefined();
  });

  it('los endpoints con rol documentan la respuesta 403', () => {
    const op = doc.paths['/api/admin/claims'].get;
    expect(op.responses['403']).toMatchObject({
      description: 'Requiere el rol: ADMINISTRADOR.',
    });
  });
});