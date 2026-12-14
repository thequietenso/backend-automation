/** Trusted exact candidate, NOT an integration-verified generator recipe. */
export const candidateRecipe = {
  id:'nestjs12-prisma7-pg-jwt-v1',
  node:'^22.22.3 || ^24.15.0 || ^26.0.0',
  npm:'^12.0.0',
  packages:{
    '@nestjs/common':'12.5.1', '@nestjs/core':'12.5.1', '@nestjs/platform-express':'12.5.1',
    '@nestjs/jwt':'12.0.5', prisma:'7.10.1', '@prisma/client':'7.10.1', '@prisma/adapter-pg':'7.10.1',
    pg:'8.23.1', 'reflect-metadata':'0.2.2', rxjs:'7.8.2', argon2:'0.45.2',
    'class-validator':'0.15.1', 'class-transformer':'0.5.1', typescript:'6.0.3', npm:'12.2.2', '@types/node':'26.6.6',
  } as Readonly<Record<string,string>>,
};
export const officialSources = [
  {url:'https://docs.nestjs.com/migration-guide',purpose:'Nest 12 ESM, Node floors, TypeScript 6 migration'},
  {url:'https://docs.nestjs.com/security/authentication',purpose:'Current auth module guidance (not chosen automatically); JWT primitive API separately referenced'},
  {url:'https://github.com/nestjs/jwt',purpose:'Official JWT module API'},
  {url:'https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7',purpose:'Prisma 7 ESM/config/client/driver changes'},
  {url:'https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/database-drivers',purpose:'PostgreSQL pg driver adapter'},
  {url:'https://node-postgres.com/',purpose:'PostgreSQL driver and Node compatibility'},
  {url:'https://github.com/ranisalt/node-argon2',purpose:'Argon2id and native binding requirements'},
  {url:'https://github.com/nodejs/Release',purpose:'Node LTS lifecycle'},
  {url:'https://github.com/npm/node-semver',purpose:'Semver ranges, subset and prerelease semantics'},
].map(source => ({...source,checkedAt:'2026-11-17T19:20:52.277Z'}));
