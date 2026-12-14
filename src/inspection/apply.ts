import { z } from 'zod';
import type { ApplyResult, ChangeSet, WorkspaceContext } from '../contracts/recipe.js';
import { assertRepairApproved } from './changes.js';
import { assertRepairBaseline, assertRepairEvidence, assertRepairWorkspace, replaceRepairFile } from './files.js';
import { assertRepairIsolation } from './isolation.js';
import { verifyRepairBackup } from './snapshot.js';
import { ExecutionStorage } from '../execution/storage.js';
import { planDigest, sha256 } from '../generation/target.js';
import { canonicalJson } from '../spec/render.js';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const checkpointSchema=z.strictObject({version:z.literal(1),targetRoot:z.string(),specDigest:digest,changeSetDigest:digest,
  status:z.enum(['applying','applied']),outputBaseline:z.record(z.string(),digest)});

/** Before retiring CLI operation data, require the exact completed checkpoint AND its intact backup/output. */
export async function completedRepairCheckpoint(plan: ChangeSet, context: WorkspaceContext, storage: ExecutionStorage) {
  await verifyRepairBackup(plan,context,storage);
  const text=await storage.read('repair-checkpoint.json',1024*1024);
  if(text===undefined)throw new Error('Completed prior repair checkpoint required before new operation');
  const previous=checkpointSchema.parse(JSON.parse(text));
  const outputBaseline={...plan.expectedInputDigests};
  for(const op of plan.operations){
    if(op.type!=='patch')throw new Error('Repair supports only explicit existing-file patches');
    outputBaseline[op.path]=sha256(op.after);
  }
  const expected={version:1,targetRoot:plan.targetRoot,specDigest:plan.specDigest,changeSetDigest:planDigest(plan),status:'applied',outputBaseline};
  if(canonicalJson(previous)!==canonicalJson(expected))throw new Error('Prior repair checkpoint incomplete or changed; deliberate recovery required');
  await assertRepairBaseline(plan.targetRoot,outputBaseline);
  return previous;
}

/** Called only through the shared dispatcher. Scripts and databases are never touched. */
export async function applyRepair(plan: ChangeSet, receipt: unknown, context: WorkspaceContext): Promise<ApplyResult> {
  assertRepairApproved(plan,receipt);assertRepairWorkspace(plan,context);
  await assertRepairIsolation(plan.targetRoot);
  if(!context.repairBackup)throw new Error('Verified repair backup/snapshot required');
  const storage=await ExecutionStorage.open(plan.targetRoot,true);
  if(!storage)throw new Error('Repair storage unavailable');
  let unlock: (()=>Promise<void>)|undefined;
  try {
    unlock=await storage.lock('repair.lock');
    await verifyRepairBackup(plan,context,storage);
    const outputBaseline={...plan.expectedInputDigests};
    for(const op of plan.operations) {
      if(op.type!=='patch')throw new Error('Repair supports only explicit existing-file patches');
      outputBaseline[op.path]=sha256(op.after);
    }
    const next={version:1 as const,targetRoot:plan.targetRoot,specDigest:plan.specDigest,changeSetDigest:planDigest(plan),status:'applied' as const,outputBaseline};
    const text=await storage.read('repair-checkpoint.json',1024*1024);
    if(text!==undefined) {
      const previous=checkpointSchema.parse(JSON.parse(text));
      if(previous.status!=='applied'||previous.targetRoot!==plan.targetRoot) throw new Error('Interrupted repair checkpoint; deliberate recovery required, no automatic rollback');
      if(previous.changeSetDigest===planDigest(plan)) {
        if(canonicalJson(previous)!==canonicalJson(next))throw new Error('Repair checkpoint changed');
        await assertRepairBaseline(plan.targetRoot,outputBaseline);
        return {files:[],checkpoint:{path:'.backend-kit/repair-checkpoint.json',digest:planDigest(plan),status:'unchanged'}};
      }
      // New review may build on a previously applied repair, never on partial state or drift.
      await assertRepairBaseline(plan.targetRoot,previous.outputBaseline);
    }
    await assertRepairEvidence(plan);
    await storage.atomicWrite('repair-checkpoint.json',JSON.stringify({...next,status:'applying'})+'\n',true);
    for(const op of plan.operations) {
      if(op.type!=='patch')throw new Error('Repair refuses create operations');
      await storage.verify();
      await replaceRepairFile(plan.targetRoot,op.path,op.expectedInputDigest,op.after);
    }
    await assertRepairBaseline(plan.targetRoot,outputBaseline);await storage.verify();
    await storage.atomicWrite('repair-checkpoint.json',JSON.stringify(next)+'\n',true);
    return {files:[...plan.affectedPaths],checkpoint:{path:'.backend-kit/repair-checkpoint.json',digest:planDigest(plan),status:'applied'}};
  }finally{try{await unlock?.();}finally{await storage.close();}}
}
