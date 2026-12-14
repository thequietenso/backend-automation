import { HttpException, type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
const codes: Record<number,string> = {400:'INVALID_INPUT',401:'UNAUTHENTICATED',403:'FORBIDDEN',404:'NOT_FOUND',409:'CONFLICT',503:'PERSISTENCE_UNAVAILABLE'};
export function failure(status: number, error=codes[status] ?? 'INTERNAL_ERROR'): never { throw new HttpException({statusCode:status,error},status); }
export function sanitize(error: unknown): never {
  if(error instanceof HttpException) {
    const response=error.getResponse();
    if(typeof response==='object' && response!==null && 'error' in response && typeof response.error==='string' && /^[A-Z_]+$/.test(response.error)) throw error;
    return failure(error.getStatus());
  }
  const code=typeof error==='object' && error!==null && 'code' in error ? error.code : undefined;
  if(code==='P2002') return failure(409,'UNIQUE_CONFLICT');
  if(code==='P2003') return failure(409,'RELATION_CONFLICT');
  if(code==='P2025') return failure(404);
  if(code==='P2034') return failure(409,'RETRY_CONFLICT');
  return failure(503);
}
@Catch()
export class ResourceBoundaryErrors implements ExceptionFilter {
  constructor(private readonly fallback:ExceptionFilter,private readonly prefixes:string[]) {}
  catch(error:unknown,host:ArgumentsHost):void {
    const path=host.switchToHttp().getRequest<{url:string}>().url.split('?')[0]!;
    if(this.prefixes.some(prefix=>path===prefix || path.startsWith(prefix+'/')))new ResourceErrors().catch(error,host);
    else this.fallback.catch(error,host);
  }
}
@Catch()
export class ResourceErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    try { sanitize(error); } catch(safe) {
      const e=safe as HttpException;
      host.switchToHttp().getResponse<{status(n:number):{json(body:unknown):void}}>().status(e.getStatus()).json(e.getResponse());
    }
  }
}
