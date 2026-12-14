import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { CheckDefinition } from '../contracts/evidence.js';
import type { BackendSpec } from '../contracts/spec.js';
import { canonicalJson, digestSpec } from '../spec/render.js';

const toolRoot=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const registered=new WeakMap<CheckDefinition,{fingerprint:string;specDigest:string;command:{executable:string;argv:string[];workingDirectory:string}}>();
/** Trusted registry call sites only. This is provenance, not execution authority.
 * Arbitrary/legacy definitions are never reconstructed heuristically from argv. */
export function registerCheck(check:CheckDefinition,spec:BackendSpec):CheckDefinition {
  const replacements=[
    [pathToFileURL(spec.targetRoot).href,'file://TARGET_ROOT'],[pathToFileURL(toolRoot).href,'file://TOOL_ROOT'],
    [JSON.stringify(spec.targetRoot).slice(1,-1),'TARGET_ROOT'],[JSON.stringify(toolRoot).slice(1,-1),'TOOL_ROOT'],
    [spec.targetRoot,'TARGET_ROOT'],[toolRoot,'TOOL_ROOT'],
  ].sort((a,b)=>b[0]!.length-a[0]!.length);
  const symbolic=(value:string)=>{for(const [path,label] of replacements)value=value.replaceAll(path!,label!);return value;};
  const argv=check.argv.map((arg,index)=>arg===JSON.stringify(spec)?`SPEC_JSON_SHA256:${digestSpec(spec)}`
    :index===0&&['install','npm-toolchain'].includes(check.id)?'NPM_CLI':symbolic(arg));
  registered.set(check,{fingerprint:hash(canonicalJson(check)),specDigest:digestSpec(spec),command:{
    executable:check.executable===process.execPath?'NODE':symbolic(check.executable),argv,workingDirectory:symbolic(check.workingDirectory)}});
  return check;
}
export function registeredIntent(check:CheckDefinition){
  const entry=registered.get(check);
  return entry?.fingerprint===hash(canonicalJson(check))?structuredClone(entry):undefined;
}
/** Full local tool source, emitted code, templates and package controls. No Git/host paths
 * or ambient environment values. No mutable cache: continuation must bind current bytes. */
export async function toolIdentity():Promise<{name:string;version:string;node:string;digest:string;inputs:Record<string,string>}> {
  const inputs:Record<string,string>={};
  let bytes=0;
  const visit=async(path:string):Promise<void>=>{
    const stat=await lstat(join(toolRoot,path));
    if(stat.isDirectory()){
      for(const name of (await readdir(join(toolRoot,path))).sort())await visit(path+'/'+name);
    }else{
      if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024||Object.keys(inputs).length>=4096)throw new Error('Unsafe tool source');
      const content=await readFile(join(toolRoot,path));bytes+=content.length;
      if(bytes>32*1024*1024)throw new Error('Tool source bound');
      inputs[path]=hash(content);
    }
  };
  for(const path of ['src','dist','templates','package.json','package-lock.json','tsconfig.json'])await visit(path);
  const pkg=JSON.parse(await readFile(join(toolRoot,'package.json'),'utf8')) as {name:string;version:string};
  return {name:pkg.name,version:pkg.version,node:process.version,digest:hash(canonicalJson(inputs)),inputs};
}
