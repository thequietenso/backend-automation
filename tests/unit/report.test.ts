import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CheckDefinition, CheckResult } from '../../src/contracts/evidence.js';
import type { WorkspaceContext } from '../../src/contracts/recipe.js';
import { checkDigest, runCheck } from '../../src/execution/runner.js';
import { validateSpec } from '../../src/spec/validate.js';
const report = async () => { const m = await import('../../src/verification/report.js').catch(()=>undefined); expect(m,'completion report API required').toBeDefined(); return m!; };
const checks = async () => { const m = await import('../../src/verification/checks.js').catch(()=>undefined); expect(m,'verification API required').toBeDefined(); return m!; };
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const ids=['spec-valid','build','auth-session','resource-ownership'];
function passing():CheckResult[] { return ids.map(id=>({id,required:true,status:'passed',startedAt:'2026-11-18T12:00:00.000Z',finishedAt:'2026-11-18T12:00:01.000Z',exitCode:0,evidencePaths:['.backend-kit/check-00000000-0000-4000-8000-000000000000.json'],summary:'Check passed'})); }
async function setup() {
 const root=await mkdtemp(join(tmpdir(),'backend-report-'));roots.push(root);
 const spec=validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:root});
 await writeFile(join(root,'input.txt'),'approved input');
 const context:WorkspaceContext={canonicalApprovedRoot:root,trustApproval:true,isolationApproval:false,allowedOperations:['read','create','execute'],environmentClassification:'disposable',baselineInputDigests:{'input.txt':createHash('sha256').update('approved input').digest('hex')}};
 return {root,spec,context};
}
function approve(context:WorkspaceContext, definitions:CheckDefinition[]) {
 return {...context,executionApproval:{scope:'implement' as const,checkDigests:Object.fromEntries(definitions.map(d=>[d.id,checkDigest(d)])),allowDependencyLifecycleScripts:true}};
}
it('blocked_database_prevents_complete',async()=>{
 const m=await checks(),r=await report(),{spec,context}=await setup();
 const results=await m.verifyBackend(spec,approve(context,m.backendChecks(spec)));
 expect(results.find(c=>c.id==='auth-session')).toMatchObject({required:true,status:'blocked'});
 expect(results.find(c=>c.id==='auth-session')!.summary).toMatch(/database.*unavailable/i);
 expect(r.renderCompletion(results).complete).toBe(false);
});
it('skipped_required_check_prevents_complete',async()=>{
 const r=await report(),results=passing();results[1]!.status='skipped';
 expect(r.renderCompletion(results).complete).toBe(false);
});
it('audit_is_not_integration_proof',async()=>{
 const r=await report();const audit={...passing()[0]!,id:'security-audit'};
 expect(r.renderCompletion([audit]).complete).toBe(false);
 expect(r.renderCompletion([audit]).markdown).toMatch(/audit.*not.*integration/i);
});
it('missing_duplicate_conflicting_and_incomplete_evidence_cannot_pass',async()=>{
 const r=await report();expect(r.renderCompletion(passing()).complete).toBe(true);
 for(const results of [[],passing().slice(1),[...passing(),passing()[0]!],passing().map(c=>({...c,required:false})),passing().map(c=>({...c,evidencePaths:[]})),passing().map(c=>({...c,exitCode:undefined})),passing().map(c=>({...c,finishedAt:'invalid'})),passing().map(c=>({...c,exitCode:7})),passing().map(c=>({...c,evidencePaths:['../escape']}))])
  expect(r.renderCompletion(results as CheckResult[]).complete).toBe(false);
 const waived=passing();waived[2]={...waived[2]!,status:'not-applicable',applicabilityRationale:'not needed'} as CheckResult;
 expect(r.renderCompletion(waived).complete).toBe(false);
});
it('malformed_runtime_results_fail_closed_without_echoing_fields',async()=>{
 const r=await report();
 expect(r.renderCompletion(null as never)).toMatchObject({complete:false});
 const malformed={...passing()[0]!,id:['malformed-secret-label']};
 expect(r.renderCompletion([malformed] as never).markdown).not.toContain('malformed-secret-label');
 const incompleteOptional={...passing()[0]!,id:'optional-observation',required:false,evidencePaths:[]};
 expect(r.renderCompletion([...passing(),incompleteOptional]).complete).toBe(false);
});
it('required_not_applicable_needs_explicit_rationale',async()=>{
 const r=await report(),{exitCode: _exit, ...base}=passing()[0]!,extra={...base,id:'optional-platform',status:'not-applicable' as const};
 expect(r.renderCompletion([...passing(),extra]).complete).toBe(false);
 expect(r.renderCompletion([...passing(),{...extra,applicabilityRationale:'Only applies on an unsupported optional platform'}]).complete).toBe(true);
});
it('evidence_records_real_exit_status',async()=>{
 const r=await report(),{root,context}=await setup();
 const d:CheckDefinition={id:'real-failure',executable:process.execPath,argv:['-e','process.exit(23)'],workingDirectory:root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 const result=await runCheck(d,approve(context,[d]));
 expect(result).toMatchObject({status:'failed',exitCode:23});
 const evidence=JSON.parse(await readFile(join(root,result.evidencePaths[0]!),'utf8'));
 expect(evidence).toMatchObject({id:'real-failure',status:'failed',exitCode:23});
 const rendered=r.renderCompletion([...passing(),result]);expect(rendered.complete).toBe(false);expect(rendered.markdown).toContain('23');expect(rendered.markdown).toContain(result.evidencePaths[0]!);
});
it('sanitized_report_survives_process_failure',async()=>{
 const r=await report(),{root,context}=await setup(),secret='report-runtime-secret-42';
 const d:CheckDefinition={id:'sanitized-failure',executable:process.execPath,argv:['-e',`console.error(${JSON.stringify(secret)}); process.exit(19)`],workingDirectory:root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 const result=await runCheck(d,approve({...context,executionSecrets:[secret]},[d]));
 const persisted=await readFile(join(root,result.evidencePaths[0]!),'utf8');
 expect(persisted).not.toContain(secret);expect(JSON.parse(persisted)).toMatchObject({status:'failed',exitCode:19});expect(JSON.parse(persisted).stderr).toContain('[REDACTED]');
 const rendered=r.renderCompletion([...passing(),result]);
 expect(rendered.markdown).not.toContain(secret);expect(rendered.markdown).toMatch(/command.*withheld/i);expect(rendered.markdown).toContain('19');
 // Reports never trust arbitrary legacy command/summary/locator payloads as sanitized.
 const poisoned={...result,command:{executable:secret,argv:[secret]},summary:secret,evidencePaths:[secret]};
 expect(r.renderCompletion([poisoned]).markdown).not.toContain(secret);
});
it('completion_markdown_is_persisted_with_safe_locator_even_after_child_failure',async()=>{
 const m=await checks(),{spec,context,root}=await setup();
 const results=await m.verifyBackend(spec,approve(context,m.backendChecks(spec)));
 const locator=results[0]!.completionReportPath;
 expect(locator).toMatch(/^\.backend-kit\/completion-[a-f0-9-]+\.md$/);
 const markdown=await readFile(join(root,locator!),'utf8');
 expect(markdown).toContain('# Backend incomplete');expect(markdown).toContain('| build | yes | failed |');
 expect(markdown).toContain('Reports describe local scoped checks only');
 expect(markdown).not.toContain(root);expect(markdown).not.toContain('process.exit');
});
it('report_storage_failure_preserves_real_child_results_and_blocks_completion',async()=>{
 const m=await checks(),r=await report(),{spec,context}=await setup();
 const {ExecutionStorage}=await import('../../src/execution/storage.js');
 const original=ExecutionStorage.prototype.atomicWrite;
 const fault=vi.spyOn(ExecutionStorage.prototype,'atomicWrite').mockImplementation(async function(this:InstanceType<typeof ExecutionStorage>,name,text,replace){
  if(name.startsWith('completion-'))throw new Error('report-storage-secret');
  return original.call(this,name,text,replace);
 });
 try {
  const results=await m.verifyBackend(spec,approve(context,m.backendChecks(spec)));
  expect(results.find(c=>c.id==='spec-valid')).toMatchObject({status:'passed',exitCode:0});
  expect(results.find(c=>c.id==='build')).toMatchObject({status:'failed',exitCode:1});
  expect(results.find(c=>c.id==='completion-report')).toMatchObject({required:true,status:'blocked'});
  expect(results.find(c=>c.id==='spec-valid')!.evidencePaths).toHaveLength(1);
  expect(r.renderCompletion(results).complete).toBe(false);
  expect(JSON.stringify(results)).not.toContain('report-storage-secret');
 }finally{fault.mockRestore();}
});
it('runner_cleanup_exception_is_sanitized_and_returns_blockers_not_rejection',async()=>{
 const m=await checks(),r=await report(),{spec,context}=await setup();
 const {ExecutionStorage}=await import('../../src/execution/storage.js');
 const original=ExecutionStorage.prototype.close;
 const fault=vi.spyOn(ExecutionStorage.prototype,'close').mockImplementation(async function(this:InstanceType<typeof ExecutionStorage>){
  await original.call(this);throw new Error('runner-cleanup-secret');
 });
 try {
  const results=await m.verifyBackend(spec,approve(context,m.backendChecks(spec)));
  expect(results.every(c=>c.status==='blocked')).toBe(true);
  expect(r.renderCompletion(results).complete).toBe(false);
  expect(JSON.stringify(results)).not.toContain('runner-cleanup-secret');
 }finally{fault.mockRestore();}
});
it('resume_revalidates_inputs_and_environment',async()=>{
 const m=await checks(),{spec,context,root}=await setup(),approved=approve(context,m.backendChecks(spec));
 const first=await m.verifyBackend(spec,approved);expect(first.find(c=>c.id==='spec-valid')!.status).toBe('passed');
 const again=await m.verifyBackend(spec,approved);expect(again.find(c=>c.id==='spec-valid')!.status).toBe('passed');
 expect(again.find(c=>c.id==='spec-valid')!.evidencePaths).not.toEqual(first.find(c=>c.id==='spec-valid')!.evidencePaths);
 for(const environmentClassification of ['production','unknown'] as const) {
  const results=await m.verifyBackend(spec,{...approved,environmentClassification});expect(results.every(c=>c.status==='blocked')).toBe(true);
 }
 const changed=validateSpec({...spec,revision:spec.revision+1});
 expect((await m.verifyBackend(changed,approved)).find(c=>c.id==='spec-valid')!.status).toBe('blocked');
 await writeFile(join(root,'input.txt'),'changed input');
 expect((await m.verifyBackend(spec,approved)).every(c=>c.status==='blocked')).toBe(true);
});
it('root_and_unknown_required_checks_fail_closed_before_execution',async()=>{
 const m=await checks(),{spec,context}=await setup(),approved=approve(context,m.backendChecks(spec));
 expect((await m.verifyBackend({...spec,targetRoot:'/wrong/root'},approved)).every(c=>c.status==='blocked')).toBe(true);
 const unknown={...spec,acceptanceChecks:[...spec.acceptanceChecks,{id:'unregistered-test',required:true}]} as never;
 const results=await m.verifyBackend(unknown,approved);expect(results.every(c=>c.status==='blocked')).toBe(true);
 expect((await m.verifyBackend({...spec,acceptanceChecks:[{id:'spec-valid',required:false}]},approved)).filter(c=>['auth-session','resource-ownership'].includes(c.id))).toEqual(expect.arrayContaining([expect.objectContaining({id:'auth-session',required:true,status:'blocked'}),expect.objectContaining({id:'resource-ownership',required:true,status:'blocked'})]));
});
it('malformed_context_approval_and_baseline_are_blocked_before_commands',async()=>{
 const m=await checks();
 for(const fault of ['missing-digests','null-digests','missing-baseline'] as const) {
  const {spec,context,root}=await setup(),approved=approve(context,m.backendChecks(spec));
  if(fault==='missing-baseline')delete (approved as Partial<WorkspaceContext>).baselineInputDigests;
  else if(fault==='missing-digests')delete (approved.executionApproval as Partial<typeof approved.executionApproval>).checkDigests;
  else approved.executionApproval.checkDigests=null as never;
  const results=await m.verifyBackend(spec,approved);
  expect(results.every(c=>c.status==='blocked')).toBe(true);
  await expect(readFile(join(root,'.backend-kit','checkpoint.json'))).rejects.toThrow(/ENOENT/);
 }
});
it('unrelated_npm_test_and_read_only_context_do_not_authorize_db_auth_or_build',async()=>{
 const m=await checks(),{root,spec,context}=await setup();
 await writeFile(join(root,'package.json'),JSON.stringify({scripts:{test:'touch untrusted.marker',build:'touch untrusted.marker'}}));
 const d:CheckDefinition={id:'auth-session',executable:process.execPath,argv:['-e','process.exit(0)'],workingDirectory:root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 expect((await runCheck(d,approve(context,[d]))).status).toBe('passed');
 const results=await m.verifyBackend(spec,approve(context,[d]));
 expect(results.find(c=>c.id==='auth-session')!.status).toBe('blocked');expect(results.find(c=>c.id==='build')!.status).toBe('blocked');
 const definitions=m.backendChecks(spec),withoutLifecycle=approve(context,definitions);withoutLifecycle.executionApproval.allowDependencyLifecycleScripts=false;
 expect((await m.verifyBackend(spec,withoutLifecycle)).find(c=>c.id==='build')!.status).toBe('blocked');
 expect((await m.verifyBackend(spec,{...approve(context,definitions),allowedOperations:['read']})).every(c=>c.status==='blocked')).toBe(true);
 await expect(readFile(join(root,'untrusted.marker'))).rejects.toThrow(/ENOENT/);
});
