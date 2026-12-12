import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
  ApiProduces,
  getSchemaPath,
} from '@nestjs/swagger';
import { PaymentConcept, RoleName } from '../../generated/prisma/enums.js';
import { Auth } from '../auth/decorators/auth.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { UploadedImageFile } from '../orders/images/order-image.processor.js';
import { OrderImageTooLargeFilter } from '../orders/order-image-too-large.filter.js';
import type { PublicUser } from '../users/users.service.js';
import { DeclarePaymentDto } from './dto/declare-payment.dto.js';
import { ListPaymentDifferencesQueryDto } from './dto/list-differences-query.dto.js';
import type { CancellationSummaryView } from './cancellation-summary-views.js';
import type {
  DeclarationResult,
  PaymentDifferenceView,
  PaymentsOverview,
  ReceiptsView,
} from './payment-views.js';
import { PaymentsService } from './payments.service.js';

/**
 * Pagos y constancias (RF-39 a RF-43). Controller solo HTTP: la logica esta en
 * PaymentsService. Un pedido ajeno responde 404. La identidad y la parte
 * (cliente o trabajador) salen del token y del pedido, nunca del cuerpo.
 */
@ApiExtraModels(DeclarePaymentDto)
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Pagos del pedido, declaraciones y saldo esperado. */
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR, RoleName.ADMINISTRADOR)
  @Get('orders/:orderId/payments')
  overview(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<PaymentsOverview> {
    return this.payments.getOverview(
      { userId: user.id, roles: user.roles },
      orderId,
    );
  }

  /** Resumen economico historico de un pedido cancelado (solo lectura). */
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR, RoleName.ADMINISTRADOR)
  @Get('orders/:orderId/cancellation-summary')
  cancellationSummary(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<CancellationSummaryView> {
    return this.payments.getCancellationSummary(
      { userId: user.id, roles: user.roles },
      orderId,
    );
  }

  /** Constancia del servicio y de cada pago (RF-41). */
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR, RoleName.ADMINISTRADOR)
  @Get('orders/:orderId/receipts')
  receipts(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<ReceiptsView> {
    return this.payments.getReceipts(
      { userId: user.id, roles: user.roles },
      orderId,
    );
  }

  /**
   * Comprobante adjunto a una declaracion (RF-41): solo una referencia, no
   * prueba de pago. Cliente dueño, trabajador asignado o administrador.
   */
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR, RoleName.ADMINISTRADOR)
  @Get('orders/:orderId/payments/declarations/:declarationId/reference')
  @ApiProduces('image/webp')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async reference(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('declarationId', ParseUUIDPipe) declarationId: string,
  ): Promise<StreamableFile> {
    const file = await this.payments.openReference(
      { userId: user.id, roles: user.roles },
      orderId,
      declarationId,
    );
    return new StreamableFile(file.stream, {
      type: file.mimeType,
      length: file.sizeBytes,
      disposition: 'inline; filename="comprobante.webp"',
    });
  }

  /**
   * «Ya pagué» (cliente) o «Confirmo que me pagaron» (trabajador asignado).
   * Una declaracion por parte y concepto; no se edita ni se borra. Acepta JSON
   * o multipart/form-data con un comprobante opcional en `reference` (RF-41):
   * se guarda como referencia, no como prueba de pago.
   */
  @Auth(RoleName.CLIENTE, RoleName.TRABAJADOR)
  @Post('orders/:orderId/payments/:concept/declarations')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('reference'))
  @UseFilters(OrderImageTooLargeFilter)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({
    schema: {
      allOf: [
        { $ref: getSchemaPath(DeclarePaymentDto) },
        {
          properties: {
            reference: {
              type: 'string',
              format: 'binary',
              description:
                'Comprobante opcional (JPG, PNG o WebP). Solo en multipart; es una referencia, no prueba de pago.',
            },
          },
        },
      ],
    },
  })
  declare(
    @CurrentUser() user: PublicUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('concept', new ParseEnumPipe(PaymentConcept))
    concept: PaymentConcept,
    @Body() dto: DeclarePaymentDto,
    @UploadedFile() reference: UploadedImageFile | undefined,
  ): Promise<DeclarationResult> {
    return this.payments.declare(user.id, orderId, concept, dto, reference);
  }

  /** Pagos con declaraciones de monto distinto, para revision (RF-42 A1). */
  @Auth(RoleName.ADMINISTRADOR)
  @Get('admin/payments/differences')
  differences(@Query() query: ListPaymentDifferencesQueryDto): Promise<{
    data: PaymentDifferenceView[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    return this.payments.listDifferences(query.page, query.limit);
  }
}
