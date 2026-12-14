import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateSpec } from '../../src/spec/validate.js';
export const exec = promisify(execFile);
export const cli = resolve('dist/cli.js');
// Fixture-only PTY driver. No production bypass or environment auto-approval flag.
const driver = `import os,pty,select,subprocess,sys,time,re,json
m,s=pty.openpty()
p=subprocess.Popen(json.loads(sys.argv[1]),stdin=s,stdout=s,stderr=s,env=os.environ.copy())
os.close(s)
out=b'';pending=b'';count=0;deadline=time.time()+480
while time.time()<deadline:
 r,_,_=select.select([m],[],[],0.1)
 if r:
  try: chunk=os.read(m,65536)
  except OSError: break
  if not chunk: break
  out+=chunk;pending+=chunk
  match=re.search(rb'Type approve ([a-f0-9]{64}): ',pending)
  if match:
   count+=1
   response=b'approve '+match.group(1) if count!=int(sys.argv[2]) else b'decline'
   if int(sys.argv[2])==-1 and count==1: os.write(m,bytes([3]))
   else: os.write(m,response+b'\\n')
   pending=b''
 if p.poll() is not None: break
else: p.kill()
p.wait();os.close(m)
print(json.dumps({'code':p.returncode,'output':out.decode(errors='replace'),'approvals':count}))
`;
export async function invoke(args: string[], tty = false, deny = 0, env: NodeJS.ProcessEnv = {}) {
 const environment = { PATH: process.env.PATH!, npm_execpath: process.env.npm_execpath!, ...env };
 if (tty) {
  const r = await exec('/usr/bin/python3', ['-c', driver, JSON.stringify([process.execPath,cli,...args]),String(deny)], {env:environment,timeout:510000,maxBuffer:4*1024*1024});
  return JSON.parse(r.stdout) as {code:number;output:string;approvals:number};
 }
 try {const r=await exec(process.execPath,[cli,...args],{env:environment,timeout:180000,maxBuffer:4*1024*1024});return {code:0,output:r.stdout+r.stderr,approvals:0};}
 catch(e){const r=e as {code:number;stdout:string;stderr:string};return {code:r.code,output:r.stdout+r.stderr,approvals:0};}
}
export async function fixture(name='workflow-', outside=false) {
 await mkdir('.acceptance/workflow',{recursive:true});
 const root=await mkdtemp(join(outside?tmpdir():resolve('.acceptance'),name));
 const source=JSON.parse(await readFile('fixtures/specs/acceptance.json','utf8'));
 const spec=validateSpec({...source,targetRoot:root});
 const file=join(root,'../',`${root.split('/').at(-1)}-spec.json`);
 await writeFile(file,JSON.stringify(spec));
 return {root,file,spec,cleanup:async()=>{await rm(root,{recursive:true,force:true});await rm(file,{force:true});await rm(file+'.patches',{force:true});}};
}
export async function saveEvidence(root:string,label:string,extra:unknown={}) {
 const {readdir,cp}=await import('node:fs/promises');
 const dest=resolve('.acceptance/workflow',label);await mkdir(dest,{recursive:true});
 for(const name of await readdir(join(root,'.backend-kit')).catch(()=>[]))
  if(/^(check-|manifest-|completion-|workflow-report-)/.test(name))await cp(join(root,'.backend-kit',name),join(dest,name));
 await writeFile(join(dest,'summary.json'),JSON.stringify(extra,null,2));
}
