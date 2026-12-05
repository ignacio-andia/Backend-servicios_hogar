import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator.js';
import { ORDER_STATUS_REASON_MAX_LENGTH } from '../orders.rules.js';

/** Cancelacion por el cliente (RF-18 y, por herencia, RF-34). */
export class CancelOrderDto {
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'reason es obligatorio' })
  @MaxLength(ORDER_STATUS_REASON_MAX_LENGTH)
  reason: string;
}
