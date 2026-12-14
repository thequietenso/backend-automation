import {it,expect} from 'vitest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkDigest,runCheck} from '../../src/execution/runner.js';
import type {CheckDefinition} from '../../src/contracts/evidence.js';
it('sanitizes private runtime paths in persisted child output without treating the approved root as a credential',async()=>{
 const root=await mkdtemp(join(tmpdir(),'path-privacy-'));
 const d:CheckDefinition={id:'path-privacy',executable:process.execPath,argv:['-e',`console.log(${JSON.stringify(root)})`],workingDirectory:root,environmentAllowlist:[],timeoutMs:10000,required:true,dependencyLifecycleScripts:false};
 try{const r=await runCheck(d,{canonicalApprovedRoot:root,trustApproval:true,isolationApproval:false,baselineInputDigests:{},allowedOperations:['read','create','execute'],environmentClassification:'disposable',executionApproval:{scope:'implement',checkDigests:{[d.id]:checkDigest(d)},allowDependencyLifecycleScripts:false}});expect(r.status).toBe('passed');expect(await readFile(join(root,r.evidencePaths[0]!),'utf8')).not.toContain(root);}finally{await rm(root,{recursive:true,force:true});}
});
