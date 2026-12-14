// External test harness, never shipped into generated production applications.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { configureApplication } from '../dist/configure-app.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { AppModule } from '../dist/app.module.js';
let app, base, db;
const password='acceptance-only-Strong-password-456!';
async function call(path, body, token, method=body===undefined?'GET':'POST') {
  return fetch(`${base}/api/v1/${path}`,{method,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(token?{authorization:`Bearer ${token}`}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
}
async function account() {
 const email=`${randomUUID()}@test.invalid`;
 assert.equal((await call('auth/register',{email,password})).status,201);
 const r=await call('auth/login',{email,password});assert.equal(r.status,200);
 const session=await r.json();const me=await (await call('auth/me',undefined,session.accessToken)).json();
 return {...session,user:me};
}
async function project(a,title=randomUUID()) {const r=await call('projects',{title},a.accessToken);assert.equal(r.status,201);return r.json();}
async function note(a,p,extra={}) {const r=await call('notes',{title:'A note',body:'Body',projectId:p.id,...extra},a.accessToken);assert.equal(r.status,201);return r.json();}
async function error(r,status,code) {assert.equal(r.status,status);assert.deepEqual(await r.json(),{statusCode:status,error:code});}
before(async()=>{db=new PrismaClient({adapter:new PrismaPg({connectionString:process.env.DATABASE_URL})});app=await NestFactory.create(AppModule,{abortOnError:false,logger:false});configureApplication(app);await app.listen(0,'127.0.0.1');base=await app.getUrl();});
after(async()=>{await app?.close();await db?.$disconnect();});
test('empty_server_only_create_persists_owner', async () => {
 const a = await account();
 const response = await call('projects', {}, a.accessToken);
 assert.equal(response.status, 201);
 const created = await response.json();
 assert.deepEqual(Object.keys(created), ['id']);
 assert.match(created.id, /^[0-9a-f-]{36}$/);
 assert.deepEqual(await db.project.findUniqueOrThrow({ where: { id: created.id } }),
  { id: created.id, ownerId: a.user.id });
 await error(await call('projects', { ownerId: randomUUID() }, a.accessToken), 400, 'INVALID_INPUT');
 assert.equal(await db.project.count({ where: { ownerId: a.user.id } }), 1);
});
test('empty_all_optional_create_persists_nulls', async () => {
 const a = await account();
 const response = await call('tags', {}, a.accessToken);
 assert.equal(response.status, 201);
 const created = await response.json();
 assert.deepEqual(created, { id: created.id, title: null, rank: null, active: null, dueAt: null });
 assert.deepEqual(await db.tag.findUniqueOrThrow({ where: { id: created.id } }),
  { id: created.id, ownerId: a.user.id, title: null, rank: null, active: null, dueAt: null, internalMemo: null });
});
test('empty_required_create_and_patch_are_rejected', async () => {
 const a = await account();
 await error(await call('notes', {}, a.accessToken), 400, 'INVALID_INPUT');
 assert.equal(await db.note.count({ where: { ownerId: a.user.id } }), 0);
 const p = await db.project.create({ data: { ownerId: a.user.id } });
 const n = await note(a, p);
 const before = await db.note.findUniqueOrThrow({ where: { id: n.id } });
 await error(await call(`notes/${n.id}`, {}, a.accessToken, 'PATCH'), 400, 'INVALID_INPUT');
 assert.deepEqual(await db.note.findUniqueOrThrow({ where: { id: n.id } }), before);
});
test('updates_and_deletes_owned_note',async()=>{
 const a=await account(),p=await project(a),n=await note(a,p);
 const updated=await call(`notes/${n.id}`,{title:'Changed'},a.accessToken,'PATCH');assert.equal(updated.status,200);assert.equal((await updated.json()).body,'Body');
 assert.equal((await db.note.findUniqueOrThrow({where:{id:n.id}})).title,'Changed');
 assert.equal((await call(`notes/${n.id}`,undefined,a.accessToken,'DELETE')).status,200);
 assert.equal(await db.note.count({where:{id:n.id}}),0);await error(await call(`notes/${n.id}`,undefined,a.accessToken),404,'NOT_FOUND');
});
test('omitted_operation_has_no_route',async()=>{
 const a=await account(),id=randomUUID();const r=await call('tags',{title:id,rank:1,active:true},a.accessToken);assert.equal(r.status,201);
 for(const [path,method,body] of [[`tags/${id}`,'GET'],[`tags/${id}`,'DELETE'],[`tags/${id}`,'PATCH',{title:'No route'}],['users','GET'],['sessions','GET']]) assert.equal((await call(path,body,a.accessToken,method)).status,404);
 const {PATH_METADATA,METHOD_METADATA}=await import('@nestjs/common/constants.js');
 const {TagsController}=await import('../dist/tags/tags.controller.js');
 const routes=Object.getOwnPropertyNames(TagsController.prototype).filter(k=>Reflect.hasMetadata(METHOD_METADATA,TagsController.prototype[k]));assert.deepEqual(routes.sort(),['create','findMany']);
 assert.equal(Reflect.getMetadata(PATH_METADATA,TagsController),'tags');
});
test('pagination_has_upper_bound',async()=>{
 const a=await account(),p=await project(a);await db.note.createMany({data:Array.from({length:105},(_,i)=>({title:`N${String(i).padStart(3,'0')}`,body:'x',ownerId:a.user.id,projectId:p.id}))});
 for(const [query,count] of [['',20],['?limit=100',100],['?limit=10&offset=100',5]]){const r=await call('notes'+query,undefined,a.accessToken);assert.equal(r.status,200);assert.equal((await r.json()).length,count);}
 for(const q of ['limit=101','limit=0','limit=-1','limit=1.1','offset=-1','offset=999999999999999999','limit=2&limit=3'])await error(await call('notes?'+q,undefined,a.accessToken),400,'INVALID_INPUT');
});
test('unknown_filter_sort_and_input_are_rejected',async()=>{
 const a=await account(),p=await project(a);
 for(const q of ['unknown=x','ownerId=x','filter.passwordHash.eq=x','filter.title.gt=x','sort=ownerId','sort=title:wrong','filter.title.eq=x&filter.title.eq=y']) await error(await call('notes?'+q,undefined,a.accessToken),400,'INVALID_INPUT');
 for(const extra of [{ownerId:randomUUID()},{passwordHash:'no'},{relation_projectId:{connect:{id:p.id}}},{id:randomUUID()},{title:123}]) await error(await call('notes',{title:'Valid',body:'x',projectId:p.id,...extra},a.accessToken),400,'INVALID_INPUT');
 assert.equal(await db.note.count({where:{ownerId:a.user.id}}),0);
});
test('foreign_key_failure_is_controlled',async()=>{
 const a=await account(),p=await project(a);await note(a,p);
 await error(await call(`projects/${p.id}`,undefined,a.accessToken,'DELETE'),409,'RELATION_CONFLICT');
 assert.equal(await db.project.count({where:{id:p.id}}),1);
 await error(await call('notes',{title:'Orphan',body:'x',projectId:randomUUID()},a.accessToken),404,'NOT_FOUND');
 assert.equal(await db.note.count({where:{title:'Orphan',ownerId:a.user.id}}),0);
});
test('cannot_attach_another_users_parent',async()=>{
 const a=await account(),b=await account(),pa=await project(a),pb=await project(b),n=await note(a,pa);
 await error(await call('notes',{title:'Cross owner',body:'x',projectId:pb.id},a.accessToken),404,'NOT_FOUND');
 await error(await call(`notes/${n.id}`,{projectId:pb.id},a.accessToken,'PATCH'),404,'NOT_FOUND');
 assert.equal((await db.note.findUniqueOrThrow({where:{id:n.id}})).projectId,pa.id);
});
test('transaction_rolls_back_invariant_failure',async()=>{
 const a=await account();await project(a);await project(a);const title=randomUUID();
 // Test-only PostgreSQL probe. Sequence increments survive rollback and prove INSERT really ran.
 const {Client}=await import('pg');const sql=new Client({connectionString:process.env.DATABASE_URL});await sql.connect();
 try {
  await sql.query(`CREATE SEQUENCE public.task9_insert_probe;
   CREATE FUNCTION public.task9_probe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('public.task9_insert_probe'); RETURN NEW; END $$;
   CREATE TRIGGER task9_probe AFTER INSERT ON public."Project" FOR EACH ROW EXECUTE FUNCTION public.task9_probe()`);
  assert.equal((await sql.query('SELECT is_called FROM public.task9_insert_probe')).rows[0].is_called,false);
  await error(await call('projects',{title},a.accessToken),409,'INVARIANT_VIOLATION');
  assert.equal((await sql.query('SELECT is_called FROM public.task9_insert_probe')).rows[0].is_called,true);
 }finally{await sql.query('DROP TRIGGER IF EXISTS task9_probe ON public."Project"; DROP FUNCTION IF EXISTS public.task9_probe(); DROP SEQUENCE IF EXISTS public.task9_insert_probe');await sql.end();}
 assert.equal(await db.project.count({where:{ownerId:a.user.id}}),2);assert.equal(await db.project.count({where:{title}}),0);
 // Free capacity: a rolled-back write must not poison the next transaction.
 const p=await db.project.findFirstOrThrow({where:{ownerId:a.user.id}});assert.equal((await call(`projects/${p.id}`,undefined,a.accessToken,'DELETE')).status,200);await project(a,title);
});
test('unique_conflict_has_consistent_error',async()=>{
 const a=await account(),title=randomUUID();await project(a,title);
 await error(await call('projects',{title},a.accessToken),409,'UNIQUE_CONFLICT');
 const second=await project(a);await error(await call(`projects/${second.id}`,{title},a.accessToken,'PATCH'),409,'UNIQUE_CONFLICT');
 assert.equal(await db.project.count({where:{title}}),1);assert.equal((await db.project.findUniqueOrThrow({where:{id:second.id}})).title,second.title);
});
test('role_and_owner_checks_apply_to_all_operations',async()=>{
 const a=await account(),b=await account(),p=await project(a),n=await note(a,p);
 for(const method of ['GET','PATCH','DELETE'])await error(await call(`notes/${n.id}`,method==='PATCH'?{body:'bad'}:undefined,b.accessToken,method),404,'NOT_FOUND');
 assert.deepEqual(await(await call('notes',undefined,b.accessToken)).json(),[]);
 await db.user.update({where:{id:a.user.id},data:{role:'admin'}});
 for(const [path,method,body] of [['notes','POST',{title:'bad',body:'x',projectId:p.id}],['notes','GET'],[`notes/${n.id}`,'GET'],[`notes/${n.id}`,'PATCH',{body:'bad'}],[`notes/${n.id}`,'DELETE']]){
  await error(await call(path,body,a.accessToken,method),403,'FORBIDDEN');
  await error(await call(path,body,undefined,method),401,'UNAUTHENTICATED');
 }
 const {NotesService}=await import('../dist/notes/notes.service.js');const service=app.get(NotesService);
 for(const run of [()=>service.create({title:'bad',body:'x',projectId:p.id},a.user.id),()=>service.findOne(n.id,a.user.id),()=>service.findMany(a.user.id),()=>service.update(n.id,{body:'bad'},a.user.id),()=>service.remove(n.id,a.user.id)])await assert.rejects(run,e=>e.getStatus()===403);
 assert.equal((await db.note.findUniqueOrThrow({where:{id:n.id}})).body,'Body');
 await db.user.update({where:{id:a.user.id},data:{role:'user'}});assert.equal((await call(`notes/${n.id}`,undefined,a.accessToken)).status,200);
});
test('body_boundaries_and_partial_updates',async()=>{
 const a=await account(),p=await project(a);
 for(const body of [undefined,null,123,'x'.repeat(10001)])await error(await call('notes',{title:'Valid',projectId:p.id,...(body===undefined?{}:{body})},a.accessToken),400,'INVALID_INPUT');
 const n=await note(a,p,{body:'x'.repeat(10000)});assert.equal(n.body.length,10000);assert.deepEqual(Object.keys(n).sort(),['body','id','projectId','title']);
 for(const body of [null,'x'.repeat(10001)])await error(await call(`notes/${n.id}`,{body},a.accessToken,'PATCH'),400,'INVALID_INPUT');
 await error(await call(`notes/${n.id}`,{},a.accessToken,'PATCH'),400,'INVALID_INPUT');
 assert.equal((await call(`notes/${n.id}`,{body:''},a.accessToken,'PATCH')).status,200);
});
test('typed_scalar_inputs_filters_and_sort',async()=>{
 const a=await account(),p=await project(a);await note(a,p,{title:'Zebra'});await note(a,p,{title:'Alpha'});
 const r=await call(`notes?filter.projectId.eq=${p.id}&filter.title.contains=a&sort=title:asc`,undefined,a.accessToken);assert.equal(r.status,200);assert.deepEqual((await r.json()).map(n=>n.title),['Alpha','Zebra']);
 await error(await call('notes?filter.projectId.eq=bad',undefined,a.accessToken),400,'INVALID_INPUT');
 const dueAt='2026-11-18T12:00:00.000Z',title=randomUUID();
 const create=await call('tags',{title,rank:7,active:true,dueAt},a.accessToken);assert.equal(create.status,201);const tag=await create.json();assert.equal(tag.dueAt,dueAt);assert.equal(tag.rank,7);assert.equal(tag.active,true);assert.ok(!Object.hasOwn(tag,'internalMemo'));
 const found=await call('tags?filter.rank.gte=7&filter.active.eq=true&filter.dueAt.lte=2026-11-19T12:00:00.000Z&sort=rank:desc',undefined,a.accessToken);assert.equal(found.status,200);assert.deepEqual((await found.json()).map(t=>t.id),[tag.id]);
 for(const extra of [{rank:'7'},{rank:1.5},{rank:2147483648},{active:'true'},{dueAt:'2026-02-30T12:00:00.000Z'},{dueAt:'yesterday'},{internalMemo:'no'}])await error(await call('tags',{title:randomUUID(),rank:7,active:true,...extra},a.accessToken),400,'INVALID_INPUT');
 for(const q of ['filter.rank.gte=bad','filter.active.eq=1','filter.dueAt.gte=bad','filter.internalMemo.eq=no','sort=internalMemo:asc'])await error(await call('tags?'+q,undefined,a.accessToken),400,'INVALID_INPUT');
 const nullable=await call('tags',{title:randomUUID(),rank:0,active:false,dueAt:null},a.accessToken);assert.equal(nullable.status,201);assert.equal((await nullable.json()).dueAt,null);
});
test('concurrent_invariant_writes_never_exceed_capacity',async()=>{
 const a=await account();await project(a);
 const results=await Promise.all([call('projects',{title:randomUUID()},a.accessToken),call('projects',{title:randomUUID()},a.accessToken)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);assert.equal(await db.project.count({where:{ownerId:a.user.id}}),2);
 const rejected=results.find(r=>r.status===409);const body=await rejected.json();assert.ok(['INVARIANT_VIOLATION','RETRY_CONFLICT'].includes(body.error));assert.deepEqual(Object.keys(body).sort(),['error','statusCode']);
});
test('non_list_query_and_body_shapes_are_rejected',async()=>{
 const a=await account(),p=await project(a),n=await note(a,p);
 for(const method of ['GET','PATCH','DELETE'])await error(await call(`notes/${n.id}?unrecognized=x`,method==='PATCH'?{body:'Changed'}:undefined,a.accessToken,method),400,'INVALID_INPUT');
 await error(await call('projects?unrecognized=x',{title:randomUUID()},a.accessToken),400,'INVALID_INPUT');
 for(const body of [null,[],42,'text'])await error(await call(`notes/${n.id}`,body,a.accessToken,'PATCH'),400,'INVALID_INPUT');
 const malformed=await fetch(`${base}/api/v1/notes/${n.id}`,{method:'PATCH',headers:{'content-type':'application/json',authorization:`Bearer ${a.accessToken}`},body:'{"body":"test-only-never-echo-this",'});await error(malformed,400,'INVALID_INPUT');
 assert.equal((await db.note.findUniqueOrThrow({where:{id:n.id}})).body,'Body');
});
