import { parse } from '@babel/parser';
import { builtinModules } from 'node:module';
import { posix } from 'node:path';

const node=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const literal=(value:unknown):string|undefined=>{const n=node(value);return n?.type==='StringLiteral'&&typeof n.value==='string'?n.value:undefined;};
/** Canonical project adapters bind application code under src, fixed locked packages,
 * and the Node runtime. Refuse external/unbound/computed module loading rather than
 * implying that a src-only manifest covers arbitrary imported host code. This is
 * a conservative static import boundary, NOT a filesystem/network sandbox. */
export function assertProjectImports(path:string,content:string,inputs:Record<string,string>,locked:Set<string>):void {
 if(!/\.(?:[cm]?[jt]s|tsx)$/.test(path))return;
 const source=(value:unknown):void=>{
  const text=literal(value);
  if(!text)throw new Error('Computed project imports require separate source binding');
  if(text.startsWith('node:')||builtinModules.includes(text))return;
  if(text.startsWith('.')){
   const resolved=posix.normalize(posix.join(posix.dirname(path),text));
   const candidates=[resolved,resolved.replace(/\.js$/,'.ts'),resolved.replace(/\.mjs$/,'.mts'),resolved.replace(/\.cjs$/,'.cts'),resolved+'/index.ts'];
   // The one canonical generated entry is produced by the pinned reviewed Prisma build.
   // If already present it is included in the complete source hashes, not exempted.
   if(resolved==='src/generated/prisma/client.js'&&!Object.hasOwn(inputs,'src/generated/prisma/client.ts'))return;
   if(!resolved.startsWith('src/')||!candidates.some(p=>Object.hasOwn(inputs,p)))throw new Error('Project import escapes bound source or has no bound input');
   return;
  }
  const packageName=text.startsWith('@')?text.split('/').slice(0,2).join('/'):text.split('/')[0]!;
  if(!locked.has(packageName))throw new Error('Project import is not a reviewed locked dependency');
 };
 let count=0;
 const visit=(value:unknown):void=>{
  if(++count>2000000)throw new Error('Project source syntax exceeds inspection bound');
  if(Array.isArray(value)){for(const item of value)visit(item);return;}
  const n=node(value);if(!n)return;
  if(n.type==='ImportDeclaration'||n.type==='ExportAllDeclaration'||n.type==='ExportNamedDeclaration'){
   if(n.source!==null&&n.source!==undefined)source(n.source);
  }
  if(n.type==='ImportExpression')source(n.source);
  if(n.type==='CallExpression'){
   const callee=node(n.callee);
   if(callee?.type==='Import'||callee?.type==='Identifier'&&callee.name==='require')source(Array.isArray(n.arguments)?n.arguments[0]:undefined);
  }
  for(const [key,item] of Object.entries(n))if(!['loc','start','end','extra','comments','leadingComments','trailingComments'].includes(key))visit(item);
 };
 try{visit(parse(content,{sourceType:'unambiguous',plugins:['typescript','decorators-legacy']}));}
 catch{throw new Error('Project source import closure is unsupported or unbound');}
}
