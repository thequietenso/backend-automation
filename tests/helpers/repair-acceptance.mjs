import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {NestFactory} from '@nestjs/core';
import pg from 'pg';
import {AppModule} from './dist/app.module.js';

test('retained nonstandard auth and routes; repaired list persists across reopen',async()=>{
  process.env.JWT_ACCESS_SECRET=randomBytes(32).toString('hex');
  process.env.JWT_REFRESH_SECRET=randomBytes(32).toString('hex');
  const token=randomBytes(32).toString('hex'),owner=randomUUID(),other=randomUUID(),note=randomUUID();
  process.env.REPAIR_FIXTURE_TOKEN=token;process.env.REPAIR_FIXTURE_OWNER=owner;
  const sql=new pg.Client({connectionString:process.env.DATABASE_URL});await sql.connect();
  let app;
  const start=async()=>{
    app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});
    await app.listen(0,'127.0.0.1');
    return await app.getUrl();
  };
  const headers={'x-existing-session':token};
  try{
    await sql.query('INSERT INTO "User" (id,email,"passwordHash",role,disabled) VALUES ($1,$2,$3,$4,false),($5,$6,$3,$4,false)',[owner,owner+'@fixture.invalid','unused-fixture-hash','user',other,other+'@fixture.invalid']);
    await sql.query('INSERT INTO "Note" (id,title,body,"ownerId") VALUES ($1,$2,$3,$4),($5,$6,$3,$7)',[note,'persisted repair','private body',owner,randomUUID(),'other owner',other]);
    let url=await start();
    assert.equal((await fetch(url+'/notes')).status,401);
    assert.equal((await fetch(url+'/notes',{headers:{'x-existing-session':'incorrect'}})).status,401);
    assert.deepEqual(await (await fetch(url+'/still-here')).json(),{existing:true});
    const result=await fetch(url+'/notes',{headers});assert.equal(result.status,200);
    assert.deepEqual(await result.json(),[{id:note,title:'persisted repair'}]);
    await app.close(); app=undefined;
    url=await start();
    assert.deepEqual(await (await fetch(url+'/notes',{headers})).json(),[{id:note,title:'persisted repair'}]);
    assert.equal((await sql.query('SELECT count(*)::int AS count FROM "Note"')).rows[0].count,2);
  }finally{await app?.close();await sql.end();}
});
