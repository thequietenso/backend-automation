import { expect,it } from 'vitest';
import { readFile,readdir,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture,invoke } from '../helpers/workflow.js';
import { assertInstallControls } from '../../src/commands/execution.js';
it('create plans read-only, requires exact current interactive approval and repeats unchanged',async()=>{
 const f=await fixture();
 try {
  expect((await invoke(['create','--spec',f.file,'--plan'])).code).toBe(0);
  expect(await readdir(f.root)).toEqual([]);
  const headless=await invoke(['create','--spec',f.file]);
  expect(headless.code).not.toBe(0);expect(headless.output).toContain('Interactive terminal review required');
  expect(await readdir(f.root)).toEqual([]);
  const denied=await invoke(['create','--spec',f.file],true,1);
  expect(denied.code).not.toBe(0);expect(await readdir(f.root)).toEqual([]);
  const created=await invoke(['create','--spec',f.file],true);
  expect(created.code,created.output).toBe(0);expect(created.output).toContain('applied');
  expect(await readFile(join(f.root,'package.json'),'utf8')).toContain('generated-backend');
  const again=await invoke(['create','--spec',f.file],true);
  expect(again.code,again.output).toBe(0);expect(again.output).toContain('unchanged');
  await writeFile(join(f.root,'src/main.ts'),'// user edit');
  expect((await invoke(['create','--spec',f.file],true)).code).not.toBe(0);
  expect(await readFile(join(f.root,'src/main.ts'),'utf8')).toBe('// user edit');
 }finally{await f.cleanup();}
},60000);
it('workflow rejects unknown, repeated and authority-forging options before writes',async()=>{
 const f=await fixture();try{
  for(const args of [['create','--yes'],['create','--receipt','forged.json'],['repair','--receipt','forged.json'],['verify','--database-url','postgres://forged'],['install','--scope','production'],['create','--spec',f.file]]) {
   const flags=args.includes('--spec')?args:[...args,'--spec',f.file];
   expect((await invoke(flags)).code).not.toBe(0);
  }
  expect(await readdir(f.root)).toEqual([]);
 }finally{await f.cleanup();}
});
it('terminal cancellation cannot create approval or source files',async()=>{
 const f=await fixture('cancelled-');try{
  const cancelled=await invoke(['create','--spec',f.file],true,-1);
  expect(cancelled.code).not.toBe(0);expect(await readdir(f.root)).toEqual([]);
 }finally{await f.cleanup();}
});
it('installation overrides cannot silently replace the reviewed lock/configuration boundary',async()=>{
 const {rm}=await import('node:fs/promises');
 const f=await fixture('install-controls-');try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  for(const name of ['npm-shrinkwrap.json','.npmrc']){
   await writeFile(join(f.root,name),name.endsWith('.json')?'{}':'registry=https://unapproved.invalid/\n');
   await expect(assertInstallControls(f.spec)).rejects.toThrow(/configuration|override|scope|control/i);
   await rm(join(f.root,name));
  }
 }finally{await f.cleanup();}
});
