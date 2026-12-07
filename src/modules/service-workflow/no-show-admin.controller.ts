import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { RoleName } from '../../generated/prisma/enums.js';
import { Auth } from '../auth/decorators/auth.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { PublicUser } from '../users/users.service.js';
import {
  ListNoShowsQueryDto,
  RecordNoShowMeasureDto,
} from './dto/no-show-admin.dto.js';
import {
  NoShowAdminService,
  type NoShowAdminView,
  type PaginatedNoShows,
} from './no-show-admin.service.js';

/** RF-36: historial de inasistencias y medidas del administrador. */
@Controller('admin/no-shows')
export class NoShowAdminController {
  constructor(private readonly noShows: NoShowAdminService) {}

  // ?workerId= (historial de un trabajador) &state=PENDIENTE|CON_MEDIDA
  @Get()
  @Auth(RoleName.ADMINISTRADOR)
  list(@Query() query: ListNoShowsQueryDto): Promise<PaginatedNoShows> {
    return this.noShows.list(query);
  }

  // { measure: ADVERTENCIA | SUSPENSION | DESESTIMADA, note }. Una por reporte.
  @Post(':reportId/measure')
  @HttpCode(HttpStatus.OK)
  @Auth(RoleName.ADMINISTRADOR)
  measure(
    @CurrentUser() user: PublicUser,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() dto: RecordNoShowMeasureDto,
  ): Promise<NoShowAdminView> {
    return this.noShows.recordMeasure(user.id, reportId, dto);
  }
}