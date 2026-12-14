import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { inventoryProject } from '../../src/discovery/inventory.js';
import { openWorkspace } from '../../src/discovery/workspace.js';
import { analyzePrisma, analyzeTypeScript } from '../../src/discovery/analyze.js';
import { analyzeGaps } from '../../src/inspection/analyze.js';
import { validateSpec } from '../../src/spec/validate.js';
const roots: string[] = [];
const fixture = new URL('../../fixtures/projects/partial-notes/', import.meta.url).pathname;
async function setup(source?: string) {
  const root = await mkdtemp(join(tmpdir(), 'inspection-')); roots.push(root);
  await cp(fixture, root, {recursive:true});
  if (source) await writeFile(join(root, 'feature.ts'), source);
  const spec = validateSpec({...JSON.parse(await readFile(new URL('../../fixtures/specs/notes.json', import.meta.url), 'utf8')), targetRoot:root, mode:'inspect-and-complete'});
  return {root, spec, inventory:await inventoryProject(await openWorkspace(root))};
}
async function snapshot(root: string): Promise<Record<string,string>> {
  const entries: Record<string,string> = {};
  async function walk(dir: string, prefix = '') {
    for (const entry of await readdir(dir, {withFileTypes:true})) {
      if (entry.isDirectory()) await walk(join(dir,entry.name), prefix+entry.name+'/');
      else entries[prefix+entry.name] = createHash('sha256').update(await readFile(join(dir,entry.name))).digest('hex');
    }
  }
  await walk(root); return entries;
}
afterEach(async()=> {await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
it('detects_placeholder_crud', async()=> {
  const {inventory,spec} = await setup();
  const report = analyzeGaps(inventory,spec);
  expect(report.findings).toContainEqual(expect.objectContaining({requirementId:'resource.Note.list.behavior',category:'partial',confidence:'high',evidence:expect.arrayContaining([expect.objectContaining({path:'nested/logic.ts',line:3})])}));
  expect(report.runtimeVerified).toBe(false);
  expect(JSON.stringify(report)).not.toMatch(/SYNTHETIC_PRIVATE|This action|npm run/);
});
it.each([
  ['unexported same-name class with export alias', 'class NotesLogic { list(){ return []; } }\nexport class ActualLogic { list(){ return database.query(); } }\nexport { ActualLogic as NotesLogic };'],
  ['unexported class', 'class NotesLogic { list(){ return []; } }'],
  ['default export', 'export default class NotesLogic { list(){ return []; } }'],
  ['nested exported class', 'export namespace Internal { export class NotesLogic { list(){ return []; } } }'],
  ['nested same-name class beside direct custom export', 'function internal(){ class NotesLogic { list(){ return []; } } }\nexport class NotesLogic { list(){ return database.query(); } }'],
])('unproven_service_binding_remains_uncertain: %s', async(_name, source)=> {
  const {root,spec}=await setup();
  await writeFile(join(root,'nested/logic.ts'),source);
  const before=await snapshot(root);
  const inventory=await inventoryProject(await openWorkspace(root));
  const finding=analyzeGaps(inventory,spec).findings.find(f=>f.requirementId==='resource.Note.list.behavior');
  expect(finding?.category).toBe('uncertain');
  // No unrelated literal method may be cited as delegated behavior evidence.
  expect(finding?.evidence.filter(e=>e.path==='nested/logic.ts')).not.toContainEqual(expect.objectContaining({line:1}));
  expect(await snapshot(root)).toEqual(before);
});
it('direct_named_service_export_keeps_its_own_method_evidence_with_nested_names', async()=> {
  const {root,spec}=await setup();
  await writeFile(join(root,'nested/logic.ts'),'function internal(){ class NotesLogic { list(){ return database.query(); } } }\nexport class NotesLogic { list(){ return []; } }');
  const inventory=await inventoryProject(await openWorkspace(root));
  const finding=analyzeGaps(inventory,spec).findings.find(f=>f.requirementId==='resource.Note.list.behavior');
  expect(finding).toMatchObject({category:'partial',confidence:'high'});
  expect(finding?.evidence.filter(e=>e.path==='nested/logic.ts')).toEqual([
    {path:'nested/logic.ts',digest:inventory.files.find(f=>f.path==='nested/logic.ts')!.digest,line:2},
  ]);
});
it('flags_missing_guard_with_evidence', async()=> {
  const {inventory,spec} = await setup();
  const finding = analyzeGaps(inventory,spec).findings.find(f=>f.requirementId==='resource.Note.list.local-guard');
  expect(finding).toMatchObject({category:'missing',confidence:'high',evidence:[expect.objectContaining({path:'feature.ts',line:5})]});
  expect(finding?.limitations.join(' ')).toMatch(/global|indirect/i);
  // This is a missing local annotation, NOT a verdict that the endpoint is public.
  expect(analyzeGaps(inventory,spec).findings.find(f=>f.requirementId==='resource.Note.list.authorization')?.category).toBe('uncertain');
});
it('unfamiliar_auth_remains_uncertain', async()=> {
  const {inventory,spec} = await setup("import {Controller,Get} from '@nestjs/common';\n@Controller('notes') @CustomAuth() class C { @Get() list(){return [];}}\n");
  const findings = analyzeGaps(inventory,spec).findings;
  expect(findings.find(f=>f.requirementId==='resource.Note.list.local-guard')?.category).toBe('uncertain');
  expect(findings.find(f=>f.requirementId==='resource.Note.list.authorization')?.category).toBe('uncertain');
});
it('no_spec_returns_inventory_not_completeness', async()=> {
  const {inventory}=await setup(); const report=analyzeGaps(inventory);
  expect(report.inventory).toEqual(inventory); expect(report.findings).toEqual([]);
  expect(report.clarifications.length).toBeGreaterThan(0); expect(report.specDigest).toBeUndefined();
});
it('alternative_layout_does_not_imply_missing_feature', async()=> {
  const {inventory,spec}=await setup(); const findings=analyzeGaps(inventory,spec).findings;
  expect(findings.find(f=>f.requirementId==='resource.Note.list.route')?.category).toBe('implemented');
  expect(findings.find(f=>f.requirementId==='resource.Note.create.route')?.category).toBe('uncertain');
  expect(findings.find(f=>f.requirementId==='resource.Note.schema')?.category).toBe('implemented');
  expect(findings.find(f=>f.requirementId==='resource.Note.tests')?.category).toBe('uncertain');
});
it('unsupported_stack_requires_separate_scope', async()=> {
  const {inventory,spec}=await setup(); inventory.architecture='unknown'; inventory.signals=[];
  const report=analyzeGaps(inventory,spec);
  expect(report.findings).toEqual([expect.objectContaining({requirementId:'stack.nestjs',category:'outside-scope'})]);
  expect(report.clarifications.join(' ')).toMatch(/scope/i);
});
it('rejects_spec_target_mismatch_without_filesystem_reads', async()=> {
  const {inventory,spec}=await setup(); spec.targetRoot='/not/the/scoped/root';
  expect(()=>analyzeGaps(inventory,spec)).toThrow(/target|root/i);
});
it('lexically_shadowed_nest_imports_cannot_fabricate_routes', ()=> {
  for (const binding of ['function fake(Controller, Get) {','function fake({Controller, Get}) {','const fake = (Controller, Get) => {','function fake() { const Controller = anything; const Get = anything;']) {
    const uncertainties=new Set<string>();
    const result=analyzeTypeScript("import {Controller,Get} from '@nestjs/common';\n"+binding+" @Controller('notes') class C { @Get() list(){return [];} } }",{path:'feature.ts',digest:'0'.repeat(64)},uncertainties);
    expect(result.signals.filter(s=>s.kind==='route')).toEqual([]);
    expect(uncertainties.has('shadowed-import-unresolved')).toBe(true);
  }
});
it('shadowed_test_imports_cannot_fabricate_test_evidence', ()=> {
  for (const declaration of ['function run(test) { test(); }', 'try {} catch(test) { test(); }', 'const run = function test() { test(); };', 'function run(...test) { test(); }', 'function run({test = fake}) { test(); }']) {
    const uncertainties=new Set<string>();
    const result=analyzeTypeScript("import {test} from 'vitest';\n"+declaration,{path:'checks.ts',digest:'0'.repeat(64)},uncertainties);
    expect(result.signals.filter(s=>s.kind==='test')).toEqual([]);
    expect(uncertainties.has('shadowed-import-unresolved')).toBe(true);
  }
});
it('dynamic_guard_arguments_remain_uncertain', async()=> {
  const {inventory,spec}=await setup("import {Controller,Get,UseGuards} from '@nestjs/common'; @Controller('notes') class C { @Get() @UseGuards(...guards) list(){return database.query();} }");
  const report=analyzeGaps(inventory,spec);
  expect(report.findings.find(f=>f.requirementId==='resource.Note.list.local-guard')?.category).toBe('uncertain');
  expect(report.findings.find(f=>f.requirementId==='resource.Note.list.behavior')?.category).toBe('uncertain');
});
it('prisma_quoted_payload_cannot_fabricate_a_model', ()=> {
  const signals=analyzePrisma('generator client { provider = "payload\nmodel Forged {\n" }\nmodel Real {\n id String @id\n}',{path:'schema.prisma',digest:'0'.repeat(64)});
  expect(signals.map(s=>s.kind==='schema' ? s.model : '')).toEqual(['Real']);
});
it('duplicate_routes_and_dynamic_registration_do_not_prove_completeness', async()=> {
  const {root,spec}=await setup();
  await writeFile(join(root,'other.ts'), "import {Controller,Get} from '@nestjs/common'; @Controller('notes') class Other { @Get() list(){return [];} } const x = registerAsync();");
  const inventory=await inventoryProject(await openWorkspace(root));
  const report=analyzeGaps(inventory,spec);
  for (const suffix of ['route','behavior','local-guard','authorization']) expect(report.findings.find(f=>f.requirementId==='resource.Note.list.'+suffix)?.category).toBe('uncertain');
  expect(report.runtimeVerified).toBe(false);
  expect(inventory.uncertainties).toContain('indirect-auth-or-module-unresolved');
});
it('every_finding_has_explicit_evidence_scope_and_limitations', async()=> {
  const {inventory,spec}=await setup(); const report=analyzeGaps(inventory,spec);
  expect(new Set(report.findings.map(f=>f.requirementId)).size).toBe(report.findings.length);
  for(const f of report.findings) {
    expect(f.limitations.length).toBeGreaterThan(0);
    for(const e of f.evidence) expect(inventory.files).toContainEqual({path:e.path,digest:e.digest});
  }
  expect(report.findings.some(f=>f.requirementId==='spec.remaining-intent' && f.category==='uncertain')).toBe(true);
});
it('fixture_bytes_unchanged_and_no_project_scripts_or_plugins_run', async()=> {
  const {root,spec}=await setup(); const before=await snapshot(root);
  const context=await openWorkspace(root); analyzeGaps(await inventoryProject(context),spec);
  expect(await snapshot(root)).toEqual(before); expect(context.allowedOperations).toEqual(['read']);
  expect(context.trustApproval).toBe(false);
});
it('inspect_cli_supports_spec_without_write_or_approval_authority', async()=> {
  const {root,spec}=await setup(); const specFile=join(root,'.intent.json'); await writeFile(specFile,JSON.stringify(spec));
  const wrongSpec=join(root,'.wrong-intent.json'); await writeFile(wrongSpec,JSON.stringify({...spec,targetRoot:'/other/target'}));
  const before=await snapshot(root); const cli=new URL('../../dist/cli.js',import.meta.url).pathname;
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,'inspect','--root',root,...args],{encoding:'utf8',timeout:10000});
  const output=run('--spec',specFile); expect(output.status,output.stderr).toBe(0);
  expect(JSON.parse(output.stdout).findings).toContainEqual(expect.objectContaining({category:'partial'}));
  for(const flag of ['--out','--receipt','--approve','--execute']) expect(run('--spec',specFile,flag,'x').status).not.toBe(0);
  expect(run('--spec',wrongSpec).status).not.toBe(0);
  expect(run('--spec',specFile,'--spec',specFile).status).not.toBe(0);
  expect(run('--root',root).status).not.toBe(0);
  expect(await snapshot(root)).toEqual(before);
});
