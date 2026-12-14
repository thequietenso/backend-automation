import type { ChangeSet, WorkspaceContext } from '../contracts/recipe.js';
import type { ProposedPatch, RepairBackup } from '../contracts/repair.js';
import { validateSpec } from '../spec/validate.js';
import { canonicalJson } from '../spec/render.js';
import { openWorkspace } from '../discovery/workspace.js';
import { inventoryProject } from '../discovery/inventory.js';
import { analyzeGaps } from '../inspection/analyze.js';
import { planRepair, reviewRepair, renderRepairReview, approveRepair, snapshotRepair, validateRepair } from '../inspection/changes.js';
import { assertRepairIsolation } from '../inspection/isolation.js';
import { applyChangeSet } from '../generation/apply.js';
import { completedRepairCheckpoint } from '../inspection/apply.js';
import { ExecutionStorage } from '../execution/storage.js';
import { options, readJson, approveReview } from './io.js';

type RepairOperation = {plan:ChangeSet;backup:RepairBackup};
type RepairWorkflow = RepairOperation & {previousOperations?: (RepairOperation & {checkpoint:Awaited<ReturnType<typeof completedRepairCheckpoint>>})[]};
/** Saved plans are untrusted review data, never serialized write authority. */
async function continuation(root:string):Promise<RepairWorkflow|undefined>{
  const storage=await ExecutionStorage.open(root,false);
  try{
    const text=await storage?.read('repair-workflow.json',1024*1024);
    if(text===undefined)return undefined;
    const state=JSON.parse(text) as RepairWorkflow;
    validateRepair(state.plan);
    if(state.previousOperations!==undefined){
      if(!Array.isArray(state.previousOperations))throw new Error('Invalid repair history');
      for(const previous of state.previousOperations)validateRepair(previous.plan);
    }
    return state;
  }finally{await storage?.close();}
}
export async function repairCommand(args:string[]):Promise<void>{
  const flags=options(args,{spec:'string',patches:'string',plan:'boolean',resume:'boolean'});
  if(!flags.patches)throw new Error('Explicit --patches JSON required');
  const spec=validateSpec(await readJson(flags.spec as string));
  const proposals=await readJson(flags.patches as string) as ProposedPatch[];
  if(!Array.isArray(proposals))throw new Error('Explicit patch array required');
  const discovery=await openWorkspace(spec.targetRoot),inventory=await inventoryProject(discovery);
  const saved=await continuation(spec.targetRoot);
  if(flags.resume&&!saved)throw new Error('No resumable repair review data');
  const exactRepeat=saved!==undefined&&canonicalJson(saved.plan.sourceSpec)===canonicalJson(spec)
    &&canonicalJson(saved.plan.repair!.patches)===canonicalJson(proposals);
  if(flags.resume&&saved&&!exactRepeat)
    throw new Error('Changed continuation spec/target/content/scope needs new repair review');
  const plan=exactRepeat?saved!.plan:planRepair(analyzeGaps(inventory,spec),spec,proposals);
  const review=reviewRepair(plan,proposals.flatMap(p=>p.requirementIds));
  process.stdout.write(renderRepairReview(review));
  if(flags.plan)return;
  await assertRepairIsolation(spec.targetRoot);
  await approveReview('Exact repair review: complete replacements/spec/root/baseline/scopes; trust file writes + private target-preimage snapshot only (not a whole-project backup)',review);
  const context:WorkspaceContext={...discovery,trustApproval:true,allowedOperations:['read','create','patch'],
    baselineInputDigests:plan.expectedInputDigests,environmentClassification:spec.database.environment};
  let backup=exactRepeat?saved!.backup:undefined;
  if(!backup){
    const storage=await ExecutionStorage.open(spec.targetRoot,true);if(!storage)throw new Error('Repair state unavailable');
    let unlock:(()=>Promise<void>)|undefined;
    try{
      unlock=await storage.lock('repair.lock');
      const current=await continuation(spec.targetRoot);
      if(canonicalJson(current??null)!==canonicalJson(saved??null))throw new Error('Repair operation changed during review');
      const previousOperations=[...(saved?.previousOperations??[])];
      if(saved){
        const checkpoint=await completedRepairCheckpoint(saved.plan,{...context,repairBackup:saved.backup},storage);
        previousOperations.push({plan:saved.plan,backup:saved.backup,checkpoint});
      }
      backup=await snapshotRepair(plan,context);
      const text=canonicalJson({plan,backup,...(previousOperations.length?{previousOperations}:{})});
      if(Buffer.byteLength(text)>1024*1024)throw new Error('Repair operation history exceeds resumable state limit; evidence preserved');
      await storage.atomicWrite('repair-workflow.json',text,saved!==undefined);
    }finally{try{await unlock?.();}finally{await storage.close();}}
  }
  // Approval is issued only after this interactive review, in the applying process.
  const result=await applyChangeSet(plan,approveRepair(review),{...context,repairBackup:backup});
  console.log(JSON.stringify(result));
  console.log('Approved gap repair only; unfamiliar/custom authentication remains uncertain until supported scoped runtime acceptance');
}
