import { IsOptional, IsUUID, Matches } from 'class-validator';
import { ListOwnOrdersQueryDto } from './list-orders-query.dto.js';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = '$property debe tener el formato AAAA-MM-DD';

/** GET /orders/admin (RF-50): estado, categoria, zona y dias de publicacion. */
export class ListAdminOrdersQueryDto extends ListOwnOrdersQueryDto {
  @IsOptional()
  @IsUUID('all', { message: 'categoryId debe ser un UUID' })
  categoryId?: string;

  @IsOptional()
  @IsUUID('all', { message: 'zoneId debe ser un UUID' })
  zoneId?: string;

  /** Publicados desde este dia (hora de Bolivia, incluido). */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  from?: string;

  /** Publicados hasta este dia (hora de Bolivia, incluido). */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  to?: string;
}