import { Body, Controller, Post } from '@nestjs/common';
import { RoleName } from '../../generated/prisma/enums.js';
import type { PublicUser } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { Auth } from './decorators/auth.decorator.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { CreateAdministratorDto } from './dto/create-administrator.dto.js';

/**
 * Gestión de administradores (RF-04). Vive en AuthModule porque recibe una
 * contraseña: solo AuthModule la hashea, UsersModule nunca ve una contraseña
 * en claro. No hay registro público con este rol (RF-04, criterio 1).
 */
@Controller('users/administrators')
export class AdministratorsController {
  constructor(private readonly authService: AuthService) {}

  /** Crea una cuenta de administrador activa; queda en la bitácora. */
  @Auth(RoleName.ADMINISTRADOR)
  @Post()
  create(
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateAdministratorDto,
  ): Promise<PublicUser> {
    return this.authService.createAdministrator(actor.id, dto);
  }
}
