import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { BackendSpec } from '../contracts/spec.js';

type Resource=BackendSpec['resources'][number];
type Operation=Resource['operations'][number];
type Field=Resource['fields'][number];
type Row=Record<string,unknown>;
export interface ContractAccount {user:{id:string};accessToken:string}
export type HttpCall=(path:string,body?:unknown,token?:string,method?:string)=>Promise<Response>;
interface Model {
 create(args:{data:Row}):Promise<Row>;
 findMany(args?:unknown):Promise<Row[]>;
 findUniqueOrThrow(args:unknown):Promise<Row>;
 findUnique(args:unknown):Promise<Row|null>;
 deleteMany(args:unknown):Promise<unknown>;
 count(args?:unknown):Promise<number>;
}
interface Database {user:{update(args:unknown):Promise<unknown>}}
const json=(value:unknown):unknown=>JSON.parse(JSON.stringify(value));
const methods={create:'POST',read:'GET',list:'GET',update:'PATCH',delete:'DELETE'} as const;
/** Candidate domains are per field, never coupled to another scalar's call count. */
function scalar(field:Field,n:number):unknown {
 if(field.type==='uuid')return randomUUID();
 if(field.type==='integer')return n+1;
 if(field.type==='boolean')return n%2===0;
 if(field.type==='datetime')return new Date(Date.UTC(2026,0,1)+n*1000).toISOString();
 const minimum=field.validation?.minLength??1,maximum=field.validation?.maxLength??100;
 return n.toString(36).padStart(Math.max(minimum,Math.min(maximum,8)),'0');
}
function domain(field:Field):number {
 return field.type==='boolean'?2:field.type==='string'?Math.min(Number.MAX_SAFE_INTEGER,36**(field.validation?.maxLength??100)):Number.MAX_SAFE_INTEGER;
}
/** Tool-owned fixtures only, invoked after the parent has reviewed a NEW helper database.
 * No URL acquisition, arbitrary script, target test hook or user-database fallback. */
export async function resourceContract(spec:BackendSpec,connection:unknown,call:HttpCall,a:ContractAccount,b:ContractAccount,report:(line:string)=>void=console.log):Promise<void>{
 const db=connection as Database;
 const business=spec.resources.filter(r=>r.kind==='business');
 const model=(r:Resource)=>(connection as Record<string,Model>)[r.name[0]!.toLowerCase()+r.name.slice(1)]!;
 const cursors=new Map<string,number>();
 const allocate=async(r:Resource,f:Field,changing?:Row):Promise<unknown>=>{
  // Re-read actual live values: rejected requests do not reserve values, and neither
  // cleanup bookkeeping nor an attempted delete is proof that a unique value is free.
  const live=f.unique?await model(r).findMany():[];
  const occupied=new Set(live.map(row=>JSON.stringify(json(row[f.name]??null))));
  const previous=changing?.[f.name],key=`${r.name}.${f.name}`,size=domain(f);
  for(let attempt=0;attempt<Math.min(size,occupied.size+2);attempt++){
   const n=cursors.get(key)??0;cursors.set(key,(n+1)%size);
   const value=scalar(f,n);
   if(!occupied.has(JSON.stringify(value))&&(!changing||JSON.stringify(json(previous??null))!==JSON.stringify(value)))return value;
  }
  // A partial update may retain its own value if every alternative is occupied.
  // Never reuse a different row's value or invent an impossible third Boolean.
  if(changing&&live.every(row=>row[r.primaryKey]===changing[r.primaryKey]||JSON.stringify(json(row[f.name]??null))!==JSON.stringify(json(previous??null))))return previous;
  throw new Error('Fixture scalar domain exhausted');
 };
 const rows=new Map<string,Set<string>>();
 const parents=new Map<string,Row>();
 const order:Resource[]=[];
 const visit=(r:Resource,chain:string[]=[])=>{
  if(order.includes(r))return;
  assert.ok(!chain.includes(r.name),'Fixture relationship cycle requires satisfiable fixture data');
  for(const rel of spec.relationships.filter(rel=>rel.fromResource===r.name&&rel.fromField!==r.ownerField))visit(business.find(p=>p.name===rel.toResource)!,[...chain,r.name]);
  order.push(r);
 };
 for(const r of business)visit(r);
 const track=(r:Resource,row:Row)=>{const ids=rows.get(r.name)??new Set<string>();ids.add(String(row[r.primaryKey]));rows.set(r.name,ids);return row;};
 const cleanup=async()=>{
  for(const r of [...order].reverse()){
   const ids=[...rows.get(r.name)??[]];
   if(ids.length)await model(r).deleteMany({where:{[r.primaryKey]:{in:ids}}});
  }
  rows.clear();parents.clear();
 };
 const seed=async(r:Resource,subject:string,chain:string[]=[]):Promise<Row>=>{
  assert.ok(!chain.includes(r.name),'Cyclic fixture cannot be invented');
  const data:Row={[r.primaryKey]:randomUUID(),[r.ownerField!]:subject};
  for(const f of r.fields.filter(f=>![r.primaryKey,r.ownerField].includes(f.name))){
   const rel=spec.relationships.find(rel=>rel.fromResource===r.name&&rel.fromField===f.name);
   if(rel){
    const key=subject+rel.toResource;
    let parent=parents.get(key);
    if(!parent){parent=await seed(business.find(p=>p.name===rel.toResource)!,subject,[...chain,r.name]);parents.set(key,parent);}
    data[f.name]=parent[rel.toField];
   }else data[f.name]=await allocate(r,f);
  }
  return track(r,await model(r).create({data}));
 };
 const input=async(r:Resource,op:Operation,subject:string,overrides:Row={},changing?:Row):Promise<Row>=>{
  const data:Row={};
  for(const name of op.inputFields){
   if(Object.hasOwn(overrides,name)){data[name]=overrides[name];continue;}
   const field=r.fields.find(f=>f.name===name)!;
   const rel=spec.relationships.find(rel=>rel.fromResource===r.name&&rel.fromField===name);
   if(rel){
    const key=subject+rel.toResource;
    let parent=parents.get(key);
    if(!parent){parent=await seed(business.find(p=>p.name===rel.toResource)!,subject);parents.set(key,parent);}
    data[name]=parent[rel.toField];
   }else data[name]=await allocate(r,field,changing);
  }
  return data;
 };
 const role=async(account:ContractAccount,value:string)=>{await db.user.update({where:{id:account.user.id},data:{role:value}});};
 const projection=(op:Operation,row:Row)=>json(Object.fromEntries(op.outputFields.map(name=>[name,row[name]??null])));
 const path=(r:Resource,op:Operation,row:Row)=>['create','list'].includes(op.operation)?r.route:`${r.route}/${row[r.primaryKey]}`;
 const request=(r:Resource,op:Operation,row:Row,body:Row,account?:ContractAccount)=>call(path(r,op,row),['create','update'].includes(op.operation)?body:undefined,account?.accessToken,methods[op.operation]);
 const created=async(r:Resource,op:Operation,data:Row,account:ContractAccount):Promise<Row>=>{
  const before=new Set((await model(r).findMany()).map(row=>row[r.primaryKey]));
  const response=await call(r.route,data,account.accessToken,'POST');
  assert.equal(response.status,201,`${r.name}:create:status`);
  const fresh=(await model(r).findMany()).filter(row=>!before.has(row[r.primaryKey]));
  assert.equal(fresh.length,1,`${r.name}:create:persistence`);
  const row=track(r,fresh[0]!);
  assert.equal(row[r.ownerField!],account.user.id);
  for(const [name,value] of Object.entries(data))assert.deepEqual(json(row[name]),value,`${r.name}:create:input-persistence`);
  assert.deepEqual(await response.json(),projection(op,row),`${r.name}:create:projection`);
  return row;
 };
 let current='setup';
 try{
  // Fresh helper must not contain application business records before fixture construction.
  for(const r of business)assert.equal(await model(r).count(),0,`${r.name}:fresh-helper`);
  for(const r of business){
   const coverage:string[]=[];
   for(const name of ['create','read','list','update','delete'] as const){
    current=`${r.name}:${name}`;
    await cleanup();
    const op=r.operations.find(o=>o.operation===name&&o.enabled);
    if(!op){
     const disabled={operation:name,enabled:false,inputFields:[],outputFields:[]} as Operation;
     // A random nonexistent ID would falsely accept a live but owner-scoped read/delete.
     // Probe actual owned rows under every configured role, not a 404-by-missing-record shortcut.
     for(const configuredRole of spec.auth.roles){
      await role(a,configuredRole);
      const owned=await seed(r,a.user.id);
      assert.equal((await request(r,disabled,owned,{},a)).status,404,`${current}:disabled-route`);
      await cleanup();
     }
     coverage.push(`${name}=absent`);continue;
    }
    const policy=r.permissions.find(p=>p.operation===name)!;
    for(const allowedRole of spec.auth.roles){
     await cleanup();await role(a,allowedRole);await role(b,allowedRole);
     const row=await seed(r,a.user.id);let data=await input(r,op,a.user.id,{},name==='update'?row:undefined);
     assert.equal((await request(r,op,row,data)).status,401,`${current}:missing-auth`);
     if(!policy.roles.includes(allowedRole)){
      assert.equal((await request(r,op,row,data,a)).status,403,`${current}:denied-role`);
      assert.deepEqual(await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}}),row);
      continue;
     }
     if(name==='create'){
      // Remove baseline row to leave invariant capacity for the positive create.
      await model(r).deleteMany({where:{[r.primaryKey]:row[r.primaryKey]}});
      const inserted=await created(r,op,data,a);
      for(const extra of [r.ownerField!,...r.fields.filter(f=>f.private).map(f=>f.name),'unknownInput']){
       const spoof:Row={...await input(r,op,a.user.id),[extra]:b.user.id};
       assert.equal((await call(r.route,spoof,a.accessToken,'POST')).status,400,`${current}:input-allowlist`);
      }
      const uniqueFields:Field[]=r.fields.filter(f=>f.unique&&op.inputFields.includes(f.name));
      for(const field of uniqueFields){
       // A different owner has unused invariant capacity: a 409 cannot be explained
       // away by this owner's max-record limit instead of global uniqueness.
       const duplicate=await input(r,op,b.user.id,{[field.name]:inserted[field.name]});
       const count=await model(r).count();
       assert.equal((await call(r.route,duplicate,b.accessToken,'POST')).status,409,`${current}:unique`);
       assert.equal(await model(r).count(),count);
      }
      await model(r).deleteMany({where:{[r.primaryKey]:inserted[r.primaryKey]}});
      const optional:string[]=op.inputFields.filter(n=>!r.fields.find(f=>f.name===n)!.required);
      if(optional.length){
       const omitted=await input(r,op,a.user.id);for(const n of optional)delete omitted[n];
       const absent=await created(r,op,omitted,a);
       for(const n of optional)assert.equal(absent[n],null);
       await model(r).deleteMany({where:{[r.primaryKey]:absent[r.primaryKey]}});
       const nullable=await input(r,op,a.user.id);for(const n of optional)nullable[n]=null;
       await created(r,op,nullable,a);
      }
     }else if(name==='read'){
      assert.deepEqual(await (await request(r,op,row,data,a)).json(),projection(op,row),`${current}:owner-read`);
      const cross=await request(r,op,row,data,b);
      const permitted=!policy.ownerOnly||policy.adminOverride.includes(allowedRole);
      assert.equal(cross.status,permitted?200:404,`${current}:cross-read`);
      if(permitted)assert.deepEqual(await cross.json(),projection(op,row));
     }else if(name==='list'){
      const permitted=!policy.ownerOnly||policy.adminOverride.includes(allowedRole);
      const own=await call(r.route,undefined,a.accessToken);
      assert.equal(own.status,200);
      const all=await model(r).findMany({where:policy.ownerOnly&&!policy.adminOverride.includes(allowedRole)?{[r.ownerField!]:a.user.id}:{},orderBy:{[r.primaryKey]:'asc'},take:spec.api.pagination.defaultLimit});
      assert.deepEqual(await own.json(),all.map(row=>projection(op,row)),`${current}:list-projection`);
      const cross=await call(r.route,undefined,b.accessToken);assert.equal(cross.status,200);
      assert.deepEqual(await cross.json(),permitted?all.map(row=>projection(op,row)):[],`${current}:cross-list`);
     }else if(name==='update'){
      const permitted=!policy.ownerOnly||policy.adminOverride.includes(allowedRole);
      // An override may mutate a foreign row, but can only associate the caller's parent.
      const crossData:Row=permitted?await input(r,op,b.user.id,{},row):data;
      if(op.inputFields.length&&permitted)assert.ok(Object.entries(crossData).some(([n,v])=>JSON.stringify(json(row[n]))!==JSON.stringify(v)),`${current}:changed-cross-input`);
      const cross=await request(r,op,row,crossData,b);
      const expected:number=!op.inputFields.length?400:permitted?200:404;
      assert.equal(cross.status,expected,`${current}:cross-update`);
      // Inspect the cross-write before the owner's next write can erase evidence.
      const afterCross=await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}});
      if(expected!==200)assert.deepEqual(afterCross,row);
      else{
       for(const [n,v] of Object.entries(crossData))assert.deepEqual(json(afterCross[n]),v,`${current}:cross-persistence`);
       assert.equal(afterCross[r.ownerField!],row[r.ownerField!],`${current}:cross-owner-identity`);
       assert.deepEqual(await cross.json(),projection(op,afterCross),`${current}:cross-projection`);
      }
      data=await input(r,op,a.user.id,{},afterCross);
      const response=await request(r,op,row,data,a);
      assert.equal(response.status,op.inputFields.length?200:400,`${current}:owner-update`);
      if(op.inputFields.length){
       const persisted=await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}});
       assert.equal(persisted[r.ownerField!],row[r.ownerField!],`${current}:owner-identity`);
       for(const [n,v] of Object.entries(data))assert.deepEqual(json(persisted[n]),v);
       assert.deepEqual(await response.json(),projection(op,persisted));
      }
      assert.equal((await request(r,op,row,{},a)).status,400);
      const uniqueFields:Field[]=r.fields.filter(f=>f.unique&&op.inputFields.includes(f.name));
      for(const field of uniqueFields){
       const other=await seed(r,a.user.id);
       const currentRow=await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}});
       const update=await input(r,op,a.user.id,{[field.name]:other[field.name]},currentRow);
       const before=await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}});
       assert.equal((await request(r,op,row,update,a)).status,409,`${current}:unique-update`);
       assert.deepEqual(await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}}),before);
       await model(r).deleteMany({where:{[r.primaryKey]:other[r.primaryKey]}});
      }
     }else{
      const permitted=!policy.ownerOnly||policy.adminOverride.includes(allowedRole);
      const cross=await request(r,op,row,data,b);
      assert.equal(cross.status,permitted?200:404,`${current}:cross-delete`);
      if(permitted){assert.deepEqual(await cross.json(),{success:true});assert.equal(await model(r).findUnique({where:{[r.primaryKey]:row[r.primaryKey]}}),null);}
      else{
       assert.deepEqual(await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}}),row);
       const response=await request(r,op,row,data,a);assert.equal(response.status,200);assert.deepEqual(await response.json(),{success:true});
       assert.equal(await model(r).findUnique({where:{[r.primaryKey]:row[r.primaryKey]}}),null);
      }
     }
    }
    // Validation and parent constraints are exercised with an eligible owner, not a 403 shortcut.
    await cleanup();await role(a,policy.roles[0]!);await role(b,policy.roles[0]!);
    const row=await seed(r,a.user.id);let data=await input(r,op,a.user.id,{},name==='update'?row:undefined);
    if(name==='create'||name==='update'){
     for(const n of op.inputFields){
      const f=r.fields.find(f=>f.name===n)!;
      const invalid:unknown[]=f.type==='string'?[42,'x'.repeat(f.validation!.maxLength+1),...(f.validation!.minLength>0?['',' '.repeat(f.validation!.minLength)]:[])]:f.type==='integer'?[1.5,'1']:f.type==='boolean'?['true',1]:['not-a-valid-value'];
      if(f.required)invalid.push(null);
      for(const value of invalid)assert.equal((await request(r,op,row,{...data,[n]:value},a)).status,400,`${current}:scalar-validation`);
      if(name==='create'&&f.required){const missing={...data};delete missing[n];assert.equal((await request(r,op,row,missing,a)).status,400,`${current}:required-input`);}
     }
     for(const extra of [r.ownerField!,...r.fields.filter(f=>f.private).map(f=>f.name),'unknownInput'])assert.equal((await request(r,op,row,{...data,[extra]:b.user.id},a)).status,400,`${current}:input-allowlist`);
     for(const rel of spec.relationships.filter(rel=>rel.fromResource===r.name&&rel.fromField!==r.ownerField&&op.inputFields.includes(rel.fromField))){
      assert.equal((await request(r,op,row,{...data,[rel.fromField]:randomUUID()},a)).status,404,`${current}:missing-parent`);
      const parent=await seed(business.find(p=>p.name===rel.toResource)!,b.user.id);
      assert.equal((await request(r,op,row,{...data,[rel.fromField]:parent[rel.toField]},a)).status,404,`${current}:foreign-parent`);
     }
    }
    if(!['create','list'].includes(name)){
     assert.equal((await call(`${r.route}/invalid-id`,name==='update'?data:undefined,a.accessToken,methods[name])).status,400);
     if(name!=='update'||op.inputFields.length)assert.equal((await call(`${r.route}/${randomUUID()}`,name==='update'?data:undefined,a.accessToken,methods[name])).status,404,`${current}:missing-record`);
    }
    if(name!=='list')assert.equal((await call(path(r,op,row)+'?unknownQuery=1',name==='create'||name==='update'?data:undefined,a.accessToken,methods[name])).status,400);
    coverage.push(`${name}=roles/owner/projection/validation`);
   }
   await cleanup();
   const list=r.operations.find(o=>o.operation==='list'&&o.enabled);
   if(list){
    current=`${r.name}:query`;const p=r.permissions.find(p=>p.operation==='list')!;await role(a,p.roles[0]!);
    const capacity=Math.min(spec.api.pagination.defaultLimit+1,...r.fields.filter(f=>f.unique&&f.name!==r.primaryKey).map(f=>f.name===r.ownerField?1:f.type==='boolean'?2:f.type==='string'?Math.min(101,36**(f.validation?.maxLength??1)):101));
    for(let n=0;n<capacity;n++)await seed(r,a.user.id);
    const all=await model(r).findMany({where:{[r.ownerField!]:a.user.id},orderBy:{[r.primaryKey]:'asc'}});
    const expected=(values:Row[])=>values.map(row=>projection(list,row));
    const get=async(q:string)=>{const res=await call(r.route+'?'+q,undefined,a.accessToken);assert.equal(res.status,200,`${current}:status`);return res.json();};
    const defaultPage=await call(r.route,undefined,a.accessToken);assert.equal(defaultPage.status,200);
    assert.deepEqual(await defaultPage.json(),expected(all.slice(0,spec.api.pagination.defaultLimit)),`${current}:default-pagination`);
    assert.deepEqual(await get('limit=1&offset=1'),expected(all.slice(1,2)),`${current}:pagination`);
    for(const q of ['unknown=1','filter.unknown.eq=x','sort=unknown:asc','limit=0',`limit=${spec.api.pagination.maxLimit+1}`,'offset=-1','limit=1&limit=2'])assert.equal((await call(r.route+'?'+q,undefined,a.accessToken)).status,400,`${current}:query-rejection`);
    for(const filter of r.filters)for(const operator of filter.operators){
     const value=json(all[0]![filter.field]);
     if(value===null)continue; // Fixtures populate nullable scalar fields; non-null reference constraints remain explicit.
     const matching=all.filter(row=>{
      const v=json(row[filter.field]);
      return operator==='eq'?v===value:operator==='contains'?String(v).includes(String(value)):operator==='gte'?(v as string|number)>=(value as string|number):(v as string|number)<=(value as string|number);
     });
     const q=new URLSearchParams({[`filter.${filter.field}.${operator}`]:String(value)}).toString();
     assert.deepEqual(await get(q),expected(matching.slice(0,spec.api.pagination.defaultLimit)),`${current}:filter-${operator}`);
    }
    for(const field of r.sorts)for(const direction of ['asc','desc'] as const){
     const sorted=[...all].sort((a,b)=>{
      const x=json(a[field]) as string|number|boolean|null,y=json(b[field]) as string|number|boolean|null;
      const cmp=x===y?0:x===null?1:y===null?-1:x<y?-1:1;
      return (direction==='asc'?cmp:-cmp)||String(a[r.primaryKey]).localeCompare(String(b[r.primaryKey]));
     });
     assert.deepEqual(await get(new URLSearchParams({sort:field+':'+direction}).toString()),expected(sorted.slice(0,spec.api.pagination.defaultLimit)),`${current}:sort`);
    }
    coverage.push('query=filters/sorts/pagination/rejections');
   }
   await cleanup();
   for(const invariant of r.checks){
    current=`${r.name}:invariant`;const create=r.operations.find(o=>o.operation==='create'&&o.enabled),update=r.operations.find(o=>o.operation==='update'&&o.enabled);
    if(create){
     await role(a,r.permissions.find(p=>p.operation==='create')!.roles[0]!);
     for(let n=0;n<invariant.limit-1;n++)await seed(r,a.user.id);
     const inputs=await Promise.all([input(r,create,a.user.id),input(r,create,a.user.id)]);
     const responses=await Promise.all(inputs.map(data=>call(r.route,data,a.accessToken,'POST')));
     assert.deepEqual(responses.map(r=>r.status).sort(),[201,409],`${current}:concurrent-boundary`);
     for(const row of await model(r).findMany({where:{[r.ownerField!]:a.user.id}}))track(r,row);
     assert.equal(await model(r).count({where:{[r.ownerField!]:a.user.id}}),invariant.limit);
     assert.equal((await call(r.route,await input(r,create,a.user.id),a.accessToken,'POST')).status,409,`${current}:rollback`);
     assert.equal(await model(r).count({where:{[r.ownerField!]:a.user.id}}),invariant.limit);
    }
    if(update?.inputFields.length){
     await role(a,r.permissions.find(p=>p.operation==='update')!.roles[0]!);
     while(await model(r).count({where:{[r.ownerField!]:a.user.id}})<=invariant.limit)await seed(r,a.user.id);
     const row=(await model(r).findMany({where:{[r.ownerField!]:a.user.id}}))[0]!;
     assert.equal((await request(r,update,row,await input(r,update,a.user.id,{},row),a)).status,409,`${current}:update-rollback`);
     assert.deepEqual(await model(r).findUniqueOrThrow({where:{[r.primaryKey]:row[r.primaryKey]}}),row);
    }
    coverage.push(`invariant=${invariant.id}:${create?'create-boundary/':''}${update?.inputFields.length?'update-rollback':'no-enabled-update'}`);
   }
   report(`resource-contract:${r.name}:${coverage.join(';')}`);
   await cleanup();
  }
  // RESTRICT is tested through the parent's actual declared delete route, not a DB-only assertion.
  for(const rel of spec.relationships.filter(rel=>business.some(r=>r.name===rel.toResource))){
   current=`relation:${rel.fromResource}:${rel.fromField}`;
   const child=business.find(r=>r.name===rel.fromResource)!,parent=business.find(r=>r.name===rel.toResource)!;
   const remove=parent.operations.find(o=>o.operation==='delete'&&o.enabled);
   if(!remove)continue; // Route absence was explicitly checked above; no undeclared DELETE is enabled.
   const row=await seed(child,a.user.id),parentId=row[rel.fromField];
   await role(a,parent.permissions.find(p=>p.operation==='delete')!.roles[0]!);
   assert.equal((await call(`${parent.route}/${parentId}`,undefined,a.accessToken,'DELETE')).status,409,`${current}:restrict`);
   assert.ok(await model(parent).findUnique({where:{[parent.primaryKey]:parentId}}));
   report(`resource-relation:${rel.fromResource}.${rel.fromField}:owner-association/restrict`);
   await cleanup();
  }
  await role(a,spec.auth.registrationRole);
  for(const r of spec.resources.filter(r=>r.kind==='internal-auth'))assert.equal((await call(r.route,undefined,a.accessToken)).status,404);
 }catch{
  // Stable phase only; assertions/rows/HTTP bodies may contain runtime credentials.
  report(`resource-contract-failed:${current}`);
  throw new Error('Declared resource contract failed');
 }finally{await cleanup();}
}
