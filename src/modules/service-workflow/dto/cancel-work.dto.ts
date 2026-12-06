import { CancelOrderDto } from '../../orders/dto/cancel-order.dto.js';

/** "Cancelar trabajo" (RF-34): mismas reglas del motivo que cancelar un pedido. */
export class CancelWorkDto extends CancelOrderDto {}
