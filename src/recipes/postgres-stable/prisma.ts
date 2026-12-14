import type { BackendSpec } from '../../contracts/spec.js';

/** Scalar fields and explicit restrictive relationships; no implicit auth/session models. */
export function prismaSchema(spec: BackendSpec): string {
  const types = { uuid: 'String', string: 'String', integer: 'Int', boolean: 'Boolean', datetime: 'DateTime' };
  return `generator client {
  provider = "prisma-client"
  output = "../src/generated/prisma"
  moduleFormat = "esm"
  importFileExtension = "js"
}

datasource db {
  provider = "postgresql"
}

` + spec.resources.map(resource => `model ${resource.name} {
` + resource.fields.map(field => {
    const id = field.name === resource.primaryKey;
    return `  ${field.name} ${types[field.type]}${field.required ? '' : '?'}${id ? ' @id' : field.unique ? ' @unique' : ''}${id && field.type === 'uuid' ? ' @default(uuid())' : ''}${field.type === 'uuid' ? ' @db.Uuid' : ''}`;
  }).join('\n') + spec.relationships.flatMap(rel => {
    const relationName = `R_${rel.fromResource}_${rel.fromField}`;
    const fields: string[] = [];
    if (rel.fromResource === resource.name) {
      const source = resource.fields.find(f => f.name === rel.fromField)!;
      fields.push(`  relation_${rel.fromField} ${rel.toResource}${source.required ? '' : '?'} @relation("${relationName}", fields: [${rel.fromField}], references: [${rel.toField}], onDelete: Restrict, onUpdate: Cascade)`);
    }
    if (rel.toResource === resource.name) {
      const source = spec.resources.find(r => r.name === rel.fromResource)!;
      const unique = source.primaryKey === rel.fromField || source.fields.find(f => f.name === rel.fromField)!.unique;
      fields.push(`  inverse_${rel.fromResource}_${rel.fromField} ${rel.fromResource}${unique ? '?' : '[]'} @relation("${relationName}")`);
    }
    for (const line of fields) if (resource.fields.some(f => line.trimStart().startsWith(`${f.name} `))) {
      throw new Error('Generated relation field collides with specification');
    }
    return fields.map(line => '\n' + line);
  }).join('') + '\n}\n').join('\n');
}

export function prismaConfig(spec: BackendSpec): string {
  return `import { defineConfig } from 'prisma/config';

// Generate works without credentials. No fallback URL and no automatic database action.
const url = process.env[${JSON.stringify(spec.environment.databaseUrl)}];
export default defineConfig({
  schema: 'prisma/schema.prisma',
  ...(url ? { datasource: { url } } : {}),
});
`;
}
