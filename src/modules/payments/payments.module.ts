import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { StorageModule } from '../../storage/storage.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { OffersModule } from '../offers/offers.module.js';
import { OrdersConfig } from '../orders/orders.config.js';
import { OrdersModule } from '../orders/orders.module.js';
import { ServiceWorkflowModule } from '../service-workflow/service-workflow.module.js';
import { WorkerProfileModule } from '../worker-profile/worker-profile.module.js';
import { CancellationSummaryService } from './cancellation-summary.service.js';
import { PaymentReferencesService } from './payment-references.service.js';
import { PaymentsConfig } from './payments.config.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsIntegration } from './payments.integration.js';
import { PaymentsService } from './payments.service.js';

/**
 * Pagos y constancias (RF-39 a RF-43). La plataforma no procesa dinero: solo
 * registra las declaraciones de las partes. Usa servicios publicos de
 * OrdersModule (participantes y transition), OffersModule (oferta aceptada),
 * ServiceWorkflowModule (visita, monto con adicionales y puerto del cobro de
 * la visita), WorkerProfileModule y NotificationsModule. Ninguno lo importa:
 * no hay ciclos. Exporta PaymentsService para la linea de tiempo.
 */
@Module({
  imports: [
    PrismaModule,
    OrdersModule,
    OffersModule,
    ServiceWorkflowModule,
    WorkerProfileModule,
    NotificationsModule,
    StorageModule,
    // RF-41: un comprobante por declaracion, en memoria y con el mismo peso
    // maximo que las fotos del pedido; multer corta antes de leer de mas.
    MulterModule.registerAsync({
      imports: [OrdersModule],
      inject: [OrdersConfig],
      useFactory: (orders: OrdersConfig) => ({
        limits: { fileSize: orders.imageMaxBytes, files: 1, fields: 10 },
      }),
    }),
  ],
  controllers: [PaymentsController],
  providers: [
    PaymentsConfig,
    PaymentsService,
    PaymentReferencesService,
    CancellationSummaryService,
    PaymentsIntegration,
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}
