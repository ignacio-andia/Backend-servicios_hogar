import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { photoStream } from './worker-profile.controller.js';
import { WorkerPhotoService } from './worker-photo.service.js';

/**
 * PUBLICO (RF-11, CU-11 paso 3): foto del perfil publico de un trabajador,
 * junto a `GET /api/workers/:workerId/public-profile`. Solo perfiles aprobados
 * de cuentas activas; cualquier otro caso responde 404.
 */
@Controller('workers')
export class WorkerPhotosController {
  constructor(private readonly photos: WorkerPhotoService) {}

  @Get(':workerId/photo')
  // Sin cache compartida: si el trabajador es suspendido, la foto deja de verse.
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  async publicPhoto(
    @Param('workerId', ParseUUIDPipe) workerId: string,
  ): Promise<StreamableFile> {
    return photoStream(await this.photos.openPublic(workerId));
  }
}
