import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export const DEFAULT_REVIEWS_PAGE_SIZE = 10;
export const MAX_REVIEWS_PAGE_SIZE = 50;

export class ListReviewsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_REVIEWS_PAGE_SIZE)
  limit: number = DEFAULT_REVIEWS_PAGE_SIZE;
}

const parseBoolean = ({ value }: { value: unknown }): unknown => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

/** Listado del administrador (RF-46 A1, RF-44 A1). */
export class ListAdminReviewsQueryDto extends ListReviewsQueryDto {
  /**
   * true: solo las marcadas por lenguaje ofensivo que nadie reviso y siguen
   * visibles (la bandeja de revision). Sin el filtro, todas.
   */
  @IsOptional()
  @Transform(parseBoolean)
  @IsBoolean({ message: 'pendingReview debe ser true o false' })
  pendingReview?: boolean;
}
