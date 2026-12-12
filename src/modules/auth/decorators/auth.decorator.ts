import { applyDecorators, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { RoleName } from '../../../generated/prisma/enums.js';
import { BEARER_SCHEME } from '../../../common/swagger.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { RolesGuard } from '../guards/roles.guard.js';
import { Roles } from './roles.decorator.js';

/**
 * Exige un JWT válido y, si se indican, alguno de los roles. En Swagger marca
 * el endpoint con el candado y documenta las respuestas 401 y 403.
 */
export const Auth = (...roles: RoleName[]) =>
  applyDecorators(
    UseGuards(JwtAuthGuard, RolesGuard),
    Roles(...roles),
    ApiBearerAuth(BEARER_SCHEME),
    ApiUnauthorizedResponse({ description: 'Sin token, token vencido o cuenta no activa.' }),
    ...(roles.length > 0
      ? [ApiForbiddenResponse({ description: `Requiere el rol: ${roles.join(' o ')}.` })]
      : []),
  );