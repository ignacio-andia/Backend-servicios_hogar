import { Body, Controller, Get, Put } from '@nestjs/common';
import { RoleName } from '../../generated/prisma/enums.js';
import { Auth } from '../auth/decorators/auth.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { PublicUser } from '../users/users.service.js';
import { UpdateNegotiationSettingsDto } from './dto/update-negotiation-settings.dto.js';
import type {
  NegotiationRulesView,
  NegotiationSettingsOverview,
} from './negotiation-settings.views.js';
import { NegotiationSettingsService } from './negotiation-settings.service.js';

/**
 * RF-23: vigencia de las ofertas y maximo de rondas. Cualquier usuario con
 * sesion lee los valores vigentes (los muestran las pantallas de ofertas); solo
 * el administrador ve el historial y crea versiones nuevas.
 */
@Controller()
export class NegotiationSettingsController {
  constructor(private readonly settings: NegotiationSettingsService) {}

  /** Parametros vigentes. */
  @Auth()
  @Get('negotiation-settings')
  getCurrent(): Promise<NegotiationRulesView> {
    return this.settings.current();
  }

  /** Version vigente y todas las anteriores. */
  @Auth(RoleName.ADMINISTRADOR)
  @Get('admin/negotiation-settings')
  getOverview(): Promise<NegotiationSettingsOverview> {
    return this.settings.getOverview();
  }

  /** Crea una version nueva (queda en la bitacora). */
  @Auth(RoleName.ADMINISTRADOR)
  @Put('admin/negotiation-settings')
  update(
    @CurrentUser() user: PublicUser,
    @Body() dto: UpdateNegotiationSettingsDto,
  ): Promise<NegotiationSettingsOverview> {
    return this.settings.update(user.id, dto);
  }
}
