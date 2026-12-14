import {expect,it} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {repairNpmArguments} from '../helpers/repair-npm.js';
// Removing config isolation or finite network flags must fail this real npm probe.
it('legacy repair npm ignores ambient config and bounds individual network attempts',async()=>{
 const npm=await realpath(process.env.npm_execpath!);
 const expected={userconfig:'/dev/null',globalconfig:fileURLToPath(new URL('../../templates/npm-global.ini',import.meta.url)),
   registry:'https://registry.npmjs.org/','fetch-retries':'0','fetch-timeout':'30000'};
 for(const [name,value] of Object.entries(expected)){
  const result=await promisify(execFile)(process.execPath,repairNpmArguments(npm,['config','get',name]),
   {env:{PATH:process.env.PATH!},timeout:10000});
  expect(result.stdout.trim(),name).toBe(value);
 }
},60000);
it('legacy repair npm fails a real unavailable registry without retrying',async()=>{
 const npm=await realpath(process.env.npm_execpath!);
 let requests=0;
 const server=createServer((_req,res)=>{requests++;res.writeHead(503);res.end('fixture unavailable');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const address=server.address();if(!address||typeof address==='string')throw new Error('Missing fixture port');
  const result=await promisify(execFile)(process.execPath,repairNpmArguments(npm,
   ['view','backend-kit-unavailable-fixture','version',`--registry=http://127.0.0.1:${address.port}`]),
   {env:{PATH:process.env.PATH!},timeout:10000}).then(()=>({code:0,killed:false,signal:null}),
    (error:Error&{code?:number;killed?:boolean;signal?:string|null})=>({code:error.code,killed:error.killed,signal:error.signal}));
  expect(result).toMatchObject({code:1,killed:false,signal:null});expect(requests).toBe(1);
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
},15000);
