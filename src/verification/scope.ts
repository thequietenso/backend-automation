import type { BackendSpec } from '../contracts/spec.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { outputDigests, sha256 } from '../generation/target.js';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readRepairFile } from '../inspection/files.js';
import { canonicalJson, digestSpec } from '../spec/render.js';
import { assertProjectImports } from './project-inputs.js';

export interface ProjectBindingReview {inputs:Record<string,string>;intent:{kind:'project-contract-tested';root:string;specDigest:string;inputs:Record<string,string>;adapter:{module:string;configure:string;client:string}}}
const bindings=new WeakMap<object,ProjectBindingReview>();
/** Canonical compiled exports are a small adapter, not a prescribed service/auth layout.
 * All application source/control/migration inputs are hashed before explicit fresh review.
 * Package/build/schema controls remain subject to the existing exact install guard. */
export async function prepareProjectBinding(spec:BackendSpec):Promise<ProjectBindingReview>{
  const inputs:Record<string,string>={},sources:Record<string,string>={};let total=0;
  const visit=async(path:string):Promise<void>=>{
    const stat=await lstat(join(spec.targetRoot,path));
    if(stat.isDirectory()){
      for(const name of (await readdir(join(spec.targetRoot,path))).sort()){

        if(name.startsWith('.'))throw new Error('Hidden production inputs require separate review');
        await visit(path+'/'+name);
      }
    }else{
      const file=await readRepairFile(spec.targetRoot,path);total+=Buffer.byteLength(file.content);
      if(total>16*1024*1024||Object.keys(inputs).length>=4096)throw new Error('Production binding exceeds input bounds');
      inputs[path]=sha256(file.content);sources[path]=file.content;
    }
  };
  for(const path of ['src','prisma','package.json','package-lock.json','tsconfig.json','prisma.config.ts'])await visit(path);
  const lock=JSON.parse(sources['package-lock.json']!) as {packages:Record<string,unknown>};
  const locked=new Set(Object.keys(lock.packages).filter(path=>path.startsWith('node_modules/')).map(path=>path.split('node_modules/').at(-1)!));
  for(const [path,content] of Object.entries(sources))if(path.startsWith('src/'))assertProjectImports(path,content,inputs,locked);
  if(!inputs['src/app.module.ts']||!inputs['src/configure-app.ts'])throw new Error('Project adapter requires canonical AppModule/configureApplication exports');
  return {inputs,intent:{kind:'project-contract-tested',root:spec.targetRoot,specDigest:digestSpec(spec),inputs,
    adapter:{module:'dist/app.module.js#AppModule',configure:'dist/configure-app.js#configureApplication',client:'dist/generated/prisma/client.js#PrismaClient'}}};
}
/** Trusted caller issues ONLY after human review. No persisted JSON can mint capability. */
export function approveProjectBinding(spec:BackendSpec,review:ProjectBindingReview):object{
  if(review.intent.root!==spec.targetRoot||review.intent.specDigest!==digestSpec(spec)||canonicalJson(review.inputs)!==canonicalJson(review.intent.inputs))throw new Error('Project binding review mismatch');
  const capability=Object.freeze({});bindings.set(capability,structuredClone(review));return capability;
}

/** Generation-profile feasibility only; real contract acceptance is never inferred here. */
export function ownershipScope(spec:BackendSpec): string | undefined {
  const business=spec.resources.filter(r=>r.kind==='business');
  if(!business.length)return 'Supported ownership acceptance requires a business resource';
  for(const r of business){
    if(!r.ownerField || r.fields.find(f=>f.name===r.primaryKey)?.type!=='uuid')return 'Supported ownership acceptance requires UUID identity and persisted owner';

  }
  return undefined;
}
/** Exact recipe or separately reviewed project source binding. Neither is auth proof
 * until the tool-owned HTTP/native/Prisma acceptance actually passes. */
export async function supportedProductionInputs(spec:BackendSpec,capability?:object):Promise<Record<string,string>|undefined>{
  try{
    if(capability){
      const reviewed=bindings.get(capability);
      if(!reviewed||reviewed.intent.specDigest!==digestSpec(spec)||reviewed.intent.root!==spec.targetRoot)return undefined;
      const current=await prepareProjectBinding(spec);
      return canonicalJson(current)===canonicalJson(reviewed)&&await inputsMatch(spec.targetRoot,reviewed.inputs)?{...reviewed.inputs}:undefined;
    }
    const plan=await postgresStableRecipe.prepare({...spec,mode:'create'});
    const all=outputDigests(plan);
    const inputs=Object.fromEntries(Object.entries(all).filter(([path])=>path.startsWith('src/')||path.startsWith('prisma/')||['package.json','package-lock.json','tsconfig.json','prisma.config.ts'].includes(path)));
    // One explicitly registered repair variant: a typed direct super forwarder.
    // It cannot replace auth, resource policy or the production persistence implementation.
    for(const r of spec.resources.filter(r=>r.kind==='business')){
      const folder=r.name.toLowerCase()+'s',path=`src/${folder}/${folder}.service.ts`;
      if(await inputsMatch(spec.targetRoot,{[path]:inputs[path]!}))continue;
      const op=plan.operations.find(op=>op.path===path);
      if(!op||op.type!=='create')return undefined;
      const forwarding=op.content.slice(0,-2)+' override findMany(subject:string,query:Record<string,unknown>={}) { return super.findMany(subject,query); }\n}\n';
      const digest=sha256(forwarding);
      if(!await inputsMatch(spec.targetRoot,{[path]:digest}))return undefined;
      inputs[path]=digest;
    }
    return await inputsMatch(spec.targetRoot,inputs)?inputs:undefined;
  }catch{return undefined;}
}
