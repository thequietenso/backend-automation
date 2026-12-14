import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

// Injected faults only: every other call uses the real external fixture filesystem.
const fault = vi.hoisted(() => ({
  output: '', point: '', code: '', error: null as Error | null,
  stopped: false, laterMutations: [] as string[],
}));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  const wrap = (name: string, operation: (...args: any[]) => any) => async (...args: any[]) => {
    const path = String(args[0]);
    if (fault.output && path.startsWith(fault.output + '/')) {
      if (fault.stopped) fault.laterMutations.push(name + ':' + path);
      const fatal = name === 'writeFile' && (
        fault.point === 'stage' && path.endsWith('/LICENSE')
        || fault.point === 'asset' && path === fault.output + '/release-manifest.json'
      ) || fault.point === 'rollback' && name === 'rm' && path.endsWith('.tar.gz');
      if (fatal && !fault.stopped) {
        fault.stopped = true;
        fault.error = Object.assign(new Error('injected builder storage fault'), { code: fault.code });
        throw fault.error;
      }
      if (name === 'writeFile' && path === fault.output + '/SHA256SUMS'
          && ['rollback', 'ordinary'].includes(fault.point)) {
        throw Object.assign(new Error('injected ordinary asset denial'), { code: 'EACCES' });
      }
    }
    return operation(...args);
  };
  return {
    ...actual,
    mkdir: wrap('mkdir', actual.mkdir), mkdtemp: wrap('mkdtemp', actual.mkdtemp),
    symlink: wrap('symlink', actual.symlink), writeFile: wrap('writeFile', actual.writeFile),
    rm: wrap('rm', actual.rm),
  };
});
import { publicGuidance, relativeLinkFailures } from '../helpers/public-tree.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const builderPath = join(root, 'scripts/build-release.mjs');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
async function builder() {
  expect(existsSync(builderPath), 'release builder must exist').toBe(true);
  return (await import(pathToFileURL(builderPath).href)).buildRelease;
}
async function fixture(run: (source: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'backend-release-test-'));
  const source = join(dir, '.worktrees/public-release');
  await mkdir(source, { recursive: true });
  try {
    const paths = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
    for (const path of paths.filter(p => existsSync(join(root,p)) && (/^(src\/|templates\/|docs\/[^/]+\.md$)/.test(p) || [...publicGuidance,'package.json','package-lock.json','tsconfig.json','README.md','LICENSE','examples/notes/backend-spec.json'].includes(p)))) {
      await mkdir(dirname(join(source, path)), { recursive: true });
      await copyFile(join(root, path), join(source, path));
    }
    await writeFile(join(source, '.gitignore'), 'node_modules\n');
    git(source, 'init', '-q');
    git(source, 'add', '.');
    git(source, '-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'owned clean release fixture');
    await symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
    await run(source, dir);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe('complete, deterministic public release artifact', () => {
  it.each(['EIO', 'EROFS'].flatMap(code => ['stage', 'asset', 'rollback'].map(point => ({ code, point }))))(
    'stops every later mutation after injected $code at $point', async ({ code, point }) => {
      const buildRelease = await builder();
      await fixture(async (source, dir) => {
        const outputDir = join(dir, 'output');
        Object.assign(fault, { output: outputDir, point, code, error: null, stopped: false, laterMutations: [] });
        try {
          const error = await buildRelease({ sourceRoot: source, outputDir }).then(() => null, (e: unknown) => e);
          expect(fault.stopped, 'the intended injected fault must actually fire').toBe(true);
          expect.soft(error).toBe(fault.error);
          expect.soft(fault.laterMutations).toEqual([]);
          const retained = await readdir(outputDir);
          expect.soft(retained.some(name => name.startsWith('.backend-kit-build-'))).toBe(true);
          if (point !== 'stage') expect.soft(retained).toContain('backend-kit-0.2.0.tar.gz');
          if (point === 'rollback') expect.soft(retained).toContain('release-manifest.json');
        } finally {
          // The injector is disabled before owned fixture teardown; not real storage recovery.
          fault.output = '';
        }
      });
    }, 30000,
  );

  it('still removes prior assets and staging after an ordinary asset failure', async () => {
    const buildRelease = await builder();
    await fixture(async (source, dir) => {
      const outputDir = join(dir, 'output');
      Object.assign(fault, { output: outputDir, point: 'ordinary', stopped: false });
      try {
        await expect(buildRelease({ sourceRoot: source, outputDir })).rejects.toThrow('injected ordinary asset denial');
        expect(await readdir(outputDir)).toEqual([]);
      } finally { fault.output = ''; }
    });
  }, 30000);

  it('builds registered inputs, excludes private/stale files, and preserves usable provenance controls', async () => {
    const buildRelease = await builder();
    await fixture(async (source, dir) => {
      for (const path of ['.superpowers/private.md','.worktrees/private/token','.git/private-token','dist/private.js','dist/cli.js','src/untracked.ts','templates/untracked.txt','docs/evidence/private.json','agent/references/conversation.md']) {
        await mkdir(dirname(join(source, path)), { recursive: true });
        await writeFile(join(source, path), 'SYNTHETIC_PRIVATE_SENTINEL not valid compiler output');
      }
      for (const path of ['.github/ISSUE_TEMPLATE/private.yml','tests/private.ts','integrations/hermes/private.json']) {
        await mkdir(dirname(join(source,path)), {recursive:true});
        await writeFile(join(source,path), 'REGISTERED_EXCLUDED_SENTINEL');
        git(source, 'add', '--', path);
      }
      git(source, '-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'owned excluded categories');
      expect(git(source, 'status', '--porcelain', '--untracked-files=no')).toBe('');
      const one = await buildRelease({ sourceRoot: source, outputDir: join(dir, 'one') });
      await chmod(join(source, 'README.md'), 0o600);
      const two = await buildRelease({ sourceRoot: source, outputDir: join(dir, 'two') });
      expect((await readdir(join(dir, 'one'))).sort()).toEqual(['SHA256SUMS','backend-kit-0.2.0.tar.gz','release-manifest.json']);
      await expect(buildRelease({ sourceRoot: source, outputDir: join(dir, 'one') })).rejects.toThrow(/empty/);
      expect(one.version).toBe('0.2.0');
      expect(one.archivePath).toBe(join(dir, 'one/backend-kit-0.2.0.tar.gz'));
      const bytes = await readFile(one.archivePath);
      expect(await readFile(two.archivePath)).toEqual(bytes);
      expect(await readFile(two.manifestPath)).toEqual(await readFile(one.manifestPath));
      const decoded = gunzipSync(bytes);
      expect(decoded.length).toBeLessThanOrEqual(64 * 1024 * 1024);
      expect(decoded.includes(Buffer.from('SYNTHETIC_PRIVATE_SENTINEL'))).toBe(false);
      expect(decoded.includes(Buffer.from('REGISTERED_EXCLUDED_SENTINEL'))).toBe(false);
      const members = execFileSync('tar', ['-tzf', one.archivePath], { encoding: 'utf8' }).trim().split('\n');
      const verbose = execFileSync('tar', ['-tvzf', one.archivePath], { encoding: 'utf8' }).trim().split('\n');
      expect(verbose.every(line => line.startsWith('-') || line.startsWith('d'))).toBe(true);
      expect(new Set(members).size).toBe(members.length);
      expect(members.every(m => m.startsWith('backend-kit-0.2.0/'))).toBe(true);
      const payload = members.filter(m => !m.endsWith('/')).map(m => m.slice('backend-kit-0.2.0/'.length));
      for (const path of ['src/cli.ts','src/execution/manifest.ts','dist/cli.js','dist/execution/manifest.js','templates/nest-rest/auth/auth.service.ts','templates/nest-rest/tests/environment.test.mjs','package.json','package-lock.json','tsconfig.json','LICENSE','README.md','docs/security.md','examples/notes/backend-spec.json']) expect(payload).toContain(path);
      expect(payload.some(p => /^(tests|\.git|\.superpowers|\.worktrees|node_modules|fixtures|agent)\//.test(p))).toBe(false);
      expect(payload.some(p => /^(docs\/(superpowers|evidence)\/|docs\/status-history\.md$)/.test(p))).toBe(false);
      for (const path of publicGuidance) expect(payload).toContain(path);
      expect(payload.some(p => p.startsWith('.github/'))).toBe(false);
      const manifest = JSON.parse(await readFile(one.manifestPath, 'utf8'));
      expect(manifest).toMatchObject({ schemaVersion: 1, name: 'backend-kit', version: '0.2.0', sourceCommit: git(source, 'rev-parse', 'HEAD'), archive: { file: 'backend-kit-0.2.0.tar.gz', sha256: hash(bytes), root: 'backend-kit-0.2.0', size: bytes.length } });
      expect(manifest.files.map((f: {path: string}) => f.path)).toEqual([...payload].sort());
      expect(JSON.stringify(manifest)).not.toContain(dir);
      expect(await readFile(one.checksumsPath, 'utf8')).toBe(`${hash(bytes)}  backend-kit-0.2.0.tar.gz\n${hash(await readFile(one.manifestPath))}  release-manifest.json\n`);
      const extracted = join(dir, 'unpacked');
      await mkdir(extracted);
      execFileSync('tar', ['-xzf', one.archivePath, '-C', extracted]);
      const unpacked = join(extracted, 'backend-kit-0.2.0');
      for (const file of manifest.files) {
        expect(file.mode).toBe(file.path === 'dist/cli.js' ? '0755' : '0644');
        const content = await readFile(join(unpacked, file.path));
        const stat = await lstat(join(unpacked, file.path));
        expect(stat.isFile()).toBe(true); expect(stat.nlink).toBe(1);
        expect(stat.mode & 0o777).toBe(file.path === 'dist/cli.js' ? 0o755 : 0o644);
        expect(file.sha256).toBe(hash(content)); expect(file.size).toBe(content.length);
      }
      expect(await readFile(join(unpacked, 'examples/notes/backend-spec.json'))).toEqual(await readFile(join(root, 'examples/notes/backend-spec.json')));
      expect(await relativeLinkFailures(unpacked, payload)).toEqual([]);
      // This unit probe reuses the locked runtime; installed-cli separately performs a real isolated install.
      await symlink(join(root, 'node_modules'), join(unpacked, 'node_modules'), 'dir');
      const version = spawnSync(join(unpacked, 'dist/cli.js'), ['--version'], { encoding: 'utf8' });
      expect(version.status, version.stderr).toBe(0); expect(version.stdout).toBe('0.2.0\n');
      const validate = spawnSync(process.execPath, [join(unpacked, 'dist/cli.js'), 'spec', 'validate', join(unpacked, 'examples/notes/backend-spec.json')], { encoding: 'utf8' });
      expect(validate.status, validate.stderr).toBe(0); expect(JSON.parse(validate.stdout).valid).toBe(true);
      const identity = execFileSync(process.execPath, ['--input-type=module', '-e', `const m=await import(${JSON.stringify(pathToFileURL(join(unpacked, 'dist/execution/manifest.js')).href)});console.log(JSON.stringify(await m.toolIdentity()))`], { encoding: 'utf8' });
      const controls = JSON.parse(identity);
      expect(controls.version).toBe('0.2.0');
      for (const path of ['src/cli.ts','dist/cli.js','templates/npm-global.ini','package-lock.json','tsconfig.json']) expect(controls.inputs[path]).toMatch(/^[a-f0-9]{64}$/);
      expect(identity).not.toContain(dir);
    });
  }, 60000);

  it('rejects committed tab-suffixed filenames without aliasing a legal payload name or emitting an archive', async () => {
    const buildRelease = await builder();
    await fixture(async (source, dir) => {
      const legal = 'templates/public.txt';
      const unsafe = legal + '\tprivate-token';
      await writeFile(join(source, legal), 'ordinary public content');
      await writeFile(join(source, unsafe), 'TAB_FILENAME_PRIVATE_SENTINEL');
      git(source, 'add', '--', legal, unsafe);
      git(source, '-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'owned unsafe filename alias fixture');
      expect(git(source, 'status', '--porcelain', '--untracked-files=no')).toBe('');
      const registered = execFileSync('git', ['-C', source, 'ls-tree', '-r', '-z', '--name-only', 'HEAD'], { encoding: 'utf8' }).split('\0');
      expect(registered).toContain(legal);
      expect(registered).toContain(unsafe);
      const outputDir = join(dir, 'output');
      const error = await buildRelease({ sourceRoot: source, outputDir }).then(() => undefined, (reason: unknown) => reason);
      expect.soft(error).toBeInstanceOf(Error);
      expect.soft(error).toMatchObject({ message: 'Unsafe registered release member' });
      const archive = join(outputDir, 'backend-kit-0.2.0.tar.gz');
      if (existsSync(archive)) {
        const content = execFileSync('tar', ['-xOzf', archive, 'backend-kit-0.2.0/' + legal], { encoding: 'utf8' });
        expect.soft(content, 'unsafe blob must never substitute the legal committed file').toBe('ordinary public content');
      }
      expect(existsSync(archive)).toBe(false);
      expect(existsSync(outputDir) ? await readdir(outputDir) : []).toEqual([]);
    });
  }, 30000);

  it('rejects output ancestor symlinks before creating directories through them', async () => {
    const buildRelease = await builder();
    await fixture(async (source, dir) => {
      await symlink(source, join(dir, 'alias'), 'dir');
      await expect(buildRelease({ sourceRoot: source, outputDir: join(dir, 'alias/escaped/new') })).rejects.toThrow();
      expect(existsSync(join(source, 'escaped'))).toBe(false);
    });
  });

  it.each(['dirty','staged','missing','symlink','hardlink','ambiguous','relative-output','output-in-source','lock-mismatch','unsafe-config','compile-failure','registered-private'])('fails closed for %s without producing an archive', async kind => {
    const buildRelease = await builder();
    await fixture(async (source, dir) => {
      const outputDir = join(dir, 'output');
      const cli = join(source, 'src/cli.ts');
      if (kind === 'dirty' || kind === 'staged') { await writeFile(cli, 'modified'); if (kind === 'staged') git(source, 'add', 'src/cli.ts'); }
      if (kind === 'missing') git(source, 'rm', '-q', 'tsconfig.json');
      if (kind === 'symlink') {
        await rm(cli);
        await symlink(join(source, 'README.md'), cli);
      }
      if (kind === 'hardlink') {
        const bytes = await readFile(cli);
        await link(cli, join(dir, 'owned-cli-hardlink.ts'));
        expect(await readFile(cli)).toEqual(bytes);
        expect((await lstat(cli)).nlink).toBe(2);
        expect(git(source, 'status', '--porcelain', '--untracked-files=all')).toBe('');
        await expect(buildRelease({ sourceRoot: source, outputDir })).rejects.toThrow('Unsafe release input type or size');
        expect(existsSync(outputDir)).toBe(false);
        return;
      }
      if (kind === 'lock-mismatch') {
        const lock = JSON.parse(await readFile(join(source, 'package-lock.json'), 'utf8'));
        lock.packages[''].version = '0.1.0';
        await writeFile(join(source, 'package-lock.json'), JSON.stringify(lock));
      }
      if (kind === 'unsafe-config') {
        const config = JSON.parse(await readFile(join(source, 'tsconfig.json'), 'utf8'));
        config.extends = '/private/tsconfig.json';
        await writeFile(join(source, 'tsconfig.json'), JSON.stringify(config));
      }
      if (kind === 'registered-private') {
        await mkdir(join(source, 'templates/node_modules'), { recursive: true });
        await writeFile(join(source, 'templates/node_modules/private.txt'), 'REGISTERED_PRIVATE_SENTINEL');
        git(source, 'add', '-f', 'templates/node_modules/private.txt');
      }
      if (kind === 'compile-failure') await writeFile(cli, 'not valid TypeScript @@@');
      if (['missing','symlink','lock-mismatch','unsafe-config','compile-failure','registered-private'].includes(kind)) {
        git(source, 'add', '-u');
        git(source, '-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'invalid release input');
      }
      await expect(buildRelease({ sourceRoot: kind === 'ambiguous' ? join(source, 'src') : source, outputDir: kind === 'relative-output' ? 'relative-output' : kind === 'output-in-source' ? join(source, 'release') : outputDir })).rejects.toThrow();
      expect(existsSync(join(outputDir, 'backend-kit-0.2.0.tar.gz'))).toBe(false);
    });
  }, 30000);
});
