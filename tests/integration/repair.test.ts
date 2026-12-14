import { afterEach, expect, it } from 'vitest';
import { cp, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { assertRepairIsolation } from '../../src/inspection/isolation.js';
import { inventoryProject } from '../../src/discovery/inventory.js';
import { openWorkspace } from '../../src/discovery/workspace.js';
import { analyzeGaps } from '../../src/inspection/analyze.js';
import { validateSpec } from '../../src/spec/validate.js';
import { approveSpec } from '../../src/spec/approval.js';
import { applyChangeSet } from '../../src/generation/apply.js';
import { planCreate } from '../../src/generation/plan.js';
import { postgresStableRecipe } from '../../src/recipes/postgres-stable/index.js';
import { checkDigest, runCheck } from '../../src/execution/runner.js';
import { startDisposablePostgres, migrateDisposablePostgres } from '../../src/verification/postgres.js';
import type { CheckDefinition } from '../../src/contracts/evidence.js';
import { repairNpmArguments } from '../helpers/repair-npm.js';
// Dynamic import makes missing implementation an explicit RED assertion, not a module-load error.
const api = () => import('../../src/inspection/changes.js');
const exec = promisify(execFile), roots: string[] = [];
const git=(...args:string[])=>exec('/bin/git',['-c','core.hooksPath=/dev/null',...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
const fixture = resolve('fixtures/projects/repair-notes');
const requirement = 'resource.Note.list.behavior';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
async function setup(withGit = false) {
  await mkdir('.acceptance', {recursive:true});
  // Non-Git fixtures must actually be outside this checkout's ancestor Git boundary.
  const root = await mkdtemp(join(tmpdir(),'backend-repair-')); roots.push(root);
  await cp(fixture, root, {recursive:true});
  if (withGit) await git('init','--quiet',root);
  const spec = validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:root,mode:'inspect-and-complete'});
  const context = await openWorkspace(root), inventory = await inventoryProject(context);
  Object.assign(context,{trustApproval:true,allowedOperations:['read','create','patch'],environmentClassification:'disposable'});
  return { root,spec,context,report:analyzeGaps(inventory,spec) };
}
async function proposal(s: Awaited<ReturnType<typeof setup>>, replacement?: string) {
  const m = await api().catch(()=>undefined); expect(m, 'Exact repair API is required').toBeDefined();
  const path = 'src/odd/logic.ts';
  const patch = {path,expectedDigest:s.report.inventory.files.find(f=>f.path===path)!.digest,
    replacement:replacement ?? await readFile('tests/helpers/repair-logic.txt','utf8'),requirementIds:[requirement]};
  const plan = m!.planRepair(s.report,s.spec,[patch]);
  const review = m!.reviewRepair(plan,[requirement]);
  const receipt = m!.approveRepair(review);
  return {m:m!,plan,review,receipt,patch};
}
async function snap(root: string, prefix = ''): Promise<Record<string,string>> {
  const out: Record<string,string> = {};
  for (const e of await readdir(join(root,prefix),{withFileTypes:true})) {
    const path=prefix+e.name;
    if(e.isDirectory() && ['node_modules','dist','generated','.git'].includes(e.name)) continue;
    if (e.isDirectory()) Object.assign(out,await snap(root,path+'/'));
    else if (e.isFile()) out[path]=hash(await readFile(join(root,path),'utf8'));
  }
  return out;
}
// Includes Git metadata and empty directories: refusal must not create locks/checkpoints or alter bytes.
async function isolationTree(root:string, prefix=''):Promise<Record<string,string>> {
  const out:Record<string,string>={};
  for(const e of await readdir(join(root,prefix),{withFileTypes:true})) {
    const path=prefix+e.name;
    if(e.isDirectory()){out[path+'/']='directory';Object.assign(out,await isolationTree(root,path+'/'));}
    else out[path]=createHash('sha256').update(await readFile(join(root,path))).digest('hex');
  }
  return out;
}
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));},120000);
for(const linked of [false,true]) it(`rejects_nested_${linked?'linked_worktree':'primary_checkout'}_without_mutation`,async()=>{
  const source=await setup(true);
  await git('-C',source.root,'add','.');
  await git('-C',source.root,'-c','user.name=Fixture','-c','user.email=fixture@invalid','commit','--quiet','-m','fixture');
  let parent=source.root;
  if(linked){
    parent=await mkdtemp(join(tmpdir(),'backend-linked-'));roots.push(parent);
    await git('-C',source.root,'worktree','add','--detach',parent,'HEAD');
  }
  const root=join(parent,'packages/backend');await mkdir(root,{recursive:true});await cp(fixture,root,{recursive:true});
  const spec=validateSpec({...source.spec,targetRoot:root}), context=await openWorkspace(root);
  const report=analyzeGaps(await inventoryProject(context),spec);
  Object.assign(context,{trustApproval:true,allowedOperations:['read','create','patch'],environmentClassification:'disposable'});
  const {m,plan,receipt}=await proposal({root,spec,context,report});
  const repairBackup=await m.snapshotRepair(plan,context);
  const before=await isolationTree(parent), sourceBefore=await isolationTree(source.root);
  await expect(applyChangeSet(plan,receipt,{...context,repairBackup})).rejects.toThrow(/nested|worktree|isolation/i);
  expect(await isolationTree(parent)).toEqual(before);
  expect(await isolationTree(source.root)).toEqual(sourceBefore);
},60000);
it('rejects_bare_ancestor_and_ambiguous_git_indirection',async()=>{
  const bare=await mkdtemp(join(tmpdir(),'backend-bare-'));roots.push(bare);await git('init','--bare','--quiet',bare);
  const nested=join(bare,'backend');await mkdir(nested);
  const before=await isolationTree(bare);
  await expect(assertRepairIsolation(nested)).rejects.toThrow(/bare|isolation|worktree/i);
  expect(await isolationTree(bare)).toEqual(before);
  const s=await setup();await writeFile(join(s.root,'.git'),'gitdir: /nonexistent/ambiguous-repair-git\n');
  const ambiguous=await isolationTree(s.root);
  await expect(assertRepairIsolation(s.root)).rejects.toThrow(/isolation|worktree/i);
  expect(await isolationTree(s.root)).toEqual(ambiguous);
},60000);
it('ignores_external_git_redirection_and_requires_exact_canonical_root',async()=>{
  const plain=await setup(), primary=await setup(true);
  await git('-C',primary.root,'add','.');
  await git('-C',primary.root,'-c','user.name=Fixture','-c','user.email=fixture@invalid','commit','--quiet','-m','fixture');
  const linked=await mkdtemp(join(tmpdir(),'backend-env-linked-'));roots.push(linked);
  await git('-C',primary.root,'worktree','add','--detach',linked,'HEAD');
  const probe=join(primary.root,'execution-probe.sh'), marker=join(primary.root,'unexpected-execution');
  await writeFile(probe,`#!/bin/sh\nprintf executed > '${marker}'\n`,{mode:0o700});
  await git('-C',primary.root,'config','core.fsmonitor',probe);
  await git('-C',primary.root,'config','core.hooksPath',join(primary.root,'target-hooks'));
  await mkdir(join(primary.root,'target-hooks'));
  await writeFile(join(primary.root,'target-hooks','post-checkout'),await readFile(probe),{mode:0o700});
  const before=await isolationTree(primary.root), linkedBefore=await isolationTree(linked);
  const values={GIT_DIR:join(primary.root,'.git'),GIT_WORK_TREE:plain.root,GIT_CEILING_DIRECTORIES:primary.root,
    GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'core.bare',GIT_CONFIG_VALUE_0:'true',GIT_COMMON_DIR:join(primary.root,'.git')};
  const saved=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  try{
    Object.assign(process.env,values);
    await expect(assertRepairIsolation(plain.root)).resolves.toBeUndefined();
    await expect(assertRepairIsolation(linked)).resolves.toBeUndefined();
    expect(await isolationTree(primary.root)).toEqual(before);
    expect(await isolationTree(linked)).toEqual(linkedBefore);
    await expect(readFile(marker)).rejects.toThrow(/ENOENT/);
    await expect(assertRepairIsolation(primary.root)).rejects.toThrow(/isolation|worktree/i);
    const nested=join(primary.root,'nested');await mkdir(nested);
    await expect(assertRepairIsolation(nested)).rejects.toThrow(/nested|isolation|worktree/i);
  }finally{for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
  const alias=plain.root+'-alias';roots.push(alias);await symlink(plain.root,alias);
  await expect(assertRepairIsolation(alias)).rejects.toThrow(/canonical|isolation/i);
},60000);
it('repairs_placeholder_with_prisma_persistence', async()=>{
  const original = await snap(fixture), s = await setup();
  await proposal(s); // RED before expensive external setup.
  // The fixture uses the already registered schema/dependencies; repair changes no DB intent.
  const createSpec = validateSpec({...s.spec,mode:'create'});
  const supporting = await mkdtemp(resolve('.acceptance/repair-base-')); roots.push(supporting);
  const create = await planCreate(validateSpec({...createSpec,targetRoot:supporting}),postgresStableRecipe);
  await applyChangeSet(create,approveSpec(create.sourceSpec,'implement'),{...s.context,canonicalApprovedRoot:supporting,baselineInputDigests:{},allowedOperations:['read','create']});
  for(const path of ['package.json','package-lock.json','tsconfig.json','prisma.config.ts','prisma','src/prisma','src/environment.ts']) {
    await mkdir(join(s.root,path.includes('/')?path.slice(0,path.lastIndexOf('/')):''),{recursive:true});
    await cp(join(supporting,path),join(s.root,path),{recursive:true});
  }
  // Overlay the existing nonstandard layout, not recipe auth/routes.
  await cp(join(fixture,'src'),join(s.root,'src'),{recursive:true});
  const npm=await realpath(process.env.npm_execpath!);
  const run=async(args:string[],id:string)=>{
    const freshContext=await openWorkspace(s.root);await inventoryProject(freshContext);
    const check:CheckDefinition={id,executable:process.execPath,argv:repairNpmArguments(npm,args),workingDirectory:s.root,environmentAllowlist:['PATH'],timeoutMs:180000,required:true,dependencyLifecycleScripts:true};
    const result=await runCheck(check,{...s.context,baselineInputDigests:freshContext.baselineInputDigests,allowedOperations:['read','create','execute'],executionApproval:{scope:'implement',checkDigests:{[id]:checkDigest(check)},allowDependencyLifecycleScripts:true}});
    expect(result.status,JSON.stringify(result)).toBe('passed');
  };
  await run(['ci','--ignore-scripts','--no-audit','--no-fund'],'repair-install');
  await run(['run','build'],'repair-before-build');
  const fresh=await openWorkspace(s.root); s.report=analyzeGaps(await inventoryProject(fresh),s.spec); s.context.baselineInputDigests=fresh.baselineInputDigests;
  const before=await snap(s.root), {m,plan,receipt}=await proposal(s);
  const backup=await m.snapshotRepair(plan,s.context);
  await applyChangeSet(plan,receipt,{...s.context,repairBackup:backup});
  await run(['run','build'],'repair-after-build');
  const db=await startDisposablePostgres();
  try {
    await migrateDisposablePostgres(db,s.root,createSpec);
    const harness=await readFile('tests/helpers/repair-acceptance.mjs','utf8');
    await writeFile(join(s.root,'repair-acceptance.mjs'),harness);
    const freshContext=await openWorkspace(s.root);await inventoryProject(freshContext);
    freshContext.baselineInputDigests['repair-acceptance.mjs']=hash(harness);
    const check:CheckDefinition={id:'repair-postgres-regression',executable:process.execPath,argv:['--test','--test-reporter=tap','repair-acceptance.mjs'],workingDirectory:s.root,environmentAllowlist:['PATH','DATABASE_URL'],timeoutMs:60000,required:true,dependencyLifecycleScripts:true};
    const previous=process.env.DATABASE_URL;
    try {
      process.env.DATABASE_URL=db.connectionUrl;
      const result=await runCheck(check,{...s.context,baselineInputDigests:freshContext.baselineInputDigests,allowedOperations:['read','create','execute'],executionApproval:{scope:'implement',checkDigests:{[check.id]:checkDigest(check)},allowDependencyLifecycleScripts:true}});
      expect(result.status,JSON.stringify(result)).toBe('passed');
      const evidence=JSON.parse(await readFile(join(s.root,result.evidencePaths[0]!),'utf8'));
      expect(evidence.stdout).toContain('# fail 0');expect(evidence.stdout).toContain('# pass 1');
      await writeFile('.acceptance/repair-regression.json',JSON.stringify({database:db.identity,running:await db.isRunning(),check:result.status,stdout:evidence.stdout}));
    } finally {if(previous===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previous;}
  } finally {await db.cleanup(); expect(await db.isRunning()).toBe(false);await writeFile('.acceptance/repair-cleanup.json',JSON.stringify({database:db.identity,running:false}));}
  const after=await snap(s.root);
  for(const [path,digest] of Object.entries(before)) if(!path.startsWith('.backend-kit/')&&!path.startsWith('dist/')&&path!==plan.affectedPaths[0]) expect(after[path],path).toBe(digest);
  expect(await snap(fixture)).toEqual(original);
  expect(analyzeGaps(await inventoryProject(await openWorkspace(s.root)),s.spec).runtimeVerified).toBe(false);
},420000);
it('preserves_existing_auth_and_routes', async()=>{
  const source=await setup(true), originalProposal=await proposal(source);
  await expect(applyChangeSet(originalProposal.plan,originalProposal.receipt,{...source.context,repairBackup:await originalProposal.m.snapshotRepair(originalProposal.plan,source.context)})).rejects.toThrow(/worktree|isolation/i);
  await git('-C',source.root,'add','src','prisma','package.json','user-notes.txt');
  await git('-C',source.root,'-c','user.name=Fixture','-c','user.email=fixture@invalid','commit','--quiet','-m','disposable fixture baseline');
  await writeFile(join(source.root,'user-notes.txt'),'dirty source work retained');
  const sourceBefore=await snap(source.root);
  const isolated=await mkdtemp(resolve('.acceptance/repair-worktree-'));roots.push(isolated);
  await git('-C',source.root,'worktree','add','--detach',isolated,'HEAD');
  const spec=validateSpec({...source.spec,targetRoot:isolated}), context=await openWorkspace(isolated);
  const report=analyzeGaps(await inventoryProject(context),spec);
  Object.assign(context,{trustApproval:true,allowedOperations:['read','create','patch'],environmentClassification:'disposable'});
  const s={root:isolated,spec,context,report}, before=await snap(s.root), {m,plan,receipt}=await proposal(s);
  await writeFile(join(s.root,'user-draft.txt'),'uncommitted user work');
  await applyChangeSet(plan,receipt,{...s.context,repairBackup:await m.snapshotRepair(plan,s.context)});
  expect(await readFile(join(s.root,'user-draft.txt'),'utf8')).toBe('uncommitted user work');
  const after=await snap(s.root);
  for(const [path,digest] of Object.entries(before)) if(path!==plan.affectedPaths[0]) expect(after[path],path).toBe(digest);
  expect(plan.affectedPaths).toEqual(['src/odd/logic.ts']);
  expect(await snap(source.root)).toEqual(sourceBefore);
},60000);
it('does_not_upgrade_dependencies_without_scope', async()=>{
  const s=await setup(), {m,plan,patch,receipt,review}=await proposal(s);
  const oversized=structuredClone(s.report.inventory);
  oversized.files.push(...Array.from({length:4000},(_,i)=>({path:'additional/'+('a'.repeat(180))+i+'.ts',digest:'0'.repeat(64)})));
  expect(()=>m.planRepair(analyzeGaps(oversized,s.spec),s.spec,[patch])).toThrow(/baseline.*limit|limit.*baseline/i);
  expect(()=>m.planRepair(s.report,s.spec,[{...patch,path:'package.json',expectedDigest:s.report.inventory.files.find(f=>f.path==='package.json')!.digest,replacement:'{}'}])).toThrow(/scope|dependency|path/i);
  for(const id of ['resource.Note.list.authorization','spec.remaining-intent','stack.nestjs','resource.Note.list.route'])
    expect(()=>m.planRepair(s.report,s.spec,[{...patch,requirementIds:[id]}])).toThrow(/uncertain|scope|implemented/i);
  expect(()=>m.reviewRepair(plan,[])).toThrow(/scope/i);
  expect(m.renderRepairReview(review)).toContain(JSON.stringify(patch.replacement));
  expect(()=>m.approveRepair({...review,changeSetDigest:'0'.repeat(64)})).toThrow(/review/i);
  const revised=m.planRepair(s.report,s.spec,[{...patch,replacement:patch.replacement+'\n// another exact proposal'}]);
  await expect(applyChangeSet(revised,receipt,s.context)).rejects.toThrow(/approval/i);
  for(const changedReceipt of [{...receipt,targetRoot:'/other/root'},{...receipt,specDigest:'0'.repeat(64)},{...receipt,baselineDigest:'0'.repeat(64)},{...receipt,requirementIds:[]}])
    await expect(applyChangeSet(plan,changedReceipt,s.context)).rejects.toThrow(/approval/i);
  const fabricated=structuredClone(s.report.inventory);
  fabricated.signals.push({kind:'test',evidence:{path:patch.path,digest:patch.expectedDigest,line:1}});
  const forged=m.planRepair(analyzeGaps(fabricated,s.spec),s.spec,[patch]);
  await expect(m.snapshotRepair(forged,s.context)).rejects.toThrow(/evidence|inventory|report/i);
  const controllerPath='src/odd/feature.ts';
  expect(()=>m.planRepair(s.report,s.spec,[{...patch,path:controllerPath,expectedDigest:s.report.inventory.files.find(f=>f.path===controllerPath)!.digest,replacement:'export class Removed {}'}])).toThrow(/preserv|route|auth/i);
  const altered=structuredClone(plan); altered.operations[0]!.type==='patch' && (altered.operations[0]!.after+='\n// changed');
  await expect(applyChangeSet(altered,receipt,s.context)).rejects.toThrow(/intent|review|approval/i);
  await expect(applyChangeSet(plan,approveSpec(s.spec,'implement'),s.context)).rejects.toThrow(/approval|review/i);
},60000);
it('refuses_conflicting_user_edit', async()=>{
  const s=await setup(), {m,plan,receipt}=await proposal(s), backup=await m.snapshotRepair(plan,s.context);
  await writeFile(join(s.root,'src/odd/logic.ts'),'// user changed the handler');
  await expect(applyChangeSet(plan,receipt,{...s.context,repairBackup:backup})).rejects.toThrow(/baseline|input|conflict/i);
  expect(await readFile(join(s.root,'src/odd/logic.ts'),'utf8')).toBe('// user changed the handler');
},60000);
it('requires_backup_for_non_git', async()=>{
  const s=await setup(), {m,plan,receipt}=await proposal(s);
  await expect(applyChangeSet(plan,receipt,s.context)).rejects.toThrow(/backup|snapshot/i);
  const backup=await m.snapshotRepair(plan,s.context);
  const saved=await readFile(join(s.root,backup.path),'utf8');
  await writeFile(join(s.root,backup.path),saved+' ');
  await expect(applyChangeSet(plan,receipt,{...s.context,repairBackup:backup})).rejects.toThrow(/backup|snapshot/i);
},60000);
it('rejects_patch_outside_root', async()=>{
  const s=await setup(), {m,patch}=await proposal(s);
  for(const path of ['../escape.ts','/escape.ts','src/../escape.ts','src\\escape.ts','.backend-kit/x.ts','.git/hooks/x.ts'])
    expect(()=>m.planRepair(s.report,s.spec,[{...patch,path}])).toThrow(/path|scope|relative/i);
},60000);
for(const kind of ['symlink','hardlink','descendant-link'] as const) it(`rejects_isolated_${kind}_at_exact_guard_without_outside_mutation`, async()=>{
  const { replaceRepairFile }=await import('../../src/inspection/files.js');
  // A fresh fixture/approval per case; outside bytes and moved directories never enter inventory.
  const s=await setup(), {m,patch,plan,receipt}=await proposal(s);
  const backup=await m.snapshotRepair(plan,s.context), target=join(s.root,patch.path);
  const outsideRoot=await mkdtemp(join(tmpdir(),'backend-repair-outside-'));roots.push(outsideRoot);
  const outside=join(outsideRoot,'outside.ts'), before=await readFile(target);
  await writeFile(outside,before);
  const replacement=plan.operations[0]!.type==='patch'?plan.operations[0]!.after:'';
  if(kind==='descendant-link') {
    const dir=join(s.root,'src/odd'), moved=join(outsideRoot,'odd');
    await exec('/bin/mv',[dir,moved]);await symlink(moved,dir);
    // Proves the directory no-follow guard itself, not an unrelated added-file baseline.
    await expect(replaceRepairFile(s.root,patch.path,patch.expectedDigest,replacement)).rejects.toThrow('Unsafe execution directory');
    expect(await readFile(join(moved,'logic.ts'))).toEqual(before);
  } else {
    await rm(target);
    if(kind==='symlink')await symlink(outside,target);else await link(outside,target);
    const attempt=replaceRepairFile(s.root,patch.path,patch.expectedDigest,replacement);
    if(kind==='symlink')await expect(attempt).rejects.toMatchObject({code:'ELOOP'});
    else await expect(attempt).rejects.toThrow('Unsafe repair input');
  }
  await expect(applyChangeSet(plan,receipt,{...s.context,repairBackup:backup})).rejects.toThrow('Repair baseline inputs changed or unsafe; new review required');
  expect(await readFile(outside)).toEqual(before);
  expect(await readFile(target)).toEqual(before);
},60000);
it('second_run_is_noop', async()=>{
  const s=await setup(), {m,plan,receipt}=await proposal(s), context={...s.context,repairBackup:await m.snapshotRepair(plan,s.context)};
  expect((await applyChangeSet(plan,receipt,context)).checkpoint.status).toBe('applied');
  const before=await snap(s.root);
  const metadata=await stat(join(s.root,'src/odd/logic.ts'));
  expect(await applyChangeSet(plan,receipt,context)).toMatchObject({files:[],checkpoint:{status:'unchanged'}});
  expect(await snap(s.root)).toEqual(before);
  const after=await stat(join(s.root,'src/odd/logic.ts'));
  expect({ino:after.ino,mtime:after.mtimeMs}).toEqual({ino:metadata.ino,mtime:metadata.mtimeMs});
  const checkpointPath=join(s.root,'.backend-kit/repair-checkpoint.json'), saved=await readFile(checkpointPath,'utf8');
  await writeFile(checkpointPath,JSON.stringify({...JSON.parse(saved),status:'applying'}));
  await expect(applyChangeSet(plan,receipt,context)).rejects.toThrow(/interrupted|recovery/i);
  expect(hash(await readFile(join(s.root,'src/odd/logic.ts'),'utf8'))).toBe(plan.operations[0]!.type==='patch'?hash(plan.operations[0]!.after):'invalid');
  await writeFile(checkpointPath,saved);
  const changed=structuredClone(plan); changed.sourceSpec.revision++;
  await expect(applyChangeSet(changed,receipt,context)).rejects.toThrow();
  await writeFile(join(s.root,'new.ts'),'// new input');
  await expect(applyChangeSet(plan,receipt,context)).rejects.toThrow(/baseline|input|checkpoint/i);
},60000);
it('existing_scripts_wait_for_execution_approval', async()=>{
  const s=await setup(), {m,plan,receipt}=await proposal(s), context={...s.context,repairBackup:await m.snapshotRepair(plan,s.context)};
  await applyChangeSet(plan,receipt,context);
  await expect(applyChangeSet(plan,receipt,await openWorkspace(s.root))).rejects.toThrow(/authority|baseline/i);
  await expect(applyChangeSet(plan,receipt,{...context,environmentClassification:'production'})).rejects.toThrow(/authority/i);
  const check:CheckDefinition={id:'repair-regression',executable:process.execPath,argv:['-e',"require('node:fs').writeFileSync('executed.marker','ok')"],workingDirectory:s.root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:true};
  expect((await runCheck(check,{...context,allowedOperations:['read','create','patch','execute']})).status).toBe('blocked');
  await expect(readFile(join(s.root,'executed.marker'))).rejects.toThrow();
  const fresh=await openWorkspace(s.root); await inventoryProject(fresh);
  const approved={...context,baselineInputDigests:fresh.baselineInputDigests,allowedOperations:['read','create','patch','execute'] as typeof context.allowedOperations,
    executionApproval:{scope:'implement' as const,checkDigests:{[check.id]:checkDigest(check)},allowDependencyLifecycleScripts:true}};
  expect((await runCheck(check,approved)).status).toBe('passed');
  expect(await readFile(join(s.root,'executed.marker'),'utf8')).toBe('ok');
},60000);
