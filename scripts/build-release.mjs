#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const exec = promisify(execFile);
const LIMIT = 64 * 1024 * 1024;
const REQUIRED = ['package.json', 'package-lock.json', 'tsconfig.json', 'LICENSE', 'README.md',
  'CONTRIBUTING.md', 'SECURITY.md', 'integrations/hermes/SKILL.md', 'integrations/hermes/references/specification-workflow.md',
  'examples/notes/backend-spec.json', 'src/cli.ts', 'src/version.ts', 'src/execution/manifest.ts', 'templates/npm-global.ini'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (parent, child) => child === parent || child.startsWith(parent + sep);
const safePath = path => /^[A-Za-z0-9_./-]+$/.test(path) && path.split('/').every(p => p && p !== '.' && p !== '..'
  && !p.startsWith('.') && !['node_modules', 'cache', 'coverage', 'receipts', 'artifacts'].includes(p));
// No workstation traversal: only these registered payload categories are eligible.
const allowed = path => REQUIRED.includes(path) || /^src\/.+\.ts$/.test(path) || path.startsWith('templates/')
  || (/^docs\/[^/]+\.md$/.test(path) && path !== 'docs/status-history.md');
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = async (root, ...args) => (await exec('git', ['-C', root, ...args], { env: gitEnv, encoding: 'buffer', maxBuffer: LIMIT })).stdout;

async function assertClean(root, commit) {
  if ((await git(root, 'status', '--porcelain=v1', '--untracked-files=no')).length
      || (commit && (await git(root, 'rev-parse', 'HEAD')).toString().trim() !== commit)) {
    throw new Error('Release source must have a clean, unchanged tracked commit');
  }
}

async function assertRegular(root, path) {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const stat = await lstat(join(root, ...parts.slice(0, i)));
    if (i < parts.length ? !stat.isDirectory() || stat.isSymbolicLink() : !stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) {
      throw new Error('Unsafe release input type or size');
    }
  }
}

function controls(files) {
  const json = name => JSON.parse(files.get(name).toString('utf8'));
  const pkg = json('package.json'), lock = json('package-lock.json'), config = json('tsconfig.json');
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version) || pkg.name !== 'backend-automation' || pkg.private !== true
      || pkg.license !== 'MIT' || pkg.bin?.['backend-kit'] !== 'dist/cli.js' || pkg.type !== 'module'
      || lock.version !== pkg.version || lock.name !== pkg.name || lock.packages?.['']?.version !== pkg.version
      || lock.packages[''].name !== pkg.name || lock.lockfileVersion !== 3) throw new Error('Inconsistent release package controls');
  for (const field of ['dependencies', 'devDependencies', 'engines']) {
    if (JSON.stringify(pkg[field]) !== JSON.stringify(lock.packages[''][field])) throw new Error('Package and lock controls differ');
  }
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (lock.packages['node_modules/' + name]?.version !== version) throw new Error('Toolchain must use exact locked versions');
  }
  // Keep the shipped config intact, but reject config that could read/write outside staging.
  const keys = ['target','module','moduleResolution','strict','noUncheckedIndexedAccess','exactOptionalPropertyTypes',
    'verbatimModuleSyntax','rootDir','outDir','declaration','types'];
  const options = config.compilerOptions;
  if (Object.keys(config).some(key => !['compilerOptions','include'].includes(key))
      || JSON.stringify(config.include) !== '["src/**/*.ts"]' || !options
      || Object.keys(options).some(key => !keys.includes(key)) || options.rootDir !== 'src' || options.outDir !== 'dist'
      || options.declaration !== true || JSON.stringify(options.types) !== '["node"]') throw new Error('Unsafe staged compiler configuration');
  return { pkg, lock };
}

// POSIX ustar only: no extended headers, links, host ownership, timestamps or paths.
function tarEntry(path, content, mode, directory = false) {
  const header = Buffer.alloc(512);
  let name = path, prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const split = path.lastIndexOf('/', path.length - (directory ? 2 : 1));
    prefix = path.slice(0, split); name = path.slice(split + 1);
  }
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('Release member exceeds ustar path bounds');
  const text = (value, offset, length) => header.write(value, offset, length, 'ascii');
  const octal = (value, offset, length) => text(value.toString(8).padStart(length - 1, '0') + '\0', offset, length);
  text(name, 0, 100); octal(mode, 100, 8); octal(0, 108, 8); octal(0, 116, 8);
  octal(content.length, 124, 12); octal(0, 136, 12); header.fill(32, 148, 156);
  text(directory ? '5' : '0', 156, 1); text('ustar\0', 257, 6); text('00', 263, 2); text(prefix, 345, 155);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  text(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512)]);
}

function archivePayload(root, files) {
  const directories = new Set([root + '/']);
  for (const path of files.keys()) {
    let parent = dirname(root + '/' + path);
    while (parent !== '.') { directories.add(parent + '/'); parent = dirname(parent); }
  }
  const entries = new Map([...directories].map(path => [path, tarEntry(path, Buffer.alloc(0), 0o755, true)]));
  for (const [path, content] of files) entries.set(root + '/' + path, tarEntry(root + '/' + path, content, path === 'dist/cli.js' ? 0o755 : 0o644));
  const chunks = [...entries.keys()].sort().map(path => entries.get(path));
  const size = chunks.reduce((total, chunk) => total + chunk.length, 1024);
  if (size > LIMIT) throw new Error('Decoded release exceeds 64 MiB');
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]), { level: 9 });
}

/** Build a technical release candidate; public documentation/privacy gates are separate. */
export async function buildRelease({ sourceRoot, outputDir }) {
  if (process.platform !== 'linux') throw new Error('Release builds require Linux');
  if (!isAbsolute(sourceRoot) || !isAbsolute(outputDir)) throw new Error('Release paths must be absolute');
  const root = await realpath(sourceRoot);
  if (resolve(sourceRoot) !== root || (await realpath((await git(root, 'rev-parse', '--show-toplevel')).toString().trim())) !== root) {
    throw new Error('Ambiguous release source root');
  }
  await assertClean(root);
  const sourceCommit = (await git(root, 'rev-parse', 'HEAD')).toString().trim();
  if (!/^[a-f0-9]{40,64}$/.test(sourceCommit)) throw new Error('Invalid source commit');
  const files = new Map();
  const records = (await git(root, 'ls-tree', '-r', '-z', 'HEAD')).toString().split('\0').filter(Boolean);
  let total = 0;
  for (const record of records) {
    const separator = record.indexOf('\t');
    if (separator < 0) throw new Error('Invalid registered release record');
    const metadata = record.slice(0, separator), path = record.slice(separator + 1);
    if (!allowed(path)) continue;
    const [mode, type, object] = metadata.split(' ');
    if (!safePath(path) || type !== 'blob' || !['100644','100755'].includes(mode)) throw new Error('Unsafe registered release member');
    // safePath admits only canonical payload keys; never replace an existing input.
    if (files.has(path)) throw new Error('Duplicate release payload member');
    await assertRegular(root, path);
    const content = await git(root, 'cat-file', 'blob', object);
    total += content.length;
    if (content.length > 4 * 1024 * 1024 || total > 32 * 1024 * 1024 || files.size >= 4096) throw new Error('Release input bound exceeded');
    files.set(path, content);
  }
  if (REQUIRED.some(path => !files.has(path)) || ![...files.keys()].some(path => path.startsWith('templates/nest-rest/'))) throw new Error('Missing required release controls');
  const { pkg, lock } = controls(files);
  const modules = await realpath(join(root, 'node_modules'));
  const compiler = join(modules, 'typescript/bin/tsc');
  const installed = JSON.parse(await readFile(join(modules, 'typescript/package.json'), 'utf8'));
  if (installed.version !== pkg.devDependencies.typescript || installed.version !== lock.packages['node_modules/typescript'].version) throw new Error('Installed compiler does not match locked toolchain');
  // Resolve output before staging, and never overwrite an existing candidate or follow an output symlink.
  const output = resolve(outputDir);
  if (inside(root, output)) throw new Error('Release output must be outside the source tree');
  let ancestor = output;
  for (;;) {
    try {
      const stat = await lstat(ancestor);
      if (!stat.isDirectory() || await realpath(ancestor) !== ancestor) throw new Error('Release output ancestors must be canonical directories');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      ancestor = dirname(ancestor);
    }
  }
  await mkdir(output, { recursive: true });
  if (await realpath(output) !== output || !(await lstat(output)).isDirectory() || (await readdir(output)).length) throw new Error('Release output must be an empty, canonical directory');
  const stage = await mkdtemp(join(output, '.backend-kit-build-'));
  const written = [];
  let storageStopped = false;
  const removeOwned = async (path, options) => {
    try { await rm(path, options); }
    catch (error) {
      if (['EIO', 'EROFS'].includes(error?.code)) storageStopped = true;
      throw error;
    }
  };
  try {
    for (const [path, content] of files) {
      await mkdir(dirname(join(stage, path)), { recursive: true });
      await writeFile(join(stage, path), content, { flag: 'wx', mode: 0o644 });
    }
    // Only the known installed locked toolchain is shared; never pack this staging-only link.
    await symlink(modules, join(stage, 'node_modules'), 'dir');
    try {
      await exec(process.execPath, [compiler, '-p', join(stage, 'tsconfig.json')], { cwd: stage, maxBuffer: LIMIT });
    } catch (error) {
      if (['EIO','EROFS'].includes(error.code)) throw error;
      throw new Error('Staged compilation failed (diagnostics withheld)');
    }
    const expected = new Set([...files.keys()].filter(path => path.startsWith('src/') && path.endsWith('.ts') && !path.endsWith('.d.ts'))
      .flatMap(path => ['dist/' + path.slice(4, -3) + '.js', 'dist/' + path.slice(4, -3) + '.d.ts']));
    const visit = async path => {
      for (const name of (await readdir(join(stage, path))).sort()) {
        const member = path + '/' + name, stat = await lstat(join(stage, member));
        if (stat.isDirectory()) await visit(member);
        else {
          if (!expected.delete(member)) throw new Error('Unexpected staged compiler output');
          if (files.has(member)) throw new Error('Duplicate release payload member');
          await assertRegular(stage, member);
          files.set(member, await readFile(join(stage, member)));
        }
      }
    };
    await visit('dist');
    if (expected.size) throw new Error('Incomplete staged compiler output');
    await assertClean(root, sourceCommit);
    const version = pkg.version, archiveRoot = 'backend-kit-' + version, archiveFile = archiveRoot + '.tar.gz';
    const archive = archivePayload(archiveRoot, files);
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, name: 'backend-kit', version, sourceCommit,
      archive: { file: archiveFile, sha256: hash(archive), root: archiveRoot, size: archive.length },
      files: [...files.keys()].sort().map(path => ({ path, sha256: hash(files.get(path)), size: files.get(path).length, mode: path === 'dist/cli.js' ? '0755' : '0644' })),
    }, null, 2) + '\n');
    const checksums = `${hash(archive)}  ${archiveFile}\n${hash(manifest)}  release-manifest.json\n`;
    const archivePath = join(output, archiveFile), manifestPath = join(output, 'release-manifest.json'), checksumsPath = join(output, 'SHA256SUMS');
    for (const [path, bytes] of [[archivePath, archive], [manifestPath, manifest], [checksumsPath, checksums]]) {
      await writeFile(path, bytes, { flag: 'wx', mode: 0o644 }); written.push(path);
    }
    return { version, archivePath, checksumsPath, manifestPath };
  } catch (error) {
    if (['EIO', 'EROFS'].includes(error?.code)) storageStopped = true;
    if (!storageStopped) for (const path of written) await removeOwned(path);
    throw error;
  } finally {
    if (!storageStopped) await removeOwned(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== '--output-dir') throw new Error('Usage: release:build -- --output-dir ABS_PATH');
    console.log(JSON.stringify(await buildRelease({ sourceRoot: fileURLToPath(new URL('../', import.meta.url)), outputDir: process.argv[3] })));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Release build failed'); process.exitCode = 1; }
}
