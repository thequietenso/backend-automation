import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { sha256 } from '../generation/target.js';
import { canonicalJson } from '../spec/render.js';
const exec = promisify(execFile);
/** Strip only pg_dump's enclosing random guard pair; never erase function-body SQL. */
export function normalizeSchemaDump(text: string): string {
  const lines = text.split('\n');
  const first = lines.findIndex(line => /^\\restrict [A-Za-z0-9]+$/.test(line));
  const last = lines.findLastIndex(line => /^\\unrestrict [A-Za-z0-9]+$/.test(line));
  if (first === -1 && last === -1) return text;
  if (first < 0 || last <= first || lines[first]!.slice('\\restrict '.length) !== lines[last]!.slice('\\unrestrict '.length)) {
    throw new Error('Schema dump guard markers are inconsistent');
  }
  return lines.filter((_line, index) => index !== first && index !== last).join('\n');
}

/** Intentionally narrow transport: no inherited PG*, connection services, Unix sockets,
 * proxy URL options, config evaluation, or executable discovery in the target project. */
export function connectionOptions(value: string) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password
    || url.pathname.length < 2 || url.hash || [...url.searchParams.keys()].some(key => !['schema', 'sslmode'].includes(key))
    || (url.searchParams.get('schema') ?? 'public') !== 'public'
    || !['disable', 'verify-full'].includes(url.searchParams.get('sslmode') ?? 'disable')) throw new Error('Unsupported database connection options');
  const sslmode = url.searchParams.get('sslmode') ?? 'disable';
  return { host: url.hostname, port: url.port || '5432', database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), sslmode };
}
export async function connect(value: string): Promise<Client> {
  const options = connectionOptions(value);
  const client = new Client({ host: options.host, port: Number(options.port), database: options.database,
    user: options.user, password: options.password,
    ssl: options.sslmode === 'disable' ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000, query_timeout: 30_000, statement_timeout: 30_000,
    // pg falls back to PGOPTIONS for absent OR empty options; pin a nonempty startup
    // string so inherited settings cannot change reviewed durability/storage semantics.
    options: '-c synchronous_commit=on -c default_tablespace=pg_default',
    application_name: 'backend-kit-reviewed-migration' });
  // Do not let an unsolicited server disconnect emit raw diagnostics via EventEmitter.
  client.on('error', () => undefined);
  try {
    await client.connect();
    // pg_catalog remains implicitly first for lookup; public is the explicit CREATE target.
    await client.query('SET search_path TO public');
    return client;
  }
  catch { await client.end().catch(() => undefined); throw new Error('Database connection failed; raw diagnostics withheld'); }
}
export async function databaseIdentity(client: Client, value: string): Promise<string> {
  const { password: _secret, ...endpoint } = connectionOptions(value);
  const identity = (await client.query(`SELECT current_database() AS database, current_user AS role,
    inet_server_addr()::text AS server, inet_server_port() AS port,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
    pg_postmaster_start_time()::text AS server_start`)).rows[0];
  return sha256(canonicalJson({ endpoint, identity }));
}
export async function schemaFingerprint(client: Client, value: string): Promise<{ fingerprint: string; empty: boolean }> {
  const version = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
  if (version < 170000 || version >= 180000) throw new Error('Unsupported database version; review requires PostgreSQL 17 and pg_dump 17');
  const unsupported = await client.query(`SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema')
    AND nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
    UNION ALL SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql'`);
  if (unsupported.rowCount) throw new Error('Unsupported schemas/extensions; obtain a separate baseline and shadow review');
  const options = connectionOptions(value);
  // Output is used solely as opaque evidence to hash, NEVER executed or printed. Target
  // functions/strings/comments can contain secrets, so no dump text leaves this function.
  const dump = await exec('/usr/bin/pg_dump', ['--schema-only', '--schema=public', '--no-owner',
    '--no-privileges', '--no-comments', '--no-security-labels', '--no-password', '--lock-wait-timeout=5s'], {
    cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', PGHOST: options.host, PGPORT: options.port,
      PGDATABASE: options.database, PGUSER: options.user, PGPASSWORD: options.password,
      PGSSLMODE: options.sslmode, PGCONNECT_TIMEOUT: '10', PGTARGETSESSIONATTRS: 'read-write' },
    timeout: 30_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' });
  if (dump.stderr.trim()) throw new Error('Schema inspection warning; obtain manual baseline review');
  // pg_dump 17.6+ has random psql restrict markers; do not erase user SQL/comments.
  const normalized = normalizeSchemaDump(dump.stdout);
  // Namespace dependencies cover operators/collations/text-search objects too; tables,
  // functions and types alone are not a complete emptiness test.
  const objects = await client.query(`SELECT 1 FROM pg_depend
    WHERE refclassid='pg_namespace'::regclass AND refobjid='public'::regnamespace LIMIT 1`);
  return { fingerprint: sha256(normalized), empty: objects.rowCount === 0 };
}
export interface HistoryEntry { name: string; checksum: string }
export async function migrationHistory(client: Client): Promise<HistoryEntry[]> {
  const relation = (await client.query(`SELECT relkind FROM pg_catalog.pg_class
    WHERE oid = pg_catalog.to_regclass('public._prisma_migrations')`)).rows[0];
  if (!relation) return [];
  if (relation.relkind !== 'r') throw new Error('Migration tracking relation must be an ordinary table; manual baseline review required');
  const rows = (await client.query(`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished,
    rolled_back_at IS NOT NULL AS rolled_back, applied_steps_count FROM public._prisma_migrations ORDER BY migration_name`)).rows;
  if (rows.some(row => !row.finished || row.rolled_back || row.applied_steps_count !== 1)) {
    throw new Error('Failed, partial or resolved migration history; manual baseline review required (no automatic resolve/reset)');
  }
  return rows.map(({ name, checksum }) => ({ name, checksum }));
}
export const historyDDL = `CREATE TABLE public._prisma_migrations (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  finished_at TIMESTAMPTZ,
  migration_name VARCHAR(255) NOT NULL,
  logs TEXT,
  rolled_back_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_steps_count INTEGER NOT NULL DEFAULT 0
)`;
export const historyInsert = `INSERT INTO public._prisma_migrations
  (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ($1, $2, $3, now(), 1)`;
