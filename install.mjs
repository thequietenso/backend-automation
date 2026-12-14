#!/usr/bin/env node
// Proposed Linux installer. Defaults: BACKEND_KIT_VERSION=0.2.0,
// BACKEND_KIT_HOME=${XDG_DATA_HOME:-$HOME/.local/share}/backend-kit,
// BACKEND_KIT_BIN_DIR=$HOME/.local/bin. No PATH/profile/global changes.
// Same-release SHA256SUMS detects corruption, not independent publisher authenticity.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, inflateRawSync } from 'node:zlib';

const LIMIT = 64 * 1024 * 1024;
const exec = promisify(execFile);
const hash = value => createHash('sha256').update(value).digest('hex');
const versionOK = value => typeof value === 'string' && /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value);
const safeMember = value => typeof value === 'string' && /^[A-Za-z0-9_./-]+$/.test(value)
  && value.split('/').every(p => p && p !== '.' && p !== '..' && !p.startsWith('.') && p !== 'node_modules');
const inside = (parent, child) => child === parent || child.startsWith(parent + sep);
const uid = () => process.getuid();
const fail = message => { throw new Error(message); };
const json = bytes => { try { return JSON.parse(bytes.toString('utf8')); } catch { fail('Invalid manifest or installer state'); } };
const statOrNull = async path => { try { return await lstat(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const ioFatal = e => ['EIO', 'EROFS'].includes(e?.code);
function nodeOK(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [, major, minor] = match.map(Number);
  return major === 22 && minor >= 12 || major === 24 || major >= 26;
}

// Only GitHub's HTTPS asset handoff is permitted. No environment-selected mirrors.
async function download(url, limit) {
  const deadline = Date.now() + 30000;
  async function request(target, redirects = 0) {
    const u = new URL(target);
    if (u.protocol !== 'https:' || u.username || u.password || u.port
      || !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(u.hostname)
      || redirects > 5 || Date.now() >= deadline) fail('Release download rejected');
    return new Promise((resolvePromise, reject) => {
      const req = https.get(u, { headers: { 'User-Agent': 'backend-kit-installer', Accept: 'application/octet-stream' } }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          res.destroy();
          if (!res.headers.location) { reject(new Error('Release download failed')); return; }
          request(new URL(res.headers.location, u).href, redirects + 1).then(resolvePromise, reject);
          return;
        }
        if (res.statusCode !== 200 || (res.headers['content-length'] && (!/^\d+$/.test(res.headers['content-length']) || Number(res.headers['content-length']) > limit))) {
          res.destroy(); reject(new Error('Release download failed or exceeds bound')); return;
        }
        let size = 0; const chunks = [];
        res.on('data', bytes => {
          size += bytes.length;
          if (size > limit) { res.destroy(new Error('Release download exceeds bound')); return; }
          chunks.push(bytes);
        });
        res.on('end', () => resolvePromise(Buffer.concat(chunks)));
        res.on('error', () => reject(new Error('Release download failed')));
        res.on('aborted', () => reject(new Error('Release download failed')));
      });
      const timer = setTimeout(() => req.destroy(new Error('Release download timed out')), Math.max(1, deadline - Date.now()));
      req.on('close', () => clearTimeout(timer));
      req.on('error', () => reject(new Error('Release download failed')));
    });
  }
  return request(url);
}

function manifestCheck(m, version) {
  const root = 'backend-kit-' + version;
  if (!m || m.schemaVersion !== 1 || m.name !== 'backend-kit' || m.version !== version
      || !/^[a-f0-9]{40,64}$/.test(m.sourceCommit) || m.archive?.file !== root + '.tar.gz'
      || m.archive.root !== root || !/^[a-f0-9]{64}$/.test(m.archive.sha256)
      || !Number.isSafeInteger(m.archive.size) || m.archive.size <= 0 || m.archive.size > LIMIT
      || !Array.isArray(m.files) || !m.files.length || m.files.length > 4096) fail('Invalid release manifest');
  let previous = '', size = 0;
  for (const f of m.files) {
    if (!safeMember(f.path) || !(['package.json','package-lock.json','tsconfig.json','LICENSE','README.md','CONTRIBUTING.md','SECURITY.md','integrations/hermes/SKILL.md','integrations/hermes/references/specification-workflow.md','examples/notes/backend-spec.json'].includes(f.path)
        || /^src\/.+\.ts$/.test(f.path) || /^dist\/.+\.(js|d\.ts)$/.test(f.path) || f.path.startsWith('templates/')
        || /^docs\/[^/]+\.md$/.test(f.path) && f.path !== 'docs/status-history.md')
        || f.path <= previous || !/^[a-f0-9]{64}$/.test(f.sha256)
        || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > 4 * 1024 * 1024
        || f.mode !== (f.path === 'dist/cli.js' ? '0755' : '0644')) fail('Invalid manifest inventory');
    previous = f.path; size += f.size;
  }
  const paths = new Set(m.files.map(f => f.path));
  if (size > 32 * 1024 * 1024 || ['package.json', 'package-lock.json', 'tsconfig.json', 'LICENSE',
    'src/cli.ts', 'src/execution/manifest.ts', 'dist/cli.js', 'templates/npm-global.ini', 'examples/notes/backend-spec.json'].some(p => !paths.has(p))
    || !m.files.some(f => f.path.startsWith('templates/nest-rest/'))) fail('Missing release controls or manifest bound exceeded');
  return m;
}

// Validate the entire native ustar stream before creating any destination.
function validateTar(archive, m) {
  let tar;
  try {
    // The builder emits one gzip stream with no optional header fields. Reject gzip padding
    // and concatenated streams too, even when the extra stream decodes to nothing.
    if (archive.length < 18 || !archive.subarray(0,4).equals(Buffer.from([31,139,8,0]))) fail('Invalid archive gzip header');
    const raw = inflateRawSync(archive.subarray(10,-8),{maxOutputLength:LIMIT,info:true});
    if (raw.engine.bytesWritten !== archive.length - 18) fail('Extra compressed archive trailing content');
    tar = gunzipSync(archive,{maxOutputLength:LIMIT}); // also verifies gzip CRC and ISIZE
  } catch { fail('Invalid or oversized compressed archive or trailing content'); }
  const files = new Map(), directories = new Set(), expectedDirs = new Set([m.archive.root + '/']);
  const expected = new Map(m.files.map(f => [m.archive.root + '/' + f.path, f]));
  for (const path of expected.keys()) {
    let parent = dirname(path);
    while (parent !== '.') { expectedDirs.add(parent + '/'); parent = dirname(parent); }
  }
  const field = (h, start, length) => {
    const b = h.subarray(start, start + length), end = b.indexOf(0);
    const text = end < 0 ? b : b.subarray(0, end);
    if ((end >= 0 && b.subarray(end).some(v => v !== 0)) || text.some(v => v < 32 || v > 126)) fail('Invalid archive header');
    return text.toString('ascii');
  };
  const octal = (h, start, length) => {
    const text = h.subarray(start, start + length).toString('ascii');
    if (!new RegExp('^[0-7]{' + (length - 1) + '}\\x00$').test(text)) fail('Invalid archive numeric header');
    return parseInt(text, 8);
  };
  let offset = 0, count = 0;
  while (offset + 512 <= tar.length && tar.subarray(offset, offset + 512).some(b => b !== 0)) {
    if (++count > 8192) fail('Archive member bound exceeded');
    const h = tar.subarray(offset, offset + 512);
    if (!/^[0-7]{6}\x00 $/.test(h.subarray(148,156).toString('ascii'))) fail('Invalid archive checksum header');
    const checksum = h.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
    if (checksum !== parseInt(h.subarray(148,154).toString('ascii'),8)
      || h.subarray(257,265).toString('ascii') !== 'ustar\x0000'
      || h.subarray(157,257).some(b => b !== 0) || h.subarray(265,345).some(b => b !== 0)
      || h.subarray(500).some(b => b !== 0)) fail('Invalid archive header or link');
    const name = field(h,0,100), prefix = field(h,345,155), path = (prefix ? prefix + '/' : '') + name;
    const type = String.fromCharCode(h[156]), directory = type === '5';
    if (!['0','5'].includes(type) || !safeMember(directory ? path.slice(0,-1) : path)
      || (directory && !path.endsWith('/')) || (!directory && path.endsWith('/'))
      || !path.startsWith(m.archive.root + '/')) fail('Unsafe archive member path or type');
    const mode = octal(h,100,8), size = octal(h,124,12);
    if (octal(h,108,8) !== 0 || octal(h,116,8) !== 0 || octal(h,136,12) !== 0
      || size > 4 * 1024 * 1024 || (directory && (size !== 0 || mode !== 0o755))) fail('Invalid archive member controls');
    const end = offset + 512 + size, next = end + (512 - size % 512) % 512;
    if (next > tar.length || tar.subarray(end,next).some(b => b !== 0)) fail('Invalid archive member length');
    if (directory) {
      if (!expectedDirs.has(path) || directories.has(path)) fail('Unexpected or duplicate archive directory');
      directories.add(path);
    } else {
      const f = expected.get(path), content = tar.subarray(offset + 512,end);
      if (!f || files.has(f.path) || f.size !== size || parseInt(f.mode,8) !== mode || hash(content) !== f.sha256) fail('Archive inventory mismatch');
      files.set(f.path, content);
    }
    offset = next;
  }
  if (tar.length - offset !== 1024 || tar.subarray(offset).some(b => b !== 0)
      || files.size !== expected.size || directories.size !== expectedDirs.size) fail('Incomplete archive or extra trailing content');
  const pkg = json(files.get('package.json')), lock = json(files.get('package-lock.json'));
  if (pkg.name !== 'backend-automation' || pkg.version !== m.version || pkg.type !== 'module'
    || pkg.bin?.['backend-kit'] !== 'dist/cli.js' || pkg.engines?.node !== '^22.12.0 || ^24.0.0 || >=26.0.0'
    || lock.lockfileVersion !== 3 || lock.name !== pkg.name || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version
    || ['dependencies','devDependencies','engines'].some(k => JSON.stringify(pkg[k]) !== JSON.stringify(lock.packages[''][k]))) fail('Invalid release package controls');
  for (const [path, item] of Object.entries(lock.packages)) {
    if (path === '') continue;
    if (!path.startsWith('node_modules/') || !/^[A-Za-z0-9_@./-]+$/.test(path)
      || path.split('/').some(part => !part || part === '.' || part === '..') || item.link || typeof item.resolved !== 'string'
      || !item.resolved.startsWith('https://registry.npmjs.org/') || !/^sha512-[A-Za-z0-9+/]+=*$/.test(item.integrity)) fail('Unsafe locked dependency controls');
  }
  return files;
}

async function canonicalDestination(path) {
  if (typeof path !== 'string' || /[\x00-\x1f\x7f]/.test(path) || !isAbsolute(path) || resolve(path) !== path
      || path === '/' || path === homedir()) fail('Unsafe destination path');
  let current = '/';
  for (const part of path.slice(1).split('/')) {
    current = join(current,part);
    const stat = await statOrNull(current);
    if (!stat) break;
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(current) !== current) fail('Destination paths must be canonical directories');
    // Operator-owned ancestors are the operator's trust boundary; never repair permissions.
    // Reject world-writable non-sticky ancestors and group-writable foreign ancestors.
    if (!(stat.mode & 0o1000) && ((stat.mode & 0o002) || (stat.uid !== uid() && (stat.mode & 0o020)))) fail('Unsafe writable destination ancestor');
  }
  const stat = await statOrNull(path);
  if (stat && (stat.uid !== uid() || stat.mode & 0o022)) fail('Destination must be user-owned and not group/world writable');
  let parent = dirname(path);
  while (!await statOrNull(parent)) parent = dirname(parent);
  if (!stat && (await lstat(parent)).uid !== uid()) fail('New destination requires a user-owned parent');
}
async function regular(path, limit = 4 * 1024 * 1024) {
  const s = await lstat(path);
  if (!s.isFile() || s.nlink !== 1 || s.uid !== uid() || s.size > limit || s.mode & 0o022) fail('Unsafe owned file or payload integrity');
  return readFile(path);
}
async function ownedDirectory(path) {
  const s = await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid() || s.mode & 0o022) fail('Unsafe owned version or receipt directory');
}
async function payloadCheck(root, m) {
  await ownedDirectory(root);
  const expected = new Map(m.files.map(f => [f.path,f]));
  const directories = new Set();
  for (const f of m.files) {
    let parent = dirname(f.path);
    while (parent !== '.') { directories.add(parent); parent = dirname(parent); }
  }
  const visit = async relative => {
    for (const name of await readdir(join(root,relative))) {
      const path = relative ? relative + '/' + name : name;
      if (path === 'node_modules') { await ownedDirectory(join(root,path)); continue; }
      const s = await lstat(join(root,path));
      if (s.isDirectory() && !s.isSymbolicLink()) {
        if (!directories.delete(path)) fail('Installed payload directory changed');
        await ownedDirectory(join(root,path)); await visit(path);
      }
      else {
        const f = expected.get(path);
        if (!f || s.size !== f.size || (s.mode & 0o777) !== parseInt(f.mode,8) || hash(await regular(join(root,path))) !== f.sha256) fail('Installed payload changed or integrity mismatch');
        expected.delete(path);
      }
    }
  };
  await visit('');
  if (expected.size) fail('Installed payload incomplete');
}
// Bind mutable npm-installed runtime bytes too; npm .bin symlinks must remain inside node_modules.
async function runtimeDigest(root, normalizeNewStage = false) {
  const directory = async path => {
    const s = await lstat(path);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid() || (s.mode & 0o7000)) fail('Unsafe runtime directory');
    if (normalizeNewStage) await chmod(path,(s.mode & 0o777) & ~0o022);
    else await ownedDirectory(path);
  };
  await directory(root);
  const records = []; let size = 0, count = 0;
  const visit = async relative => {
    for (const name of (await readdir(join(root,relative))).sort()) {
      if (++count > 10000) fail('Runtime inventory bound exceeded');
      const path = relative ? relative + '/' + name : name, absolute = join(root,path), s = await lstat(absolute);
      if (s.uid !== uid()) fail('Unsafe runtime ownership');
      if (s.isSymbolicLink()) {
        const target = await readlink(absolute);
        if (!inside(root,resolve(dirname(absolute),target)) || !inside(root,await realpath(absolute))) fail('Unsafe runtime link');
        records.push([path,'link',target]);
      } else if (s.isDirectory()) { await directory(absolute); records.push([path,'directory']); await visit(path); }
      else {
        if (!s.isFile() || s.nlink !== 1 || s.mode & 0o7000) fail('Unsafe runtime file');
        if (normalizeNewStage) await chmod(absolute,(s.mode & 0o777) & ~0o022);
        size += s.size;
        if (size > 128 * 1024 * 1024) fail('Runtime inventory bound exceeded');
        records.push([path,(s.mode & 0o777) & ~0o022,hash(await regular(absolute,32 * 1024 * 1024))]);
      }
    }
  };
  await visit(''); return hash(JSON.stringify(records));
}
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const launcherFor = payload => '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(join(payload,'dist/cli.js')) + ' "$@"\n';

/** Explicit download/run/runtime seams are for tests; CLI exposes no mirror or command override. */
export async function install(options = {}, adapters = {}) {
  if (Object.keys(options).some(k => !['version','home','binDir'].includes(k))) fail('Unknown installer option');
  if ((adapters.platform ?? process.platform) !== 'linux') fail('Installer requires Linux');
  if (!nodeOK(adapters.nodeVersion ?? process.versions.node)) fail('Unsupported Node version; requires ^22.12.0 || ^24.0.0 || >=26.0.0');
  const version = options.version ?? process.env.BACKEND_KIT_VERSION ?? '0.2.0';
  if (!versionOK(version)) fail('Invalid release version');
  const userHome = process.env.HOME || homedir();
  const home = options.home ?? process.env.BACKEND_KIT_HOME ?? join(process.env.XDG_DATA_HOME || join(userHome,'.local/share'),'backend-kit');
  const binDir = options.binDir ?? process.env.BACKEND_KIT_BIN_DIR ?? join(userHome,'.local/bin');
  await canonicalDestination(home); await canonicalDestination(binDir);
  if (inside(home,binDir) || inside(binDir,home)) fail('Overlapping destination paths');
  const executable = join(binDir,'backend-kit'), marker = join(home,'.backend-kit-owner.json');
  const ownerBytes = Buffer.from(JSON.stringify({schemaVersion:1,name:'backend-kit-installer',uid:uid(),home,binDir}) + '\n');
  const homeStat = await statOrNull(home);
  if (homeStat && (await readdir(home)).length && !await statOrNull(marker)) fail('Installation home must be empty or installer-owned');
  if (await statOrNull(marker)) {
    if (!(await regular(marker)).equals(ownerBytes)) fail('Installation home ownership mismatch');
    await ownedDirectory(join(home,'versions')); await ownedDirectory(join(home,'receipts'));
  } else if (await statOrNull(executable)) fail('Existing launcher is not installer-owned');
  // Validate the current launcher against an owned receipt before allowing any update.
  let active = null;
  if (await statOrNull(executable)) {
    const launcher = (await regular(executable)).toString('utf8');
    const names = await readdir(join(home,'receipts'));
    if (names.length > 100) fail('Owned release bound exceeded');
    for (const name of names) {
      if (!name.endsWith('.json') || !versionOK(name.slice(0,-5))) fail('Invalid owned release receipt');
      const receipt = json(await regular(join(home,'receipts',name)));
      if (receipt.launcher === launcher) {
        const v = name.slice(0,-5), payload = join(home,'versions',v);
        if (launcher !== launcherFor(payload)) fail('Owned launcher mismatch');
        manifestCheck(receipt.manifest,v); await payloadCheck(payload,receipt.manifest);
        if (await runtimeDigest(join(payload,'node_modules')) !== receipt.runtimeDigest) fail('Installed runtime integrity mismatch');
        active = v;
      }
    }
    if (!active) fail('Existing launcher is not installer-owned');
  }
  const env = Object.fromEntries(['PATH','HOME','TMPDIR','npm_config_cache'].filter(k => process.env[k] !== undefined).map(k => [k,process.env[k]]));
  Object.assign(env,{npm_config_fetch_retries:'0',npm_config_fetch_timeout:'30000',npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_fund:'false'});
  const run = adapters.run ?? exec;
  const childOptions = { env, timeout:180000, maxBuffer:1048576, encoding:'utf8', killSignal:'SIGKILL' };
  try {
    const result = await run('npm',['--version'],{...childOptions,cwd:userHome});
    if (!/^\d+\.\d+\.\d+\s*$/.test(result.stdout) || Number(result.stdout.split('.')[0]) < 9) fail('npm prerequisite requires npm >=9');
  } catch (e) { if (ioFatal(e)) throw e; fail('npm prerequisite unavailable (requires npm >=9)'); }
  const base = 'https://github.com/thequietenso/backend-automation/releases/download/v' + version + '/';
  const get = async (name, limit) => {
    let bytes;
    try { bytes = await (adapters.download ?? download)(base + name,limit); }
    catch (e) { if (ioFatal(e)) throw e; fail('Release download failed'); }
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > limit) fail('Release download bound exceeded');
    return bytes;
  };
  const sum = (await get('SHA256SUMS',4096)).toString('ascii');
  const archiveName = 'backend-kit-' + version + '.tar.gz';
  const match = new RegExp('^([a-f0-9]{64})  ' + archiveName.replaceAll('.','\\.') + '\\n([a-f0-9]{64})  release-manifest\\.json\\n$').exec(sum);
  if (!match) fail('Invalid release checksums');
  const manifestBytes = await get('release-manifest.json',1024 * 1024);
  if (hash(manifestBytes) !== match[2]) fail('Release manifest checksum mismatch');
  const manifest = manifestCheck(json(manifestBytes),version);
  const archive = await get(archiveName,LIMIT);
  if (hash(archive) !== match[1] || hash(archive) !== manifest.archive.sha256 || archive.length !== manifest.archive.size) fail('Release archive checksum mismatch');
  const files = validateTar(archive,manifest);
  const payloadRoot = join(home,'versions',version), receiptPath = join(home,'receipts',version + '.json');
  if (await statOrNull(payloadRoot) || await statOrNull(receiptPath)) {
    if (!await statOrNull(marker) || !await statOrNull(payloadRoot) || !await statOrNull(receiptPath)) fail('Unowned version or missing receipt');
    const receipt = json(await regular(receiptPath));
    if (JSON.stringify(receipt.manifest) !== JSON.stringify(manifest)) fail('Installed release manifest changed');
    await payloadCheck(payloadRoot,manifest);
    if (await runtimeDigest(join(payloadRoot,'node_modules')) !== receipt.runtimeDigest) fail('Installed runtime integrity mismatch');
    if (active !== version) fail('Requested version already installed but inactive; refusing implicit rollback');
    return {version,home,binDir,payloadRoot,executable,alreadyInstalled:true};
  }
  // From here onward only explicitly owned directories/files are mutated.
  await canonicalDestination(home); await canonicalDestination(binDir);
  await mkdir(home,{recursive:true,mode:0o700});
  if (!await statOrNull(marker)) {
    if ((await readdir(home)).length) fail('Installation home no longer empty');
    await writeFile(marker,ownerBytes,{flag:'wx',mode:0o600});
    await mkdir(join(home,'versions'),{mode:0o700}); await mkdir(join(home,'receipts'),{mode:0o700});
  }
  const lock = join(home,'.install-lock');
  try { await mkdir(lock,{mode:0o700}); } catch (e) { if (ioFatal(e)) throw e; fail('Another installer is active; owned lock retained'); }
  let stage, launcherTemp, published = false, receiptWritten = false, launcherPublished = false, storageStopped = false;
  const removeOwned = async (path, opts) => {
    try { await rm(path,opts); } catch (e) { if (ioFatal(e)) storageStopped = true; throw e; }
  };
  try {
    await ownedDirectory(join(home,'versions')); await ownedDirectory(join(home,'receipts'));
    if (await statOrNull(payloadRoot) || await statOrNull(receiptPath)) fail('Version appeared during installation');
    stage = await mkdtemp(join(home,'.stage-'));
    for (const [path,bytes] of files) {
      const target = join(stage,path);
      await mkdir(dirname(target),{recursive:true,mode:0o755});
      await writeFile(target,bytes,{flag:'wx',mode:0o600}); await chmod(target,parseInt(manifest.files.find(f => f.path === path).mode,8));
    }
    const globalConfig = join(lock,'npm-global.ini');
    await writeFile(globalConfig,'',{flag:'wx',mode:0o600});
    try {
      await run('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund',
        '--fetch-retries=0','--fetch-timeout=30000','--registry=https://registry.npmjs.org/',
        '--umask=0022','--userconfig=/dev/null','--globalconfig=' + globalConfig],{...childOptions,cwd:stage});
    } catch (e) { if (ioFatal(e)) throw e; fail('npm installation failed (diagnostics withheld)'); }
    // npm can create its root directories with the inherited umask even with --umask.
    // Restrict only our freshly installed private-stage runtime; never change an existing prefix.
    const runtime = await runtimeDigest(join(stage,'node_modules'),true);
    await payloadCheck(stage,manifest);
    // Start the exact new payload/runtime privately, before any version/receipt/launcher exposure.
    // --version is read-only; never inherit Node hooks or reveal child diagnostics.
    try {
      const result = await run(process.execPath,[join(stage,'dist/cli.js'),'--version'],
        {...childOptions,cwd:stage,timeout:30000,maxBuffer:65536});
      if (!result || result.stdout !== version + '\n' || result.stderr !== ''
          || (result.code != null && result.code !== 0) || (result.status != null && result.status !== 0)
          || result.signal || result.killed) fail('Invalid staged CLI result');
    } catch (e) { if (ioFatal(e)) throw e; fail('staged CLI validation failed (diagnostics withheld)'); }
    await mkdir(binDir,{recursive:true,mode:0o755}); await canonicalDestination(binDir);
    const launcher = launcherFor(payloadRoot);
    launcherTemp = await mkdtemp(join(binDir,'.backend-kit-launcher-'));
    const temporary = join(launcherTemp,'backend-kit');
    await writeFile(temporary,launcher,{flag:'wx',mode:0o700}); await chmod(temporary,0o755);
    if (active && (await regular(executable)).toString('utf8') !== launcherFor(join(home,'versions',active))) fail('Owned launcher changed during install');
    if (!active && await statOrNull(executable)) fail('Unrelated launcher appeared during install');
    // Exclusive reservation prevents rename() from replacing an unrelated empty directory
    // that appeared while npm ran. The launcher is still withheld during publication.
    try { await mkdir(payloadRoot,{mode:0o700}); }
    catch (e) { if (ioFatal(e)) throw e; fail('Version destination already exists or is unavailable'); }
    published = true;
    for (const name of await readdir(stage)) await rename(join(stage,name),join(payloadRoot,name));
    await writeFile(receiptPath,JSON.stringify({schemaVersion:1,manifest,launcher,runtimeDigest:runtime})+'\n',{flag:'wx',mode:0o600}); receiptWritten = true;
    // link is exclusive for first install, atomic rename only replaces a verified owned launcher.
    if (active) await rename(temporary,executable); else await link(temporary,executable);
    launcherPublished = true;
    // Remove our temporary hardlink so the public launcher is a single-link regular file.
    await removeOwned(launcherTemp,{recursive:true}); launcherTemp = null;
    return {version,home,binDir,payloadRoot,executable,alreadyInstalled:false};
  } catch (e) {
    if (ioFatal(e)) { storageStopped = true; throw e; }
    // Once the launcher is visible, cleanup failure must not remove its target/receipt.
    if (!launcherPublished) {
      if (receiptWritten) await removeOwned(receiptPath);
      if (published) await removeOwned(payloadRoot,{recursive:true});
    }
    throw e;
  } finally {
    if (!storageStopped) {
      if (stage) await removeOwned(stage,{recursive:true});
      if (launcherTemp) await removeOwned(launcherTemp,{recursive:true});
      await removeOwned(lock,{recursive:true});
    }
  }
}

// Node stdin ES modules have no argv[1] and an [eval*] module URL.
const direct = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
const stdin = !process.argv[1] && /\/\[eval(?:\d+)?\]$/.test(import.meta.url);
if (direct || stdin) {
  try {
    if (process.argv.slice(2).length) fail('Installer accepts environment configuration only');
    const result = await install();
    console.log(`backend-kit ${result.version} ${result.alreadyInstalled ? 'already installed' : 'installed'}.\nExecutable: ${result.executable}\nAdd ${result.binDir} to PATH yourself if needed; no profile was changed.\nExample: ${join(result.payloadRoot,'examples/notes/backend-spec.json')}`);
  } catch (e) {
    console.error(ioFatal(e) ? 'Storage I/O failure: stop; no repair or fallback attempted' : (e instanceof Error ? e.message : 'Installation failed'));
    process.exitCode = 1;
  }
}
