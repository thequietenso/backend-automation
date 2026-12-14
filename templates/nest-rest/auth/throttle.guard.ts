import { HttpException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { authPolicy } from './policy.js';
/** Local single-process fixture. No forwarded-header trust; distributed deployments need shared storage. */
@Injectable()
export class AuthThrottleGuard implements CanActivate {
  private readonly attempts = new Map<string, { count: number; until: number }>();
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ socket: { remoteAddress?: string } }>();
    const key = request.socket.remoteAddress ?? 'unknown', now = Date.now();
    for (const [ip, record] of this.attempts) if (record.until <= now) this.attempts.delete(ip);
    let record = this.attempts.get(key);
    if (!record) {
      if (this.attempts.size >= 10000) throw new HttpException('Too many attempts', 429);
      record = { count: 0, until: now + authPolicy.throttle.windowSeconds * 1000 }; this.attempts.set(key, record);
    }
    if (++record.count > authPolicy.throttle.limit) throw new HttpException('Too many attempts', 429);
    return true;
  }
}
