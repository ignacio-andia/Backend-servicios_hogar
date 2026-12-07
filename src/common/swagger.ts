import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { GLOBAL_PREFIX } from './setup-app.js';

/** Ruta de la documentación interactiva: http://localhost:3000/api/docs */
export const SWAGGER_PATH = `${GLOBAL_PREFIX}/docs`;
/** Nombre del esquema de seguridad que usan los endpoints protegidos. */
export const BEARER_SCHEME = 'jwt';

/**
 * Swagger se publica en desarrollo y se apaga en producción, salvo que
 * SWAGGER_ENABLED diga lo contrario ("true" o "false").
 */
export function isSwaggerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.SWAGGER_ENABLED?.trim().toLowerCase();
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return env.NODE_ENV !== 'production';
}

/** Genera la especificación OpenAPI a partir de los controllers y los DTOs. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('ArreglaloYA API')
    .setDescription(
      'API REST de ArreglaloYA: pedidos de servicios del hogar entre clientes y ' +
        'trabajadores verificados. Para probar un endpoint protegido, inicie sesión ' +
        'con POST /api/auth/login, copie el accessToken y péguelo en "Authorize".',
    )
    .setVersion('1.0')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      BEARER_SCHEME,
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Publica la página en /api/docs y el JSON en /api/docs-json. */
export function setupSwagger(app: INestApplication): boolean {
  if (!isSwaggerEnabled()) {
    return false;
  }
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup(SWAGGER_PATH, app, document, {
    jsonDocumentUrl: `${SWAGGER_PATH}-json`,
    customSiteTitle: 'ArreglaloYA API',
    // Recuerda el token al recargar la página.
    swaggerOptions: { persistAuthorization: true },
  });
  return true;
}