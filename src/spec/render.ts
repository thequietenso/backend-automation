import { createHash } from 'node:crypto';
import type { BackendSpec } from '../contracts/spec.js';
import { validateSpec } from './validate.js';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}
export function canonicalJson(value: unknown): string { return JSON.stringify(canonical(value)); }
export function digestSpec(spec: BackendSpec): string {
  return createHash('sha256').update(JSON.stringify(canonical(validateSpec(spec)))).digest('hex');
}
export function renderSpec(spec: BackendSpec): string {
  const valid = validateSpec(spec);
  return [
    '# Backend specification',
    `Revision: ${valid.revision}; mode: ${valid.mode}; target: ${valid.targetRoot}`,
    `Stack: NestJS / TypeScript / npm / Prisma / PostgreSQL / REST`,
    `Resources: ${valid.resources.map(r => r.name).join(', ')}`,
    `Approval digest (SHA-256): ${digestSpec(valid)}`,
    'Approval is bound to all intent below. Changes require reapproval.',
    'Owner-only create means the server assigns the authenticated subject; clients cannot choose an owner.',
    'Refresh tokens travel only in dedicated authentication request/response bodies, never resource requests.',
    'Declared acceptance: enabled operation subsets and disabled-route absence; scalar required/optional/private IO, unique fields, roles/owner/admin read/write overrides, parent associations, filters/sorts/pagination and record-limit invariants. Fresh helper-owned PostgreSQL fixtures and real HTTP/native Argon2/JWT are required; no user database or npm-test substitute.',
    'Before generation/install: REST/PostgreSQL/non-browser bearer JWT only. Verification uses the registered recipe binding, or --project-contract with separately reviewed complete source/control hashes and canonical compiled AppModule/configureApplication/PrismaClient exports. Project-specific services/auth layout may differ but must meet this exact declared protocol; changed binding needs fresh approval. Registry/native/DB absence remains a required-check blocker, never a waiver.',
    'Canonical executable intent (array order is significant):',
    '```json', JSON.stringify(canonical(valid), null, 2), '```', '',
  ].join('\n\n').replace('```json\n\n', '```json\n').replace('\n\n```', '\n```');
}
