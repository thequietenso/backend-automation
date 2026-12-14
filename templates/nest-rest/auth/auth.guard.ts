import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrincipalProvider } from './principal.provider.js';
import { PUBLIC } from './metadata.js';
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly principal: PrincipalProvider, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()]) === true) return true;
    const request = context.switchToHttp().getRequest();
    request.currentSubject = await this.principal.requireSubject(request);
    return true;
  }
}
