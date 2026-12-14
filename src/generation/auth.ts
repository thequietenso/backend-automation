import { readFileSync } from 'node:fs';
import type { BackendSpec } from '../contracts/spec.js';
import type { GeneratedFile } from '../contracts/recipe.js';
import { validateSpec } from '../spec/validate.js';

/** This first auth recipe supports only explicitly declared User/Session persistence.
 * It refuses unsupported intent rather than silently adding columns or public CRUD. */
export function assertAuthProfile(spec: BackendSpec): void {
  const models = {
    User: { id: ['uuid', true, true], email: ['string', true, true], passwordHash: ['string', true, false], role: ['string', true, false], disabled: ['boolean', true, false] },
    Session: { id: ['uuid', true, true], userId: ['uuid', true, false], familyId: ['uuid', true, false], tokenHash: ['string', true, true], createdAt: ['datetime', true, false], expiresAt: ['datetime', true, false], rotatedAt: ['datetime', false, false], revokedAt: ['datetime', false, false] },
  } as const;
  for (const [name, fields] of Object.entries(models)) {
    const model = spec.resources.find(r => r.name === name);
    if (!model || model.primaryKey !== 'id' || model.fields.length !== Object.keys(fields).length
      || !model.fields.every(f => {
        const wanted = (fields as Record<string, readonly unknown[]>)[f.name];
        return wanted && f.type === wanted[0] && f.required === wanted[1] && f.unique === wanted[2];
      })) throw new Error(`Unsupported auth ${name} persistence intent`);
  }
  if (!spec.relationships.some(r => r.fromResource === 'Session' && r.fromField === 'userId' && r.toResource === 'User' && r.toField === 'id')
    || spec.auth.registrationRole !== 'user' || !spec.auth.roles.includes('admin')) throw new Error('Unsupported auth session/role intent');
}
export function generateAuth(input: BackendSpec): GeneratedFile[] {
  const spec = validateSpec(input);
  assertAuthProfile(spec);
  const paths = ['auth/auth.service.ts', 'auth/session.service.ts', 'auth/password.ts', 'auth/auth.dto.ts',
    'auth/auth.controller.ts', 'auth/auth.module.ts', 'auth/principal.provider.ts', 'auth/auth.guard.ts',
    'auth/roles.guard.ts', 'auth/metadata.ts', 'auth/throttle.guard.ts', 'admin/bootstrap.ts', 'admin/secure-input.ts'];
  return paths.map((path): GeneratedFile => ({ type: 'create', path: `src/${path}`, content: readFileSync(new URL(`../../templates/nest-rest/${path}`, import.meta.url), 'utf8') }))
    .concat([{ type: 'create', path: 'src/auth/policy.ts', content: `// Executable policy is bound to the specification digest.\nexport const authPolicy = ${JSON.stringify(spec.auth, null, 2)} as const;\n` }]);
}

/** Disable transitions revoke every session, including if an operator later re-enables the account.
 * Trigger is part of the reviewed create-only migration, never applied to a user DB here. */
export const authMigration = `
CREATE INDEX "Session_userId_idx" ON "Session"("userId");
CREATE INDEX "Session_familyId_idx" ON "Session"("familyId");
CREATE FUNCTION revoke_disabled_user_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."disabled" AND NOT OLD."disabled" THEN
    UPDATE "Session" SET "revokedAt" = CURRENT_TIMESTAMP WHERE "userId" = NEW."id" AND "revokedAt" IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER revoke_disabled_user_sessions AFTER UPDATE OF "disabled" ON "User"
FOR EACH ROW EXECUTE FUNCTION revoke_disabled_user_sessions();
`;
