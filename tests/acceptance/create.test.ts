import {expect,it} from 'vitest';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,invoke,saveEvidence} from '../helpers/workflow.js';
it('public create/install/verify runs production Nest native Argon2 and helper PostgreSQL, with sanitized cleanup reports',async()=>{
 const f=await fixture('acceptance-create-');
 try{
  const created=await invoke(['create','--spec',f.file],true);expect(created.code,created.output).toBe(0);
  const install=await invoke(['install','--spec',f.file],true);expect(install.code,install.output).toBe(0);expect(install.approvals).toBeGreaterThanOrEqual(2);
  await writeFile(join(f.root,'.env'),'DATABASE_URL=postgresql://user:private-user-db@unreachable.invalid/user\n');
  const verified=await invoke(['verify','--spec',f.file,'--disposable'],true,0,{DATABASE_URL:'postgresql://caller:caller-secret@unreachable.invalid/user',PGOPTIONS:'-c search_path=unapproved'});
  expect(verified.code,verified.output).toBe(0);expect(verified.output).toContain('# Backend checks complete');
  const names=await readdir(join(f.root,'.backend-kit'));
  const reports=await Promise.all(names.filter(n=>n.startsWith('workflow-report-')).map(n=>readFile(join(f.root,'.backend-kit',n),'utf8')));
  expect(reports.join('')).toContain('cleanup-confirmed');expect(reports.join('')).not.toContain('private-user-db');
  expect(reports.join('')).toContain('fetchedAt');expect(reports.join('')).toContain('12.5.1');
  const checks=await Promise.all(names.filter(n=>n.startsWith('check-')).map(n=>readFile(join(f.root,'.backend-kit',n),'utf8')));
  const results=checks.map(t=>JSON.parse(t));
  for(const id of ['auth-session','resource-ownership'])expect(results).toContainEqual(expect.objectContaining({id,status:'passed',exitCode:0}));
  expect(checks.join('')).not.toMatch(/postgres(?:ql)?:\/\/|eyJ[A-Za-z0-9_-]+\./);
  await saveEvidence(f.root,'create',{exit:verified.code,complete:true});
 }finally{await f.cleanup();}
},510000);
