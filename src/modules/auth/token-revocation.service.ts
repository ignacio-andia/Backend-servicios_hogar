import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Datos del token que se cierra, leidos del JWT ya verificado. */
export interface ClosedToken {
  jti: string;
  /** `exp` del JWT, en segundos desde 1970. */
  exp: number;
}

/**
 * RF-01 (CU-01 A3): «Cerrar sesion» invalida el token en el servidor. Un JWT
 * no se puede «borrar»: sigue siendo valido por su firma hasta que vence. Por
 * eso cada token lleva un `jti` aleatorio y, al cerrar la sesion, ese `jti` se
 * guarda hasta su vencimiento; JwtStrategy rechaza cualquier peticion con un
 * `jti` guardado. Solo se cierra el token usado: las sesiones abiertas en otros
 * dispositivos siguen activas.
 */
@Injectable()
export class TokenRevocationService {
  constructor(private readonly prisma: PrismaService) {}

  async revoke(userId: string, { jti, exp }: ClosedToken): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.revokedToken.createMany({
        data: [{ jti, userId, expiresAt: new Date(exp * 1000) }],
        // Cerrar dos veces el mismo token no es un error.
        skipDuplicates: true,
      }),
      // Los tokens vencidos ya se rechazan por su fecha: no hace falta guardarlos.
      this.prisma.revokedToken.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      }),
    ]);
  }

  async isRevoked(jti: string): Promise<boolean> {
    const row = await this.prisma.revokedToken.findUnique({
      where: { jti },
      select: { jti: true },
    });
    return row !== null;
  }
}
