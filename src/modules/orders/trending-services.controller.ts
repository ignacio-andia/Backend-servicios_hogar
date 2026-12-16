import { Controller, Get } from '@nestjs/common';
import {
  TrendingService,
  TrendingServicesService,
} from './trending-services.service.js';

/** Lectura publica (sin sesion), como los catalogos. */
@Controller('services')
export class TrendingServicesController {
  constructor(private readonly trending: TrendingServicesService) {}

  @Get('trending')
  findTrending(): Promise<TrendingService[]> {
    return this.trending.findTrending();
  }
}
