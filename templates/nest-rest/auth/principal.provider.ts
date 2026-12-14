import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service.js';
export interface AuthRequest { headers?: Record<string, string | string[] | undefined>; currentSubject?: string; currentSession?: string }
@Injectable()
export class PrincipalProvider {
  constructor(private readonly auth: AuthService) {}
  async requireSubject(request: AuthRequest): Promise<string> {
    const header = request.headers?.authorization;
    if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_.-]+$/.test(header) || header.length > 4096) throw new UnauthorizedException('Authentication failed');
    const principal = await this.auth.authenticate(header.slice(7));
    request.currentSubject = principal.sub; request.currentSession = principal.sid;
    return principal.sub;
  }
}
