import {it,expect,vi} from 'vitest';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runCheck,checkDigest} from '../../src/execution/runner.js';
import {ExecutionStorage} from '../../src/execution/storage.js';
import type {WorkspaceContext} from '../../src/contracts/recipe.js';
import type {CheckDefinition} from '../../src/contracts/evidence.js';
it('runtime child environment is explicit, allowlisted, secret-redacted and does not inherit caller DB',async()=>{
 const root=await mkdtemp(join(tmpdir(),'runtime-env-'));
 const definition:CheckDefinition={id:'runtime-env',executable:process.execPath,argv:['-e',"if(process.env.DATABASE_URL!=='helper-only-secret'||process.env.PGOPTIONS)process.exit(31);console.log(process.env.DATABASE_URL)"],workingDirectory:root,environmentAllowlist:['DATABASE_URL'],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 const context:WorkspaceContext={canonicalApprovedRoot:root,trustApproval:true,isolationApproval:false,baselineInputDigests:{},allowedOperations:['read','create','execute'],environmentClassification:'disposable',executionApproval:{scope:'implement',checkDigests:{[definition.id]:checkDigest(definition)},allowDependencyLifecycleScripts:false},executionEnvironment:{DATABASE_URL:'helper-only-secret'}};
 try{const result=await runCheck(definition,context);expect(result).toMatchObject({status:'passed',exitCode:0});const text=await readFile(join(root,result.evidencePaths[0]!),'utf8');expect(text).not.toContain('helper-only-secret');expect(text).toContain('[REDACTED]');}finally{await rm(root,{recursive:true,force:true});}
});
it('cleanup fault AFTER actual child exit retains sanitized evidence without certifying completion',async()=>{
 const root=await mkdtemp(join(tmpdir(),'post-child-'));
 const definition:CheckDefinition={id:'post-child',executable:process.execPath,argv:['-e',"require('node:fs').writeFileSync('ran','yes');console.log('post-child-secret');process.exit(17)"],workingDirectory:root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 const original=ExecutionStorage.prototype.close;
 let faulted=false;
 const spy=vi.spyOn(ExecutionStorage.prototype,'close').mockImplementation(async function(this:ExecutionStorage){await original.call(this);if((await readdir(root)).includes('ran')){faulted=true;throw new Error('cleanup-secret');}});
 try{
  const context:WorkspaceContext={canonicalApprovedRoot:root,trustApproval:true,isolationApproval:false,baselineInputDigests:{},allowedOperations:['read','create','execute'],environmentClassification:'disposable',executionSecrets:['post-child-secret'],executionApproval:{scope:'implement',checkDigests:{[definition.id]:checkDigest(definition)},allowDependencyLifecycleScripts:false}};
  const result=await runCheck(definition,context);
  expect(await readFile(join(root,'ran'),'utf8')).toBe('yes');expect(faulted).toBe(true);
  expect(result.status).toBe('blocked');expect(result.exitCode).toBe(17);expect(result.evidencePaths).toHaveLength(1);
  const saved=await readFile(join(root,result.evidencePaths[0]!),'utf8');expect(saved).not.toContain('post-child-secret');expect(saved).not.toContain('cleanup-secret');expect(JSON.parse(saved).exitCode).toBe(17);
 }finally{spy.mockRestore();await rm(root,{recursive:true,force:true});}
});
