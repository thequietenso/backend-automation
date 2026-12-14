import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChangeSet } from '../contracts/recipe.js';
import { canonicalJson } from '../spec/render.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { ExecutionStorage, fdPath, openExecutionDirectory, safeRelative } from '../execution/storage.js';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
export const planDigest = (plan: ChangeSet): string => sha256(canonicalJson(plan));
export const outputDigests = (plan: ChangeSet): Record<string, string> => Object.fromEntries(plan.operations.map(op => {
  if (op.type !== 'create') throw new Error('Create mode refuses patches');
  safeRelative(op.path);
  if (op.path === '.env' || op.path.startsWith('.backend-kit/')) throw new Error('Reserved output path');
  return [op.path, sha256(op.content)];
}));
const checkpointSchema = z.strictObject({
  version: z.literal(1), targetRoot: z.string(), specDigest: z.string().regex(/^[a-f0-9]{64}$/),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/), status: z.enum(['applying', 'applied']),
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});
export function createCheckpoint(plan: ChangeSet, status: 'applying' | 'applied'): string {
  return JSON.stringify({ version: 1, targetRoot: plan.targetRoot, specDigest: plan.specDigest,
    planDigest: planDigest(plan), status, files: outputDigests(plan) }) + '\n';
}
async function assertEnv(root: FileHandle): Promise<void> {
  try {
    const meta = await lstat(`${fdPath(root)}/.env`);
    if (!meta.isFile() || meta.nlink !== 1 || meta.dev !== (await root.stat()).dev) throw new Error('Unsafe preserved .env');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/** No content reads of .env. A checkpoint authorizes only a no-op, never adoption/repair. */
export async function inspectCreateTarget(plan: ChangeSet): Promise<'fresh' | 'unchanged'> {
  const root = await openExecutionDirectory(plan.targetRoot, plan.targetRoot);
  try {
    await assertEnv(root);
    const storage = await ExecutionStorage.open(plan.targetRoot, false);
    let checkpoint: string | undefined;
    try { checkpoint = await storage?.read('create-checkpoint.json', 1024 * 1024); }
    finally { await storage?.close(); }
    if (checkpoint !== undefined) {
      const parsed = checkpointSchema.safeParse(JSON.parse(checkpoint));
      if (!parsed.success || canonicalJson(parsed.data) !== canonicalJson(JSON.parse(createCheckpoint(plan, 'applied')))
        || !await inputsMatch(plan.targetRoot, outputDigests(plan))) throw new Error('Create checkpoint or input digests changed; refusing repair');
      return 'unchanged';
    }
    if ((await readdir(fdPath(root))).some(name => name !== '.env')) throw new Error('Create target is nonempty without a matching applied checkpoint');
    return 'fresh';
  } finally { await root.close(); }
}

/** Each mkdir/open/write is relative to pinned, no-follow descriptors; never overwrites. */
export async function createOutput(storage: ExecutionStorage, path: string, content: string): Promise<void> {
  const parts = safeRelative(path), filename = parts.pop()!;
  let directory: FileHandle | undefined;
  try {
    directory = await openExecutionDirectory(storage.root, storage.root);
    let absolute = storage.root;
    for (const part of parts) {
      await storage.verify();
      try { await mkdir(`${fdPath(directory)}/${part}`, { mode: 0o755 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      absolute = join(absolute, part);
      const child = await openExecutionDirectory(storage.root, absolute);
      await directory.close(); directory = child;
    }
    await storage.verify();
    const output = await open(`${fdPath(directory)}/${filename}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try { await output.writeFile(content, 'utf8'); await output.sync(); }
    finally { await output.close(); }
    await directory.sync();
    await storage.verify();
  } finally { await directory?.close(); }
}
