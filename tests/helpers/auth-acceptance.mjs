// External acceptance harness only; never generated into a production backend.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID, createHmac } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { configureApplication } from '../dist/configure-app.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { AppModule } from '../dist/app.module.js';
import * as argon2 from 'argon2';
let app, base, db;
const password = 'acceptance-only-Strong-password-456!';
const email = () => `${randomUUID()}@test.invalid`;
async function call(path, body, token, method = body ? 'POST' : 'GET', headers = {}) {
  return fetch(`${base}/api/v1/${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function account() {
  const address = email();
  const r = await call('auth/register', { email: address, password });
  assert.equal(r.status, 201);
  const user = await r.json();
  const login = await call('auth/login', { email: address, password });
  assert.equal(login.status, 200);
  return { user, email: address, ...await login.json() };
}
function jwt(payload, secret = process.env.JWT_ACCESS_SECRET, algorithm = 'HS256') {
  const head = Buffer.from(JSON.stringify({ alg: algorithm, typ: 'JWT' })).toString('base64url');
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${head}.${data}.${createHmac(algorithm === 'HS384' ? 'sha384' : 'sha256', secret).update(`${head}.${data}`).digest('base64url')}`;
}
before(async () => {
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  app = await NestFactory.create(AppModule, { abortOnError: false, logger: false });
  configureApplication(app);
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
});
after(async () => { await app?.close(); await db?.$disconnect(); });

test('local_admin_bootstrap_is_explicit_secure_and_create_only', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile), address = email();
  const denied = await run(process.execPath, ['dist/admin/bootstrap.js', '--email', address]).then(() => false, () => true);
  assert.equal(denied, true);
  const probe = `import os,pty,select,subprocess,sys,time\nm,s=pty.openpty()\np=subprocess.Popen([sys.argv[1], 'dist/admin/bootstrap.js', '--confirm-create-admin', '--email', sys.argv[2]],stdin=s,stdout=s,stderr=s)\nos.close(s)\nout=b''; sent=0; deadline=time.time()+25\nwhile time.time()<deadline:\n r,_,_=select.select([m],[],[],0.1)\n if r:\n  try: chunk=os.read(m,4096)\n  except OSError: break\n  if not chunk: break\n  out+=chunk\n  if b'Password: ' in out and sent==0: os.write(m,sys.argv[3].encode()+b'\\n'); sent=1\n  if b'Confirm password: ' in out and sent==1: os.write(m,sys.argv[3].encode()+b'\\n'); sent=2\n if p.poll() is not None: break\nelse: p.kill()\np.wait(); os.close(m)\nassert sys.argv[3].encode() not in out, 'Password echoed'\nsys.stdout.write(out.decode()); sys.exit(p.returncode)\n`;
  const result = await run('python3', ['-c', probe, process.execPath, address, password]);
  assert.match(result.stdout, /Admin created/);
  const admin = await db.user.findUniqueOrThrow({ where: { email: address } });
  assert.equal(admin.role, 'admin'); assert.equal(await argon2.verify(admin.passwordHash, password), true);
  await assert.rejects(run('python3', ['-c', probe, process.execPath, address, password]));
  assert.equal((await db.user.findUniqueOrThrow({ where: { email: address } })).passwordHash, admin.passwordHash);
});

test('password_is_argon2id_hash', async () => {
  const a = await account();
  const row = await db.user.findUniqueOrThrow({ where: { id: a.user.id } });
  assert.match(row.passwordHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await argon2.verify(row.passwordHash, password), true);
  assert.equal(await argon2.verify(row.passwordHash, 'incorrect'), false);
  const session = await db.session.findFirstOrThrow({ where: { userId: row.id } });
  assert.match(session.tokenHash, /^[a-f0-9]{64}$/); assert.notEqual(session.tokenHash, a.refreshToken);
  assert.ok(Math.abs(session.expiresAt.getTime() - Date.now() - 604800000) < 10000);
});
test('registration_cannot_choose_admin', async () => {
  const address = email();
  assert.equal((await call('auth/register', { email: address, password, role: 'admin' })).status, 400);
  assert.equal(await db.user.count({ where: { email: address } }), 0);
  const a = await account(); assert.equal(a.user.role, 'user');
  assert.equal((await call('auth/admin/register', { email: email(), password })).status, 404);
});
test('missing_invalid_expired_token_is_401', async () => {
  const a = await account();
  for (const token of [undefined, 'nonsense', `${a.accessToken}x`]) assert.equal((await call('auth/me', undefined, token)).status, 401);
  const claims = JSON.parse(Buffer.from(a.accessToken.split('.')[1], 'base64url'));
  for (const changes of [{ exp: 1 }, { iss: 'wrong' }, { aud: 'wrong' }, { sub: 'bad' }, { sid: 'bad' }, { exp: undefined }]) {
    assert.equal((await call('auth/me', undefined, jwt({ ...claims, ...changes }))).status, 401);
  }
  assert.equal((await call('auth/me', undefined, jwt(claims, 'wrong-signing-key'))).status, 401);
  assert.equal((await call('auth/me', undefined, jwt(claims, process.env.JWT_ACCESS_SECRET, 'HS384'))).status, 401);
  assert.equal((await call('auth/me', undefined, a.refreshToken)).status, 401);
  assert.equal(claims.exp - claims.iat, 900); assert.equal(claims.iss, 'notes-api'); assert.equal(claims.aud, 'notes-client');
  assert.equal((await call('notes', { title: 'No bypass', body: 'x' }, undefined, 'POST', { 'x-test-user': a.user.id })).status, 401);
});
test('disabled_account_is_denied', async () => {
  const a = await account();
  await db.user.update({ where: { id: a.user.id }, data: { disabled: true } });
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
  assert.equal((await call('auth/login', { email: a.email, password })).status, 401);
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken })).status, 401);
  await db.user.update({ where: { id: a.user.id }, data: { disabled: false } });
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
});
test('logout_revokes_session', async () => {
  const a = await account();
  assert.equal((await call('auth/logout', {}, a.accessToken)).status, 200);
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken })).status, 401);
});
test('password_change_revokes_refresh', async () => {
  const a = await account();
  const second = await (await call('auth/login', { email: a.email, password })).json();
  assert.equal((await call('auth/change-password', { currentPassword: 'incorrect-password', newPassword: 'new-password-Strong-987!' }, a.accessToken)).status, 401);
  assert.equal((await call('auth/change-password', { currentPassword: password, newPassword: 'new-password-Strong-987!' }, a.accessToken)).status, 200);
  for (const session of [a, second]) {
    assert.equal((await call('auth/refresh', { refreshToken: session.refreshToken })).status, 401);
    assert.equal((await call('auth/me', undefined, session.accessToken)).status, 401);
  }
  assert.equal((await call('auth/login', { email: a.email, password })).status, 401);
  assert.equal((await call('auth/login', { email: a.email, password: 'new-password-Strong-987!' })).status, 200);
});
test('refresh_reuse_revokes_family', async () => {
  const a = await account();
  const r = await call('auth/refresh', { refreshToken: a.refreshToken }); assert.equal(r.status, 200);
  const next = await r.json(); assert.notEqual(next.refreshToken, a.refreshToken);
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
  assert.equal((await call('auth/me', undefined, next.accessToken)).status, 200);
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken })).status, 401);
  assert.equal((await call('auth/me', undefined, next.accessToken)).status, 401);
  assert.equal((await call('auth/refresh', { refreshToken: next.refreshToken })).status, 401);
});
test('concurrent_refresh_has_one_winner', async () => {
  const a = await account();
  const results = await Promise.all([call('auth/refresh', { refreshToken: a.refreshToken }), call('auth/refresh', { refreshToken: a.refreshToken })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  assert.equal(await db.session.count({ where: { userId: a.user.id } }), 2);
  assert.equal(await db.session.count({ where: { userId: a.user.id, revokedAt: null } }), 0); // losing replay revokes family, including winner
});
test('refresh_expiry_and_forgery_are_denied', async () => {
  const a = await account();
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken + 'x' })).status, 401);
  assert.equal((await call('auth/refresh', { refreshToken: `${a.refreshToken.slice(0, -1)}${a.refreshToken.endsWith('A') ? 'B' : 'A'}` })).status, 401);
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 200); // guessed secret must not revoke a legitimate family
  assert.equal((await call('auth/refresh', { refreshToken: a.accessToken })).status, 401);
  await db.session.updateMany({ where: { userId: a.user.id }, data: { expiresAt: new Date(0) } });
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken })).status, 401);
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
});
test('malformed_auth_credentials_are_private_at_parser_boundary', async () => {
  const sentinel = 'CRED76291'; // Short enough to fit the native JSON parser's reflected snippet.
  const logs = [];
  const originals = [process.stdout.write, process.stderr.write];
  process.stdout.write = function(chunk, ...args) { logs.push(String(chunk)); return originals[0].call(this, chunk, ...args); };
  process.stderr.write = function(chunk, ...args) { logs.push(String(chunk)); return originals[1].call(this, chunk, ...args); };
  try {
    for (const route of ['login', 'register', 'refresh', 'change-password']) {
      for (const body of [sentinel + '{"password":"invalid"}', `{"password":"${sentinel}"`, `{"refreshToken":"${sentinel}",}`]) {
        const response = await fetch(`${base}/api/v1/auth/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        const text = await response.text();
        assert.equal(response.status, 400);
        assert.equal(text.includes(sentinel), false, 'Parser response reflected synthetic credential');
      }
      const oversized = await fetch(`${base}/api/v1/auth/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({password: sentinel.repeat(20000)}) });
      assert.equal(oversized.status, 413);
      assert.equal((await oversized.text()).includes(sentinel), false);
    }
    assert.equal((await call('auth/register', {email: 'invalid', password: 'short'})).status, 400);
    assert.equal((await call('auth/me')).status, 401);
    assert.equal(logs.join('').includes(sentinel), false, 'Parser logs reflected synthetic credential before redaction');
  } finally { [process.stdout.write, process.stderr.write] = originals; }
});

test('auth_responses_and_logs_omit_hashes', async () => {
  const a = await account();
  assert.deepEqual(Object.keys(a.user).sort(), ['email', 'id', 'role']);
  const me = await (await call('auth/me', undefined, a.accessToken)).json(); assert.deepEqual(me, a.user);
  const r = await call('notes', { title: 'Private', body: 'Body' }, a.accessToken); assert.equal(r.status, 201);
  const note = await r.json(); assert.deepEqual(Object.keys(note).sort(), ['body', 'id', 'title']);
  const read = await call(`notes/${note.id}`, undefined, a.accessToken); assert.deepEqual(await read.json(), note);
  for (const value of [me, note]) for (const secret of [password, a.accessToken, a.refreshToken, 'passwordHash', 'tokenHash']) assert.ok(!JSON.stringify(value).includes(secret));
});
test('generic_login_failures_and_throttle', async () => {
  const a = await account();
  const unknown = await call('auth/login', { email: email(), password });
  const wrong = await call('auth/login', { email: a.email, password: 'incorrect-password' });
  assert.equal(unknown.status, 401); assert.deepEqual(await unknown.json(), await wrong.json());
  let limited = false;
  for (let i = 0; i < 25; i++) if ((await call('auth/login', { email: email(), password })).status === 429) { limited = true; break; }
  assert.equal(limited, true);
});
test('cors_and_cookie_transport', async () => {
  const a = await account();
  const r = await call('auth/me', undefined, a.accessToken, 'GET', { origin: 'http://localhost:3000' });
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  const bad = await call('auth/me', undefined, a.accessToken, 'GET', { origin: 'https://unapproved.invalid' });
  assert.notEqual(bad.headers.get('access-control-allow-origin'), 'https://unapproved.invalid');
  assert.equal((await call('auth/me', undefined, undefined, 'GET', { cookie: `accessToken=${a.accessToken}` })).status, 401);
});
test('current_account_role_eligibility', async () => {
  const a = await account();
  await db.user.update({ where: { id: a.user.id }, data: { role: 'unapproved' } });
  assert.equal((await call('auth/me', undefined, a.accessToken)).status, 401);
  assert.equal((await call('auth/refresh', { refreshToken: a.refreshToken })).status, 401);
  assert.equal((await call('auth/login', { email: a.email, password })).status, 401);
});

test('wrong_role_is_403', async () => {
  const a = await account();
  await db.user.update({ where: { id: a.user.id }, data: { role: 'admin' } });
  assert.equal((await call('notes', { title: 'Forbidden', body: 'x' }, a.accessToken)).status, 403);
  const { NotesService } = await import('../dist/notes/notes.service.js');
  await assert.rejects(app.get(NotesService).create({ title: 'Forbidden', body: 'x' }, a.user.id), e => e.getStatus() === 403);
});
test('cross_user_read_is_denied', async () => {
  const a = await account(), b = await account();
  const note = await (await call('notes', { title: 'Owned', body: 'x' }, a.accessToken)).json();
  assert.equal((await call(`notes/${note.id}`, undefined, b.accessToken)).status, 404);
  const { NotesService } = await import('../dist/notes/notes.service.js');
  await assert.rejects(app.get(NotesService).findOne(note.id, b.user.id), e => e.getStatus() === 404);
  assert.deepEqual(await (await call('notes', undefined, b.accessToken)).json(), []);
});
test('role_demotion_applies_to_old_access_token', async () => {
  const a = await account(), admin = await account();
  const note = await (await call('notes', { title: 'Owned', body: 'x' }, a.accessToken)).json();
  await db.user.update({ where: { id: admin.user.id }, data: { role: 'admin' } });
  assert.equal((await call(`notes/${note.id}`, undefined, admin.accessToken)).status, 200);
  assert.equal((await (await call('notes', undefined, admin.accessToken)).json()).some(n => n.id === note.id), true);
  assert.equal((await call(`notes/${note.id}`, { title: 'Spoof', body: 'x' }, admin.accessToken, 'PATCH')).status, 404);
  assert.equal((await call(`notes/${note.id}`, undefined, admin.accessToken, 'DELETE')).status, 404);
  await db.user.update({ where: { id: admin.user.id }, data: { role: 'user' } });
  assert.equal((await call(`notes/${note.id}`, undefined, admin.accessToken)).status, 404);
  assert.equal((await (await call('notes', undefined, admin.accessToken)).json()).some(n => n.id === note.id), false);
});
test('protected_notes_crud_and_owner_spoofing', async () => {
  const a = await account();
  assert.equal((await call('notes', { title: 'Spoof', body: 'x', ownerId: randomUUID() }, a.accessToken)).status, 400);
  const note = await (await call('notes', { title: 'Owned', body: 'x' }, a.accessToken)).json();
  assert.equal((await db.note.findUniqueOrThrow({ where: { id: note.id } })).ownerId, a.user.id);
  assert.equal((await call(`notes/${note.id}`, { title: 'Updated', body: 'y' }, a.accessToken, 'PATCH')).status, 200);
  assert.equal((await call(`notes/${note.id}`, undefined, a.accessToken, 'DELETE')).status, 200);
  assert.equal((await call(`notes/${note.id}`, undefined, a.accessToken)).status, 404);
});
