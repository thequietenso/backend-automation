// Test-only launcher; placeholders are replaced in the freshly owned fixture.
// This is registered-check runtime coverage, not registry/CLI workflow certification.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile} from 'node:fs/promises';
const run=promisify(execFile);
const tool=__SCOPED_TOOL__;
const spec=__SCOPED_SPEC__;
for(const criterion of ['auth-session','resource-ownership'])test(criterion,async()=>{
 const result=await run(process.execPath,[tool,JSON.stringify(spec),criterion],{env:process.env,timeout:45000,killSignal:'SIGKILL',maxBuffer:256*1024});
 assert.ok(result.stdout.includes(criterion+':'));
 process.stdout.write(result.stdout);
});
async function rejectedMutation(path,mutate){
 const original=await readFile(path,'utf8');
 try{
  await writeFile(path,mutate(original));
  const result=await run(process.execPath,[tool,JSON.stringify(spec),'auth-session'],{env:process.env,timeout:45000,killSignal:'SIGKILL',maxBuffer:256*1024})
   .then(r=>({code:0,output:r.stdout+r.stderr}),e=>({code:e.code,output:(e.stdout??'')+(e.stderr??'')}));
  assert.equal(result.code,1,'Tool-owned auth acceptance must reject the actual faulty production variant');
  assert.equal(result.output.includes(process.env[spec.environment.accessTokenSecret]),false,'Startup credential must be absent before evidence redaction');
 }finally{await writeFile(path,original);}
}
test('startup_logging',async()=>{
 await rejectedMutation('dist/app.module.js',source=>source+`\nconsole.log(process.env[${JSON.stringify(spec.environment.accessTokenSecret)}]);\n`);
});
test('weak_argon2_profile',async()=>{
 await rejectedMutation('dist/auth/policy.js',source=>{
  const changed=source.replace(/"memoryKiB":\s*19456/,'"memoryKiB": 8');
  assert.notEqual(changed,source,'Actual production KDF policy must change for this negative');
  return changed;
 });
});
