import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChangeSet, WorkspaceContext } from '../contracts/recipe.js';
import type { ProjectInventory } from '../contracts/inventory.js';
import { analyzeGaps } from './analyze.js';
import { fdPath, openExecutionDirectory, safeRelative } from '../execution/storage.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { inventoryProject } from '../discovery/inventory.js';
import { openWorkspace } from '../discovery/workspace.js';
import { canonicalJson } from '../spec/render.js';
import { sha256 } from '../generation/target.js';

export function assertRepairWorkspace(plan: ChangeSet, context: WorkspaceContext): void {
  if(context.canonicalApprovedRoot!==plan.targetRoot||!['read','create','patch'].every(op=>context.allowedOperations.includes(op as 'read'|'create'|'patch'))
    ||!(context.trustApproval===true||context.isolationApproval===true)||!['disposable','development','test'].includes(context.environmentClassification)
    ||canonicalJson(context.baselineInputDigests)!==canonicalJson(plan.expectedInputDigests)) throw new Error('Repair authority, root or baseline missing');
}
export async function assertRepairBaseline(root: string, baseline: Record<string,string>): Promise<ProjectInventory> {
  const current=await inventoryProject(await openWorkspace(root));
  const observed=Object.fromEntries(current.files.map(f=>[f.path,f.digest]));
  if(canonicalJson(observed)!==canonicalJson(baseline)||!await inputsMatch(root,baseline)) throw new Error('Repair baseline inputs changed or unsafe; new review required');
  return current;
}
export async function assertRepairEvidence(plan: ChangeSet): Promise<void> {
  const current=await assertRepairBaseline(plan.targetRoot,plan.expectedInputDigests);
  if(canonicalJson(analyzeGaps(current,plan.sourceSpec))!==canonicalJson(plan.repair?.report))
    throw new Error('Repair report evidence differs from actual inventory; new review required');
}
/** Bounded, pinned, no-follow source access, preserving bytes and permissions in private backup. */
export async function readRepairFile(root: string, path: string): Promise<{content:string; mode:number}> {
  const parts=safeRelative(path), directory=await openExecutionDirectory(root,join(root,dirname(path)));
  let file;
  try {
    file=await open(`${fdPath(directory)}/${parts.at(-1)!}`,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const before=await file.stat();
    if(!before.isFile()||before.nlink!==1||before.dev!==(await directory.stat()).dev||before.size>1024*1024) throw new Error('Unsafe repair input');
    const buffer=Buffer.alloc(1024*1024+1); let length=0;
    while(length<buffer.length) {const r=await file.read(buffer,length,buffer.length-length,length); if(!r.bytesRead)break;length+=r.bytesRead;}
    const after=await file.stat(), bytes=buffer.subarray(0,length), content=bytes.toString('utf8');
    if(length>1024*1024||length!==before.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs
      ||!Buffer.from(content,'utf8').equals(bytes)||bytes.includes(0)) throw new Error('Changed or non-text repair input');
    return {content,mode:before.mode&0o777};
  } finally {await file?.close();await directory.close();}
}
/** Atomic same-parent replacement, never truncate a user file or follow a link. */
export async function replaceRepairFile(root: string,path:string,expected:string,replacement:string): Promise<void> {
  const directory=await openExecutionDirectory(root,join(root,dirname(path))), name=safeRelative(path).at(-1)!;
  const temporary=`.backend-kit-repair-${randomUUID()}`, target=`${fdPath(directory)}/${name}`, temp=`${fdPath(directory)}/${temporary}`;
  let output;
  try {
    const original=await lstat(target), source=await readRepairFile(root,path);
    if(sha256(source.content)!==expected||!original.isFile()||original.nlink!==1) throw new Error('Conflicting user edit or unsafe input');
    output=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,source.mode);
    await output.chmod(source.mode); await output.writeFile(replacement,'utf8');await output.sync();
    const current=await lstat(target);
    if(current.dev!==original.dev||current.ino!==original.ino||current.nlink!==1
      ||sha256((await readRepairFile(root,path)).content)!==expected) throw new Error('Conflicting user edit before replacement');
    await rename(temp,target);await directory.sync();
  } finally {
    await output?.close();
    try {await unlink(temp);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    await directory.close();
  }
}
