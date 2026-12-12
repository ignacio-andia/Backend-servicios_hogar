import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdministratorsController } from './administrators.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { getJwtExpiresIn, getJwtSecret, JWT_ALGORITHM } from './jwt.config.js';
import { AuthRateLimiter } from './rate-limit/auth-rate-limiter.js';
import { JwtStrategy } from './strategies/jwt.strategy.js';
import { TokenRevocationService } from './token-revocation.service.js';

@Module({
  imports: [
    PrismaModule,
    UsersModule,
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: getJwtSecret(config),
        signOptions: {
          algorithm: JWT_ALGORITHM,
          expiresIn: getJwtExpiresIn(config),
        },
        verifyOptions: { algorithms: [JWT_ALGORITHM] },
      }),
    }),
  ],
  controllers: [AuthController, AdministratorsController],
  providers: [
    AuthService,
    JwtStrategy,
    AuthRateLimiter,
    TokenRevocationService,
  ],
})
export class AuthModule {}
