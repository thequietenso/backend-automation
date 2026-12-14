import {expect,it} from 'vitest';
import {readFile,rename,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,invoke,saveEvidence} from '../helpers/workflow.js';
it('resume after real failed child restores only fixture tooling, rechecks fresh and rejects changed intent/environment/input',async()=>{
 const f=await fixture('acceptance-resume-');
 try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const installed=await invoke(['install','--spec',f.file],true);expect(installed.code,installed.output).toBe(0);
  const compiler=join(f.root,'node_modules/typescript/bin/tsc');await rename(compiler,compiler+'.outage');
  let failed;try{failed=await invoke(['verify','--spec',f.file,'--disposable'],true);}finally{await rename(compiler+'.outage',compiler);}
  expect(failed!.code).not.toBe(0);expect(failed!.output).toContain('# Backend incomplete');
  const before=await readdir(join(f.root,'.backend-kit'));
  const evidence=await Promise.all(before.filter(n=>n.startsWith('check-')).map(n=>readFile(join(f.root,'.backend-kit',n),'utf8')));
  expect(evidence.map(t=>JSON.parse(t))).toContainEqual(expect.objectContaining({id:'build',status:'failed',exitCode:1}));
  const resumed=await invoke(['verify','--spec',f.file,'--disposable','--resume'],true);
  expect(resumed.code,resumed.output).toBe(0);expect(resumed.output).toContain('# Backend checks complete');
  expect((await readdir(join(f.root,'.backend-kit'))).filter(n=>n.startsWith('check-')).length).toBeGreaterThan(before.filter(n=>n.startsWith('check-')).length);
  await writeFile(f.file,JSON.stringify({...f.spec,revision:f.spec.revision+1}));
  expect((await invoke(['verify','--spec',f.file,'--disposable','--resume'],true)).code).not.toBe(0);
  await writeFile(f.file,JSON.stringify(f.spec));
  expect((await invoke(['verify','--spec',f.file,'--disposable','--resume'],true,0,{PATH:process.env.PATH!+':/fixture-changed'})).code).not.toBe(0);
  await writeFile(join(f.root,'src/main.ts'),'// user edited');
  expect((await invoke(['verify','--spec',f.file,'--disposable','--resume'],true)).code).not.toBe(0);
  await saveEvidence(f.root,'resume',{firstExit:failed!.code,resumedExit:resumed.code});
 }finally{await f.cleanup();}
},510000);
it('required DB-unavailable remains overall incomplete and denial cannot issue authority',async()=>{
 const f=await fixture('acceptance-no-db-');
 try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const install=await invoke(['install','--spec',f.file],true);expect(install.code,install.output).toBe(0);
  const beforeDenial=await readdir(join(f.root,'.backend-kit'));
  const denied=await invoke(['verify','--spec',f.file,'--disposable'],true,1);expect(denied.code).not.toBe(0);
  expect(await readdir(join(f.root,'.backend-kit'))).toEqual(beforeDenial);
  // Real unavailable helper prerequisite: no docker executable in this child's allowlisted PATH.
  const unavailable=await invoke(['verify','--spec',f.file,'--disposable'],true,0,{PATH:'/nonexistent'});
  expect(unavailable.code).not.toBe(0);expect(unavailable.output).toContain('# Backend incomplete');
  expect(unavailable.output).toContain('blocked');
  await saveEvidence(f.root,'db-unavailable',{exit:unavailable.code,deniedExit:denied.code});
 }finally{await f.cleanup();}
// Match the multi-stage peer: install permits 240s plus generate/build (60s each),
// then two independent metadata/verify attempts and cleanup; not a 120s unit test.
// This changes only this outer case budget, not any child or global deadline.
},510000);
