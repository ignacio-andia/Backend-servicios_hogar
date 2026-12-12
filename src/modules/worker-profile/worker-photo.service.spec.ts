import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { FileDeletionService } from '../../storage/file-deletion.service.js';
import type { FileStorage } from '../../storage/file-storage.js';
import {
  WORKER_PHOTO_SIZE,
  WORKER_PHOTOS_NAMESPACE,
  WorkerPhotoService,
} from './worker-photo.service.js';

const USER_ID = '2b7e9d1c-3f4a-4b5c-8d6e-7f8091a2b3c4';
const file = (buffer: Buffer) => ({
  mimetype: 'image/jpeg',
  size: buffer.length,
  buffer,
});

describe('WorkerPhotoService (RF-11)', () => {
  let service: WorkerPhotoService;
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    workerProfile: { update: ReturnType<typeof vi.fn> };
  };
  let prisma: {
    workerProfile: {
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };
  let storage: {
    save: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
  };
  let fileDeletion: {
    enqueue: ReturnType<typeof vi.fn>;
    processNow: ReturnType<typeof vi.fn>;
    deleteOrQueue: ReturnType<typeof vi.fn>;
  };
  let jpeg: Buffer;

  beforeAll(async () => {
    jpeg = await sharp({
      create: { width: 640, height: 480, channels: 3, background: '#336699' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
  });

  beforeEach(() => {
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ photo_key: null }]),
      workerProfile: {
        update: vi.fn().mockResolvedValue({
          photoUpdatedAt: new Date('2026-12-12T12:00:00Z'),
        }),
      },
    };
    prisma = {
      workerProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p1' }),
        findFirst: vi.fn(),
      },
      $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
      ),
    };
    storage = {
      save: vi.fn().mockResolvedValue(`${WORKER_PHOTOS_NAMESPACE}/nueva`),
      read: vi.fn(),
    };
    fileDeletion = {
      enqueue: vi.fn().mockResolvedValue(undefined),
      processNow: vi.fn().mockResolvedValue(undefined),
      deleteOrQueue: vi.fn().mockResolvedValue(undefined),
    };
    service = new WorkerPhotoService(
      prisma as unknown as PrismaService,
      storage as unknown as FileStorage,
      fileDeletion as unknown as FileDeletionService,
      new ConfigService({ WORKER_DOCUMENT_MAX_MB: '1' }),
    );
  });

  describe('process', () => {
    it('recorta un cuadrado WebP sin metadatos', async () => {
      const out = await service.process(file(jpeg));
      const meta = await sharp(out).metadata();
      expect(meta).toMatchObject({
        format: 'webp',
        width: WORKER_PHOTO_SIZE,
        height: WORKER_PHOTO_SIZE,
      });
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
    });

    it.each([
      ['sin archivo', undefined, BadRequestException],
      ['un archivo vacio', file(Buffer.alloc(0)), BadRequestException],
      [
        'un archivo que no es imagen',
        file(Buffer.from('hola')),
        BadRequestException,
      ],
      [
        'mas de 1 MB',
        file(Buffer.alloc(1024 * 1024 + 1)),
        PayloadTooLargeException,
      ],
    ])('rechaza %s', async (_label, input, error) => {
      await expect(service.process(input)).rejects.toBeInstanceOf(error);
    });
  });

  describe('replaceOwn', () => {
    it('guarda la nueva, encola la anterior en la transaccion y la borra despues', async () => {
      tx.$queryRaw.mockResolvedValue([{ photo_key: 'worker-photos/vieja' }]);

      const view = await service.replaceOwn(USER_ID, file(jpeg));

      expect(storage.save).toHaveBeenCalledWith(
        WORKER_PHOTOS_NAMESPACE,
        expect.any(Buffer),
      );
      expect(tx.workerProfile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: USER_ID },
          data: expect.objectContaining({
            photoKey: `${WORKER_PHOTOS_NAMESPACE}/nueva`,
          }),
        }),
      );
      expect(fileDeletion.enqueue).toHaveBeenCalledWith(
        ['worker-photos/vieja'],
        'reemplazo-foto-perfil',
        tx,
      );
      expect(fileDeletion.processNow).toHaveBeenCalledWith([
        'worker-photos/vieja',
      ]);
      expect(view.photoUpdatedAt).toEqual(new Date('2026-12-12T12:00:00Z'));
    });

    it('si la base de datos falla, borra el archivo recien guardado', async () => {
      tx.workerProfile.update.mockRejectedValue(new Error('caida'));

      await expect(service.replaceOwn(USER_ID, file(jpeg))).rejects.toThrow(
        'caida',
      );
      expect(fileDeletion.deleteOrQueue).toHaveBeenCalledWith(
        [`${WORKER_PHOTOS_NAMESPACE}/nueva`],
        'compensacion-foto-perfil',
      );
      expect(fileDeletion.processNow).not.toHaveBeenCalled();
    });

    it('sin perfil responde 404 antes de procesar la imagen', async () => {
      prisma.workerProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.replaceOwn(USER_ID, file(jpeg)),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.save).not.toHaveBeenCalled();
    });
  });

  describe('removeOwn y openPublic', () => {
    it('quitar una foto inexistente no escribe nada', async () => {
      await service.removeOwn(USER_ID);
      expect(tx.workerProfile.update).not.toHaveBeenCalled();
      expect(fileDeletion.enqueue).not.toHaveBeenCalled();
    });

    it('la foto publica solo se busca en perfiles aprobados de cuentas activas', async () => {
      prisma.workerProfile.findFirst.mockResolvedValue(null);

      await expect(service.openPublic(USER_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.workerProfile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: USER_ID,
            status: 'APROBADO',
            user: { status: 'ACTIVO', roles: { some: { role: 'TRABAJADOR' } } },
          },
        }),
      );
    });
  });
});
