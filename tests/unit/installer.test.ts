import { expect, it, vi } from 'vitest';
import { chmod, lstat, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { publicGuidance } from '../helpers/public-tree.js';
import { fakeNpm, hash, installer, member, ownedFixture, release } from '../helpers/installer.js';

it('installs the exact public guidance categories but refuses adjacent arbitrary integration content', async () => {
 const install=await installer();
 const r=await release('0.2.0',undefined,undefined,files=>{for(const path of publicGuidance)files[path]=Buffer.from('public guidance');});
 await ownedFixture(async(_root,opts)=>{
  const result=await install(opts,{download:r.download,run:fakeNpm});
  for(const path of publicGuidance)expect(await readFile(join(result.payloadRoot,path),'utf8')).toBe('public guidance');
 });
 for(const path of ['integrations/hermes/private.json','integrations/other/SKILL.md','.github/ISSUE_TEMPLATE/bug_report.yml','tests/private.ts']){
  const invalid=await release('0.2.0',undefined,undefined,files=>{files[path]=Buffer.from('not a runtime category');});
  await ownedFixture(async(_root,opts)=>{
   await expect(install(opts,{download:invalid.download,run:fakeNpm})).rejects.toThrow(/manifest/i);
   expect(existsSync(opts.home)).toBe(false);
  });
 }
});
// Narrow syscall failure: all real filesystem behavior remains intact except one cleanup call.
const fault = vi.hoisted(() => ({ launcherCleanup: false }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rm: async (path: any, opts: any) => {
      if (fault.launcherCleanup && String(path).includes('/.backend-kit-launcher-')) {
        fault.launcherCleanup = false;
        throw Object.assign(new Error('simulated cleanup denial'), { code: 'EACCES' });
      }
      return actual.rm(path, opts);
    },
  };
});

it('imports without effects and installs spaces/custom paths with exact bounded process controls', async () => {
  const install = await installer();
  const r = await release();
  await ownedFixture(async (root, opts) => {
    const calls: any[] = [];
    const urls: string[] = [];
    const result = await install(opts, {
      download: async (url: string) => { urls.push(url); return r.download(url); },
      // Synthetic process controls; actual production runtime is exercised in installed-cli.
      run: async (...args: any[]) => { calls.push(args); return fakeNpm(args[0], args[1], args[2]); },
    });
    expect(result).toEqual({
      version: '0.2.0', home: opts.home, binDir: opts.binDir,
      payloadRoot: join(opts.home, 'versions/0.2.0'),
      executable: join(opts.binDir, 'backend-kit'), alreadyInstalled: false,
    });
    expect(urls).toEqual(['SHA256SUMS', 'release-manifest.json', 'backend-kit-0.2.0.tar.gz']
      .map(f => 'https://github.com/thequietenso/backend-automation/releases/download/v0.2.0/' + f));
    expect(calls.map(c => [c[0], c[1]])).toEqual([
      ['npm', ['--version']],
      ['npm', [
        'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
        '--fetch-retries=0', '--fetch-timeout=30000', '--registry=https://registry.npmjs.org/',
        '--umask=0022', '--userconfig=/dev/null',
        expect.stringMatching(/^--globalconfig=.*\/\.install-lock\/npm-global\.ini$/),
      ]],
      [process.execPath, [join(calls[1][2].cwd, 'dist/cli.js'), '--version']],
    ]);
    expect(calls[1][2]).toMatchObject({
      cwd: expect.stringMatching(/\.stage-/), timeout: 180000, maxBuffer: 1048576,
      env: { npm_config_fetch_retries: '0', npm_config_fetch_timeout: '30000' },
    });
    expect(calls[2][2]).toMatchObject({
      cwd: calls[1][2].cwd, timeout: 30000, maxBuffer: 65536,
      encoding: 'utf8', killSignal: 'SIGKILL', env: calls[1][2].env,
    });
    for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'npm_config_prefix', 'npm_config_global']) {
      expect(calls[1][2].env[key]).toBeUndefined();
      expect(calls[2][2].env[key]).toBeUndefined();
    }
    expect(await readFile(join(result.payloadRoot, 'src/cli.ts'))).toEqual(r.files['src/cli.ts']);
    expect(spawnSync(result.executable, [], { encoding: 'utf8' }).stdout).toBe('fixture only\n');
    expect(existsSync(join(root, '.profile'))).toBe(false);
  });
});

it.each([['darwin','26.7.0'],['linux','22.11.0'],['linux','23.1.0'],['linux','25.0.0'],['linux','not-a-version']])('rejects unsupported platform/Node before network or mutation (%s %s)',async(platform,nodeVersion)=>{
 const install=await installer();await ownedFixture(async(_root,opts)=>{
  await expect(install(opts,{platform,nodeVersion,download:()=>{throw new Error('network must not run');},run:fakeNpm})).rejects.toThrow(/Linux|Node/);
  expect(existsSync(opts.home)).toBe(false);
 });
});

it('fails missing npm, download and checksum mismatch without reflecting secrets or publishing',async()=>{
 const install=await installer();const r=await release();
 await ownedFixture(async(_root,opts)=>{
  for(const adapters of [
   {run:async()=>{throw new Error('SECRET_PREREQ');},download:r.download},
   {run:fakeNpm,download:async()=>{throw new Error('SECRET_HTTP_BODY');}},
   {run:fakeNpm,download:async(url:string)=>url.endsWith('tar.gz')?Buffer.from('SECRET_ARCHIVE'):r.download(url)},
   {run:fakeNpm,download:async()=>Buffer.alloc(64*1024*1024+1)},
  ]) {
   let message='';try{await install(opts,adapters);}catch(e){message=String(e);}
   expect(message).toMatch(/npm|download|checksum|bound/i);expect(message).not.toContain('SECRET');
   expect(existsSync(join(opts.binDir,'backend-kit'))).toBe(false);
   expect(existsSync(opts.home)).toBe(false);
  }
 });
});

it('refuses npm without lockfile-v3/omit support before network or writes',async()=>{
 const install=await installer();await ownedFixture(async(_root,opts)=>{
  await expect(install(opts,{run:async()=>({stdout:'6.14.0\n',stderr:''}),download:async()=>{throw new Error('network must not run');}})).rejects.toThrow(/npm prerequisite/i);
  expect(existsSync(opts.home)).toBe(false);
 });
});

it.each(['../escape','/absolute','backend-kit-0.2.0/a/../alias','backend-kit-0.2.0//alias','backend-kit-0.2.0/a\tsecret'])('rejects unsafe tar member %s before writes',async(path)=>{
 const install=await installer();const r=await release('0.2.0',tar=>Buffer.concat([member(path),tar]));
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/archive|member|path/i);expect(existsSync(opts.home)).toBe(false);});
});
it.each(['1','2','3','4','6','x','g','L'])('rejects link/device/extended tar type %s',async(type)=>{
 const install=await installer(),r=await release('0.2.0',tar=>Buffer.concat([member('backend-kit-0.2.0/extra',Buffer.alloc(0),type),tar]));
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/archive|type|member/i);expect(existsSync(opts.home)).toBe(false);});
});
it.each(['duplicate','header','length','trailing','oversized','inventory','mode','missing-control'])('rejects malformed %s and inventory mismatch',async(kind)=>{
 const install=await installer();const r=await release('0.2.0',tar=>{
  if(kind==='duplicate')return Buffer.concat([tar.subarray(0,512),tar]);
  if(kind==='header'){tar[0]=88;return tar;}
  if(kind==='length')return tar.subarray(0,tar.length-513);
  if(kind==='trailing')return Buffer.concat([tar,Buffer.from('hidden')]);
  if(kind==='oversized')return Buffer.alloc(64*1024*1024+1);
  return tar;
 },m=>{if(kind==='inventory')m.files[0].sha256='0'.repeat(64);if(kind==='mode')m.files[0].mode='0777';if(kind==='missing-control')m.files=m.files.filter((f:any)=>f.path!=='src/execution/manifest.ts');});
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/archive|manifest|member|inventory|bound|control/i);expect(existsSync(opts.home)).toBe(false);});
});

it('rejects invalid versions, controls, root/relative/alias/overlapping destinations without writes',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(root,opts)=>{
  await mkdir(join(root,'actual'));await symlink(join(root,'actual'),join(root,'alias'));
  for(const change of [{version:'latest'},{version:'0.2.0\nSECRET'},{home:'/'},{home:'relative'},{home:join(root,'alias/new')},{home:root+'/actual/../new'},{binDir:opts.home},{home:root+'\nsecret'},{mirror:'https://evil.invalid'}])
   await expect(install({...opts,...change},{download:r.download,run:fakeNpm})).rejects.toThrow(/version|path|destination|option|canonical/i);
  expect(await readdir(join(root,'actual'))).toEqual([]);expect(existsSync(opts.home)).toBe(false);
 });
});

it('preserves unrelated launchers/nonempty prefixes and rejects writable ownership',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(_root,opts)=>{
  await mkdir(opts.binDir,{recursive:true});await writeFile(join(opts.binDir,'backend-kit'),'unrelated');
  await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/launcher|owned/i);
  expect(await readFile(join(opts.binDir,'backend-kit'),'utf8')).toBe('unrelated');expect(existsSync(opts.home)).toBe(false);
 });
 await ownedFixture(async(_root,opts)=>{await mkdir(opts.home,{recursive:true});await writeFile(join(opts.home,'mine'),'keep');await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/owned|empty/i);expect(await readFile(join(opts.home,'mine'),'utf8')).toBe('keep');});
 await ownedFixture(async(_root,opts)=>{await mkdir(opts.binDir,{recursive:true});await chmod(opts.binDir,0o777);await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/owned|permission|writable/i);expect(existsSync(opts.home)).toBe(false);});
});

it('verifies owned repeats, retains prior versions on updates, and refuses drift/launcher tampering',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(_root,opts)=>{
  const one=await install(opts,{download:r.download,run:fakeNpm});
  const again=await install(opts,{download:r.download,run:fakeNpm});expect(again.alreadyInstalled).toBe(true);
  const next=await release('0.2.1');const two=await install({...opts,version:'0.2.1'},{download:next.download,run:fakeNpm});
  expect(existsSync(join(one.payloadRoot,'dist/cli.js'))).toBe(true);expect(two.payloadRoot).not.toBe(one.payloadRoot);
  expect(await readFile(two.executable,'utf8')).toContain(two.payloadRoot);
  await writeFile(join(two.payloadRoot,'src/cli.ts'),'changed');await expect(install({...opts,version:'0.2.1'},{download:next.download,run:fakeNpm})).rejects.toThrow(/changed|integrity|payload/i);
  await writeFile(two.executable,'unrelated');await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/launcher|owned/i);expect(await readFile(two.executable,'utf8')).toBe('unrelated');
 });
});

it('cleans failed staging, withholds npm errors, and never follows version/receipt symlinks',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(root,opts)=>{
  await expect(install(opts,{download:r.download,run:async(c:string,a:string[],o:any)=>{if(a[0]==='ci')throw new Error('SECRET_NPM');return fakeNpm(c,a,o);}})).rejects.toThrow(/^npm installation failed/);
  expect(existsSync(join(opts.binDir,'backend-kit'))).toBe(false);
  expect((await readdir(opts.home)).some(n=>n.startsWith('.stage')||n==='.install-lock')).toBe(false);
  await mkdir(join(root,'unrelated'));await symlink(join(root,'unrelated'),join(opts.home,'versions/0.2.0'));
  await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/owned|version|payload|receipt/i);
  expect(await readdir(join(root,'unrelated'))).toEqual([]);
 });
});

it.each(['extra-directory','runtime-edit','runtime-symlink'])('refuses owned repeat %s without overwriting drift',async(kind)=>{
 const install=await installer(),r=await release();await ownedFixture(async(root,opts)=>{
  const one=await install(opts,{download:r.download,run:fakeNpm});
  if(kind==='extra-directory')await mkdir(join(one.payloadRoot,'unexpected'),{mode:0o755});
  if(kind==='runtime-edit')await writeFile(join(one.payloadRoot,'node_modules/extra.js'),'changed');
  if(kind==='runtime-symlink')await symlink(root,join(one.payloadRoot,'node_modules/external'));
  await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/integrity|payload|runtime/i);
 });
});
it.each(['shrinkwrap','lock-path'])('rejects install control override %s before npm ci',async(kind)=>{
 const install=await installer();const r=await release('0.2.0',undefined,undefined,files=>{
  if(kind==='shrinkwrap')files['npm-shrinkwrap.json']=Buffer.from('{}');
  else{const lock=JSON.parse(files['package-lock.json']!.toString());lock.packages['node_modules/../escape']={...lock.packages['node_modules/pg']};files['package-lock.json']=Buffer.from(JSON.stringify(lock));}
 });
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/control|manifest|path/i);expect(existsSync(opts.home)).toBe(false);});
});
it('does not continue mutation or cleanup after a simulated fatal storage error',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(_root,opts)=>{
  const fatal=Object.assign(new Error('simulated storage failure'),{code:'EIO'});
  await expect(install(opts,{download:r.download,run:async(c:string,a:string[],o:any)=>{if(a[0]==='ci')throw fatal;return fakeNpm(c,a,o);}})).rejects.toBe(fatal);
  expect((await readdir(opts.home)).some(n=>n.startsWith('.stage-'))).toBe(true);
  expect(existsSync(join(opts.home,'.install-lock'))).toBe(true);
  expect(existsSync(join(opts.binDir,'backend-kit'))).toBe(false);
 });
});

it.each(['zero-padding','second-gzip'])('rejects compressed extra trailing %s',async(kind)=>{
 const install=await installer(),r=await release();
 const name='backend-kit-0.2.0.tar.gz',bytes=Buffer.concat([r.assets[name]!,kind==='zero-padding'?Buffer.alloc(8):gzipSync(Buffer.alloc(0))]);
 const m=JSON.parse(r.assets['release-manifest.json']!.toString());m.archive.size=bytes.length;m.archive.sha256=hash(bytes);
 r.assets[name]=bytes;r.assets['release-manifest.json']=Buffer.from(JSON.stringify(m));r.assets.SHA256SUMS=Buffer.from(`${hash(bytes)}  ${name}\n${hash(r.assets['release-manifest.json'])}  release-manifest.json\n`);
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/archive|trailing/i);expect(existsSync(opts.home)).toBe(false);});
});

it('never replaces an unowned version directory that appears while npm runs',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(_root,opts)=>{
  const target=join(opts.home,'versions/0.2.0');let inode=0;
  await expect(install(opts,{download:r.download,run:async(c:string,a:string[],o:any)=>{
   const result=await fakeNpm(c,a,o);
   if(a[0]==='ci'){await mkdir(target,{mode:0o755});inode=(await lstat(target)).ino;}
   return result;
  }})).rejects.toThrow(/version|exist/i);
  expect((await lstat(target)).ino).toBe(inode);expect(await readdir(target)).toEqual([]);
  expect(existsSync(join(opts.binDir,'backend-kit'))).toBe(false);
 });
});
it('resolves documented environment defaults and overrides without touching live HOME',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(root)=>{
  vi.stubEnv('HOME',root);vi.stubEnv('XDG_DATA_HOME',join(root,'xdg data'));
  vi.stubEnv('BACKEND_KIT_HOME',undefined);vi.stubEnv('BACKEND_KIT_BIN_DIR',undefined);vi.stubEnv('BACKEND_KIT_VERSION',undefined);
  try{
   const result=await install({}, {download:r.download,run:fakeNpm});
   expect(result.home).toBe(join(root,'xdg data/backend-kit'));expect(result.binDir).toBe(join(root,'.local/bin'));
   const next=await release('0.2.1');vi.stubEnv('BACKEND_KIT_HOME',join(root,'custom data'));vi.stubEnv('BACKEND_KIT_BIN_DIR',join(root,'custom bin'));vi.stubEnv('BACKEND_KIT_VERSION','0.2.1');
   const overridden=await install({}, {download:next.download,run:fakeNpm});expect(overridden.home).toBe(join(root,'custom data'));expect(overridden.binDir).toBe(join(root,'custom bin'));expect(overridden.version).toBe('0.2.1');
  }finally{vi.unstubAllEnvs();}
 });
});

it.each(['schema','version','root','sourceCommit','duplicate-path','unsorted','negative-size','oversized-file'])('rejects invalid manifest %s before any writes',async(kind)=>{
 const install=await installer(),r=await release('0.2.0',undefined,m=>{
  if(kind==='schema')m.schemaVersion=2;if(kind==='version')m.version='9.9.9';if(kind==='root')m.archive.root='other';if(kind==='sourceCommit')m.sourceCommit='invalid';
  if(kind==='duplicate-path')m.files.splice(1,0,m.files[0]);if(kind==='unsorted')m.files.reverse();if(kind==='negative-size')m.files[0].size=-1;if(kind==='oversized-file')m.files[0].size=4*1024*1024+1;
 });
 await ownedFixture(async(_root,opts)=>{await expect(install(opts,{download:r.download,run:fakeNpm})).rejects.toThrow(/manifest/i);expect(existsSync(opts.home)).toBe(false);});
});
it('failed update leaves the previous owned version and launcher intact',async()=>{
 const install=await installer(),r=await release();await ownedFixture(async(_root,opts)=>{
  const one=await install(opts,{download:r.download,run:fakeNpm}),launcher=await readFile(one.executable);
  const next=await release('0.2.1');
  await expect(install({...opts,version:'0.2.1'},{download:next.download,run:async(c:string,a:string[],o:any)=>{if(a[0]==='ci')throw new Error('PRIVATE_NPM_OUTPUT');return fakeNpm(c,a,o);}})).rejects.toThrow(/npm installation failed/);
  expect(await readFile(one.executable)).toEqual(launcher);expect(existsSync(join(opts.home,'versions/0.2.1'))).toBe(false);
  expect(spawnSync(one.executable,[],{encoding:'utf8'}).stdout).toBe('fixture only\n');
 });
});

it.each([false, true])('launcher cleanup denial preserves the published installation (update=%s)', async update => {
  const install = await installer();
  const r = await release();
  await ownedFixture(async (_root, opts) => {
    if (update) await install(opts, { download: r.download, run: fakeNpm });
    const version = update ? '0.2.1' : '0.2.0';
    const selected = update ? await release(version) : r;
    fault.launcherCleanup = true;
    try {
      await expect(install({ ...opts, version }, { download: selected.download, run: fakeNpm }))
        .rejects.toThrow('simulated cleanup denial');
      expect(existsSync(join(opts.home, 'versions', version, 'dist/cli.js'))).toBe(true);
      expect(existsSync(join(opts.home, 'receipts', version + '.json'))).toBe(true);
      expect(spawnSync(join(opts.binDir, 'backend-kit'), [], { encoding: 'utf8' }).stdout).toBe('fixture only\n');
      expect((await install({ ...opts, version }, { download: selected.download, run: fakeNpm })).alreadyInstalled).toBe(true);
      expect((await readdir(opts.home)).some(n => n.startsWith('.stage-') || n === '.install-lock')).toBe(false);
      expect((await readdir(opts.binDir)).some(n => n.startsWith('.backend-kit-launcher-'))).toBe(false);
      if (update) expect(existsSync(join(opts.home, 'versions/0.2.0/dist/cli.js'))).toBe(true);
    } finally { fault.launcherCleanup = false; }
  });
});

it.each([false, true].flatMap(update =>
  ['startup-failure', 'wrong-version', 'extra-output', 'stderr', 'nonzero-object', 'nonzero-status', 'timeout', 'overflow', 'fatal'].map(kind => ({ update, kind })),
))('withholds publication on staged smoke $kind (update=$update)', async ({ update, kind }) => {
  const install = await installer();
  await ownedFixture(async (_root, opts) => {
    const original = await release();
    const one = update ? await install(opts, { download: original.download, run: fakeNpm }) : null;
    const before = one ? {
      launcher: await readFile(one.executable),
      receipt: await readFile(join(opts.home, 'receipts/0.2.0.json')),
      cli: await readFile(join(one.payloadRoot, 'dist/cli.js')),
    } : null;
    const version = update ? '0.2.1' : '0.2.0';
    const next = await release(version, undefined, undefined, files => {
      const program = kind === 'startup-failure' ? 'throw new Error("PRIVATE_SMOKE_DIAGNOSTIC");'
        : kind === 'wrong-version' ? 'console.log("9.9.9");'
        : kind === 'extra-output' ? `console.log(${JSON.stringify(version + '\nPRIVATE_SMOKE_DIAGNOSTIC')});`
        : kind === 'stderr' ? `console.log(${JSON.stringify(version)}); console.error("PRIVATE_SMOKE_DIAGNOSTIC");`
        : `console.log(${JSON.stringify(version)});`;
      files['dist/cli.js'] = Buffer.from(program);
    });
    const fatal = Object.assign(new Error('injected staged process storage failure'), { code: 'EROFS' });
    let smokeCalled = false;
    const error = await install({ ...opts, version }, {
      download: next.download,
      run: async (command: string, args: string[], options: any) => {
        if (command !== process.execPath) return fakeNpm(command, args, options);
        smokeCalled = true;
        expect(args).toEqual([join(options.cwd, 'dist/cli.js'), '--version']);
        expect(options).toMatchObject({ timeout: 30000, maxBuffer: 65536, encoding: 'utf8', killSignal: 'SIGKILL' });
        expect(options.env.NODE_OPTIONS).toBeUndefined();
        expect(options.env.NODE_PATH).toBeUndefined();
        expect(existsSync(join(opts.home, 'versions', version))).toBe(false);
        expect(existsSync(join(opts.home, 'receipts', version + '.json'))).toBe(false);
        if (before) expect(await readFile(one!.executable)).toEqual(before.launcher);
        else expect(existsSync(join(opts.binDir, 'backend-kit'))).toBe(false);
        // Real Node for startup/wrong/extra/stderr cases; npm alone is synthetic here.
        if (kind === 'nonzero-object') return { stdout: version + '\n', stderr: '', code: 1 };
        if (kind === 'nonzero-status') return { stdout: version + '\n', stderr: '', status: 1 };
        if (kind === 'timeout' || kind === 'overflow') {
          throw Object.assign(new Error('PRIVATE_SMOKE_DIAGNOSTIC'), {
            code: kind === 'timeout' ? 'ETIMEDOUT' : 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
          });
        }
        if (kind === 'fatal') throw fatal;
        return promisify(execFile)(command, args, options);
      },
    }).then(() => null, (e: unknown) => e);
    expect.soft(smokeCalled).toBe(true);
    if (kind === 'fatal') expect.soft(error).toBe(fatal);
    else {
      expect.soft(error).toBeInstanceOf(Error);
      expect.soft(String(error)).toMatch(/staged CLI validation failed/);
      expect.soft(String(error)).not.toContain('PRIVATE_SMOKE_DIAGNOSTIC');
    }
    expect.soft(existsSync(join(opts.home, 'versions', version))).toBe(false);
    expect.soft(existsSync(join(opts.home, 'receipts', version + '.json'))).toBe(false);
    if (before) {
      expect.soft(await readFile(one!.executable)).toEqual(before.launcher);
      expect.soft(await readFile(join(opts.home, 'receipts/0.2.0.json'))).toEqual(before.receipt);
      expect.soft(await readFile(join(one!.payloadRoot, 'dist/cli.js'))).toEqual(before.cli);
      const working = spawnSync(one!.executable, [], { encoding: 'utf8' });
      expect.soft(working.status).toBe(0);
      expect.soft(working.stdout).toBe('fixture only\n');
      // A repeat rechecks the entire old payload/runtime inventory, not just the CLI file.
      if (kind !== 'fatal') {
        expect.soft((await install(opts, { download: original.download, run: fakeNpm })).alreadyInstalled).toBe(true);
      }
    } else expect.soft(existsSync(join(opts.binDir, 'backend-kit'))).toBe(false);
    const privateState = (await readdir(opts.home)).filter(name => name.startsWith('.stage-') || name === '.install-lock');
    if (kind === 'fatal') expect.soft(privateState).toHaveLength(2);
    else expect.soft(privateState).toEqual([]);
  });
});

it('direct-file and stdin entries reject invalid versions before requests with generic diagnostics',async()=>{
 await installer();const env={...process.env,BACKEND_KIT_VERSION:'SECRET_INVALID',NODE_OPTIONS:undefined};
 for(const stdin of [false,true]){
  const p=spawnSync(process.execPath,stdin?['--input-type=module']:['install.mjs'],{input:stdin?await readFile('install.mjs'):undefined,env,encoding:'utf8',timeout:10000});
  expect(p.status).toBe(1);expect(p.stderr).toMatch(/version/i);expect(p.stderr).not.toContain('SECRET_INVALID');
 }
});
