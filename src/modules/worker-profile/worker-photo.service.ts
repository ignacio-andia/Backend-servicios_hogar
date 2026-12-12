import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import sharp from 'sharp';
import {
  RoleName,
  UserStatus,
  WorkerProfileStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { FileDeletionService } from '../../storage/file-deletion.service.js';
import { FileStorage } from '../../storage/file-storage.js';
import { documentMaxBytes, formatMegabytes } from './document-file.js';

/** Espacio del almacenamiento privado reservado a las fotos de perfil. */
export const WORKER_PHOTOS_NAMESPACE = 'worker-photos';
/** Lado de la foto guardada: cuadrada, recortada al centro. */
export const WORKER_PHOTO_SIZE = 400;
const WORKER_PHOTO_QUALITY = 80;
/** Mismo tope de megapixeles que las fotos de pedidos. */
const WORKER_PHOTO_MAX_PIXELS = 40_000_000;
const ACCEPTED_FORMATS: Record<string, string> = {
  jpeg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
};
export const WORKER_PHOTO_FORMATS = Object.values(ACCEPTED_FORMATS).join(', ');

const REPLACED = 'reemplazo-foto-perfil';
const REMOVED = 'eliminacion-foto-perfil';
const COMPENSATION = 'compensacion-foto-perfil';

/** Archivo recibido por multer en memoria (solo los campos que se usan). */
export interface UploadedPhotoFile {
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface PhotoDownload {
  stream: Readable;
  mimeType: 'image/webp';
  sizeBytes: number;
}

/** Estado de la foto que ve el propio trabajador. */
export interface WorkerPhotoView {
  /** Null si no tiene foto. Sirve tambien para refrescar la imagen. */
  photoUpdatedAt: Date | null;
}

/**
 * RF-11 (CU-11 paso 3): foto del perfil publico del trabajador. Se procesa
 * como las fotos de los pedidos: corrige la orientacion, recorta un cuadrado
 * de 400 px y la guarda como WebP sin metadatos (sin EXIF ni GPS). Solo se
 * guarda la version procesada; la anterior se borra por la cola compartida.
 * No es parte de la verificacion: el trabajador la cambia en cualquier estado.
 */
@Injectable()
export class WorkerPhotoService {
  readonly maxSizeBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorage,
    private readonly fileDeletion: FileDeletionService,
    config: ConfigService,
  ) {
    // El mismo limite de multer que los documentos (WORKER_DOCUMENT_MAX_MB).
    this.maxSizeBytes = documentMaxBytes(config);
  }

  /** Sube o reemplaza la foto del perfil propio. */
  async replaceOwn(
    userId: string,
    file: UploadedPhotoFile | undefined,
  ): Promise<WorkerPhotoView> {
    await this.findOwnProfileId(userId);
    const content = await this.process(file);
    const key = await this.storage.save(WORKER_PHOTOS_NAMESPACE, content);
    let previous: string | null = null;
    let photoUpdatedAt: Date;
    try {
      ({ previous, photoUpdatedAt } = await this.prisma.$transaction(
        async (tx) => {
          const [row] = await tx.$queryRaw<{ photo_key: string | null }[]>`
            SELECT "photo_key" FROM "worker_profiles"
            WHERE "user_id" = ${userId}::uuid FOR UPDATE`;
          if (!row) {
            throw notFound();
          }
          const updated = await tx.workerProfile.update({
            where: { userId },
            data: {
              photoKey: key,
              photoSizeBytes: content.length,
              photoUpdatedAt: new Date(),
            },
            select: { photoUpdatedAt: true },
          });
          if (row.photo_key) {
            await this.fileDeletion.enqueue([row.photo_key], REPLACED, tx);
          }
          return {
            previous: row.photo_key,
            photoUpdatedAt: updated.photoUpdatedAt!,
          };
        },
      ));
    } catch (error) {
      await this.fileDeletion.deleteOrQueue([key], COMPENSATION);
      throw error;
    }
    if (previous) {
      await this.fileDeletion.processNow([previous]);
    }
    return { photoUpdatedAt };
  }

  /** Quita la foto del perfil propio. Sin foto no hace nada. */
  async removeOwn(userId: string): Promise<void> {
    const previous = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ photo_key: string | null }[]>`
        SELECT "photo_key" FROM "worker_profiles"
        WHERE "user_id" = ${userId}::uuid FOR UPDATE`;
      if (!row) {
        throw notFound();
      }
      if (!row.photo_key) {
        return null;
      }
      await tx.workerProfile.update({
        where: { userId },
        data: { photoKey: null, photoSizeBytes: null, photoUpdatedAt: null },
      });
      await this.fileDeletion.enqueue([row.photo_key], REMOVED, tx);
      return row.photo_key;
    });
    if (previous) {
      await this.fileDeletion.processNow([previous]);
    }
  }

  /** La foto del propio trabajador, en cualquier estado del perfil. */
  async openOwn(userId: string): Promise<PhotoDownload> {
    const profile = await this.prisma.workerProfile.findUnique({
      where: { userId },
      select: { photoKey: true, photoSizeBytes: true },
    });
    return this.open(profile);
  }

  /**
   * PUBLICO: la foto de un trabajador con perfil publico (aprobado, cuenta
   * activa y rol de trabajador; mismo criterio que el perfil publico). Sin foto
   * o sin perfil publico responde 404 sin distinguirlos.
   */
  async openPublic(workerUserId: string): Promise<PhotoDownload> {
    const profile = await this.prisma.workerProfile.findFirst({
      where: {
        userId: workerUserId,
        status: WorkerProfileStatus.APROBADO,
        user: {
          status: UserStatus.ACTIVO,
          roles: { some: { role: RoleName.TRABAJADOR } },
        },
      },
      select: { photoKey: true, photoSizeBytes: true },
    });
    return this.open(profile);
  }

  /** Valida y procesa la imagen. Exportado para las pruebas. */
  async process(file: UploadedPhotoFile | undefined): Promise<Buffer> {
    if (!file?.buffer || file.size === 0) {
      throw new BadRequestException(
        'Debe adjuntar una foto (campo «file») que no esté vacía',
      );
    }
    if (file.size > this.maxSizeBytes) {
      throw new PayloadTooLargeException(
        `La foto supera el tamaño máximo permitido de ${formatMegabytes(this.maxSizeBytes)}`,
      );
    }
    const options = {
      limitInputPixels: WORKER_PHOTO_MAX_PIXELS,
      failOn: 'error' as const,
    };
    let format: string | undefined;
    try {
      ({ format } = await sharp(file.buffer, options).metadata());
    } catch (error) {
      throw invalidImage(error);
    }
    if (!format || !(format in ACCEPTED_FORMATS)) {
      throw new BadRequestException(
        `Formato de imagen no permitido. Formatos aceptados: ${WORKER_PHOTO_FORMATS}`,
      );
    }
    try {
      return await sharp(file.buffer, { ...options, animated: false })
        // Aplica la orientacion EXIF antes de descartar los metadatos.
        .rotate()
        .resize({
          width: WORKER_PHOTO_SIZE,
          height: WORKER_PHOTO_SIZE,
          fit: 'cover',
          position: 'centre',
        })
        .toColourspace('srgb')
        // Sin withMetadata/keepMetadata: no se escribe EXIF, XMP, IPTC ni ICC.
        .webp({ quality: WORKER_PHOTO_QUALITY })
        .toBuffer();
    } catch (error) {
      throw invalidImage(error);
    }
  }

  private async findOwnProfileId(userId: string): Promise<string> {
    const profile = await this.prisma.workerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) {
      throw notFound();
    }
    return profile.id;
  }

  private async open(
    profile: { photoKey: string | null; photoSizeBytes: number | null } | null,
  ): Promise<PhotoDownload> {
    if (!profile?.photoKey || !profile.photoSizeBytes) {
      throw new NotFoundException('El trabajador no tiene foto');
    }
    return {
      stream: await this.storage.read(profile.photoKey),
      mimeType: 'image/webp',
      sizeBytes: profile.photoSizeBytes,
    };
  }
}

function notFound(): NotFoundException {
  return new NotFoundException('No tiene un perfil de trabajador');
}

function invalidImage(error: unknown): BadRequestException {
  const message = error instanceof Error ? error.message : '';
  if (/pixel limit/i.test(message)) {
    return new BadRequestException(
      `La imagen supera el máximo de ${WORKER_PHOTO_MAX_PIXELS / 1_000_000} megapíxeles`,
    );
  }
  return new BadRequestException(
    'El archivo no es una imagen válida o está dañado',
  );
}
