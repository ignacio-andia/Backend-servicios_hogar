import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { RoleName } from '../../generated/prisma/enums.js';
import { Auth } from '../auth/decorators/auth.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { PublicUser } from '../users/users.service.js';
import type { ClaimInfoRequestView } from './claim-info.rules.js';
import { ClaimInfoRequestsService } from './claim-info-requests.service.js';
import { AnswerClaimInfoDto, AskClaimInfoDto } from './dto/claim-info.dto.js';

/** RF-38: pedir mas informacion a las partes del reclamo y responderla. */
@Controller()
export class ClaimInfoRequestsController {
  constructor(private readonly infoRequests: ClaimInfoRequestsService) {}

  // { target: CLIENTE | TRABAJADOR, question }. Solo con el reclamo pendiente.
  @Post('admin/claims/:claimId/info-requests')
  @Auth(RoleName.ADMINISTRADOR)
  ask(
    @CurrentUser() user: PublicUser,
    @Param('claimId', ParseUUIDPipe) claimId: string,
    @Body() dto: AskClaimInfoDto,
  ): Promise<ClaimInfoRequestView> {
    return this.infoRequests.ask(user.id, claimId, dto);
  }

  @Get('admin/claims/:claimId/info-requests')
  @Auth(RoleName.ADMINISTRADOR)
  listForAdmin(
    @Param('claimId', ParseUUIDPipe) claimId: string,
  ): Promise<ClaimInfoRequestView[]> {
    return this.infoRequests.listForAdmin(claimId);
  }

  // Cliente o trabajador asignado: solo lo que le preguntaron a el.
  @Get('orders/:orderId/claim/info-requests')
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR)
  listForParty(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<ClaimInfoRequestView[]> {
    return this.infoRequests.listForParty(user.id, orderId);
  }

  // Una respuesta por pregunta (409 si ya tiene o el reclamo esta resuelto).
  @Post('orders/:orderId/claim/info-requests/:requestId/answer')
  @HttpCode(HttpStatus.OK)
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR)
  answer(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: AnswerClaimInfoDto,
  ): Promise<ClaimInfoRequestView> {
    return this.infoRequests.answer(user.id, orderId, requestId, dto);
  }
}