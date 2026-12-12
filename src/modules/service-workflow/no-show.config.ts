import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readPositiveInt } from '../../common/config-values.js';

/**
 * RF-36: tolerancia de la inasistencia, definida por el docente en 30 minutos
 * despues de la hora de inicio acordada. Configurable con
 * NO_SHOW_TOLERANCE_MINUTES (1 a 1440). Un valor invalido detiene el arranque.
 */
@Injectable()
export class NoShowConfig {
  readonly toleranceMinutes: number;

  constructor(config: ConfigService) {
    this.toleranceMinutes = readPositiveInt(
      config,
      'NO_SHOW_TOLERANCE_MINUTES',
      30,
      { max: 1440 },
    );
  }
}