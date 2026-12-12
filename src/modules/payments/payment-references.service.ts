import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { FileDeletionService } from '../../storage/file-deletion.service.js';
import { FileStorage } from '../../storage/file-storage.js';
import {
  OrderImageProcessor,
  type UploadedImageFile,
} from '../orders/images/order-image.processor.js';

/** Espacio del almacenamiento privado reservado a los comprobantes de pago. */
export const PAYMENT_REFERENCES_NAMESPACE = 'payment-references';
const COMPENSATION = 'compensacion-comprobante-pago';

export interface StoredReference {
  key: string;
  sizeBytes: number;
}

export interface ReferenceDownload {
  stream: Readable;
  mimeType: 'image/webp';
  sizeBytes: number;
}

/**
 * RF-41 criterio 2 (CU-41 A1, CU-39 A2): comprobante adjunto a una
 * declaracion de pago. Es solo una referencia y no prueba que el dinero haya
 * llegado. Se procesa como las fotos del pedido (contenido real validado,
 * orientacion corregida, WebP sin metadatos) y se guarda antes de la
 * transaccion; si la declaracion no se registra, el archivo se descarta.
 * Una declaracion no se edita: el comprobante no se cambia ni se borra.
 */
@Injectable()
export class PaymentReferencesService {
  constructor(
    private readonly storage: FileStorage,
    private readonly fileDeletion: FileDeletionService,
    private readonly processor: OrderImageProcessor,
  ) {}

  async store(file: UploadedImageFile): Promise<StoredReference> {
    const processed = await this.processor.process(file);
    const key = await this.storage.save(
      PAYMENT_REFERENCES_NAMESPACE,
      processed.content,
    );
    return { key, sizeBytes: processed.content.length };
  }

  /** Compensacion: el comprobante de una declaracion que no se registro. */
  async discard(reference: StoredReference): Promise<void> {
    await this.fileDeletion.deleteOrQueue([reference.key], COMPENSATION);
  }

  async open(key: string, sizeBytes: number): Promise<ReferenceDownload> {
    return {
      stream: await this.storage.read(key),
      mimeType: 'image/webp',
      sizeBytes,
    };
  }
}
