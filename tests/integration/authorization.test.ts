import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { digestSpec } from '../../src/spec/render.js';
import { generateResources } from '../../src/generation/resources.js';
import { generateAuth } from '../../src/generation/auth.js';
const fixture = () => JSON.parse(readFileSync('fixtures/specs/notes.json', 'utf8'));
it('requires explicit session/account persistence intent rather than injecting hidden models', () => {
  const s = fixture(); s.resources = s.resources.filter((r: { name: string }) => r.name !== 'Session');
  s.relationships = s.relationships.filter((r: { fromResource: string }) => r.fromResource !== 'Session');
  expect(() => generateResources(validateSpec(s))).toThrow(/auth|session|Session/i);
});
it('rejects unsupported cookie/CSRF transport before creating files', () => {
  const s = fixture(); s.auth.accessToken.transport = 'cookie';
  expect(() => validateSpec(s)).toThrow();
  expect(() => generateAuth(s)).toThrow();
});
it('binds the auth/session policy to the review digest', () => {
  const s = fixture(), changed = fixture(); changed.auth.accessToken.algorithm = 'HS384';
  expect(() => validateSpec(changed)).toThrow();
  changed.auth.accessToken.algorithm = 'HS256'; changed.auth.accessToken.lifetimeSeconds = 120;
  expect(digestSpec(validateSpec(changed))).not.toBe(digestSpec(validateSpec(s)));
});

// Separate explicitly amended fixture proves controller AND direct-service operation roles.
import { authIntegration } from '../helpers/auth-integration.js';
authIntegration(['wrong_role_is_403'], 'restricted-create', spec => {
  spec.resources.find(r => r.name === 'Note')!.permissions.find(p => p.operation === 'create')!.roles = ['user'];
});
