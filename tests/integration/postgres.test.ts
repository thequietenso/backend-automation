import { expect, it } from 'vitest';

it('owns a unique loopback-only PostgreSQL database and removes only its own container', async () => {
  const module = await import('../../src/verification/postgres.js');
  const db = await module.startDisposablePostgres();
  let sibling: Awaited<ReturnType<typeof module.startDisposablePostgres>> | undefined;
  try {
    expect(db.identity.engineEndpoint).toBe('unix:///var/run/docker.sock');
    sibling = await module.startDisposablePostgres();
    expect(sibling.identity.name).not.toBe(db.identity.name);
    expect(sibling.identity.database).not.toBe(db.identity.database);
    expect(db.identity.name).toMatch(/^backend-kit-pg-[a-f0-9]{32}$/);
    expect(new URL(db.connectionUrl).hostname).toBe('127.0.0.1');
    expect(new URL(db.connectionUrl).pathname).toBe(`/${db.identity.database}`);
    expect(await db.isRunning()).toBe(true);
    // A caller cannot substitute a user connection or forge a helper migration capability.
    await expect(module.migrateDisposablePostgres({ ...db }, process.cwd())).rejects.toThrow(/helper-owned/i);
    await db.cleanup();
    expect(await db.isRunning()).toBe(false);
    expect(await sibling.isRunning()).toBe(true);
    await expect(module.migrateDisposablePostgres(db, process.cwd())).rejects.toThrow(/helper-owned/i);
    await db.cleanup();
  } finally {
    try { await db.cleanup(); } finally { await sibling?.cleanup(); }
  }
}, 300_000);
