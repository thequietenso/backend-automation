import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { renderSpec, digestSpec } from '../../src/spec/render.js';
import { approveSpec, assertApproved } from '../../src/spec/approval.js';

const fixture = () => JSON.parse(readFileSync(new URL('../../fixtures/specs/notes.json', import.meta.url), 'utf8'));
const spec = () => validateSpec(fixture());

describe('executable specification', () => {
  it('accepts_explicit_fixture_without_inserting_defaults', () => {
    expect(spec()).toEqual(fixture());
  });
  it('rejects_unknown_fields', () => {
    const input = fixture(); input.resources[0].permissions[0].command = 'arbitrary';
    expect(() => validateSpec(input)).toThrow();
  });
  it('rejects_secret_values', () => {
    const input = fixture(); input.environment.accessTokenSecret = 'not-an-env-name';
    expect(() => validateSpec(input)).toThrow();
  });
  it('requires_explicit_resource_permissions', () => {
    const input = fixture(); delete input.resources[0].permissions;
    expect(() => validateSpec(input)).toThrow();
  });
  it('renders_all_executable_intent', () => {
    const rendered = renderSpec(spec());
    const appendix = /```json\n([\s\S]+?)\n```/.exec(rendered);
    expect(appendix).not.toBeNull();
    expect(JSON.parse(appendix![1]!)).toEqual(fixture());
    expect(rendered).toContain('Approval');
  });
  it('digest_ignores_object_key_order', () => {
    const a = spec();
    const reverse = (v: any): any => Array.isArray(v) ? v.map(reverse) : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).reverse().map(([k, val]) => [k, reverse(val)])) : v;
    expect(digestSpec(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(digestSpec(reverse(a))).toBe(digestSpec(a));
  });
  it('digest_preserves_array_order', () => {
    const changed = fixture(); changed.auth.roles.reverse();
    expect(digestSpec(validateSpec(changed))).not.toBe(digestSpec(spec()));
  });
  it('changed_role_or_target_invalidates_approval', () => {
    const approved = approveSpec(spec(), 'implement');
    for (const change of [(v: any) => { v.auth.roles.push('auditor'); }, (v: any) => { v.targetRoot = '/srv/other'; }]) {
      const changed = fixture(); change(changed);
      expect(() => assertApproved(validateSpec(changed), approved)).toThrow(/approval/i);
    }
  });
  it('approval_binds_revision_digest_target_and_scope', () => {
    const s = spec(); const receipt = approveSpec(s, 'implement');
    expect(receipt).toEqual({ specDigest: digestSpec(s), revision: s.revision, targetRoot: '/srv/backend-automation/notes', scope: 'implement', approvedAt: expect.any(String) });
    expect(() => assertApproved(s, receipt)).not.toThrow();
    for (const edit of [{revision:s.revision + 1}, {targetRoot:'/srv/elsewhere'}, {scope:'database'}, {specDigest:'0'.repeat(64)}, {approvedAt:'invalid'}, {extra:true}]) {
      expect(() => assertApproved(s, {...receipt, ...edit})).toThrow(/approval/i);
    }
  });
  it('dependency_upgrade_receipt_is_not_implementation_authority', () => {
    expect(() => assertApproved(spec(), approveSpec(spec(), 'dependency-upgrade'))).toThrow(/approval/i);
  });
  it.each([
    ['undefined role', (v: any) => { v.resources[0].permissions[0].roles = ['ghost']; }],
    ['undefined owner', (v: any) => { v.resources[0].ownerField = 'missing'; }],
    ['missing operation', (v: any) => { v.resources[0].permissions.pop(); }],
    ['duplicate operation', (v: any) => { v.resources[0].permissions.push(v.resources[0].permissions[0]); }],
    ['override outside permitted roles', (v: any) => { v.resources[0].permissions[0].adminOverride = ['ghost']; }],
    ['duplicate resource', (v: any) => { v.resources.push(v.resources[0]); }],
    ['dangling relationship', (v: any) => { v.relationships.push({fromResource:'Note',fromField:'ownerId',toResource:'Ghost',toField:'id',onDelete:'restrict'}); }],
    ['public resource', (v: any) => { v.resources[0].permissions[0].access = 'public'; }],
    ['cookie transport', (v: any) => { v.auth.accessToken.transport = 'cookie'; }],
    ['production database', (v: any) => { v.database.environment = 'production'; }],
    ['destructive database default', (v: any) => { v.database.allowReset = true; }],
    ['relative target', (v: any) => { v.targetRoot = 'relative/path'; }],
    ['noncanonical target', (v: any) => { v.targetRoot = '/srv/../etc'; }],
    ['executable check', (v: any) => { v.acceptanceChecks[0].command = 'run-anything'; }],
    ['inline credential', (v: any) => { v.environment.databaseUrl = 'postgresql://u:password@localhost/db'; }],
    ['unknown registration role', (v: any) => { v.auth.registrationRole = 'ghost'; }],
    ['invalid pagination', (v: any) => { v.api.pagination.maxLimit = 1; }],
    ['duplicate environment variables', (v: any) => { v.environment.refreshTokenSecret = v.environment.accessTokenSecret; }]
  ])('rejects contradictory or unsafe intent: %s', (_, change) => {
    const input = fixture(); change(input); expect(() => validateSpec(input)).toThrow();
  });
});
