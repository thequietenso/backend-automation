import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { expect } from 'vitest';
export const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export async function installer() {
 const path = resolve('install.mjs');
 expect(existsSync(path), 'importable installer must exist').toBe(true);
 return (await import(pathToFileURL(path).href)).install;
}
export async function ownedFixture(run: (root: string, options: {home:string;binDir:string})=>Promise<void>) {
 const root = await mkdtemp(join(tmpdir(), 'backend-installer-test-'));
 try { await run(root,{home:join(root,'data with spaces/backend-kit'),binDir:join(root,'bin with spaces')}); }
 finally { await rm(root,{recursive:true,force:true}); }
}
// Independent fixture writer; the installer never calls this test-only tar encoder.
export function member(path: string, data=Buffer.alloc(0), type='0', mode=0o644) {
 const h=Buffer.alloc(512);
 h.write(path,0,100,'ascii');
 for(const [offset,length,value] of [[100,8,mode],[108,8,0],[116,8,0],[124,12,data.length],[136,12,0]])
  h.write(value!.toString(8).padStart(length!-1,'0')+'\0',offset!,length!,'ascii');
 h.fill(32,148,156); h.write(type,156);h.write('ustar\0',257);h.write('00',263);
 h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148,8,'ascii');
 return Buffer.concat([h,data,Buffer.alloc((512-data.length%512)%512)]);
}
export async function release(version='0.2.0', mutation?: (tar:Buffer)=>Buffer, edit?: (manifest:any)=>void, editFiles?: (files:Record<string,Buffer>)=>void) {
 const pkg=JSON.parse(await readFile('package.json','utf8'));
 const lock=JSON.parse(await readFile('package-lock.json','utf8'));
 pkg.version=version;lock.version=version;lock.packages[''].version=version;
 const files:Record<string,Buffer>={
  'package.json':Buffer.from(JSON.stringify(pkg)), 'package-lock.json':Buffer.from(JSON.stringify(lock)),
  'tsconfig.json':await readFile('tsconfig.json'), 'LICENSE':Buffer.from('MIT'),
  'src/cli.ts':Buffer.from('// fixture source'), 'src/execution/manifest.ts':Buffer.from('// fixture provenance'),
  'dist/cli.js':Buffer.from('#!/usr/bin/env node\nconsole.log("fixture only");\n'),
  'templates/npm-global.ini':Buffer.from('ignore-scripts=true'),
  'templates/nest-rest/main.ts':Buffer.from('// template'),
  'examples/notes/backend-spec.json':Buffer.from('{}'),
 };
 editFiles?.(files);
 const root='backend-kit-'+version, dirs=new Set([root+'/']);
 for(const p of Object.keys(files)) {const parts=p.split('/');parts.pop();while(parts.length){dirs.add(root+'/'+parts.join('/')+'/');parts.pop();}}
 const entries=[...dirs].map(p=>({p,b:member(p,Buffer.alloc(0),'5',0o755)}));
 for(const [p,b] of Object.entries(files))entries.push({p:root+'/'+p,b:member(root+'/'+p,b,'0',p==='dist/cli.js'?0o755:0o644)});
 const tar=Buffer.concat([...entries.sort((a,b)=>a.p<b.p?-1:1).map(e=>e.b),Buffer.alloc(1024)]);
 const archive=gzipSync(mutation?mutation(tar):tar);
 const manifest={schemaVersion:1,name:'backend-kit',version,sourceCommit:'a'.repeat(40),archive:{file:root+'.tar.gz',root,sha256:hash(archive),size:archive.length},files:Object.keys(files).sort().map(path=>({path,sha256:hash(files[path]!),size:files[path]!.length,mode:path==='dist/cli.js'?'0755':'0644'}))};
 edit?.(manifest);
 const mb=Buffer.from(JSON.stringify(manifest));
 const assets:Record<string,Buffer>={[root+'.tar.gz']:archive,'release-manifest.json':mb,'SHA256SUMS':Buffer.from(`${hash(archive)}  ${root}.tar.gz\n${hash(mb)}  release-manifest.json\n`)};
 return {assets,files,download:async(url:string)=>{const b=assets[url.split('/').at(-1)!];if(!b)throw new Error('not found');return b;}};
}
// Synthetic process seam only, NOT installed-runtime acceptance. Integration uses real npm/Node.
export async function fakeNpm(command:string, argv:string[], options:any) {
 if (command === process.execPath) {
  expect(argv).toEqual([join(options.cwd, 'dist/cli.js'), '--version']);
  const pkg = JSON.parse(await readFile(join(options.cwd, 'package.json'), 'utf8'));
  return { stdout: pkg.version + '\n', stderr: '' };
 }
 if(command!=='npm')throw new Error('unexpected command');
 if(argv[0]==='--version')return {stdout:'12.2.2\n',stderr:''};
 expect(argv.slice(0,3)).toEqual(['ci','--omit=dev','--ignore-scripts']);
 await mkdir(join(options.cwd,'node_modules'),{mode:0o755});
 return {stdout:'fixture process seam only',stderr:''};
}
