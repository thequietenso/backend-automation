import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { validateEnvironment } from '../dist/environment.js';
// Test values are generated ephemerally and never offered as signing defaults.
import { readFile } from 'node:fs/promises';
const names = (await readFile(new URL('../.env.example', import.meta.url), 'utf8')).trim().split('\n').map(line => line.split('=')[0]);
const valid = () => ({ [names[0]]: `postgresql://test:${randomBytes(16).toString('hex')}@localhost:5432/test`,
  [names[1]]: randomBytes(32).toString('hex'), [names[2]]: randomBytes(32).toString('hex') });
test('rejects missing settings and every required field independently', () => {
  assert.throws(() => validateEnvironment({}), /Required runtime configuration/);
  for (const name of names) { const env = valid(); delete env[name]; assert.throws(() => validateEnvironment(env)); }
});
test('rejects empty examples, placeholder secrets, reused secrets and malformed URLs', () => {
  assert.throws(() => validateEnvironment(Object.fromEntries(names.map(n => [n, '']))));
  for (const secret of ['change-me', 'replace-with-a-long-random-secret-at-least-32-bytes']) {
    assert.throws(() => validateEnvironment({ ...valid(), [names[1]]: secret }));
  }
  const env = valid(); env[names[2]] = env[names[1]]; assert.throws(() => validateEnvironment(env));
  assert.throws(() => validateEnvironment({ ...valid(), [names[0]]: 'not-a-url' }));
});
test('accepts separately generated runtime secrets without contacting a database', () => {
  assert.equal(typeof validateEnvironment(valid()).databaseUrl, 'string');
});
