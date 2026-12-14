import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { validateSpec } from '../spec/validate.js';
import { candidateRecipe } from '../dependencies/recipes.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { runCheck } from '../execution/runner.js';
import { readRepairFile } from '../inspection/files.js';
import type { CheckDefinition, CheckResult } from '../contracts/evidence.js';
import { options, readJson } from './io.js';
import { npmExecutable, dependencyEvidence, currentContext, assertInstallControls, executionReview, actualPackages, persistWorkflowReport } from './execution.js';
export async function installCommand(args:string[]):Promise<void>{
  const flags=options(args,{spec:'string',resume:'boolean'}),spec=validateSpec(await readJson(flags.spec as string));
  await assertInstallControls(spec);
  const dependency=await dependencyEvidence(spec);
  if(!dependency.metadataCompatible||dependency.status==='unavailable'){
    console.log(JSON.stringify({blocked:true,dependency}));
    throw new Error('Fresh dependency metadata unavailable/incompatible');
  }
  const npm=await npmExecutable();
  const globalConfig=`--globalconfig=${fileURLToPath(new URL('../../templates/npm-global.ini',import.meta.url))}`;
  const definitions:CheckDefinition[]=[
    {id:'npm-toolchain',executable:process.execPath,argv:[npm,'--userconfig=/dev/null',globalConfig,'--version'],workingDirectory:spec.targetRoot,environmentAllowlist:['PATH'],timeoutMs:10000,required:true,dependencyLifecycleScripts:false},
    {id:'install',executable:process.execPath,argv:[npm,'--userconfig=/dev/null',globalConfig,'ci','--ignore-scripts','--no-audit','--no-fund'],workingDirectory:spec.targetRoot,environmentAllowlist:['PATH'],timeoutMs:240000,required:true,dependencyLifecycleScripts:false},
    ...postgresStableRecipe.checks(spec).filter(d=>['scaffold-generate','scaffold-build'].includes(d.id)),
  ];
  console.log(JSON.stringify({selected:dependency.packages.map(p=>({name:p.name,version:p.version,source:p.registrySource,fetchedAt:p.fetchedAt})),node:process.version}));
  const context=await executionReview('install',spec,await currentContext(spec),definitions,flags.resume===true);
  const results:CheckResult[]=[];let npmVersion:string|undefined,versions:Record<string,string>|undefined;
  for(const definition of definitions){
    const result=await runCheck(definition,context);results.push(result);
    if(result.status!=='passed')break;
    if(definition.id==='npm-toolchain'){
      const evidence=JSON.parse((await readRepairFile(spec.targetRoot,result.evidencePaths[0]!)).content) as {stdout:string};
      npmVersion=evidence.stdout.trim();
      if(npmVersion!==candidateRecipe.packages.npm||!semver.satisfies(npmVersion,spec.runtime.npm))throw new Error('Local npm version differs from reviewed exact toolchain');
    }
  }
  if(results.length===definitions.length&&results.every(r=>r.status==='passed'))versions=await actualPackages(spec,npmVersion);
  const report=await persistWorkflowReport(spec,'install',dependency,results,{...(versions?{actualPackages:versions}:{}),npmVersion});
  console.log(JSON.stringify({results,report}));
  if(!versions)process.exitCode=1;
}
