import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
async function entryAt(path:string) {
  try{return await lstat(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
}
async function gitBacklink(path:string):Promise<string> {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=await file.stat();
    if(!info.isFile()||info.nlink!==1||info.size>4096)throw new Error('Ambiguous Git worktree backlink');
    const text=await file.readFile('utf8');
    if(!text.endsWith('\n')||text.slice(0,-1).includes('\n'))throw new Error('Ambiguous Git worktree backlink');
    return text.slice(0,-1);
  }finally{await file.close();}
}
/** Select/provision the isolated worktree BEFORE spec, inventory and review root binding.
 * Nested selections are refused, never silently promoted/rebound to an ancestor.
 * Discovery only stats ancestor markers; it never runs Git or target config/hooks there.
 * No checkout/stash/reset/add/commit and no project code is run by this gate.
 * Non-Git copies use the independently verified preimage snapshot instead.
 */
export async function assertRepairIsolation(root: string): Promise<void> {
  if(await realpath(root)!==root)throw new Error('Repair isolation requires the exact canonical root');
  const entry=await entryAt(join(root,'.git'));
  if(!entry) {
    // Walk to the filesystem root, ignoring Git ceilings/environment redirections.
    // Fail closed on bare-like layouts (including indirection) rather than treating
    // missing root-local .git or failed Git discovery as proof of non-Git status.
    for(let current=root;;current=dirname(current)) {
      if(await entryAt(join(current,'.git')))throw new Error('Nested Git repair requires selecting and reviewing the linked worktree root');
      if(await entryAt(join(current,'HEAD')) && (await entryAt(join(current,'objects'))
        ||await entryAt(join(current,'refs'))||await entryAt(join(current,'commondir'))))
        throw new Error('Bare or ambiguous Git repository cannot provide repair isolation');
      if(dirname(current)===current)return;
    }
  }
  if(!entry.isFile()||entry.nlink!==1)throw new Error('Git repair requires a separately selected linked worktree for isolation');
  try {
    const result=await exec('/bin/git',['--no-optional-locks','--no-replace-objects','-c','core.fsmonitor=false','-C',root,
      'rev-parse','--path-format=absolute','--git-dir','--git-common-dir','--show-toplevel','--is-inside-work-tree','--is-bare-repository'],
    // Deliberately do not inherit process.env: GIT_DIR/WORK_TREE/COMMON_DIR,
    // config injection, ceilings and executable helpers must not redirect proof.
    {env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},timeout:10000,maxBuffer:16384});
    const lines=result.stdout.trim().split('\n');
    if(lines.length!==5||lines[3]!=='true'||lines[4]!=='false'||await realpath(lines[2]!)!==root)throw new Error();
    const admin=await realpath(lines[0]!), common=await realpath(lines[1]!);
    if(admin===common||dirname(admin)!==join(common,'worktrees'))throw new Error();
    if(await realpath(await gitBacklink(join(admin,'gitdir')))!==join(root,'.git'))throw new Error();
  }catch{throw new Error('Git isolation must be a verified linked worktree selected before repair review');}
}
