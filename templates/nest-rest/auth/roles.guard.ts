import { ForbiddenException, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth.service.js';
import { PUBLIC, ROLE_POLICY } from './metadata.js';
import type { AuthRequest } from './principal.provider.js';
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()]) === true) return true;
    const roles = this.reflector.getAllAndOverride<string[]>(ROLE_POLICY, [context.getHandler(), context.getClass()]);
    if (!roles) return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (!request.currentSubject) throw new UnauthorizedException('Authentication failed');
    const user = await this.auth.currentAccount(request.currentSubject);
    if (!roles.includes(user.role)) throw new ForbiddenException('Permission denied');
    return true;
  }
}
