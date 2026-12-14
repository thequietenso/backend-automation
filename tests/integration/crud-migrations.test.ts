import { expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { validateSpec } from '../../src/spec/validate.js';
import { planCreate } from '../../src/generation/plan.js';
import { applyChangeSet } from '../../src/generation/apply.js';
import { postgresStableRecipe } from '../../src/recipes/postgres-stable/index.js';
import { approveSpec } from '../../src/spec/approval.js';
import { startDisposablePostgres } from '../../src/verification/postgres.js';
import { prepareMigration } from '../../src/database/plan.js';
import { approveMigration } from '../../src/database/approval.js';
import { executeMigration } from '../../src/database/execute.js';
it('accepted resource schema uses exact create/migration plans; old schema and receipts never become upgrade authority',async()=>{
 await mkdir('.acceptance',{recursive:true});
 const oldRoot=await mkdtemp(resolve('.acceptance/crud-old-')),newRoot=await mkdtemp(resolve('.acceptance/crud-new-'));
 let oldDb,newDb;
 try {
  const oldSpec=validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:oldRoot});
  const newSpec=validateSpec({...JSON.parse(await readFile('fixtures/specs/projects-and-notes.json','utf8')),targetRoot:newRoot});
  const context=(root:string)=>({canonicalApprovedRoot:root,trustApproval:true,isolationApproval:false,baselineInputDigests:{},allowedOperations:['read','create','execute'] as ('read'|'create'|'execute')[],environmentClassification:'disposable' as const});
  for(const spec of [oldSpec,newSpec]) {
   const plan=await planCreate(spec,postgresStableRecipe);
   await applyChangeSet(plan,approveSpec(spec,'implement'),context(spec.targetRoot));
  }
  oldDb=await startDisposablePostgres();newDb=await startDisposablePostgres();
  const oldPlan=await prepareMigration(oldSpec,{...context(oldRoot),disposableDatabase:oldDb});
  const oldReceipt=approveMigration(oldPlan,'disposable');expect((await executeMigration(oldPlan,oldReceipt)).status).toBe('passed');
  await expect(prepareMigration({...newSpec,targetRoot:oldRoot},{...context(oldRoot),disposableDatabase:oldDb})).rejects.toThrow(/SQL|schema|review/i);
  await expect(prepareMigration(newSpec,{...context(newRoot),disposableDatabase:oldDb})).rejects.toThrow(/baseline|history|review/i);
  const newPlan=await prepareMigration(newSpec,{...context(newRoot),disposableDatabase:newDb});
  expect((await executeMigration(newPlan,oldReceipt)).status).toBe('blocked');
  expect(newPlan.operations[0]!.sql).toContain('"Note_projectId_fkey"');expect(newPlan.operations[0]!.sql).toContain('CREATE TABLE "Tag"');
  expect((await executeMigration(newPlan,approveMigration(newPlan,'disposable'))).status).toBe('passed');
  const sql=new Client({connectionString:oldDb.connectionUrl});try{await sql.connect();expect((await sql.query("SELECT to_regclass('public.\"Project\"') AS project")).rows[0].project).toBe(null);expect((await sql.query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);}finally{await sql.end();}
 }finally{
  try{await oldDb?.cleanup();if(oldDb)expect(await oldDb.isRunning()).toBe(false);}finally{try{await newDb?.cleanup();if(newDb)expect(await newDb.isRunning()).toBe(false);}finally{await rm(oldRoot,{recursive:true,force:true});await rm(newRoot,{recursive:true,force:true});}}
 }
},180000);
