import { readFile } from 'node:fs/promises';
import type { BackendSpec } from '../../contracts/spec.js';
import type { FileOperation } from '../../contracts/recipe.js';
import { candidateRecipe } from '../../dependencies/recipes.js';
import { generateResources } from '../../generation/resources.js';
import { generateAuth } from '../../generation/auth.js';
import { prismaConfig, prismaSchema } from './prisma.js';

const template = new URL('../../../templates/nest-rest/', import.meta.url);
const staticFiles = ['src/app.module.ts', 'src/prisma/prisma.module.ts', 'src/prisma/prisma.service.ts',
  'tsconfig.json', 'README.md', 'tests/environment.test.mjs', 'package-lock.json'];
export function packageManifest(runtime: BackendSpec['runtime']): string {
  const dev = new Set(['typescript', 'prisma', 'npm', '@types/node']);
  return JSON.stringify({ name: 'generated-backend', version: '0.0.0', private: true, type: 'module',
    engines: { ...runtime },
    packageManager: `npm@${candidateRecipe.packages.npm}`,
    scripts: {
      'prisma:generate': 'node --env-file-if-exists=.env node_modules/prisma/build/index.js generate',
      build: 'npm run prisma:generate && node node_modules/typescript/bin/tsc -p tsconfig.json',
      test: 'node --test tests/environment.test.mjs',
      start: 'node --env-file-if-exists=.env dist/main.js',
      'admin:bootstrap': 'node --env-file-if-exists=.env dist/admin/bootstrap.js',
    },
    dependencies: Object.fromEntries(Object.entries(candidateRecipe.packages).filter(([name]) => !dev.has(name))),
    devDependencies: Object.fromEntries(Object.entries(candidateRecipe.packages).filter(([name]) => dev.has(name) && name !== 'npm')),
  }, null, 2) + '\n';
}

function environment(spec: BackendSpec): string {
  return `// Names are approved specification inputs; values exist only at runtime.
const names = ${JSON.stringify(spec.environment)} as const;
const invalid = (): never => { throw new Error('Required runtime configuration is missing or invalid'); };
export function validateEnvironment(env: Record<string, string | undefined>): { databaseUrl: string; accessSecret: string; refreshSecret: string } {
  const databaseUrl = env[names.databaseUrl], accessSecret = env[names.accessTokenSecret], refreshSecret = env[names.refreshTokenSecret];
  if (!databaseUrl || !accessSecret || !refreshSecret) return invalid();
  let url: URL;
  try { url = new URL(databaseUrl); } catch { return invalid(); }
  const placeholder = /(?:change[-_ ]?me|replace|placeholder|your[-_ ]|example|<|>)/i;
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2
    || !url.username || !url.password || placeholder.test(databaseUrl)
    || Buffer.byteLength(accessSecret) < 32 || Buffer.byteLength(refreshSecret) < 32
    || placeholder.test(accessSecret) || placeholder.test(refreshSecret) || accessSecret === refreshSecret) return invalid();
  return { databaseUrl, accessSecret, refreshSecret };
}
`;
}

export async function scaffoldOperations(spec: BackendSpec): Promise<FileOperation[]> {
  const contents: Record<string, string> = Object.fromEntries(await Promise.all(staticFiles.map(async path =>
    [path, await readFile(new URL(path, template), 'utf8')] as const)));
  contents['.gitignore'] = await readFile(new URL('gitignore.txt', template), 'utf8');
  contents['package.json'] = packageManifest(spec.runtime);
  // Only root toolchain metadata varies; the resolved dependency graph stays pinned.
  const lock = JSON.parse(contents['package-lock.json']!) as { packages: Record<string, { engines: BackendSpec['runtime'] }> };
  lock.packages['']!.engines = { ...spec.runtime };
  contents['package-lock.json'] = JSON.stringify(lock, null, 2) + '\n';
  contents['prisma/schema.prisma'] = prismaSchema(spec);
  contents['prisma.config.ts'] = prismaConfig(spec);
  contents['src/environment.ts'] = environment(spec);
  // Empty assignments are intentionally unusable, not working example credentials.
  contents['.env.example'] = Object.values(spec.environment).map(name => `${name}=`).join('\n') + '\n';
  contents['src/configure-app.ts'] = `import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { ResourceBoundaryErrors } from './resources/errors.js';
export function configureApplication(app: INestApplication): void {
  app.useGlobalFilters(new ResourceBoundaryErrors(new BaseExceptionFilter(app.getHttpAdapter()), ${JSON.stringify([`/${spec.api.prefix}/${spec.api.version}/auth`, ...spec.resources.filter(r => r.kind === 'business').map(r => `/${spec.api.prefix}/${spec.api.version}/${r.route}`)])}));
  app.setGlobalPrefix(${JSON.stringify(`${spec.api.prefix}/${spec.api.version}`)});
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({ origin: ${JSON.stringify(spec.api.cors.allowedOrigins)}, methods: ['GET', 'POST', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization'], credentials: false });
}
`;
  contents['src/main.ts'] = `import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { type INestApplication } from '@nestjs/common';
import { configureApplication } from './configure-app.js';
import { AppModule } from './app.module.js';
import { validateEnvironment } from './environment.js';

async function bootstrap(): Promise<void> {
  try { validateEnvironment(process.env); }
  catch {
    console.error('Required runtime configuration is missing or invalid; backend startup refused');
    process.exitCode = 1;
    return;
  }
  let app: INestApplication | undefined;
  try {
    // Never allow a framework error logger to echo raw initialization/connection diagnostics.
    app = await NestFactory.create(AppModule, { abortOnError: false, logger: false });
    configureApplication(app);
    app.enableShutdownHooks();
    await app.listen(3000, '127.0.0.1');
  } catch {
    await app?.close().catch(() => undefined);
    console.error('Backend initialization or listen failed; startup refused');
    process.exitCode = 1;
  }
}
void bootstrap();
`;
  for (const file of [...generateResources(spec), ...generateAuth(spec)]) {
    if (file.type !== 'create') throw new Error('Initial resource generation must be create-only');
    if (Object.hasOwn(contents, file.path)) throw new Error('Duplicate generated path');
    contents[file.path] = file.content;
  }
  return Object.entries(contents).sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => ({ type: 'create', path, content }));
}
