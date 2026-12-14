import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { canonicalJson } from '../spec/render.js';
import { sha256 } from '../generation/target.js';
import { redact } from '../execution/redact.js';

export async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(file, 'utf8')) as unknown; }
  catch { throw new Error('Cannot read valid JSON input (contents withheld)'); }
}
export function options(args: string[], names: Record<string, 'string' | 'boolean'>): Record<string, string | boolean | undefined> {
  try {
    const result = parseArgs({args, strict:true, allowPositionals:false, tokens:true,
      options:Object.fromEntries(Object.entries(names).map(([name,type])=>[name,{type}]))});
    const used = result.tokens.filter(t=>t.kind==='option').map(t=>t.name);
    if(new Set(used).size!==used.length || !result.values.spec || Object.values(result.values).includes('')) throw new Error();
    return result.values;
  } catch { throw new Error('Invalid workflow options; --spec is required; unknown/duplicate options and automatic approval are forbidden'); }
}
/** No receipt deserialization, no test-only bypass. Each review is consumed in this process. */
export async function approveReview(label: string, intent: unknown): Promise<void> {
  if(!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Interactive terminal review required; no silent or JSON-minted workflow authority');
  const text = canonicalJson(intent), digest = sha256(text);
  process.stderr.write(`\n# ${label}\n${text}\n`);
  const terminal = createInterface({input:process.stdin,output:process.stderr});
  let answer: string;
  try {
    answer = await new Promise<string>((resolve,reject)=>{
      terminal.once('close',()=>reject(new Error('Approval cancelled')));
      terminal.once('SIGINT',()=>terminal.close());
      terminal.question(`Type approve ${digest}: `,resolve);
    });
  }finally{terminal.close();}
  if(answer!==`approve ${digest}`) throw new Error('Approval declined; no authority issued');
}
export function safeFailure(error?:unknown): void {
  // Only these tool-owned literal messages can cross the CLI boundary. Target/package/DB
  // diagnostics (including validator payloads) remain withheld, never echoed by prefix match.
  const safe=new Set([
    'Interactive terminal review required; no silent or JSON-minted workflow authority',
    'Approval cancelled','Approval declined; no authority issued',
    'Cannot read valid JSON input (contents withheld)',
    'Invalid workflow options; --spec is required; unknown/duplicate options and automatic approval are forbidden',
    'Only explicit --disposable verification is supported; no user database',
    'Explicit --patches JSON required',
    'Continuation inputs/target/environment/commands changed; re-review without --resume',
    'Changed continuation spec/target/content/scope needs new repair review',
    'Fresh dependency metadata unavailable/incompatible',
    'Unreviewed installation configuration override',
  ]);
  const message=error instanceof Error&&safe.has(error.message)?error.message
    :'Workflow failed or prerequisite blocked; inspect sanitized evidence and review before retry';
  console.error(redact(message, []));process.exitCode=1;
}
