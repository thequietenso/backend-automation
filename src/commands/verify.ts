import { randomUUID } from 'node:crypto';
import type { CheckResult } from '../contracts/evidence.js';
import type { DisposableDatabase } from '../verification/postgres.js';
import { validateSpec } from '../spec/validate.js';
import { backendChecks, verifyBackend } from '../verification/checks.js';
import { renderCompletion } from '../verification/report.js';
import { supportedProductionInputs, prepareProjectBinding, approveProjectBinding } from '../verification/scope.js';
import { DisposableProvisioningError, startDisposablePostgres } from '../verification/postgres.js';
import { prepareMigration, migrationInputs } from '../database/plan.js';
import { approveMigration } from '../database/approval.js';
import { executeMigration } from '../database/execute.js';
import { ExecutionStorage } from '../execution/storage.js';
import { options, readJson, approveReview } from './io.js';
import { dependencyEvidence,currentContext,executionReview,actualPackages,persistWorkflowReport } from './execution.js';
export function prerequisiteBlock(id:string,summary:string):CheckResult{
  const at=new Date().toISOString();return {id,required:true,status:'blocked',startedAt:at,finishedAt:at,evidencePaths:[],summary};
}
export async function verifyCommand(args:string[]):Promise<void>{
  const flags=options(args,{spec:'string',disposable:'boolean',resume:'boolean','project-contract':'boolean'});
  if(flags.disposable!==true)throw new Error('Only explicit --disposable verification is supported; no user database');
  const spec=validateSpec(await readJson(flags.spec as string));
  const projectReview=flags['project-contract']===true?await prepareProjectBinding(spec):undefined;
  if(projectReview)await approveReview('Review complete project production source/control hashes and canonical adapter; fixed REST/PostgreSQL/non-browser JWT contract only; not npm test or arbitrary script authority',projectReview.intent);
  const projectContractBinding=projectReview?approveProjectBinding(spec,projectReview):undefined;
  const dependency=await dependencyEvidence(spec);
  const initial=await currentContext(spec);
  const context=await executionReview('verify',spec,{...initial,...(projectReview&&projectContractBinding?{baselineInputDigests:{...initial.baselineInputDigests,...projectReview.inputs},projectContractBinding}: {})},backendChecks(spec),flags.resume===true);
  const blockers:CheckResult[]=[];
  if(!dependency.metadataCompatible||dependency.status==='unavailable')blockers.push(prerequisiteBlock('dependency-metadata','Fresh registry compatibility/source evidence unavailable or blocked'));
  let versions:Record<string,string>|undefined;
  try{versions=await actualPackages(spec);}catch{blockers.push(prerequisiteBlock('installed-dependencies','Actual installed packages unavailable or differ from reviewed versions'));}
  const production=await supportedProductionInputs(spec,projectContractBinding);
  if(!production)blockers.push(prerequisiteBlock('production-binding','Production inputs changed or no reviewed recipe/project contract binding; Unfamiliar/custom auth is not certified'));
  let db:DisposableDatabase|undefined,migration:CheckResult|undefined,results:CheckResult[]=[];
  let cleanup:Record<string,unknown>={status:'not-provisioned'};
  try{
    if(!blockers.length){
      const sql=await migrationInputs(spec);
      await approveReview('Provision ONE fresh helper-owned loopback PostgreSQL; review initial SQL and synthetic account/role/resource fixtures (including subset-only records, parent graphs and invariant boundary rows); execute HTTP/native auth acceptance and remove exact owned container; never read .env/user DB',{scope:'helper-fixture-only',operations:sql.operations});
      try{
        db=await startDisposablePostgres();
        const migrationContext={...context,disposableDatabase:db};
        const plan=await prepareMigration(spec,migrationContext);
        await approveReview('Exact live helper-only migration plan; approval issued and consumed in this process',plan);
        migration=await executeMigration(plan,approveMigration(plan,'disposable'));
        if(migration.status!=='passed')blockers.push(prerequisiteBlock('migration-prerequisite','Reviewed helper migration did not pass'));
      }catch(error){
        blockers.push(prerequisiteBlock('database-prerequisite','Helper database provisioning/migration unavailable or review declined; no user DB fallback'));
        if(error instanceof DisposableProvisioningError){
          cleanup={...error.outcome};
          if(error.outcome.status==='cleanup-unconfirmed')
            blockers.push(prerequisiteBlock('database-cleanup','Owned helper cleanup unconfirmed; operator recovery required; backend remains incomplete'));
        }
      }
    }
    results=await verifyBackend(spec,{...context,...(db&&migration?.status==='passed'?{disposableDatabase:db}:{})});
  }finally{
    if(db){
      try{await db.cleanup();if(await db.isRunning())throw new Error();cleanup={status:'cleanup-confirmed',identity:db.identity,running:false};}
      catch{cleanup={status:'cleanup-unconfirmed',identity:db.identity};blockers.push(prerequisiteBlock('database-cleanup','Owned helper cleanup unconfirmed; operator recovery required; backend remains incomplete'));}
    }
  }
  results.push(...blockers);
  const rendered=renderCompletion(results);
  const storage=await ExecutionStorage.open(spec.targetRoot,true);if(!storage)throw new Error('Final report unavailable');
  const name=`completion-${randomUUID()}.md`;
  try{await storage.atomicWrite(name,rendered.markdown,false);}finally{await storage.close();}
  const report=await persistWorkflowReport(spec,'verify',dependency,results,{acceptanceBinding:projectReview?'project-contract-tested':'recipe-tested',actualPackages:versions??{},cleanup,migration,complete:rendered.complete,completionReportPath:`.backend-kit/${name}`});
  process.stdout.write(rendered.markdown);
  console.log(JSON.stringify({results,report,cleanup:cleanup.status}));
  if(!rendered.complete)process.exitCode=1;
}
