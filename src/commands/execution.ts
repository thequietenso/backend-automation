import { access, realpath, lstat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import semver from 'semver';
import type { BackendSpec } from '../contracts/spec.js';
import type { CheckDefinition, CheckResult } from '../contracts/evidence.js';
import type { DependencyDecision } from '../contracts/dependencies.js';
import type { WorkspaceContext } from '../contracts/recipe.js';
import { fetchMetadataSet } from '../dependencies/registry.js';
import { resolveDependencies } from '../dependencies/resolve.js';
import { openWorkspace } from '../discovery/workspace.js';
import { inventoryProject } from '../discovery/inventory.js';
import { readRepairFile } from '../inspection/files.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { checkDigest } from '../execution/runner.js';
import { registerCheck, toolIdentity } from '../execution/manifest.js';
import { loadCheckpoint } from '../execution/checkpoint.js';
import { ExecutionStorage } from '../execution/storage.js';
import { sha256 } from '../generation/target.js';
import { canonicalJson, digestSpec } from '../spec/render.js';
import { approveReview } from './io.js';

export async function npmExecutable():Promise<string>{
  // A local executable path, made visible in the exact command review; never a spec string.
  for(const dir of (process.env.PATH??'').split(delimiter)){
    if(!dir.startsWith('/'))continue;
    const file=join(dir,'npm');
    try{await access(file);return await realpath(file);}catch{/* Try next PATH entry. */}
  }
  throw new Error('Local npm toolchain unavailable');
}
export async function dependencyEvidence(spec:BackendSpec):Promise<DependencyDecision>{
  if(!semver.satisfies(process.version,spec.runtime.node))throw new Error('Host Node does not match reviewed runtime');
  // The public workflow only installs/verifies the exact registered manifest/lock graph.
  // Static auth syntax is not package uncertainty, and still blocks runtime binding separately.
  await assertInstallControls(spec);
  const inventory=spec.mode==='inspect-and-complete'?await inventoryProject(await openWorkspace(spec.targetRoot)):undefined;
  const evidence=await fetchMetadataSet(spec.dependencySelection.packages.map(p=>p.name));
  const decision=resolveDependencies({spec,...(inventory?{existing:inventory.packages,inventoryUncertainties:[]}: {})},evidence);
  if(inventory)decision.observations.push('CLI package compatibility is scoped to byte-exact registered manifest/lock controls; source/auth uncertainties remain separate runtime obligations');
  return decision;
}
export async function currentContext(spec:BackendSpec):Promise<WorkspaceContext>{
  const context=await openWorkspace(spec.targetRoot);await inventoryProject(context);
  // Discovery intentionally excludes config-like names; execution must bind the controls it runs.
  for(const path of ['package.json','package-lock.json','tsconfig.json','prisma.config.ts'])
    context.baselineInputDigests[path]=sha256((await readRepairFile(spec.targetRoot,path)).content);
  return {...context,trustApproval:true,allowedOperations:['read','create','execute'],environmentClassification:'disposable',
    executionEnvironment:{PATH:process.env.PATH??''},executionSecrets:[]};
}
export async function assertInstallControls(spec:BackendSpec):Promise<void>{
  // npm prefers shrinkwrap over package-lock and reads project config independently.
  // Presence alone blocks; do not inspect possible runtime credentials in .npmrc.
  for(const path of ['npm-shrinkwrap.json','.npmrc']){
    try{await lstat(join(spec.targetRoot,path));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw new Error('Unsafe installation configuration override');}
    throw new Error('Unreviewed installation configuration override');
  }
  const plan=await postgresStableRecipe.prepare({...spec,mode:'create'});
  for(const op of plan.operations.filter(op=>['package.json','package-lock.json','tsconfig.json','prisma.config.ts','prisma/schema.prisma'].includes(op.path))){
    if(op.type!=='create'||(await readRepairFile(spec.targetRoot,op.path)).content!==op.content)throw new Error('Unsupported installation/build controls; no dependency/schema edits authorized');
  }
}
export async function executionReview(command:'install'|'verify',spec:BackendSpec,context:WorkspaceContext,definitions:CheckDefinition[],resume:boolean):Promise<WorkspaceContext>{
  for(const definition of definitions)registerCheck(definition,spec);
  const tool=await toolIdentity();
  const checkDigests=Object.fromEntries(definitions.map(d=>[d.id,checkDigest(d)]));
  const intent={command,specDigest:digestSpec(spec),root:spec.targetRoot,baseline:context.baselineInputDigests,checkDigests,
    acceptanceBinding:context.projectContractBinding?'project-contract-tested':'recipe-tested',
    environment:'helper-owned-disposable-only',tool,node:process.version,pathFingerprint:sha256(process.env.PATH??'')};
  const digest=sha256(canonicalJson(intent)),name=`${command}-workflow.json`;
  const old=await ExecutionStorage.open(spec.targetRoot,false);
  let saved:string|undefined;
  try{saved=await old?.read(name,1024*1024);}finally{await old?.close();}
  if(resume&&(!saved||canonicalJson(JSON.parse(saved))!==canonicalJson({version:1,intentDigest:digest})||(await loadCheckpoint(spec.targetRoot)).invalidated))throw new Error('Continuation inputs/target/environment/commands/source/evidence changed; re-review without --resume');
  await approveReview('Trust local target code execution (NOT a sandbox); exact commands; temporary helper DB only; .env and caller PG settings excluded',intent);
  await approveReview('Distinct execution and dependency lifecycle consent for these exact command definitions',{definitions,allowDependencyLifecycleScripts:true});
  const storage=await ExecutionStorage.open(spec.targetRoot,true);
  if(!storage)throw new Error('Workflow storage unavailable');
  try{await storage.atomicWrite(name,canonicalJson({version:1,intentDigest:digest}),true);}finally{await storage.close();}
  return {...context,executionApproval:{scope:'implement',checkDigests,allowDependencyLifecycleScripts:true}};
}
export async function actualPackages(spec:BackendSpec,npmVersion?:string):Promise<Record<string,string>>{
  const versions:Record<string,string>={};
  for(const p of spec.dependencySelection.packages){
    if(p.name==='npm'){if(npmVersion)versions.npm=npmVersion;continue;}
    const data=JSON.parse((await readRepairFile(spec.targetRoot,`node_modules/${p.name}/package.json`)).content) as {version:unknown};
    if(data.version!==p.version)throw new Error('Installed dependency differs from reviewed selection');
    versions[p.name]=p.version;
  }
  return versions;
}
export async function persistWorkflowReport(spec:BackendSpec,command:string,dependency:DependencyDecision,results:CheckResult[],extra:Record<string,unknown>={}):Promise<string>{
  const storage=await ExecutionStorage.open(spec.targetRoot,true);if(!storage)throw new Error('Workflow report storage unavailable');
  const name=`workflow-report-${randomUUID()}.json`;
  try{await storage.atomicWrite(name,JSON.stringify({command,recordedAt:new Date().toISOString(),node:process.version,
    dependencies:dependency,results,...extra},null,2)+'\n',false);}finally{await storage.close();}
  return `.backend-kit/${name}`;
}
