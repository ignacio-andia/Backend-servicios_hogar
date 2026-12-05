import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { RoleName, UserStatus } from '../../../generated/prisma/enums.js';
import { Trim } from '../../../common/decorators/trim.decorator.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const USER_SEARCH_MAX_LENGTH = 100;

/** Listado de cuentas del administrador, con búsqueda y filtros opcionales. */
export class ListUsersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit: number = DEFAULT_PAGE_SIZE;

  /**
   * Nombre, apellido o correo. Cada palabra debe aparecer en alguno de los
   * tres campos (sin distinguir mayúsculas): «ana perez» encuentra a Ana Pérez.
   */
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(USER_SEARCH_MAX_LENGTH)
  search?: string;

  /** Solo las cuentas que tienen este rol. */
  @IsOptional()
  @IsEnum(RoleName)
  role?: RoleName;

  /** Solo las cuentas en este estado. */
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;
}
