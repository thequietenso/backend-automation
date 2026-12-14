import {expect,it} from 'vitest';
import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,invoke,saveEvidence} from '../helpers/workflow.js';
import {validateSpec} from '../../src/spec/validate.js';
import type {BackendSpec} from '../../src/contracts/spec.js';

async function scenario(label:string,amend?:(spec:BackendSpec)=>void,project=false){
 const f=await fixture('final-'+label+'-');
 try{
  const source=JSON.parse(await readFile('fixtures/specs/projects-and-notes.json','utf8'));
  let spec=validateSpec({...source,targetRoot:f.root});
  amend?.(spec);spec=validateSpec(spec);await writeFile(f.file,JSON.stringify(spec));
  const created=await invoke(['create','--spec',f.file],true);expect(created.code,created.output).toBe(0);
  expect(created.output).toContain('Declared acceptance');
  const install=await invoke(['install','--spec',f.file],true);expect(install.code,install.output).toBe(0);
  if(project){
   const original=await readFile(join(f.root,'src/projects/projects.service.ts'),'utf8');
   // A project-specific service/layout, not a super-forwarder or recipe byte match.
   await mkdir(join(f.root,'src/domain'));
   await writeFile(join(f.root,'src/domain/project-label.ts'),"export function applicationLabel():string { return 'project-contract-implementation'; }\n");
   await writeFile(join(f.root,'src/projects/projects.service.ts'),"import { applicationLabel } from '../domain/project-label.js';\n"+original.replace(' extends ResourceService {',' extends ResourceService {\n readonly applicationLabel = applicationLabel();'));
   // Real production authentication in a project-specific implementation/layout.
   await mkdir(join(f.root,'src/identity'));
   const auth=await readFile(join(f.root,'src/auth/auth.service.ts'),'utf8');
   await writeFile(join(f.root,'src/identity/accounts.ts'),auth.replaceAll("from './","from '../auth/").replace('export class AuthService','export class AccountsService').replace('({ id: user.id, email: user.email, role: user.role })','({ role: user.role, email: user.email, id: user.id })'));
   await writeFile(join(f.root,'src/auth/auth.service.ts'),"export { AccountsService as AuthService } from '../identity/accounts.js';\n");
  }
  const flags=project?['--project-contract']:[];
  const verified=await invoke(['verify','--spec',f.file,'--disposable',...flags],true);
  await saveEvidence(f.root,'final-'+label+'-'+f.root.split('/').at(-1),{exit:verified.code,approvals:verified.approvals});
  expect(verified.code,verified.output).toBe(0);
  const reports=await Promise.all((await readdir(join(f.root,'.backend-kit'))).filter(n=>n.startsWith('workflow-report-')).map(async n=>JSON.parse(await readFile(join(f.root,'.backend-kit',n),'utf8'))));
  const result=reports.find(r=>r.command==='verify');
  expect(result.cleanup.status).toBe('cleanup-confirmed');
  expect(result.acceptanceBinding).toBe(project?'project-contract-tested':'recipe-tested');
  for(const id of ['auth-session','resource-ownership']){
   const check=result.results.find((r:{id:string})=>r.id===id);
   expect(check).toMatchObject({status:'passed',exitCode:0});
   const evidence=JSON.parse(await readFile(join(f.root,check.evidencePaths[0]),'utf8'));
   expect(evidence.executionManifestPath).toMatch(/manifest-/);
   if(id==='resource-ownership')for(const r of spec.resources.filter(r=>r.kind==='business'))expect(evidence.stdout).toContain(`resource-contract:${r.name}:`);
  }
  if(project){
   // Changed binding needs re-review. No --resume promotion of newly changed production.
   await writeFile(join(f.root,'src/domain/project-label.ts'),"export function applicationLabel():string { return 'changed'; }\n");
   const beforeResume=(await readdir(join(f.root,'.backend-kit'))).sort();
   const stale=await invoke(['verify','--spec',f.file,'--disposable','--project-contract','--resume'],true);
   expect(stale.code).not.toBe(0);
   expect((await readdir(join(f.root,'.backend-kit'))).sort()).toEqual(beforeResume);
   // A reviewed custom implementation with vacuous policy cannot certify required auth.
   await writeFile(join(f.root,'src/auth/auth.guard.ts'),"import { Injectable } from '@nestjs/common';\n@Injectable() export class AuthGuard { canActivate(){return true;} }\n");
   const unsafe=await invoke(['verify','--spec',f.file,'--disposable','--project-contract'],true);
   await saveEvidence(f.root,'final-'+label+'-negative-'+f.root.split('/').at(-1),{exit:unsafe.code});
   expect(unsafe.code).not.toBe(0);expect(unsafe.output).toContain('# Backend incomplete');
  }
 }finally{await f.cleanup();}
}
it('public verify accepts committed Project/Note/Tag relations unique fields queries invariants and disabled routes',async()=>{await scenario('declared');},510000);
it('public verify accepts read/update/delete-only resources role differences write overrides and no create identity projection',async()=>{
 await scenario('subsets',spec=>{
  const project=spec.resources.find(r=>r.name==='Project')!;
  project.operations=project.operations.filter(o=>o.operation==='read'||o.operation==='list');project.checks=[];
  const note=spec.resources.find(r=>r.name==='Note')!;
  note.operations=note.operations.filter(o=>o.operation==='update'||o.operation==='delete');
  for(const p of note.permissions){p.roles=['admin'];p.adminOverride=['admin'];}
  const tag=spec.resources.find(r=>r.name==='Tag')!;
  tag.operations.find(o=>o.operation==='create')!.outputFields=['title'];
  for(const p of tag.permissions)p.roles=['admin'];
 });
},510000);
it('public project-contract binding executes reviewed project-specific source with tool-owned acceptance and fails policy bypass',async()=>{await scenario('project',undefined,true);},900000);
