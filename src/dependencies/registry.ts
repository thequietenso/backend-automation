import { z } from 'zod';
import { valid } from 'semver';
import { packageNameSchema, type PackageMetadata, type RegistryDiagnostic, type RegistryEvidence } from '../contracts/dependencies.js';

export const registryUrl = (name:string):string => `https://registry.npmjs.org/${encodeURIComponent(name)}`;
const stringMap = z.record(z.string(),z.string().max(2048));
const rawVersion = z.object({
  name:z.string().optional(), version:z.string().refine(v => valid(v) === v),
  engines:stringMap.default({}), peerDependencies:stringMap.default({}), dependencies:stringMap.default({}),
  peerDependenciesMeta:z.record(z.string(),z.object({optional:z.boolean().optional()})).default({}),
  deprecated:z.union([z.string(),z.boolean()]).optional(),
});
const packument = z.object({name:packageNameSchema, 'dist-tags':stringMap, versions:z.record(z.string(),z.unknown())});
// Measured official @prisma/client: 38,212,814 bytes in 17,501ms, max body gap
// 473ms. Keep the former 15s headers/stall bound; allow positive-byte progress
// within a separate 60s hard lifetime (including parsing), never an unlimited stream.
export const REGISTRY_LIMITS=Object.freeze({maxBytes:64*1024*1024,headersMs:15000,idleMs:15000,totalMs:60000});

/** Single full-response lifetime at a time, no retries/cache or changed metadata contract.
 * Measurements of the same 16 official packuments showed parallel body deadlines while
 * serial retrieval completed. Queue wait does not consume an individual transport budget. */
export async function fetchMetadataSet(names: readonly string[]):Promise<RegistryEvidence[]> {
  const results:RegistryEvidence[]=[];
  for(const name of names) results.push(await fetchMetadata(name));
  return results;
}

/** Fixed official HTTPS GET only. Diagnostics contain tool enums/numbers, never errors/body text. */
export async function fetchMetadata(packageName:string):Promise<RegistryEvidence> {
  if (!packageNameSchema.safeParse(packageName).success) throw new Error('Invalid npm package name');
  const start=performance.now();
  const diagnostic:RegistryDiagnostic={stage:'request',failure:'none',bytes:0,elapsedMs:0};
  const result:RegistryEvidence={packageName,source:registryUrl(packageName),fetchedAt:new Date().toISOString(),status:'unavailable',distTags:{},versions:[],diagnostic};
  const finish=(failure:RegistryDiagnostic['failure']):RegistryEvidence=>{
    diagnostic.failure=failure;
    diagnostic.elapsedMs=Math.min(2147483647,Math.max(0,Math.round(performance.now()-start)));
    return result;
  };
  const controller=new AbortController();
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  const expire=(kind:NonNullable<RegistryDiagnostic['deadlineKind']>)=>{
    diagnostic.deadlineKind??=kind;
    controller.abort();
    return new DOMException('Registry deadline','TimeoutError');
  };
  let totalTimer:ReturnType<typeof setTimeout>;
  const totalExpiry=new Promise<never>((_resolve,reject)=>{totalTimer=setTimeout(()=>reject(expire('total')),REGISTRY_LIMITS.totalMs);});
  const deadline=()=>{if(performance.now()-start>=REGISTRY_LIMITS.totalMs)throw expire('total');};
  const bounded=async<T>(work:()=>Promise<T>,ms:number,kind:'headers'|'idle'):Promise<T>=>{
    if(ms<=0)throw expire(kind);
    let timer:ReturnType<typeof setTimeout>|undefined;
    const expiry=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(expire(kind)),Math.max(0,ms));});
    try{return await Promise.race([work(),expiry,totalExpiry]);}finally{clearTimeout(timer);}
  };
  try {
    const response=await bounded(()=>fetch(result.source,{method:'GET',redirect:'error',headers:{accept:'application/vnd.npm.install-v1+json'},signal:controller.signal}),REGISTRY_LIMITS.headersMs,'headers');
    diagnostic.stage='http';
    diagnostic.httpStatus=response.status;
    deadline();
    if(!response.ok){void response.body?.cancel().catch(()=>{});return finish('http');}
    diagnostic.stage='body';
    if(!response.body)return finish('body');
    reader=response.body.getReader();
    const chunks:Uint8Array[]=[];
    let idleUntil=performance.now()+REGISTRY_LIMITS.idleMs;
    while(true){
      const {done,value}=await bounded(()=>reader!.read(),idleUntil-performance.now(),'idle');
      deadline();
      if(done)break;
      diagnostic.bytes+=value.byteLength;
      if(diagnostic.bytes>REGISTRY_LIMITS.maxBytes)return finish('size');
      if(value.byteLength){chunks.push(value);idleUntil=performance.now()+REGISTRY_LIMITS.idleMs;}
    }
    diagnostic.stage='json';
    const json:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    deadline();
    diagnostic.stage='shape';
    const parsed=packument.safeParse(json);
    if(!parsed.success)return finish('shape');
    diagnostic.stage='identity';
    if(parsed.data.name!==packageName)return finish('identity');
    diagnostic.stage='versions';
    const versions:PackageMetadata[]=[];
    for(const [key,raw] of Object.entries(parsed.data.versions)){
      deadline();
      const item=rawVersion.safeParse(raw);
      if(!item.success || item.data.version!==key || (item.data.name && item.data.name!==packageName))continue;
      const metadata=item.data;
      versions.push({version:metadata.version,engines:metadata.engines,peerDependencies:metadata.peerDependencies,dependencies:metadata.dependencies,
        optionalPeers:Object.entries(metadata.peerDependenciesMeta).filter(([,v])=>v.optional===true).map(([name])=>name),deprecated:Boolean(metadata.deprecated)});
    }
    deadline();
    result.status='available';result.fetchedAt=new Date().toISOString();result.distTags=parsed.data['dist-tags'];result.versions=versions;
    diagnostic.stage='complete';return finish('none');
  }catch(error){
    if(diagnostic.deadlineKind || (error instanceof DOMException && error.name==='TimeoutError'))return finish('deadline');
    const failure=diagnostic.stage==='body'?'body':diagnostic.stage==='json'?'json':'request';
    return finish(failure);
  }finally{
    clearTimeout(totalTimer!);
    // Cancellation is initiated even for errors/caps. Do not let an uncooperative
    // cancel promise extend the finite client lifetime; native fetch is also aborted.
    if(reader){void reader.cancel().catch(()=>{});reader.releaseLock();}
    controller.abort();
  }
}
