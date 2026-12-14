import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { prismaSchema } from '../../src/recipes/postgres-stable/prisma.js';
const fixture = JSON.parse(readFileSync(new URL('../../fixtures/specs/notes.json', import.meta.url), 'utf8'));
it('renders the approved required User/Note relation with restrictive deletion', () => {
  const schema = prismaSchema(validateSpec(fixture));
  expect(schema).toContain('fields: [ownerId], references: [id], onDelete: Restrict');
  expect(schema).toContain('User');
});
it('generates deterministic migration and protected Notes files from validated resource intent', async () => {
  const { generateResources } = await import('../../src/generation/resources.js');
  const files = generateResources(validateSpec(fixture));
  expect(files).toEqual(generateResources(validateSpec(fixture)));
  expect(files.find(f => f.path.endsWith('migration.sql'))?.content).toContain('ON DELETE RESTRICT');
  expect(files.some(f => f.path === 'src/notes/principal.provider.ts')).toBe(true);
  const renamed = structuredClone(fixture); renamed.resources[0].route = 'memos';
  expect(generateResources(validateSpec(renamed)).find(f => f.path.endsWith('notes.controller.ts'))?.content).toContain("@Controller(\"memos\")");
});
