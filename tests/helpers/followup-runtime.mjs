// Test-only actual faulty production variants. No diagnostic fake delegates.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile} from 'node:fs/promises';
const run=promisify(execFile),tool=__SCOPED_TOOL__,spec=__SCOPED_SPEC__;
async function check(criterion='resource-ownership'){
 return run(process.execPath,[tool,JSON.stringify(spec),criterion],{env:process.env,timeout:45000,killSignal:'SIGKILL',maxBuffer:256*1024})
  .then(r=>({code:0,output:r.stdout+r.stderr}),e=>({code:e.code,output:(e.stdout??'')+(e.stderr??'')}));
}
test('followup_positive',async()=>{
 const result=await check();assert.equal(result.code,0,result.output);
 assert.ok(result.output.includes('resource-contract:Note:'));
 process.stdout.write(result.output);
});
test('followup_native_auth',async()=>{const result=await check('auth-session');assert.equal(result.code,0,result.output);process.stdout.write(result.output);});
for(const fault of ['noop','private','incorrect','owner'])test('cross_update_'+fault,async()=>{
 const path='dist/resources/resource.service.js',original=await readFile(path,'utf8');
 const anchor="const rows = await model(tx, this.resource.name).updateManyAndReturn";
 const expression=fault==='noop'?`return Object.fromEntries(this.resource.operations.find(o=>o.operation==='update').outputFields.map(n=>[n,foreign[n]??null]));`
  :fault==='owner'?`await model(tx,this.resource.name).updateManyAndReturn({where:{id},data:{[this.resource.ownerField]:subject}});`
  :'';
 // Find the actual foreign row inside the normal validated transactional update.
 // Only that path is faulty: owner/denial/validation must remain normal.
 const prefix=`const foreign=await model(tx,this.resource.name).findFirst({where:{id}});\nif(foreign && foreign[this.resource.ownerField]!==subject && Object.keys(scope).length===0){${expression}}\n        `;
 let changed=original.replace(anchor,prefix+anchor);
 if(fault==='private'||fault==='incorrect'){
  const returned='return rows[0];';
  changed=changed.replace(returned,`if(foreign && foreign[this.resource.ownerField]!==subject && Object.keys(scope).length===0)return {...rows[0],${fault==='private'?"privateMemo:foreign.privateMemo":"title:'incorrect'"}};\n            `+returned);
 }
 assert.notEqual(changed,original,'Actual compiled production update must change');
 try{
  await writeFile(path,changed);
  const result=await check();
  assert.equal(result.code,1,'Tool checker accepted actual faulty cross-owner '+fault);
  assert.equal(result.output.includes(process.env[spec.environment.accessTokenSecret]),false);
 }finally{await writeFile(path,original);}
});
