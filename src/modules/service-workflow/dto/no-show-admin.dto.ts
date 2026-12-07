import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator.js';
import type { NoShowMeasure } from '../../../generated/prisma/enums.js';
import {
  NO_SHOW_MEASURES,
  NO_SHOW_STATES,
  type NoShowState,
} from '../no-show.rules.js';

/** La nota tambien es el motivo de la suspension (maximo 1000 con el prefijo). */
export const NO_SHOW_NOTE_MAX_LENGTH = 900;

/** GET /admin/no-shows: historial de inasistencias (RF-36). */
export class ListNoShowsQueryDto {
  /** Historial de un trabajador: su id de usuario. */
  @IsOptional()
  @IsUUID('all', { message: 'workerId debe ser un UUID' })
  workerId?: string;

  /** PENDIENTE: sin medida; CON_MEDIDA: ya revisadas. Sin valor: todas. */
  @IsOptional()
  @IsIn(NO_SHOW_STATES, {
    message: `state debe ser uno de: ${NO_SHOW_STATES.join(', ')}`,
  })
  state?: NoShowState;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

/** POST /admin/no-shows/:reportId/measure (RF-36). */
export class RecordNoShowMeasureDto {
  @IsIn(NO_SHOW_MEASURES, {
    message: `measure debe ser uno de: ${NO_SHOW_MEASURES.join(', ')}`,
  })
  measure: NoShowMeasure;

  @Trim()
  @IsString({ message: 'note debe ser un texto' })
  @IsNotEmpty({ message: 'note es obligatoria: explique la medida' })
  @MaxLength(NO_SHOW_NOTE_MAX_LENGTH)
  note: string;
}