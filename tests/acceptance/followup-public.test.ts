import {expect,it} from 'vitest';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,invoke,saveEvidence} from '../helpers/workflow.js';
import {validateSpec} from '../../src/spec/validate.js';

it('public CLI verifies cross-owner update overrides and nonvacuous finite unique Boolean query fixtures with fresh official metadata',async()=>{
 const f=await fixture('followup-public-');
 try{
  const spec=validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:f.root});
  const note=spec.resources.find(r=>r.kind==='business')!;
  const flag=structuredClone(note);flag.name='Flag';flag.route='flags';
  flag.fields=flag.fields.filter(f=>f.name!=='body');flag.fields.push({name:'active',type:'boolean',required:true,unique:true});
  flag.operations=flag.operations.filter(o=>o.operation==='list');flag.operations[0]!.outputFields=['id','title','active'];
  flag.permissions=flag.permissions.filter(p=>p.operation==='list');flag.filters=[{field:'active',operators:['eq']}];flag.sorts=['title','active'];
  spec.resources.push(flag);spec.relationships.push({fromResource:'Flag',fromField:'ownerId',toResource:'User',toField:'id',onDelete:'restrict'});
  note.operations=note.operations.filter(o=>o.operation==='update');note.permissions=note.permissions.filter(p=>p.operation==='update');note.permissions[0]!.adminOverride=['admin'];
  note.fields.push({name:'privateMemo',type:'string',required:true,unique:false,private:true,validation:{minLength:1,maxLength:20}});
  await writeFile(f.file,JSON.stringify(validateSpec(spec)));
  const created=await invoke(['create','--spec',f.file],true);expect(created.code,created.output).toBe(0);
  const installed=await invoke(['install','--spec',f.file],true);expect(installed.code,installed.output).toBe(0);
  const verified=await invoke(['verify','--spec',f.file,'--disposable'],true);
  await saveEvidence(f.root,'followup-public-'+f.root.split('/').at(-1),{exit:verified.code,approvals:verified.approvals});
  expect(verified.code,verified.output).toBe(0);
  const reports=await Promise.all((await readdir(join(f.root,'.backend-kit'))).filter(n=>n.startsWith('workflow-report-')).map(async n=>JSON.parse(await readFile(join(f.root,'.backend-kit',n),'utf8'))));
  const report=reports.find(r=>r.command==='verify');
  expect(report.cleanup.status).toBe('cleanup-confirmed');expect(report.acceptanceBinding).toBe('recipe-tested');
  for(const id of ['auth-session','resource-ownership']){
   const check=report.results.find((r:{id:string})=>r.id===id);expect(check).toMatchObject({status:'passed',exitCode:0});
   const evidence=JSON.parse(await readFile(join(f.root,check.evidencePaths[0]),'utf8'));expect(evidence.executionManifestPath).toMatch(/manifest-/);
   if(id==='resource-ownership'){
    expect(evidence.stdout).toContain('resource-contract:Note:');expect(evidence.stdout).toContain('update=roles/owner/projection/validation');
    expect(evidence.stdout).toContain('resource-contract:Flag:');expect(evidence.stdout).toContain('query=filters/sorts/pagination/rejections');
   }
  }
 }finally{await f.cleanup();}
},510000);
