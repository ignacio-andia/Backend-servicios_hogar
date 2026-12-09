import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { TrimEmptyAs } from '../../../common/decorators/trim.decorator.js';
import {
  BUDGET_AMOUNT_MESSAGE,
  BUDGET_AMOUNT_PATTERN,
  BUDGET_COUNTER_NOTE_MAX_LENGTH,
} from '../workflow.rules.js';

const toAmountString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'number' ? String(value) : value;

/**
 * CU-27 A1: contraoferta del presupuesto adicional. Solo cambia el monto; el
 * motivo y los materiales son los que propuso el trabajador.
 */
export class CounterAdditionalBudgetDto {
  /** Monto que propone quien contraoferta (> 0). */
  @Transform(toAmountString)
  @IsString()
  @Matches(BUDGET_AMOUNT_PATTERN, { message: BUDGET_AMOUNT_MESSAGE })
  amount: string;

  /** Comentario opcional; "" o solo espacios se tratan como ausente. */
  @TrimEmptyAs(undefined)
  @IsOptional()
  @IsString()
  @MaxLength(BUDGET_COUNTER_NOTE_MAX_LENGTH)
  note?: string;
}
