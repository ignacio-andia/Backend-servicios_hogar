import { BadRequestException } from '@nestjs/common';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { FileDeletionService } from '../../storage/file-deletion.service.js';
import type { FileStorage } from '../../storage/file-storage.js';
import type { OrderImageProcessor } from '../orders/images/order-image.processor.js';
import {
  PAYMENT_REFERENCES_NAMESPACE,
  PaymentReferencesService,
} from './payment-references.service.js';

const file = {
  originalname: 'comprobante.jpg',
  mimetype: 'image/jpeg',
  size: 3,
  buffer: Buffer.from('abc'),
};

function setup(process = vi.fn()) {
  const storage = {
    save: vi.fn().mockResolvedValue('payment-references/a.webp'),
    read: vi.fn().mockResolvedValue(Readable.from(['x'])),
  };
  const fileDeletion = { deleteOrQueue: vi.fn().mockResolvedValue(undefined) };
  const service = new PaymentReferencesService(
    storage as unknown as FileStorage,
    fileDeletion as unknown as FileDeletionService,
    { process } as unknown as OrderImageProcessor,
  );
  return { service, storage, fileDeletion };
}

describe('PaymentReferencesService (RF-41)', () => {
  it('guarda solo la version procesada (sin miniatura) y devuelve su peso', async () => {
    const content = Buffer.from('webp-procesado');
    const { service, storage } = setup(
      vi.fn().mockResolvedValue({ content, thumbnail: Buffer.from('t') }),
    );

    await expect(service.store(file)).resolves.toEqual({
      key: 'payment-references/a.webp',
      sizeBytes: content.length,
    });
    expect(storage.save).toHaveBeenCalledTimes(1);
    expect(storage.save).toHaveBeenCalledWith(
      PAYMENT_REFERENCES_NAMESPACE,
      content,
    );
  });

  it('un archivo invalido no se guarda', async () => {
    const { service, storage } = setup(
      vi.fn().mockRejectedValue(new BadRequestException('no es imagen')),
    );

    await expect(service.store(file)).rejects.toThrow('no es imagen');
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('descarta el archivo de una declaracion que no se registro', async () => {
    const { service, fileDeletion } = setup();

    await service.discard({ key: 'payment-references/a.webp', sizeBytes: 9 });

    expect(fileDeletion.deleteOrQueue).toHaveBeenCalledWith(
      ['payment-references/a.webp'],
      'compensacion-comprobante-pago',
    );
  });

  it('abre el comprobante como WebP con su peso', async () => {
    const { service, storage } = setup();

    const download = await service.open('payment-references/a.webp', 9);

    expect(storage.read).toHaveBeenCalledWith('payment-references/a.webp');
    expect(download).toMatchObject({ mimeType: 'image/webp', sizeBytes: 9 });
  });
});
