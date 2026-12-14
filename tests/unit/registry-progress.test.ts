import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fetchMetadata} from '../../src/dependencies/registry.js';
const encoder=new TextEncoder();
const valid=JSON.stringify({name:'prisma','dist-tags':{latest:'1.0.0'},versions:{'1.0.0':{version:'1.0.0'}}});
beforeEach(()=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']});
 // Also virtualize the OLD client's native timeout, so RED needs no wall-clock sleep.
 vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{const c=new AbortController();setTimeout(()=>c.abort(new DOMException('Private timeout','TimeoutError')),ms);return c.signal;});
});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
function transport(delays:number[],neverClose=false){
 let signal:AbortSignal|undefined,response:Response|undefined,cancelled=0,reads=0;
 vi.stubGlobal('fetch',async(_url:string,options:RequestInit)=>{
  signal=options.signal!;
  const stream=new ReadableStream<Uint8Array>({
   async pull(c){
    const delay=delays[reads];if(delay===undefined){if(!neverClose)c.close();else await new Promise(()=>{});return;}
    const index=reads++;await new Promise(r=>setTimeout(r,delay));
    c.enqueue(encoder.encode(index===0?valid:' '));
   },cancel(){cancelled++;},
  });
  response=new Response(stream);return response;
 });
 return {signal:()=>signal,response:()=>response,cancelled:()=>cancelled};
}
async function elapsed(ms:number,promise:ReturnType<typeof fetchMetadata>){
 let settled=false;void promise.then(()=>{settled=true;});
 await vi.advanceTimersByTimeAsync(ms);expect(settled,'bounded client must settle even if transport ignores abort').toBe(true);
 return promise;
}
it('bounds headers independently and aborts a transport ignoring its signal',async()=>{
 let signal:AbortSignal|undefined;
 vi.stubGlobal('fetch',(_u:string,o:RequestInit)=>{signal=o.signal!;return new Promise(()=>{});});
 const result=await elapsed(15000,fetchMetadata('prisma'));
 expect(result).toMatchObject({status:'unavailable',diagnostic:{stage:'request',failure:'deadline',deadlineKind:'headers',elapsedMs:15000,bytes:0}});
 expect(signal!.aborted).toBe(true);expect(vi.getTimerCount()).toBe(0);
});
it('bounds idle body stalls, cancels reader and clears all timers',async()=>{
 const t=transport([1],true),promise=fetchMetadata('prisma');
 const result=await elapsed(15001,promise);
 expect(result).toMatchObject({status:'unavailable',diagnostic:{stage:'body',failure:'deadline',deadlineKind:'idle',httpStatus:200,bytes:encoder.encode(valid).length}});
 expect(t.signal()!.aborted).toBe(true);expect(t.response()!.body!.locked).toBe(false);expect(vi.getTimerCount()).toBe(0);
});
it('accepts healthy progressing body beyond former 15 second wall clock',async()=>{
 const t=transport([10000,10000,10000,10000]),promise=fetchMetadata('prisma');
 const result=await elapsed(40001,promise);
 expect(result).toMatchObject({status:'available',diagnostic:{stage:'complete',failure:'none',elapsedMs:40000},versions:[{version:'1.0.0'}]});
 expect(t.response()!.body!.locked).toBe(false);expect(t.signal()!.aborted).toBe(true);expect(vi.getTimerCount()).toBe(0);
});
it('enforces hard total despite continuing positive-byte progress',async()=>{
 const t=transport(Array(20).fill(10000)),promise=fetchMetadata('prisma');
 const result=await elapsed(60000,promise);
 expect(result).toMatchObject({status:'unavailable',diagnostic:{stage:'body',failure:'deadline',deadlineKind:'total',elapsedMs:60000}});
 expect(t.signal()!.aborted).toBe(true);expect(t.response()!.body!.locked).toBe(false);
});
it('does not treat empty chunks as byte progress',async()=>{
 let signal:AbortSignal|undefined;vi.stubGlobal('fetch',async(_u:string,o:RequestInit)=>{signal=o.signal!;return new Response(new ReadableStream({async pull(c){await new Promise(r=>setTimeout(r,1000));if(!signal!.aborted)c.enqueue(new Uint8Array());}}));});
 const result=await elapsed(15000,fetchMetadata('prisma'));
 expect(result).toMatchObject({status:'unavailable',diagnostic:{failure:'deadline',deadlineKind:'idle',bytes:0}});
});
it('byte cap aborts and cancels without publishing arbitrary payload/error text',async()=>{
 let response:Response|undefined,signal:AbortSignal|undefined,cancelled=0;
 vi.stubGlobal('fetch',async(_u:string,o:RequestInit)=>{
  signal=o.signal!;response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(64*1024*1024+1));},cancel(){cancelled++;}}));return response;
 });
 const result=await elapsed(1,fetchMetadata('prisma'));
 expect(result).toMatchObject({status:'unavailable',diagnostic:{failure:'size',httpStatus:200,bytes:64*1024*1024+1}});
 expect(signal!.aborted).toBe(true);expect(cancelled).toBe(1);expect(response!.body!.locked).toBe(false);expect(vi.getTimerCount()).toBe(0);
});
it('arbitrary request exception stays request, not a tool-owned timeout',async()=>{
 vi.stubGlobal('fetch',async()=>{throw new Error('Private URL and secret TimeoutError');});
 const result=await elapsed(1,fetchMetadata('prisma'));
 expect(result).toMatchObject({status:'unavailable',diagnostic:{failure:'request'}});expect(result.diagnostic).not.toHaveProperty('deadlineKind');
 expect(JSON.stringify(result)).not.toMatch(/Private|secret|TimeoutError/);expect(vi.getTimerCount()).toBe(0);
});
