import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import type { BackendSpec } from '../contracts/spec.js';
import { prepareMigration } from '../database/plan.js';
import { approveMigration } from '../database/approval.js';
import { executeMigration } from '../database/execute.js';

const exec = promisify(execFile);
const owned = new WeakMap<DisposableDatabase, { url: string; active: () => Promise<boolean> }>();
const label = 'io.backend-kit.disposable';
const engineEndpoint = 'unix:///var/run/docker.sock';
export interface ProvisioningOutcome {
  readonly status: 'cleanup-confirmed' | 'cleanup-unconfirmed';
  readonly identity: Readonly<{ name: string; containerId?: string; database: string; image: string; engineEndpoint: string }>;
  readonly running?: false;
}
/** Recovery metadata only: never retain Docker diagnostics, credentials or a connection capability. */
export class DisposableProvisioningError extends Error {
  readonly name = 'DisposableProvisioningError';
  constructor(readonly outcome: ProvisioningOutcome) {
    super(`Disposable PostgreSQL provisioning failed; ${outcome.status} for ${outcome.identity.name}`);
  }
}
export interface DisposableDatabase {
  readonly identity: Readonly<{ name: string; containerId: string; database: string; image: string; engineEndpoint: string }>;
  /** Runtime secret: never serialize this URL to a spec, checkpoint or log. */
  readonly connectionUrl: string;
  isRunning(): Promise<boolean>;
  cleanup(): Promise<void>;
}
async function docker(args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const result = await exec('docker', ['--host', engineEndpoint, ...args], { env: { PATH: process.env.PATH, ...extraEnv },
    timeout: 120_000, maxBuffer: 256 * 1024, encoding: 'utf8' });
  return result.stdout.trim();
}

/** Provisions only a fresh local Docker-compatible container. No caller URL/name/credentials accepted.
 * Caller must finally cleanup; abrupt host/process termination still requires operator recovery by label. */
export async function startDisposablePostgres(): Promise<DisposableDatabase> {
  const token = randomBytes(16).toString('hex');
  const name = `backend-kit-pg-${token}`, database = `bk_${token}`;
  const password = randomBytes(32).toString('hex');
  let image = 'docker.io/library/postgres:17';
  let containerId = '';
  let removed = false;
  const inspect = async () => {
    if (removed) return undefined;
    let raw: string;
    try { raw = await docker(['inspect', containerId || name]); }
    catch {
      // Absence is distinct from daemon failure: do not claim cleanup on transport errors.
      const ids = await docker(['ps', '-aq', '--no-trunc', '--filter', containerId ? `id=${containerId}` : `name=^${name}$`]);
      if (!ids) return undefined;
      throw new Error('Disposable PostgreSQL identity inspection failed');
    }
    const info = JSON.parse(raw)[0];
    if (info.Name.replace(/^\//, '') !== name || info.Config.Labels?.[label] !== token
      || (containerId && info.Id !== containerId)) throw new Error('Disposable PostgreSQL ownership mismatch');
    if (/^sha256:[a-f0-9]{64}$/.test(info.Image)) image = info.Image;
    return info;
  };
  const cleanup = async () => {
    const info = await inspect();
    if (info) {
      await docker(['rm', '--force', '--volumes', info.Id]);
      if (await docker(['ps', '-aq', '--no-trunc', '--filter', `id=${info.Id}`])) {
        throw new Error('Disposable PostgreSQL cleanup not confirmed');
      }
    }
    removed = true;
  };
  try {
    containerId = await docker(['create', '--name', name, '--label', `${label}=${token}`,
      '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data:rw',
      '--env', `POSTGRES_DB=${database}`, '--env', 'POSTGRES_USER=backend_kit', '--env', 'POSTGRES_PASSWORD',
      'docker.io/library/postgres:17'], { POSTGRES_PASSWORD: password });
    if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('Invalid disposable container identity');
    await docker(['start', containerId]);
    const info = await inspect();
    const ports = info.NetworkSettings.Ports['5432/tcp'];
    if (!Array.isArray(ports) || ports.length !== 1 || ports[0].HostIp !== '127.0.0.1'
      || !/^\d+$/.test(ports[0].HostPort)) throw new Error('Disposable PostgreSQL is not loopback-only');
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { await docker(['exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', 'backend_kit', '-d', database]); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    if (!ready) throw new Error('Disposable PostgreSQL readiness timed out');
    const connectionUrl = `postgresql://backend_kit:${password}@127.0.0.1:${ports[0].HostPort}/${database}?schema=public`;
    const active = async () => Boolean((await inspect())?.State.Running);
    const db: DisposableDatabase = Object.freeze({ identity: Object.freeze({ name, containerId, database,
      image: info.Image, engineEndpoint }), connectionUrl, isRunning: active, cleanup });
    owned.set(db, { url: connectionUrl, active });
    return db;
  } catch {
    let confirmed = false;
    try { await cleanup(); confirmed = true; } catch { /* Preserve uncertainty, never raw engine diagnostics. */ }
    const identity = Object.freeze({ name, database, image, engineEndpoint,
      ...(/^[a-f0-9]{64}$/.test(containerId) ? { containerId } : {}) });
    const outcome: ProvisioningOutcome = Object.freeze(confirmed
      ? { status: 'cleanup-confirmed', identity, running: false }
      : { status: 'cleanup-unconfirmed', identity });
    throw new DisposableProvisioningError(outcome);
  }
}

/** Runtime-only capability lookup. A copy, URL, or claimed classification cannot mint ownership. */
export async function disposableConnection(db: DisposableDatabase): Promise<string> {
  const capability = owned.get(db);
  if (!capability || !await capability.active()) throw new Error('Migration requires an active helper-owned disposable database');
  return capability.url;
}

/** Fixture authorization goes through the same preparation, approval, drift and retry policy.
 * This is a helper-fixture receipt, not human approval for a development/user database. */
export async function migrateDisposablePostgres(db: DisposableDatabase, generatedRoot: string, spec?: BackendSpec): Promise<void> {
  await disposableConnection(db);
  if (!spec || spec.targetRoot !== generatedRoot) throw new Error('Helper migration requires the exact reviewed generated specification');
  const plan = await prepareMigration(spec, { canonicalApprovedRoot: generatedRoot,
    trustApproval: true, isolationApproval: false, baselineInputDigests: {}, allowedOperations: ['read', 'execute'],
    environmentClassification: 'disposable', disposableDatabase: db });
  const result = await executeMigration(plan, approveMigration(plan, 'disposable'));
  if (result.status !== 'passed') throw new Error(result.summary);
}
