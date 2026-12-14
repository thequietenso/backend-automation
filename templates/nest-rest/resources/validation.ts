import { failure } from './errors.js';
export class NoQueryPipe {
 transform(value:Record<string,unknown>):Record<string,unknown> {if(Object.keys(value).length)failure(400);return value;}
}
export interface Field { name:string;type:'uuid'|'string'|'integer'|'boolean'|'datetime';required:boolean;unique:boolean;private?:boolean;validation?:{minLength:number;maxLength:number} }
export interface Resource {
 name:string;route:string;kind: 'business' | 'internal-auth';primaryKey:string;ownerField:string;fields:Field[];
 operations:{operation:string;enabled:boolean;inputFields:string[];outputFields:string[]}[];
 permissions:{operation:string;access: 'authenticated';roles:string[];ownerOnly:boolean;adminOverride:string[]}[];
 filters:{field:string;operators:string[]}[];sorts:string[];checks:{id:'max-owned-records';limit:number}[];
}
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function scalar(field:Field,value:unknown,query=false): unknown {
 if(value===null && !field.required && !query)return null;
 if(field.type==='string') {
  if(typeof value!=='string' || !field.validation || value.length<field.validation.minLength || value.length>field.validation.maxLength || field.validation.minLength>0 && !value.trim())return failure(400);
  return value;
 }
 if(field.type==='uuid') {if(typeof value!=='string' || !uuid.test(value))return failure(400);return value;}
 if(field.type==='integer') {
  const n=query && typeof value==='string' && /^-?(0|[1-9][0-9]*)$/.test(value)?Number(value):value;
  if(typeof n!=='number' || !Number.isInteger(n) || n< -2147483648 || n>2147483647)return failure(400);return n;
 }
 if(field.type==='boolean') {const v=query?(value==='true'?true:value==='false'?false:value):value;if(typeof v!=='boolean')return failure(400);return v;}
 if(typeof value!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString()!==value)return failure(400);
 return new Date(value);
}
export function input(r:Resource,op:string,value:unknown):Record<string,unknown> {
 if(!value || typeof value!=='object' || Array.isArray(value))return failure(400);
 const data=value as Record<string,unknown>, allowed=r.operations.find(o=>o.operation===op)!.inputFields;
 if(op==='update' && Object.keys(data).length===0 || Object.keys(data).some(k=>!allowed.includes(k)))return failure(400);
 const output:Record<string,unknown>={};
 for(const name of allowed) {
  const field=r.fields.find(f=>f.name===name)!;
  if(!Object.hasOwn(data,name)){if(op==='create' && field.required)return failure(400);continue;}
  output[name]=scalar(field,data[name]);
 }
 return output;
}
export function query(r:Resource,raw:Record<string,unknown>,pagination:{defaultLimit:number;maxLimit:number}) {
 const where:Record<string,unknown>[]=[];let orderBy:Record<string,string>[]=[{[r.primaryKey]:'asc'}];
 let take=pagination.defaultLimit,skip=0;
 for(const [key,value] of Object.entries(raw)) {
  if(typeof value!=='string')return failure(400);
  if(key==='limit' || key==='offset') {
   if(!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)))return failure(400);
   const n=Number(value);if(key==='limit'){if(n<1 || n>pagination.maxLimit)return failure(400);take=n;}else skip=n;
  }else if(key==='sort') {
   const [field,direction,...extra]=value.split(':');
   if(!field || !r.sorts.includes(field) || !['asc','desc'].includes(direction!) || extra.length)return failure(400);
   orderBy=[{[field]:direction!},...(field===r.primaryKey?[]:[{[r.primaryKey]:'asc'}])];
  }else {
   const [prefix,name,operator,...extra]=key.split('.');
   if(prefix!=='filter' || !name || !operator || extra.length || !r.filters.some(f=>f.field===name && f.operators.includes(operator)))return failure(400);
   const typed=scalar(r.fields.find(f=>f.name===name)!,value,true);
   // contains is literal text, not a client-supplied SQL LIKE pattern.
   const filter=operator==='contains'?(typed as string).replace(/[\\%_]/g,'\\$&'):typed;
   where.push({[name]:{[operator==='eq'?'equals':operator]:filter}});
  }
 }
 return {where:{AND:where},take,skip,orderBy};
}
