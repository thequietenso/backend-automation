import { posix } from 'node:path';
import { z } from 'zod';
import { dependencySelectionSchema } from './dependencies.js';

export const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const label = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);
const positiveInt = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const versionRange = z.string().regex(/^[~^]?\d+\.\d+\.\d+$/);
export const targetRootSchema = z.string().max(4096).refine(
  value => posix.isAbsolute(value) && value !== '/' && posix.normalize(value) === value
    && !value.endsWith('/') && !/[\x00-\x1f\x7f\\]/.test(value),
  'Target must be an absolute canonical non-root path',
);
export const operations = ['create', 'read', 'list', 'update', 'delete'] as const;
export const checkIds = ['spec-valid', 'build', 'auth-session', 'resource-ownership'] as const;
const fieldSchema = z.strictObject({
  name: identifier, type: z.enum(['uuid', 'string', 'integer', 'boolean', 'datetime']),
  required: z.boolean(), unique: z.boolean(), private: z.boolean().optional(),
  validation: z.strictObject({ minLength: z.number().int().min(0), maxLength: positiveInt.max(10000) }).optional(),
});
const permissionSchema = z.strictObject({
  operation: z.enum(operations), access: z.literal('authenticated'),
  roles: z.array(label).min(1), ownerOnly: z.boolean(), adminOverride: z.array(label),
});
const resourceSchema = z.strictObject({
  name: identifier, route: label, fields: z.array(fieldSchema).min(1),
  primaryKey: identifier, ownerField: identifier.nullable(),
  kind: z.enum(['business', 'internal-auth']),
  permissions: z.array(permissionSchema).max(operations.length),
  operations: z.array(z.strictObject({ operation: z.enum(operations), enabled: z.boolean(), inputFields: z.array(identifier), outputFields: z.array(identifier) })).max(operations.length),
  filters: z.array(z.strictObject({ field: identifier, operators: z.array(z.enum(['eq', 'contains', 'gte', 'lte'])).min(1) })),
  sorts: z.array(identifier),
  checks: z.array(z.strictObject({ id: z.literal('max-owned-records'), limit: positiveInt.max(1000000) })).max(1),
});
const origin = z.string().url().refine(value => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && url.origin === value
    && !url.username && !url.password;
}, 'CORS requires explicit HTTP origins without credentials or paths');

/** Version 1 is intentionally fail-closed: unsupported transport needs new acceptance checks. */
export const backendSpecSchema = z.strictObject({
  schemaVersion: z.literal(1), revision: positiveInt,
  mode: z.enum(['create', 'inspect-and-complete']), targetRoot: targetRootSchema,
  stack: z.strictObject({
    framework: z.literal('nestjs'), language: z.literal('typescript'), packageManager: z.literal('npm'),
    orm: z.literal('prisma'), database: z.literal('postgresql'), api: z.literal('rest'),
  }),
  runtime: z.strictObject({ node: versionRange, npm: versionRange }),
  resources: z.array(resourceSchema).min(1),
  relationships: z.array(z.strictObject({
    fromResource: identifier, fromField: identifier, toResource: identifier, toField: identifier,
    onDelete: z.literal('restrict'),
  })),
  api: z.strictObject({
    prefix: label, version: label, validation: z.literal('reject-unknown'),
    pagination: z.strictObject({ defaultLimit: positiveInt, maxLimit: positiveInt }),
    cors: z.strictObject({ allowedOrigins: z.array(origin) }),
  }),
  auth: z.strictObject({
    strategy: z.literal('jwt'), roles: z.array(label).min(1), registrationRole: label,
    flows: z.array(z.enum(['register', 'login', 'refresh', 'logout', 'me', 'change-password'])).length(6),
    persistence: z.literal('user-session-v1'),
    passwordPolicy: z.strictObject({ minLength: z.literal(12), maxLength: z.literal(128), memoryKiB: z.literal(19456), iterations: z.literal(2), parallelism: z.literal(1) }),
    throttle: z.strictObject({ limit: z.literal(20), windowSeconds: z.literal(60), scope: z.literal('process-ip') }),
    adminBootstrap: z.literal('local-tty-create-only'),
    revokeOnPasswordChange: z.literal('all-sessions'),
    revokeOnDisable: z.literal('all-sessions'),
    passwordHash: z.literal('argon2id'), client: z.literal('non-browser'),
    accessToken: z.strictObject({
      transport: z.literal('bearer'), algorithm: z.literal('HS256'), lifetimeSeconds: positiveInt, issuer: label, audience: label,
    }),
    refreshToken: z.strictObject({
      transport: z.literal('auth-body'), lifetimeSeconds: positiveInt,
      digest: z.literal('hmac-sha256'), expiry: z.literal('absolute-family'),
      reuse: z.literal('revoke-family-including-concurrent-winner'),
      rotate: z.literal(true), revokeOnLogout: z.literal(true),
    }),
  }),
  environment: z.strictObject({
    databaseUrl: envName, accessTokenSecret: envName, refreshTokenSecret: envName,
  }),
  dependencySelection: dependencySelectionSchema,
  database: z.strictObject({
    environment: z.enum(['disposable', 'development', 'test']), schema: identifier,
    allowReset: z.literal(false), allowDataDrop: z.literal(false),
    allowDestructiveSeed: z.literal(false), allowForcedReconciliation: z.literal(false),
  }),
  invariants: z.array(z.enum(['authenticated-resources', 'owner-is-subject', 'no-secret-values'])).min(1),
  acceptanceChecks: z.array(z.strictObject({ id: z.enum(checkIds), required: z.boolean() })).min(1),
});

export type BackendSpec = z.infer<typeof backendSpecSchema>;
