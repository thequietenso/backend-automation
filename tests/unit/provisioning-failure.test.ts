import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, exec, saveEvidence } from '../helpers/workflow.js';
import * as postgres from '../../src/verification/postgres.js';
import { verifyCommand } from '../../src/commands/verify.js';

// Deterministic UNIT preconditions only; this is not registry/build/runtime certification.
// Keep actual helper provisioning, Docker ownership/cleanup and report persistence real.
vi.mock('../../src/commands/execution.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/commands/execution.js')>(),
  dependencyEvidence: async () => ({ metadataCompatible: true, status: 'available' }),
  actualPackages: async () => ({}), currentContext: async () => ({}), executionReview: async () => ({})
}));
vi.mock('../../src/verification/scope.js', () => ({ supportedProductionInputs: async () => true }));
vi.mock('../../src/verification/checks.js', () => ({ backendChecks: () => [], verifyBackend: async () => [] }));
vi.mock('../../src/database/plan.js', () => ({ migrationInputs: async () => ({ operations: [] }) }));
vi.mock('../../src/commands/io.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/commands/io.js')>(), approveReview: async () => {}
}));

for (const failCleanup of [true, false]) it(`retains exact owned provisioning failure and cleanup ${failCleanup ? 'uncertainty' : 'confirmation'} in workflow report`, async () => {
  const f = await fixture('provisioning-failure-');
  const bin = await mkdtemp(join(tmpdir(), 'owned-docker-fault-'));
  const marker = join(bin, 'started-id');
  const oldPath = process.env.PATH, oldExit = process.exitCode;
  const start = postgres.startDisposablePostgres;
  let provisioningError: unknown;
  // Fail only AFTER actual Docker create AND start; no fake container response.
  await writeFile(join(bin, 'docker'), `#!/bin/sh\ncase "$3" in\nstart) /bin/docker "$@" >/dev/null || exit $?; printf '%s' "$4" > '${marker}'; exit 71;;\n${failCleanup ? `rm) if [ -f '${marker}' ]; then exit 72; fi;;` : ''}\nesac\nexec /bin/docker "$@"\n`, { mode: 0o700 });
  const spy = vi.spyOn(postgres, 'startDisposablePostgres').mockImplementation(async () => {
    try { return await start(); } catch (error) { provisioningError = error; throw error; }
  });
  try {
    process.env.PATH = `${bin}:${oldPath}`;
    await verifyCommand(['--spec', f.file, '--disposable']);
    expect(process.exitCode).toBe(1);
    const id = await readFile(marker, 'utf8');
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    const names = (await readdir(join(f.root, '.backend-kit'))).filter(n => n.startsWith('workflow-report-'));
    expect(names).toHaveLength(1);
    const text = await readFile(join(f.root, '.backend-kit', names[0]!), 'utf8'), report = JSON.parse(text);
    expect(report.complete).toBe(false);
    expect(report.cleanup).toMatchObject({ status: failCleanup ? 'cleanup-unconfirmed' : 'cleanup-confirmed', identity: { containerId: id, engineEndpoint: 'unix:///var/run/docker.sock' } });
    expect(report.cleanup.identity.name).toMatch(/^backend-kit-pg-[a-f0-9]{32}$/);
    expect(report.cleanup.identity.image).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(report.cleanup.identity.database).toBe('bk_'+report.cleanup.identity.name.slice('backend-kit-pg-'.length));
    expect(provisioningError).toMatchObject({ name: 'DisposableProvisioningError', outcome: report.cleanup });
    expect(report.results.map((r: {id: string}) => r.id)).toEqual(failCleanup ? ['database-prerequisite', 'database-cleanup'] : ['database-prerequisite']);
    expect(text).not.toMatch(/postgresql:\/\/|POSTGRES_PASSWORD/);
    expect(text).not.toContain(f.root);expect(text).not.toContain(bin);
    await saveEvidence(f.root, failCleanup ? 'provisioning-cleanup-unconfirmed' : 'provisioning-cleanup-confirmed');
    const present = await exec('/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'ps', '-aq', '--no-trunc', '--filter', `id=${id}`]);
    expect(present.stdout.trim()).toBe(failCleanup ? id : '');
  } finally {
    spy.mockRestore(); process.env.PATH = oldPath; process.exitCode = oldExit;
    // Only remove the exact ID observed after this fixture's actual start, with ownership readback.
    const id = await readFile(marker, 'utf8').catch(() => '');
    if (/^[a-f0-9]{64}$/.test(id)) {
      const present = await exec('/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'ps', '-aq', '--no-trunc', '--filter', `id=${id}`]);
      if (present.stdout.trim()) {
        const info = JSON.parse((await exec('/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'inspect', id])).stdout)[0];
        expect(info.Name).toBe(`/backend-kit-pg-${info.Config.Labels['io.backend-kit.disposable']}`);
        await exec('/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'rm', '--force', '--volumes', id]);
      }
      expect((await exec('/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'ps', '-aq', '--no-trunc', '--filter', `id=${id}`])).stdout.trim()).toBe('');
    }
    await rm(bin, { recursive: true, force: true }); await f.cleanup();
  }
}, 120000);
