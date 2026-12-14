import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';
import { PrincipalProvider } from './principal.provider.js';
import { AuthGuard } from './auth.guard.js';
import { RolesGuard } from './roles.guard.js';
import { AuthThrottleGuard } from './throttle.guard.js';
@Global()
@Module({ imports: [PrismaModule], controllers: [AuthController], providers: [AuthService, SessionService, PrincipalProvider, AuthThrottleGuard,
  { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_GUARD, useClass: RolesGuard }], exports: [AuthService, PrincipalProvider] })
export class AuthModule {}
