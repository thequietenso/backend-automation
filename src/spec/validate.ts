import { backendSpecSchema, type BackendSpec } from '../contracts/spec.js';
import { validateResources } from './resources.js';

function requireIntent(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid specification: ${message}`);
}
function unique(values: readonly string[], label: string): void {
  requireIntent(new Set(values).size === values.length, `duplicate ${label}`);
}

export function validateSpec(input: unknown): BackendSpec {
  // Do not echo invalid input: it may contain a mistakenly supplied credential.
  const parsed = backendSpecSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid specification fields: ${parsed.error.issues.map(i => i.path.join('.')).join(', ')}`);
  }
  const spec = parsed.data;
  unique(spec.auth.roles, 'roles');
  unique(spec.auth.flows, 'authentication flows');
  unique(spec.resources.map(r => r.name), 'resource names');
  unique(spec.resources.map(r => r.route), 'resource routes');
  unique(Object.values(spec.environment), 'environment names');
  unique(spec.dependencySelection.packages.map(p => p.name), 'dependencies');
  unique(spec.acceptanceChecks.map(c => c.id), 'acceptance checks');
  unique(spec.invariants, 'invariants');
  unique(spec.api.cors.allowedOrigins, 'CORS origins');
  requireIntent(spec.auth.roles.includes(spec.auth.registrationRole), 'registration role is not defined');
  requireIntent(spec.api.pagination.defaultLimit <= spec.api.pagination.maxLimit, 'pagination limits conflict');
  requireIntent(spec.auth.accessToken.lifetimeSeconds < spec.auth.refreshToken.lifetimeSeconds, 'refresh lifetime must exceed access lifetime');
  for (const resource of spec.resources) {
    unique(resource.fields.map(f => f.name), 'field names');
    unique(resource.permissions.map(p => p.operation), 'operations');
    requireIntent(spec.api.pagination.maxLimit <= 100, 'pagination maximum exceeds supported bound');
    const primary = resource.fields.find(f => f.name === resource.primaryKey);
    requireIntent(!!primary?.required && primary.unique, 'primary key must exist, be required and unique');
    const owner = resource.fields.find(f => f.name === resource.ownerField);
    requireIntent(resource.ownerField === null || (!!owner?.required && owner.type === 'uuid'), 'owner must be a required UUID field');
    requireIntent(resource.route !== spec.api.prefix && resource.route !== 'auth', 'reserved resource route');
    for (const permission of resource.permissions) {
      unique(permission.roles, 'permission roles');
      unique(permission.adminOverride, 'override roles');
      requireIntent(permission.roles.every(role => spec.auth.roles.includes(role)), 'undefined permission role');
      requireIntent(!permission.ownerOnly || resource.ownerField !== null, 'owner-only policy needs an owner field');
      requireIntent(permission.adminOverride.every(role => role === 'admin' && permission.roles.includes(role)), 'invalid admin override');
      requireIntent(permission.ownerOnly || permission.adminOverride.length === 0, 'override requires owner-only policy');
      if (spec.invariants.includes('owner-is-subject')) {
        requireIntent(permission.ownerOnly, 'owner-is-subject conflicts with non-owner permission');
      }
    }
  }
  unique(spec.relationships.map(r => `${r.fromResource}.${r.fromField}`), 'relationship sources');
  for (const relationship of spec.relationships) {
    const from = spec.resources.find(r => r.name === relationship.fromResource)?.fields.find(f => f.name === relationship.fromField);
    const to = spec.resources.find(r => r.name === relationship.toResource)?.fields.find(f => f.name === relationship.toField);
    requireIntent(!!from && !!to && from.type === to.type && to.unique, 'relationship references must exist, match types and reference a unique field');
  }
  validateResources(spec);
  return spec;
}
