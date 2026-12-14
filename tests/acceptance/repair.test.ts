import {expect,it} from 'vitest';
import {cp,readFile,writeFile,stat,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fixture,invoke,saveEvidence} from '../helpers/workflow.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
it('inspect -> exact patch review -> snapshot -> aligned production acceptance -> repeat unchanged, preserving user work',async()=>{
 const f=await fixture('acceptance-repair-',true);
 try{
  const note=f.spec.resources.find(r=>r.name==='Note')!;
  const initialSpec={...f.spec,resources:[...f.spec.resources,{...note,name:'Memo',route:'memos'}],
    relationships:[...f.spec.relationships,{fromResource:'Memo',fromField:'ownerId',toResource:'User',toField:'id',onDelete:'restrict'}]};
  await writeFile(f.file,JSON.stringify(initialSpec));
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const file='src/notes/notes.service.ts',path=join(f.root,file),base=await readFile(path,'utf8');
  const original=base.slice(0,-2)+' override findMany(subject:string,query:Record<string,unknown>={}) { return super.findMany(subject,query); }\n}\n';
  const firstRepair=original;
  await writeFile(path,original.replace('return super.findMany(subject,query);','return [];'));
  const secondFile='src/memos/memos.service.ts',secondPath=join(f.root,secondFile),secondBase=await readFile(secondPath,'utf8');
  const secondRepair=secondBase.slice(0,-2)+' override findMany(subject:string,query:Record<string,unknown>={}) { return super.findMany(subject,query); }\n}\n';
  const secondBefore=secondRepair.replace('return super.findMany(subject,query);','return [];');
  await writeFile(secondPath,secondBefore);
  const spec={...initialSpec,mode:'inspect-and-complete'};await writeFile(f.file,JSON.stringify(spec));
  const inspected=await invoke(['inspect','--root',f.root,'--spec',f.file]);expect(inspected.code,inspected.output).toBe(0);
  const report=JSON.parse(inspected.output),finding=report.findings.find((p:any)=>p.requirementId==='resource.Note.list.behavior');
  expect(finding).toMatchObject({category:'partial',confidence:'high'});
  const proposals=[{path:file,expectedDigest:hash(await readFile(path,'utf8')),replacement:firstRepair,requirementIds:['resource.Note.list.behavior']}];
  const patchFile=f.file+'.patches';await writeFile(patchFile,JSON.stringify(proposals));
  const draft=join(f.root,'user-draft.txt');await writeFile(draft,'preserve fixture user work');
  const headless=await invoke(['repair','--spec',f.file,'--patches',patchFile]);expect(headless.code).not.toBe(0);expect(await readFile(path,'utf8')).toContain('return [];');
  const repaired=await invoke(['repair','--spec',f.file,'--patches',patchFile],true);expect(repaired.code,repaired.output).toBe(0);
  expect(await readFile(path,'utf8')).toBe(firstRepair);expect(await readFile(draft,'utf8')).toBe('preserve fixture user work');
  expect((await readdir(join(f.root,'.backend-kit'))).some(n=>n.startsWith('repair-backup-'))).toBe(true);
  const meta=await stat(path);
  const repeated=await invoke(['repair','--spec',f.file,'--patches',patchFile,'--resume'],true);expect(repeated.code,repeated.output).toBe(0);expect(repeated.output).toContain('unchanged');
  expect((await stat(path)).mtimeMs).toBe(meta.mtimeMs);
  // A distinct, independently evidenced Memo list gap needs a new operation, not changed resume.
  const secondInspect=await invoke(['inspect','--root',f.root,'--spec',f.file]);
  expect(secondInspect.code,secondInspect.output).toBe(0);
  expect(JSON.parse(secondInspect.output).findings.find((p:any)=>p.requirementId==='resource.Memo.list.behavior')).toMatchObject({category:'partial',confidence:'high'});
  const statePath=join(f.root,'.backend-kit/repair-workflow.json'),priorState=await readFile(statePath,'utf8');
  const prior=JSON.parse(priorState),priorBackup=await readFile(join(f.root,prior.backup.path),'utf8');
  await writeFile(patchFile,JSON.stringify([{path:secondFile,expectedDigest:hash(secondBefore),replacement:secondRepair,requirementIds:['resource.Memo.list.behavior']}]));
  const changedResume=await invoke(['repair','--spec',f.file,'--patches',patchFile,'--resume'],true);
  expect(changedResume.code).not.toBe(0);expect(changedResume.output).toContain('Changed continuation');
  expect(await readFile(statePath,'utf8')).toBe(priorState);
  const deniedSecond=await invoke(['repair','--spec',f.file,'--patches',patchFile],true,1);
  expect(deniedSecond.code).not.toBe(0);expect(deniedSecond.approvals).toBe(1);expect(await readFile(statePath,'utf8')).toBe(priorState);
  const checkpointPath=join(f.root,'.backend-kit/repair-checkpoint.json'),checkpoint=await readFile(checkpointPath,'utf8');
  const firstCheckpoint=JSON.parse(checkpoint);
  for(const invalid of [undefined,{...firstCheckpoint,status:'applying'},{...firstCheckpoint,changeSetDigest:'0'.repeat(64)}]){
    const {rm}=await import('node:fs/promises');
    if(invalid)await writeFile(checkpointPath,JSON.stringify(invalid));else await rm(checkpointPath);
    const refused=await invoke(['repair','--spec',f.file,'--patches',patchFile],true);
    expect(refused.code).not.toBe(0);expect(await readFile(statePath,'utf8')).toBe(priorState);
    expect(await readFile(path,'utf8')).toBe(firstRepair);
    await writeFile(checkpointPath,checkpoint,{mode:0o600});
  }
  await writeFile(join(f.root,prior.backup.path),priorBackup+' ');
  expect((await invoke(['repair','--spec',f.file,'--patches',patchFile],true)).code).not.toBe(0);
  expect(await readFile(statePath,'utf8')).toBe(priorState);
  await writeFile(join(f.root,prior.backup.path),priorBackup);
  await writeFile(path,firstRepair+'// user edit\n');
  expect((await invoke(['repair','--spec',f.file,'--patches',patchFile],true)).code).not.toBe(0);
  expect(await readFile(statePath,'utf8')).toBe(priorState);
  await writeFile(path,firstRepair);
  const second=await invoke(['repair','--spec',f.file,'--patches',patchFile],true);
  expect(second.code,second.output).toBe(0);expect(second.approvals).toBe(1);
  expect(await readFile(path,'utf8')).toBe(original);expect(await readFile(secondPath,'utf8')).toBe(secondRepair);
  const current=JSON.parse(await readFile(statePath,'utf8'));
  expect(current.backup.path).not.toBe(prior.backup.path);
  const nextBackup=await readFile(join(f.root,current.backup.path),'utf8');
  expect(hash(nextBackup)).toBe(current.backup.digest);
  expect(JSON.parse(nextBackup).files[secondFile].content).toBe(secondBefore);
  expect(await readFile(join(f.root,prior.backup.path),'utf8')).toBe(priorBackup);
  expect(current.previousOperations).toHaveLength(1);
  expect(current.previousOperations[0]).toMatchObject({...prior,checkpoint:firstCheckpoint});
  const secondMeta=await stat(secondPath);
  const secondRepeat=await invoke(['repair','--spec',f.file,'--patches',patchFile],true);
  expect(secondRepeat.code,secondRepeat.output).toBe(0);expect(secondRepeat.output).toContain('unchanged');
  expect((await stat(secondPath)).mtimeMs).toBe(secondMeta.mtimeMs);
  // Aligned supported production surface can actually be accepted, not inferred from the repair.
  const installed=await invoke(['install','--spec',f.file],true);expect(installed.code,installed.output).toBe(0);
  const checked=await invoke(['verify','--spec',f.file,'--disposable'],true);expect(checked.code,checked.output).toBe(0);
  await saveEvidence(f.root,'repair-aligned',{exit:checked.code,repairOnly:false});
  await writeFile(path,'// conflicting fixture user edit');
  expect((await invoke(['repair','--spec',f.file,'--patches',patchFile,'--resume'],true)).code).not.toBe(0);
  expect(await readFile(path,'utf8')).toBe('// conflicting fixture user edit');
  const {rm}=await import('node:fs/promises');await rm(patchFile,{force:true});
 }finally{await f.cleanup();}
},510000);
it('unapproved dependency/schema paths cannot mutate and unfamiliar custom auth stays incomplete after approved gap repair',async()=>{
 const f=await fixture('acceptance-custom-',true);
 try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const initialInstall=await invoke(['install','--spec',f.file],true);expect(initialInstall.code,initialInstall.output).toBe(0);
  await cp(resolve('fixtures/projects/repair-notes/src'),join(f.root,'src'),{recursive:true});
  const {rm:remove}=await import('node:fs/promises');
  await remove(join(f.root,'src/notes'),{recursive:true});await remove(join(f.root,'src/resources.module.ts'));
  const authBefore=await readFile(join(f.root,'src/unusual/entry.ts'),'utf8');
  const spec={...f.spec,mode:'inspect-and-complete'};await writeFile(f.file,JSON.stringify(spec));
  const path=join(f.root,'src/odd/logic.ts'),before=await readFile(path,'utf8');
  const patchFile=f.file+'.patches';
  const proposal={path:'src/odd/logic.ts',expectedDigest:hash(before),replacement:await readFile('tests/helpers/repair-logic.txt','utf8'),requirementIds:['resource.Note.list.behavior']};
  for(const forbidden of ['package.json','prisma/schema.prisma']){
   const bytes=await readFile(join(f.root,forbidden),'utf8');
   await writeFile(patchFile,JSON.stringify([{...proposal,path:forbidden,expectedDigest:hash(bytes),replacement:'unapproved replacement'}]));
   expect((await invoke(['repair','--spec',f.file,'--patches',patchFile],true)).code).not.toBe(0);
   expect(await readFile(join(f.root,forbidden),'utf8')).toBe(bytes);
  }
  await writeFile(patchFile,JSON.stringify([proposal]));
  const repaired=await invoke(['repair','--spec',f.file,'--patches',patchFile],true);expect(repaired.code,repaired.output).toBe(0);
  expect(await readFile(join(f.root,'src/unusual/entry.ts'),'utf8')).toBe(authBefore);
  // Separate, real retained-custom-auth HTTP/Prisma regression. Never JWT/session proof.
  const {startDisposablePostgres,migrateDisposablePostgres,disposableConnection}=await import('../../src/verification/postgres.js');
  const {postgresStableRecipe}=await import('../../src/recipes/postgres-stable/index.js');
  const {runCheck,checkDigest}=await import('../../src/execution/runner.js');
  const {openWorkspace}=await import('../../src/discovery/workspace.js');
  const {inventoryProject}=await import('../../src/discovery/inventory.js');
  const context=await openWorkspace(f.root);await inventoryProject(context);
  const build=postgresStableRecipe.checks(f.spec).find(d=>d.id==='scaffold-build')!;
  Object.assign(context,{trustApproval:true,allowedOperations:['read','create','execute'],environmentClassification:'disposable',executionEnvironment:{PATH:process.env.PATH!},executionApproval:{scope:'implement',checkDigests:{[build.id]:checkDigest(build)},allowDependencyLifecycleScripts:true}});
  expect((await runCheck(build,context)).status).toBe('passed');
  const db=await startDisposablePostgres();
  try{
   await migrateDisposablePostgres(db,f.root,f.spec);
   const harness=await readFile('tests/helpers/repair-acceptance.mjs','utf8');await writeFile(join(f.root,'repair-regression.mjs'),harness);
   const d={id:'retained-custom-auth',executable:process.execPath,argv:['--test','repair-regression.mjs'],workingDirectory:f.root,environmentAllowlist:['PATH','DATABASE_URL'],timeoutMs:60000,required:true,dependencyLifecycleScripts:true};
   const result=await runCheck(d,{...context,executionEnvironment:{PATH:process.env.PATH!,DATABASE_URL:await disposableConnection(db)},executionApproval:{scope:'implement',checkDigests:{[d.id]:checkDigest(d)},allowDependencyLifecycleScripts:true}});
   expect(result).toMatchObject({status:'passed',exitCode:0});
  }finally{await db.cleanup();expect(await db.isRunning()).toBe(false);}
  const verified=await invoke(['verify','--spec',f.file,'--disposable'],true);
  expect(verified.code).not.toBe(0);expect(verified.output).toContain('# Backend incomplete');expect(verified.output).toContain('Unfamiliar/custom auth');
  await saveEvidence(f.root,'repair-custom',{verifyExit:verified.code,customRegression:'passed',ownedDatabaseCleanup:'confirmed',jwtAcceptance:'unsupported'});
  const {rm}=await import('node:fs/promises');await rm(patchFile,{force:true});
 }finally{await f.cleanup();}
// Aggregate workflow budget matches the peer above: install alone permits 240s,
// then build (60s), custom HTTP/DB regression (60s), metadata/verify and cleanup.
// Individual subprocess/network bounds remain enforced; 120s cut off live work.
},510000);
