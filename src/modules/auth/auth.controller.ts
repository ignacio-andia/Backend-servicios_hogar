import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ExtractJwt } from 'passport-jwt';
import type { PublicUser } from '../users/users.service.js';
import { AuthResponse, AuthService } from './auth.service.js';
import { Auth } from './decorators/auth.decorator.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { AuthRateLimiter } from './rate-limit/auth-rate-limiter.js';
import { TooManyAttemptsFilter } from './rate-limit/too-many-attempts.filter.js';
import type { JwtPayload } from './strategies/jwt.strategy.js';
import { TokenRevocationService } from './token-revocation.service.js';

const bearerToken = ExtractJwt.fromAuthHeaderAsBearerToken();

// Registro y login limitan los intentos abusivos (429 con Retry-After).
@Controller('auth')
@UseFilters(TooManyAttemptsFilter)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly limiter: AuthRateLimiter,
    private readonly jwt: JwtService,
    private readonly revocations: TokenRevocationService,
  ) {}

  @Post('register')
  register(@Body() dto: RegisterDto, @Ip() ip: string): Promise<AuthResponse> {
    return this.limiter.register(ip, () => this.authService.register(dto));
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto, @Ip() ip: string): Promise<AuthResponse> {
    return this.limiter.login(ip, dto.email, () => this.authService.login(dto));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: PublicUser): PublicUser {
    return user;
  }

  /**
   * RF-01 (CU-01 A3): cierra la sesion del token usado en esta peticion. Desde
   * ese momento el token responde 401 aunque no haya vencido. Las sesiones de
   * otros dispositivos siguen abiertas. Un token emitido antes de esta version
   * (sin `jti`) no se puede cerrar en el servidor: vence solo.
   */
  @Post('logout')
  @Auth()
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentUser() user: PublicUser,
    @Req() request: Request,
  ): Promise<void> {
    // El guard ya verifico la firma y el vencimiento de este mismo token.
    const payload = this.jwt.decode<JwtPayload | null>(
      bearerToken(request) ?? '',
    );
    if (typeof payload?.jti === 'string' && typeof payload.exp === 'number') {
      await this.revocations.revoke(user.id, {
        jti: payload.jti,
        exp: payload.exp,
      });
    }
  }
}
