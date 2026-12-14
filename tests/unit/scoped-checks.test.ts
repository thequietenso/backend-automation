import {fixture,invoke} from '../helpers/workflow.js';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {supportedProductionInputs,ownershipScope} from '../../src/verification/scope.js';
import {it,expect} from 'vitest';
import {readFile} from 'node:fs/promises';
import {validateSpec} from '../../src/spec/validate.js';
import {backendChecks} from '../../src/verification/checks.js';
import {renderSpec} from '../../src/spec/render.js';
it('planning surfaces declared runtime acceptance and project adapter requirements before installation',async()=>{
 const spec=validateSpec(JSON.parse(await readFile('fixtures/specs/projects-and-notes.json','utf8')));
 expect(renderSpec(spec)).toContain('Declared acceptance');
 expect(renderSpec(spec)).toContain('--project-contract');
});
it('trusted auth/ownership definitions execute shipped tool assets, never target npm test or repository test helpers',async()=>{
 const spec=validateSpec(JSON.parse(await readFile('fixtures/specs/notes.json','utf8')));
 const defs=backendChecks(spec);
 for(const id of ['auth-session','resource-ownership']){
  const d=defs.find(d=>d.id===id);expect(d,`${id} must be registered`).toBeDefined();
  expect(d!.argv.join(' ')).toContain('scoped-check.js');expect(d!.argv.join(' ')).not.toContain('tests/helpers');
  expect(d!.environmentAllowlist).toContain('DATABASE_URL');
 }
});
it('binds the exact policy-preserving production forwarding repair variant but rejects arbitrary or custom auth bytes',async()=>{
 const f=await fixture('binding-');try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const path=join(f.root,'src/notes/notes.service.ts'),original=await readFile(path,'utf8');
  const forward=original.slice(0,-2)+' override findMany(subject:string,query:Record<string,unknown>={}) { return super.findMany(subject,query); }\n}\n';
  await writeFile(path,forward);expect(await supportedProductionInputs(f.spec)).toBeDefined();
  await writeFile(path,forward.replace('return super.findMany(subject,query);','return Promise.resolve([]);'));
  expect(await supportedProductionInputs(f.spec)).toBeUndefined();
  await writeFile(path,original);await writeFile(join(f.root,'src/auth/auth.guard.ts'),'// unfamiliar authentication');
  expect(await supportedProductionInputs(f.spec)).toBeUndefined();
 }finally{await f.cleanup();}
});
it('reviewed project binding is process-local, full-source-bound and cannot be deserialized',async()=>{
 const binding=await import('../../src/verification/scope.js') as Record<string,unknown>;
 expect(typeof binding.prepareProjectBinding).toBe('function');
 const prepare=binding.prepareProjectBinding as (spec:ReturnType<typeof validateSpec>)=>Promise<{inputs:Record<string,string>;intent:unknown}>;
 const approve=binding.approveProjectBinding as (spec:ReturnType<typeof validateSpec>,review:{inputs:Record<string,string>;intent:unknown})=>object;
 const supported=supportedProductionInputs as (spec:ReturnType<typeof validateSpec>,capability?:object)=>Promise<Record<string,string>|undefined>;
 const f=await fixture('reviewed-binding-');try{
  expect((await invoke(['create','--spec',f.file],true)).code).toBe(0);
  const path=join(f.root,'src/notes/notes.service.ts');
  await writeFile(path,(await readFile(path,'utf8'))+'// project implementation\n');
  const review=await prepare(f.spec),capability=approve(f.spec,review);
  expect(review.inputs['src/notes/notes.service.ts']).toMatch(/^[a-f0-9]{64}$/);
  expect(await supported(f.spec,capability)).toBeDefined();
  expect(await supported(f.spec,JSON.parse(JSON.stringify(capability)))).toBeUndefined();
  await writeFile(path,(await readFile(path,'utf8'))+'// changed after review\n');
  expect(await supported(f.spec,capability)).toBeUndefined();
  await writeFile(path,(await readFile(path,'utf8'))+"import '../../outside-source.mjs';\n");
  await expect(prepare(f.spec)).rejects.toThrow(/source|import/i);
 }finally{await f.cleanup();}
});
it('declared missing-operation and parent-constrained ownership surfaces are acceptance-supported',async()=>{
 const spec=validateSpec(JSON.parse(await readFile('fixtures/specs/acceptance.json','utf8')));
 const missing=structuredClone(spec);missing.resources[0]!.operations.find(o=>o.operation==='delete')!.enabled=false;
 expect(ownershipScope(missing)).toBeUndefined();
 const parents=validateSpec(JSON.parse(await readFile('fixtures/specs/projects-and-notes.json','utf8')));
 parents.resources.sort((a,b)=>a.name==='Note'?-1:b.name==='Note'?1:0);
 expect(ownershipScope(parents)).toBeUndefined();
});
