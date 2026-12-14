import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
// Fixture-only custom header auth. Runtime values are supplied only by the disposable test.
@Injectable()
export class EntryGate implements CanActivate {
 canActivate(context: ExecutionContext) {
  const req=context.switchToHttp().getRequest();
  const expected=process.env.REPAIR_FIXTURE_TOKEN, supplied=req.headers['x-existing-session'];
  if(!expected || typeof supplied!=='string' || Buffer.byteLength(supplied)!==Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(supplied),Buffer.from(expected))) throw new UnauthorizedException();
  req.user={id:process.env.REPAIR_FIXTURE_OWNER}; return true;
 }
}
