import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { failure, sanitize } from './errors.js';
import { input, query, uuid, type Resource } from './validation.js';
import { resources, relationships, pagination } from './policy.js';
type Row=Record<string,unknown>;
interface Delegate {
 findFirst(args:unknown):Promise<Row|null>;findMany(args:unknown):Promise<Row[]>;
 create(args:unknown):Promise<Row>;updateManyAndReturn(args:unknown):Promise<Row[]>;
 deleteMany(args:unknown):Promise<{count:number}>;count(args:unknown):Promise<number>;
}
function model(tx:Prisma.TransactionClient,name:string):Delegate {
 return (tx as unknown as Record<string,Delegate>)[name[0]!.toLowerCase()+name.slice(1)]!;
}
/** All policies are rechecked inside the same serializable DB transaction as resource queries. */
export class ResourceService {
 protected readonly resource:Resource;
 constructor(protected readonly prisma:PrismaService,name:string) { this.resource=resources.find(r=>r.name===name)!; }
 private async run<T>(op:string,subject:string,work:(tx:Prisma.TransactionClient,scope:Row)=>Promise<T>):Promise<T> {
  try {
   if(typeof subject!=='string' || !uuid.test(subject))return failure(401);
   const r=this.resource, operation=r.operations.find(o=>o.operation===op && o.enabled);
   if(!operation)return failure(404);
   return await this.prisma.$transaction(async tx=>{
    const user=await tx.user.findUnique({where:{id:subject},select:{role:true,disabled:true}});
    if(!user || user.disabled)return failure(401);
    const p=r.permissions.find(p=>p.operation===op)!;
    if(!p.roles.includes(user.role))return failure(403);
    const scope=p.ownerOnly && !p.adminOverride.includes(user.role)?{[r.ownerField]:subject}:{};
    return work(tx,scope);
   },{isolationLevel:'Serializable'});
  }catch(error){return sanitize(error);}
 }
 private select(op:string):Record<string,true> {return Object.fromEntries(this.resource.operations.find(o=>o.operation===op)!.outputFields.map(name=>[name,true]));}
 private id(id:string):void {if(typeof id!=='string' || !uuid.test(id))failure(400);}
 private async parents(tx:Prisma.TransactionClient,data:Row,subject:string):Promise<void> {
  for(const rel of relationships.filter(rel=>rel.fromResource===this.resource.name && rel.fromField!==this.resource.ownerField)) {
   if(!Object.hasOwn(data,rel.fromField) || data[rel.fromField]===null)continue;
   const parent=resources.find(r=>r.name===rel.toResource)!;
   // Never borrow a read/admin override to authorize a parent association.
   if(!await model(tx,parent.name).findFirst({where:{[rel.toField]:data[rel.fromField],[parent.ownerField]:subject},select:{id:true}}))failure(404);
  }
 }
 private async invariants(tx:Prisma.TransactionClient,subject:string):Promise<void> {
  for(const check of this.resource.checks) {
   if(check.id==='max-owned-records' && await model(tx,this.resource.name).count({where:{[this.resource.ownerField]:subject}})>check.limit)failure(409,'INVARIANT_VIOLATION');
  }
 }
 async create(value:unknown,subject:string):Promise<Row> {
  return this.run('create',subject,async tx=>{
   const data=input(this.resource,'create',value);await this.parents(tx,data,subject);
   const row=await model(tx,this.resource.name).create({data:{...data,[this.resource.ownerField]:subject},select:this.select('create')});
   // Registered post-write invariant: throwing here rolls back the INSERT, not just its response.
   await this.invariants(tx,subject);return row;
  });
 }
 async findOne(id:string,subject:string):Promise<Row> {
  return this.run('read',subject,async(tx,scope)=>{
   this.id(id);const row=await model(tx,this.resource.name).findFirst({where:{AND:[{id},scope]},select:this.select('read')});if(!row)return failure(404);return row;
  });
 }
 async findMany(subject:string,raw:Record<string,unknown>={}):Promise<Row[]> {
  return this.run('list',subject,async(tx,scope)=>{
   const parsed=query(this.resource,raw,pagination);
   return model(tx,this.resource.name).findMany({...parsed,where:{AND:[scope,parsed.where]},select:this.select('list')});
  });
 }
 async update(id:string,value:unknown,subject:string):Promise<Row> {
  return this.run('update',subject,async(tx,scope)=>{
   this.id(id);const data=input(this.resource,'update',value);await this.parents(tx,data,subject);
   const rows=await model(tx,this.resource.name).updateManyAndReturn({where:{AND:[{id},scope]},data,select:this.select('update')});
   if(!rows[0])return failure(404);await this.invariants(tx,subject);return rows[0];
  });
 }
 async remove(id:string,subject:string):Promise<{success:true}> {
  return this.run('delete',subject,async(tx,scope)=>{
   this.id(id);const result=await model(tx,this.resource.name).deleteMany({where:{AND:[{id},scope]}});
   if(result.count!==1)return failure(404);return {success:true};
  });
 }
}
