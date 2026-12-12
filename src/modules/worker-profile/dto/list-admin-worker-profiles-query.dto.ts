import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator.js';
import { WorkerProfileStatus } from '../../../generated/prisma/enums.js';

export const DEFAULT_ADMIN_PROFILES_PAGE_SIZE = 20;
export const MAX_ADMIN_PROFILES_PAGE_SIZE = 100;
export const ADMIN_PROFILES_SEARCH_MAX_LENGTH = 100;

/** Filtros del listado administrativo de perfiles (RF-10, RF-47). */
export class ListAdminWorkerProfilesQueryDto {
  /** Por ejemplo PENDIENTE para la cola de revision. */
  @IsOptional()
  @IsEnum(WorkerProfileStatus)
  status?: WorkerProfileStatus;

  /** Zona de atencion del perfil. */
  @IsOptional()
  @IsUUID()
  zoneId?: string;

  /** Perfiles que tienen esta especialidad. */
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  /**
   * Nombre, apellido o correo del trabajador (RF-47, CU-47 paso 2). Cada
   * palabra debe aparecer en alguno de los tres campos, sin distinguir
   * mayúsculas: «luis rojas» encuentra a Luis Rojas.
   */
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_PROFILES_SEARCH_MAX_LENGTH)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ADMIN_PROFILES_PAGE_SIZE)
  limit: number = DEFAULT_ADMIN_PROFILES_PAGE_SIZE;
}
