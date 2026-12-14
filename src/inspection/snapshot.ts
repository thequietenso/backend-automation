import { randomUUID } from 'node:crypto';
import type { ChangeSet, WorkspaceContext } from '../contracts/recipe.js';
import type { RepairBackup } from '../contracts/repair.js';
import { validateRepair } from './changes.js';
import { assertRepairBaseline, assertRepairEvidence, assertRepairWorkspace, readRepairFile } from './files.js';
import { ExecutionStorage } from '../execution/storage.js';
import { planDigest, sha256 } from '../generation/target.js';
import { canonicalJson } from '../spec/render.js';

/** Preimage backup of all mutation targets, not a whole-project/DB backup. No rollback API. */
export async function snapshotRepair(value: ChangeSet, workspace: WorkspaceContext): Promise<RepairBackup> {
  const plan=structuredClone(value), context=structuredClone(workspace);
  validateRepair(plan); assertRepairWorkspace(plan,context); await assertRepairEvidence(plan);
  const files:Record<string,{content:string;mode:number}>={};let bytes=0;
  for(const path of plan.affectedPaths) {
    const file=await readRepairFile(plan.targetRoot,path);bytes+=Buffer.byteLength(file.content);
    if(sha256(file.content)!==plan.expectedInputDigests[path]||bytes>16*1024*1024) throw new Error('Snapshot input baseline changed or exceeds limit');
    files[path]=file;
  }
  const text=canonicalJson({version:1,changeSetDigest:planDigest(plan),targetRoot:plan.targetRoot,baseline:plan.expectedInputDigests,files});
  if(Buffer.byteLength(text)>24*1024*1024) throw new Error('Snapshot exceeds limit');
  const storage=await ExecutionStorage.open(plan.targetRoot,true);
  if(!storage)throw new Error('Snapshot storage unavailable');
  try {
    const name=`repair-backup-${randomUUID()}.json`;
    await storage.atomicWrite(name,text,false);
    if(await storage.read(name,24*1024*1024)!==text)throw new Error('Backup verification failed');
    await assertRepairBaseline(plan.targetRoot,plan.expectedInputDigests);
    return {path:'.backend-kit/'+name,digest:sha256(text),changeSetDigest:planDigest(plan)};
  } finally {await storage.close();}
}
export async function verifyRepairBackup(plan: ChangeSet, context: WorkspaceContext, storage: ExecutionStorage): Promise<void> {
  const backup=context.repairBackup;
  if(!backup||backup.changeSetDigest!==planDigest(plan)||!/^\.backend-kit\/repair-backup-[a-f0-9-]+\.json$/.test(backup.path)) throw new Error('Verified repair backup/snapshot required');
  const text=await storage.read(backup.path.slice('.backend-kit/'.length),24*1024*1024);
  if(!text||sha256(text)!==backup.digest)throw new Error('Repair backup snapshot changed');
  try {
    const saved=JSON.parse(text) as {version:number;changeSetDigest:string;targetRoot:string;baseline:Record<string,string>;files:Record<string,{content:string;mode:number}>};
    if(saved.version!==1||saved.changeSetDigest!==planDigest(plan)||saved.targetRoot!==plan.targetRoot
      ||canonicalJson(saved.baseline)!==canonicalJson(plan.expectedInputDigests)
      ||canonicalJson(Object.keys(saved.files).sort())!==canonicalJson([...plan.affectedPaths].sort())) throw new Error();
    for(const path of plan.affectedPaths) if(sha256(saved.files[path]!.content)!==plan.expectedInputDigests[path]) throw new Error();
  }catch {throw new Error('Repair backup snapshot invalid');}
}
