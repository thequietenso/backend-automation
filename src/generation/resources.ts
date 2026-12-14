import { readFileSync } from 'node:fs';
import type { BackendSpec } from '../contracts/spec.js';
import type { GeneratedFile } from '../contracts/recipe.js';
import { validateSpec } from '../spec/validate.js';
import { assertAuthProfile, authMigration } from './auth.js';
import { resourceReference } from './resource-docs.js';

/** SQL identifiers come only from the strict validated specification. Reject PostgreSQL truncation. */
function quote(name: string): string {
  if (Buffer.byteLength(name) > 63) throw new Error('PostgreSQL identifier exceeds supported length');
  return `"${name}"`;
}
function initialMigration(spec: BackendSpec): string {
  const types = { uuid: 'UUID', string: 'TEXT', integer: 'INTEGER', boolean: 'BOOLEAN', datetime: 'TIMESTAMP(3)' };
  const tables = spec.resources.map(r => `CREATE TABLE ${quote(r.name)} (\n` + r.fields.map(f =>
    `  ${quote(f.name)} ${types[f.type]}${f.required ? ' NOT NULL' : ''}`
  ).concat(`  CONSTRAINT ${quote(`${r.name}_pkey`)} PRIMARY KEY (${quote(r.primaryKey)})`).join(',\n') + '\n);');
  const indexes = spec.resources.flatMap(r => r.fields.filter(f => f.unique && f.name !== r.primaryKey).map(f =>
    `CREATE UNIQUE INDEX ${quote(`${r.name}_${f.name}_key`)} ON ${quote(r.name)}(${quote(f.name)});`));
  const relations = spec.relationships.map(r => `ALTER TABLE ${quote(r.fromResource)} ADD CONSTRAINT ${quote(`${r.fromResource}_${r.fromField}_fkey`)} FOREIGN KEY (${quote(r.fromField)}) REFERENCES ${quote(r.toResource)}(${quote(r.toField)}) ON DELETE RESTRICT ON UPDATE CASCADE;`);
  return '-- Initial create-only migration. Never automatically applied to a user database.\n' + [...tables, ...indexes, ...relations].join('\n\n') + '\n';
}

export function generateResources(input: BackendSpec): GeneratedFile[] {
  const spec = validateSpec(input);
  assertAuthProfile(spec);
  if (spec.database.schema !== 'public') throw new Error('Resource generation currently supports only the public PostgreSQL schema');
  const files: GeneratedFile[] = [
    { type: 'create', path: 'prisma/migrations/migration_lock.toml', content: 'provider = "postgresql"\n' },
    { type: 'create', path: 'prisma/migrations/20261117000000_initial/migration.sql', content: initialMigration(spec) + authMigration },
  ];
  const business = spec.resources.filter(r => r.kind === 'business');
  const add = (path: string, content: string) => files.push({ type: 'create', path, content });
  for (const name of ['errors.ts', 'validation.ts', 'resource.service.ts']) {
    add(`src/resources/${name}`, readFileSync(new URL(`../../templates/nest-rest/resources/${name}`, import.meta.url), 'utf8'));
  }
  add('src/resources/policy.ts', `import type { Resource } from './validation.js';\nexport const resources:Resource[] = ${JSON.stringify(business)};\nexport const relationships = ${JSON.stringify(spec.relationships)};\nexport const pagination = ${JSON.stringify(spec.api.pagination)};\n`);
  const modules: { folder: string; name: string }[] = [];
  for (const resource of business) {
    const folder = resource.name.toLowerCase() + 's', name = resource.name + 's';
    modules.push({ folder, name });
    const methods: Record<string, string> = {
      create: '@Post()\n create(@Body() body:unknown,@Req() req:AuthRequest){return this.service.create(body,req.currentSubject!);}',
      list: '@Get()\n findMany(@Req() req:AuthRequest,@Query() query:Record<string,unknown>){return this.service.findMany(req.currentSubject!,query);}',
      read: "@Get(':id')\n findOne(@Param('id') id:string,@Req() req:AuthRequest){return this.service.findOne(id,req.currentSubject!);}",
      update: "@Patch(':id')\n update(@Param('id') id:string,@Body() body:unknown,@Req() req:AuthRequest){return this.service.update(id,body,req.currentSubject!);}",
      delete: "@Delete(':id')\n remove(@Param('id') id:string,@Req() req:AuthRequest){return this.service.remove(id,req.currentSubject!);}",
    };
    const renderedMethods = resource.operations.filter(o => o.enabled).map(o => {
      const policy = resource.permissions.find(p => p.operation === o.operation)!;
      const method = o.operation === 'list' ? methods[o.operation]! : methods[o.operation]!.replace('@Req() req:AuthRequest)', '@Req() req:AuthRequest,@Query(new NoQueryPipe()) _query:unknown)');
      return ` @Roles(...${JSON.stringify(policy.roles)})\n ${method}`;
    }).join('\n');
    for (const kind of ['controller', 'service', 'module']) {
      const content = readFileSync(new URL(`../../templates/nest-rest/resources/${kind}.ts`, import.meta.url), 'utf8')
        .replaceAll('__CLASS__', name).replaceAll('__FOLDER__', folder).replaceAll('__MODEL__', JSON.stringify(resource.name))
        .replaceAll('__ROUTE__', JSON.stringify(resource.route)).replaceAll('__METHODS__', renderedMethods);
      add(`src/${folder}/${folder}.${kind}.ts`, content);
    }
    add(`src/${folder}/principal.provider.ts`, "// Stable external DI token; no production test bypass.\nexport { PrincipalProvider } from '../auth/principal.provider.js';\n");
  }
  add('src/resources.module.ts', `import { Module } from '@nestjs/common';\n${modules.map(m => `import { ${m.name}Module } from './${m.folder}/${m.folder}.module.js';`).join('\n')}\n@Module({ imports: [${modules.map(m => `${m.name}Module`).join(',')}] })\nexport class ResourcesModule {}\n`);
  add('RESOURCE_API.md', resourceReference(spec));
  return files;
}
