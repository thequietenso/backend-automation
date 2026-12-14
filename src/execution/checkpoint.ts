import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { ExecutionState } from '../contracts/evidence.js';
import { ExecutionStorage, fdPath, openExecutionDirectory, safeRelative } from './storage.js';
import { toolIdentity } from './manifest.js';

export const checkIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const stateSchema = z.strictObject({
  version: z.literal(1), root: z.string(),
  inputDigests: z.record(z.string(), digest),
  checks: z.record(z.string().regex(checkIdPattern), z.strictObject({
    definitionDigest: digest, status: z.enum(['running', 'passed', 'failed', 'blocked', 'skipped', 'not-applicable']),
    executionManifestPath:z.string().regex(/^\.backend-kit\/manifest-[a-f0-9-]{36}\.json$/).optional(),
    executionManifestDigest:digest.optional(),
    evidencePath:z.string().regex(/^\.backend-kit\/check-[a-f0-9-]{36}\.json$/).optional(),
  })), invalidated: z.boolean(),
});
const MAX_CHECKPOINT_BYTES = 1024 * 1024;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;

function parseState(value: unknown): ExecutionState {
  try {
    const state = stateSchema.parse(value);
    if (Object.keys(state.inputDigests).length > 10_000 || Object.keys(state.checks).length > 10_000) throw new Error();
    for (const path of Object.keys(state.inputDigests)) safeRelative(path);
    if (state.invalidated && Object.keys(state.checks).length) throw new Error();
    return state;
  } catch { throw new Error('Invalid execution checkpoint'); }
}

/** Bounded descriptor-relative hashing. Any unreadable/missing/replaced input fails closed. */
export async function inputsMatch(root: string, digests: Record<string, string>): Promise<boolean> {
  let total = 0;
  if (Object.keys(digests).length > 10_000) return false;
  for (const [path, expected] of Object.entries(digests)) {
    let directory: FileHandle | undefined, file: FileHandle | undefined;
    try {
      const parts = safeRelative(path);
      if (!/^[a-f0-9]{64}$/.test(expected)) return false;
      directory = await openExecutionDirectory(root, join(root, dirname(path)));
      file = await open(`${fdPath(directory)}/${parts.at(-1)!}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = await file.stat();
      if (!before.isFile() || before.nlink !== 1 || before.dev !== (await directory.stat()).dev || before.size > MAX_INPUT_BYTES) return false;
      const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const chunk = await file.read(buffer, length, buffer.length - length, length);
        if (!chunk.bytesRead) break;
        length += chunk.bytesRead;
      }
      total += length;
      const after = await file.stat();
      if (length > MAX_INPUT_BYTES || total > MAX_TOTAL_BYTES || before.size !== after.size
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || createHash('sha256').update(buffer.subarray(0, length)).digest('hex') !== expected) return false;
    } catch { return false; }
    finally { await file?.close(); await directory?.close(); }
  }
  return true;
}

export async function loadCheckpoint(root: string): Promise<ExecutionState> {
  const empty: ExecutionState = { version: 1, root, inputDigests: {}, checks: {}, invalidated: false };
  const storage = await ExecutionStorage.open(root, false);
  if (!storage) return empty;
  try {
    const text = await storage.read('checkpoint.json', MAX_CHECKPOINT_BYTES);
    if (text === undefined) return empty;
    let state: ExecutionState;
    try { state = parseState(JSON.parse(text)); } catch { throw new Error('Invalid execution checkpoint'); }
    if (state.root !== root || !await inputsMatch(root, state.inputDigests)) {
      return { ...empty, inputDigests: state.inputDigests, invalidated: true };
    }
    // A process that never recorded a terminal outcome is not passing evidence.
    const tool=await toolIdentity();
    for(const [id,check] of Object.entries(state.checks)){
      if(!check.executionManifestPath)continue; // Legacy checkpoint labels are not acceptance proof.
      const text=await storage.read(check.executionManifestPath.slice('.backend-kit/'.length),1024*1024);
      let valid=false;
      try {
        if(text && createHash('sha256').update(text).digest('hex')===check.executionManifestDigest){
          const manifest=JSON.parse(text);
          const artifactText=check.evidencePath?await storage.read(check.evidencePath.slice('.backend-kit/'.length),1024*1024):undefined;
          const artifact=artifactText?JSON.parse(artifactText):undefined;
          valid=manifest.id===id && manifest.definitionDigest===check.definitionDigest && manifest.tool.digest===tool.digest
            && manifest.evidencePath===check.evidencePath && artifact?.executionManifestPath===check.executionManifestPath
            && artifact?.executionManifestDigest===check.executionManifestDigest;
        }
      }catch{/* Unreadable/corrupt evidence cannot support continuation. */}
      if(!valid)return {...empty,inputDigests:state.inputDigests,invalidated:true};
    }
    for (const check of Object.values(state.checks)) if (check.status === 'running') check.status = 'blocked';
    return state;
  } finally { await storage.close(); }
}

export async function saveCheckpoint(value: ExecutionState): Promise<void> {
  const state = parseState(value);
  // An invalidation contains no reusable checks; it must be persistable even after inputs change.
  if (!state.invalidated && !await inputsMatch(state.root, state.inputDigests)) throw new Error('Checkpoint inputs changed or are unsafe');
  const text = JSON.stringify(state) + '\n';
  if (Buffer.byteLength(text) > MAX_CHECKPOINT_BYTES) throw new Error('Execution checkpoint exceeds size limit');
  const storage = await ExecutionStorage.open(state.root, true);
  if (!storage) throw new Error('Unavailable execution storage');
  let unlock: (() => Promise<void>) | undefined;
  try {
    unlock = await storage.lock('checkpoint.lock');
    await storage.atomicWrite('checkpoint.json', text, true);
  } finally { try { await unlock?.(); } finally { await storage.close(); } }
}
