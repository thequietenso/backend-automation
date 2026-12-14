import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, writeFile, readdir, readFile, lstat, symlink, link, rename, realpath, rm, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { openWorkspace } from '../../src/discovery/workspace.js';
import { inventoryProject } from '../../src/discovery/inventory.js';

const fixture = new URL('../../fixtures/projects/inventory/', import.meta.url).pathname;
const temporaryRoots: string[] = [];
async function project(copy = true) {
  const dir = await mkdtemp(join(tmpdir(), 'inventory-'));
  temporaryRoots.push(dir);
  const root = join(dir, 'target');
  await mkdir(root);
  if (copy) await cp(fixture, root, { recursive: true });
  return { dir, root };
}
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function walk(path: string, prefix = '') {
    for (const name of (await readdir(path)).sort()) {
      const absolute = join(path, name), relative = prefix + name, stat = await lstat(absolute);
      if (stat.isDirectory()) await walk(absolute, relative + '/');
      else if (stat.isFile()) result[relative] = createHash('sha256').update(await readFile(absolute)).digest('hex');
    }
  }
  await walk(root);
  return result;
}
afterEach(async () => { await Promise.all(temporaryRoots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

it('runtime_parser_does_not_replace_the_declared_build_compiler', async () => {
  const modules = new URL('../../node_modules/', import.meta.url).pathname;
  expect(await realpath(join(modules,'.bin/tsc'))).toBe(await realpath(join(modules,'typescript/bin/tsc')));
});

it('does_not_follow_outside_symlinks', async () => {
  const { dir, root } = await project(false);
  await mkdir(join(dir, 'outside'));
  await writeFile(join(dir, 'outside', 'stolen.ts'), "import { Controller } from '@nestjs/common'; @Controller('outside') class Stolen {}");
  await symlink(join(dir, 'outside'), join(root, 'linked'));
  await symlink(join(dir, 'outside', 'stolen.ts'), join(root, 'stolen.ts'));
  await symlink(root, join(root, 'loop'));
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.files).toEqual([]);
  expect(inventory.signals).toEqual([]);
  expect(inventory.uncertainties).toContain('symlink-skipped');
});
it('rejects_parent_escape', async () => {
  const { root } = await project();
  await expect(openWorkspace(join(root, 'src') + '/../')).rejects.toThrow(/parent/i);
  const context = await openWorkspace(root);
  expect(context).toMatchObject({canonicalApprovedRoot: resolve(root), allowedOperations: ['read'], trustApproval: false, isolationApproval: false, environmentClassification: 'unknown'});
  await expect(inventoryProject({...context, canonicalApprovedRoot: root + '/../'})).rejects.toThrow();
  await expect(inventoryProject({...context, allowedOperations: []})).rejects.toThrow(/read/i);
});
it('skips_env_node_modules_git_and_generated_secrets', async () => {
  const { root } = await project();
  const denied = ['.env', '.env.local', 'secrets.ts', 'credentials.json', '.git/config.ts', 'node_modules/pkg/index.ts', 'dist/secret.ts', 'generated/client.ts', '.secrets/hidden.ts', 'coverage/covered.ts', 'certs/key.ts', 'src/private.key', 'src/config.production.ts'];
  for (const path of denied) {
    await mkdir(resolve(root, path, '..'), {recursive: true});
    await writeFile(join(root, path), 'SYNTHETIC_PRIVATE_VALUE');
  }
  const before = await snapshot(root);
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.files.map(file => file.path).sort()).toEqual(['package-lock.json','package.json','prisma/schema.prisma','src/notes.controller.ts','src/notes.spec.ts']);
  expect(JSON.stringify(inventory)).not.toContain('SYNTHETIC_PRIVATE_VALUE');
  expect(await snapshot(root)).toEqual(before);
});
it('records_route_evidence', async () => {
  const { root } = await project();
  const before = await snapshot(root);
  const context = await openWorkspace(root);
  const inventory = await inventoryProject(context);
  expect(inventory.architecture).toBe('nestjs');
  expect(inventory.signals.filter(signal => signal.kind === 'route')).toEqual([
    {kind:'route', method:'GET', route:'/notes', structure:{body:'constant',guard:'absent'}, evidence:{path:'src/notes.controller.ts', digest:before['src/notes.controller.ts'], line:4}},
    {kind:'route', method:'POST', route:'/notes', structure:{body:'empty',guard:'present'}, evidence:{path:'src/notes.controller.ts', digest:before['src/notes.controller.ts'], line:6}},
  ]);
  expect(inventory.signals.some(signal => signal.kind === 'auth' && signal.evidence.line === 7)).toBe(true);
  expect(inventory.signals.some(signal => signal.kind === 'schema' && signal.evidence.path === 'prisma/schema.prisma')).toBe(true);
  expect(inventory.signals.some(signal => signal.kind === 'test' && signal.evidence.path === 'src/notes.spec.ts')).toBe(true);
  expect(inventory.packages).toContainEqual({name:'@nestjs/common', version:'^11.0.0', source:'manifest', evidence:{path:'package.json',digest:before['package.json']}});
  expect(inventory.packages).toContainEqual({name:'@nestjs/common', version:'11.1.0', source:'lock', evidence:{path:'package-lock.json',digest:before['package-lock.json']}});
  expect(inventory.lockfileVersion).toBe(3);
  expect(context.baselineInputDigests).toEqual(Object.fromEntries(inventory.files.map(file => [file.path, file.digest])));
  expect(await snapshot(root)).toEqual(before);
});
it('inventory_does_not_execute_scripts', async () => {
  const { root } = await project();
  const before = await snapshot(root);
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.files.some(file => file.path === 'package.json')).toBe(true);
  await expect(access(join(root, 'SCRIPT_EXECUTED'))).rejects.toThrow();
  expect(await snapshot(root)).toEqual(before);
});
it('unknown_architecture_is_uncertain', async () => {
  const { root } = await project(false);
  await writeFile(join(root, 'app.ts'), '// @Controller("fake")\nconst text = "@Get()";');
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.architecture).toBe('unknown');
  expect(inventory.signals).toEqual([]);
  expect(inventory.uncertainties).toContain('architecture-unknown');
  expect(inventory.uncertainties).toContain('static-signals-do-not-prove-feature-absence-or-permissions');
});
it('malformed_metadata_and_dynamic_routes_remain_uncertain_without_echoing_contents', async () => {
  const { root } = await project(false);
  await writeFile(join(root,'package.json'), '{invalid SYNTHETIC_PRIVATE_VALUE');
  await writeFile(join(root,'dynamic.ts'), "import {Controller,Get} from '@nestjs/common'; @Controller(process.env.PREFIX) class Dynamic { @Get('ok') get(){} }");
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.signals.filter(signal => signal.kind === 'route')).toEqual([]);
  expect(inventory.uncertainties).toContain('metadata-unreadable-or-invalid');
  expect(inventory.uncertainties).toContain('dynamic-route-unresolved');
  expect(JSON.stringify(inventory)).not.toContain('SYNTHETIC_PRIVATE_VALUE');
});
it('inspect_cli_returns_only_inventory_and_rejects_approval_or_write_flags', async () => {
  const { root } = await project();
  const before = await snapshot(root);
  const cli = new URL('../../dist/cli.js', import.meta.url).pathname;
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'inspect', '--root', root, ...args], {encoding:'utf8',timeout:10000});
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({architecture:'nestjs',root});
  for (const args of [['--spec','approved.json'], ['--out','inventory.json'], ['--root',root], ['--yes']]) {
    expect(run(...args).status).toBe(1);
  }
  expect(await snapshot(root)).toEqual(before);
});
it('bounds_file_size_and_depth_and_skips_special_files', async () => {
  const { root } = await project(false);
  await writeFile(join(root,'large.ts'), 'x'.repeat(1024 * 1024 + 1));
  const deep = join(root,...Array.from({length:18}, () => 'nested'));
  await mkdir(deep, {recursive:true});
  await writeFile(join(deep,'deep.ts'), 'export const x = 1;');
  const fifo = spawnSync('mkfifo',[join(root,'pipe.ts')]);
  expect(fifo.status).toBe(0);
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.files).toEqual([]);
  expect(inventory.uncertainties).toContain('file-size-limit');
  expect(inventory.uncertainties).toContain('depth-limit');
});
it('canonicalizes_explicit_root_aliases_and_rejects_a_rebound_root', async () => {
  const { dir, root } = await project();
  const alias = join(dir, 'alias');
  await symlink(root, alias);
  expect((await openWorkspace(alias)).canonicalApprovedRoot).toBe(root);
  const context = await openWorkspace(root);
  await rename(root, join(dir,'original'));
  await mkdir(join(dir,'outside'));
  await symlink(join(dir,'outside'), root);
  await expect(inventoryProject(context)).rejects.toThrow(/root/i);
  await expect(openWorkspace(join(dir,'missing'))).rejects.toThrow(/directory/i);
  await expect(openWorkspace(join(dir,'original','package.json'))).rejects.toThrow(/directory/i);
});
it('skips_hardlinks_without_reading_outside_source_bodies', async () => {
  const { dir, root } = await project(false);
  const outside = join(dir,'outside.ts');
  await writeFile(outside, 'SYNTHETIC_PRIVATE_VALUE');
  await link(outside, join(root,'linked.ts'));
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.files).toEqual([]);
  expect(inventory.uncertainties).toContain('hardlink-skipped');
  expect(JSON.stringify(inventory)).not.toContain('SYNTHETIC_PRIVATE_VALUE');
});
it('reads_legacy_lock_data_and_withholds_nonversion_metadata', async () => {
  const { root } = await project(false);
  await writeFile(join(root,'package.json'), JSON.stringify({dependencies:{safe:'^1.2.3', blank:' || ', unsafe:'https://user:SYNTHETIC_PRIVATE_VALUE@example.test/pkg'}}));
  await writeFile(join(root,'npm-shrinkwrap.json'), JSON.stringify({lockfileVersion:1, dependencies:{safe:{version:'1.2.4',dependencies:{nested:{version:'2.0.0'}}}}}));
  const inventory = await inventoryProject(await openWorkspace(root));
  expect(inventory.lockfileVersion).toBe(1);
  expect(inventory.packages.map(({name,version,source}) => ({name,version,source}))).toEqual([
    {name:'safe',version:'1.2.4',source:'lock'}, {name:'nested',version:'2.0.0',source:'lock'}, {name:'safe',version:'^1.2.3',source:'manifest'},
  ]);
  expect(JSON.stringify(inventory)).not.toContain('SYNTHETIC_PRIVATE_VALUE');
  expect(inventory.uncertainties).toContain('package-version-unresolved');
});
it('bounds_entry_count_and_total_bytes', async () => {
  const { root } = await project(false);
  // Unsupported empty files still consume traversal budget, without AST or I/O-heavy contents.
  for (let start = 0; start < 10_001; start += 100) {
    await Promise.all(Array.from({length:Math.min(100,10_001-start)}, (_,index) => writeFile(join(root,`entry-${start+index}.txt`),'')));
  }
  const entries = await inventoryProject(await openWorkspace(root));
  expect(entries.uncertainties).toContain('entry-limit');
  const bytesProject = await project(false);
  for (let index = 0; index < 17; index++) await writeFile(join(bytesProject.root,`source-${index}.ts`), '//'+ ' '.repeat(1024*1024-2));
  const bytes = await inventoryProject(await openWorkspace(bytesProject.root));
  expect(bytes.files).toHaveLength(16);
  expect(bytes.uncertainties).toContain('total-byte-limit');
}, 30_000);
