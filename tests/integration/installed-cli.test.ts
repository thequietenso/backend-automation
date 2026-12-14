import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash, installer } from '../helpers/installer.js';
import { publicGuidance, relativeLinkFailures } from '../helpers/public-tree.js';
const exec = promisify(execFile);

it('installs actual locked production runtime and exercises shipped CLI/provenance without compiler or dependency links', async () => {
  const install = await installer();
  const root = await mkdtemp(join(tmpdir(), 'backend-installed-cli-'));
  const originalHome = process.env.HOME;
  const originalPath = process.env.PATH;
  const npmPath = (await exec('which', ['npm'])).stdout.trim();
  const evidence: any = {
    kind: 'real npm + installed CLI; release download is explicitly a local private-asset fixture adapter',
    root, commands: [], downloads: [], controls: {},
  };
  try {
    const home = join(root, 'owned HOME');
    await mkdir(home, { mode: 0o700 });
    process.env.HOME = home;
    let artifact = process.env.BACKEND_KIT_TEST_ARTIFACT_DIR;
    if (!artifact) {
      const { buildRelease } = await import(pathToFileURL(resolve('scripts/build-release.mjs')).href);
      artifact = join(root, 'actual-artifact');
      await buildRelease({ sourceRoot: process.cwd(), outputDir: artifact });
    }
    evidence.artifact = artifact;
    const manifest = JSON.parse(await readFile(join(artifact!, 'release-manifest.json'), 'utf8'));
    evidence.manifest = manifest;
    for (const path of publicGuidance) expect(manifest.files.map((f: any) => f.path)).toContain(path);
    expect(manifest.files.some((f: any) => /^(?:tests|fixtures|agent|\.github|\.superpowers)\//.test(f.path))).toBe(false);
    const download = async (url: string) => {
      expect(url).toMatch(/^https:\/\/github\.com\/thequietenso\/backend-automation\/releases\/download\/v0\.2\.0\/(SHA256SUMS|release-manifest\.json|backend-kit-0\.2\.0\.tar\.gz)$/);
      const bytes = await readFile(join(artifact!, url.split('/').at(-1)!));
      evidence.downloads.push({ url, bytes: bytes.length, sha256: hash(bytes) });
      return bytes;
    };
    const installationHome = join(home, 'data prefix/backend-kit');
    const binDir = join(home, 'bin directory');
    const unexposed = () => {
      const state = {
        launcherExists: existsSync(join(binDir, 'backend-kit')),
        versionExists: existsSync(join(installationHome, 'versions/0.2.0')),
        receiptExists: existsSync(join(installationHome, 'receipts/0.2.0.json')),
      };
      expect(state).toEqual({ launcherExists: false, versionExists: false, receiptExists: false });
      return state;
    };
    const run = async (command: string, args: string[], options: any) => {
      const record: any = { command, args, ...options };
      evidence.commands.push(record);
      const staged = command === process.execPath;
      if (staged) {
        expect(args).toEqual([join(options.cwd, 'dist/cli.js'), '--version']);
        expect(options.cwd.startsWith(installationHome + '/.stage-')).toBe(true);
        expect(options).toMatchObject({ timeout: 30000, maxBuffer: 65536, encoding: 'utf8', killSignal: 'SIGKILL' });
        expect(options.env.NODE_PATH).toBeUndefined();
        expect(options.env.NODE_OPTIONS).toBeUndefined();
        expect((await lstat(join(options.cwd, 'node_modules'))).isSymbolicLink()).toBe(false);
        expect(existsSync(join(options.cwd, 'node_modules/typescript'))).toBe(false);
        record.beforePublication = unexposed();
        record.stagedCliSha256 = hash(await readFile(args[0]!));
        expect(record.stagedCliSha256).toBe(manifest.files.find((f: any) => f.path === 'dist/cli.js').sha256);
      }
      try {
        const r = await exec(command, args, options);
        record.exit = 0;
        record.stdout = String(r.stdout);
        record.stderr = String(r.stderr);
        if (staged) {
          expect(r.stdout).toBe('0.2.0\n');
          expect(r.stderr).toBe('');
          record.afterSmokeStillPrivate = unexposed();
        }
        return r;
      } catch (e: any) {
        record.exit = e.code;
        record.stdout = String(e.stdout ?? '');
        record.stderr = String(e.stderr ?? '');
        throw e;
      }
    };
    process.env.PATH = [dirname(npmPath), dirname(process.execPath), '/usr/bin', '/bin'].join(':');
    expect(process.env.PATH).not.toContain('node_modules');
    const result = await install({ home: installationHome, binDir }, { download, run });
    evidence.install = result;
    expect(evidence.commands).toHaveLength(3);
    expect(evidence.commands[2]).toMatchObject({
      command: process.execPath, exit: 0, stdout: '0.2.0\n', stderr: '',
      beforePublication: { launcherExists: false, versionExists: false, receiptExists: false },
      afterSmokeStillPrivate: { launcherExists: false, versionExists: false, receiptExists: false },
    });
    expect(await relativeLinkFailures(result.payloadRoot, manifest.files.map((f: any) => f.path))).toEqual([]);
    for (const path of publicGuidance) expect(await readFile(join(result.payloadRoot, path))).toEqual(await readFile(resolve(path)));
    evidence.installerReceipt = JSON.parse(await readFile(join(result.home, 'receipts/0.2.0.json'), 'utf8'));
    const packageControl = JSON.parse(await readFile(join(result.payloadRoot, 'package.json'), 'utf8'));
    evidence.runtimePackages = {};
    for (const [name, version] of Object.entries(packageControl.dependencies)) {
      const installed = JSON.parse(await readFile(join(result.payloadRoot, 'node_modules', name, 'package.json'), 'utf8'));
      expect(installed.version).toBe(version);
      evidence.runtimePackages[name] = installed.version;
    }
    expect(evidence.installerReceipt.manifest).toEqual(manifest);
    expect(evidence.commands[1]).toMatchObject({
      command: 'npm', exit: 0,
      args: expect.arrayContaining(['ci', '--omit=dev', '--ignore-scripts', '--fetch-retries=0', '--fetch-timeout=30000']),
    });
    expect((await lstat(join(result.payloadRoot, 'node_modules'))).isSymbolicLink()).toBe(false);
    expect(existsSync(join(result.payloadRoot, 'node_modules/typescript'))).toBe(false);
    expect(existsSync(join(result.payloadRoot, 'node_modules/vitest'))).toBe(false);
    for (const f of manifest.files) {
      const p = join(result.payloadRoot, f.path);
      const s = await lstat(p);
      expect(s.isFile()).toBe(true);
      expect(s.nlink).toBe(1);
      expect(s.size).toBe(f.size);
      const digest = hash(await readFile(p));
      expect(digest).toBe(f.sha256);
      evidence.controls[f.path] = { sha256: digest, size: s.size, mode: (s.mode & 0o777).toString(8) };
    }
    const env = {
      PATH: process.env.PATH!, HOME: home, XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'),
      TMPDIR: process.env.TMPDIR!, npm_config_cache: process.env.npm_config_cache!,
      npm_config_fetch_retries: '0', npm_config_fetch_timeout: '30000',
    };
    const command = async (args: string[], expected = 0) => {
      const record: any = { command: result.executable, args, cwd: home, env, timeout: 180000 };
      evidence.commands.push(record);
      try {
        const r = await exec(result.executable, args, { cwd: home, env, timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
        record.exit = 0;
        record.stdout = r.stdout;
        record.stderr = r.stderr;
      } catch (e: any) {
        record.exit = e.code;
        record.stdout = e.stdout;
        record.stderr = e.stderr;
      }
      expect(record.exit, record.stdout + record.stderr).toBe(expected);
      return record;
    };
    expect((await command(['--version'])).stdout).toBe('0.2.0\n');
    expect((await command(['--help'])).stdout).toContain('Workflow mutation/execution requires current interactive review');
    const example = JSON.parse(await readFile(join(result.payloadRoot, 'examples/notes/backend-spec.json'), 'utf8'));
    const target = join(home, 'disposable backend target');
    await mkdir(target, { mode: 0o700 });
    example.targetRoot = target;
    const spec = join(home, 'rebound-full-spec.json');
    await writeFile(spec, JSON.stringify(example, null, 2) + '\n');
    evidence.reboundSpec = {
      file: spec, sha256: hash(await readFile(spec)),
      originalExampleHash: evidence.controls['examples/notes/backend-spec.json'].sha256,
    };
    expect(JSON.parse((await command(['spec', 'validate', spec])).stdout).valid).toBe(true);
    expect((await command(['spec', 'render', spec])).stdout).toContain('Note');
    expect((await command(['dependencies', 'check', '--spec', spec, '--offline'], 1)).stdout).toMatch(/unavailable|offline/i);
    expect((await command(['create', '--spec', spec, '--plan'])).stdout).toContain('src/main.ts');
    expect((await command(['create', '--spec', spec], 1)).stderr).toContain('Interactive terminal review required');
    const receipt = join(home, 'must-not-exist.json');
    expect((await command(['spec', 'approve', spec, '--scope', 'implement', '--out', receipt], 1)).stderr)
      .toContain('Noninteractive approval requires');
    expect(existsSync(receipt)).toBe(false);
    expect(await readdir(target)).toEqual([]);
    const source = `import { toolIdentity } from ${JSON.stringify(pathToFileURL(join(result.payloadRoot, 'dist/execution/manifest.js')).href)}; console.log(JSON.stringify(await toolIdentity()));`;
    const identityRecord: any = { command: process.execPath, args: ['--input-type=module', '-e', source], cwd: home, env };
    const identityOutput = await exec(process.execPath, identityRecord.args, { cwd: home, env, timeout: 30000 });
    identityRecord.exit = 0;
    identityRecord.stdout = identityOutput.stdout;
    evidence.commands.push(identityRecord);
    const identity = JSON.parse(identityOutput.stdout);
    evidence.provenance = identity;
    const expected = manifest.files.filter((f: any) => /^(src\/|dist\/|templates\/)/.test(f.path)
      || ['package.json', 'package-lock.json', 'tsconfig.json'].includes(f.path));
    expect(Object.keys(identity.inputs).sort()).toEqual(expected.map((f: any) => f.path).sort());
    for (const f of expected) expect(identity.inputs[f.path]).toBe(f.sha256);
    expect(identity.version).toBe('0.2.0');
    expect(JSON.stringify(identity)).not.toContain(root);
    expect((await install({ home: result.home, binDir: result.binDir }, { download, run })).alreadyInstalled).toBe(true);
    evidence.assertions = 'private staged exact-Node smoke before any publication, complete payload inventory, production-only dependencies, actual npm bounds, full-spec validate/render, template-backed readonly plan, offline refusal, headless workflow/receipt refusal, exact installed toolIdentity, intact repeat';
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
    evidence.cleanup = { rootRemoved: !existsSync(root) };
    if (process.env.BACKEND_KIT_TEST_EVIDENCE) {
      await writeFile(process.env.BACKEND_KIT_TEST_EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
    }
  }
}, 240000);
