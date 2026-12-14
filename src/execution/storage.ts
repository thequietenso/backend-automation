import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, stat, unlink, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertRootPath } from '../discovery/workspace.js';

const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
export const STORAGE_DIRECTORY = '.backend-kit';
export const fdPath = (handle: FileHandle): string => `/proc/${process.pid}/fd/${handle.fd}`;
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export function safeRelative(path: string): string[] {
  const parts = path.split('/');
  if (!path || isAbsolute(path) || path.length > 1024 || /[\x00-\x1f\x7f\\]/.test(path)
    || parts.some(part => !part || part === '.' || part === '..') || parts.length > 17) {
    throw new Error('Unsafe relative execution path');
  }
  return parts;
}

/** Pinned Linux descriptors, not a path-check followed by a symlink-following write.
 * This guards the evidence writer, not arbitrary code executed by the approved child.
 * As with discovery, the workspace must not be moved/mutated by concurrent untrusted actors.
 */
export class ExecutionStorage {
  private constructor(readonly root: string, readonly rootHandle: FileHandle, readonly handle: FileHandle) {}

  static async open(root: string, create: boolean): Promise<ExecutionStorage | undefined> {
    let rootHandle: FileHandle | undefined, handle: FileHandle | undefined;
    try {
      assertRootPath(root);
      if (process.platform !== 'linux' || !isAbsolute(root)) throw new Error();
      rootHandle = await open(root, DIRECTORY_FLAGS);
      if (await realpath(fdPath(rootHandle)) !== root) throw new Error();
      if (create) {
        try { await mkdir(`${fdPath(rootHandle)}/${STORAGE_DIRECTORY}`, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      try { handle = await open(`${fdPath(rootHandle)}/${STORAGE_DIRECTORY}`, DIRECTORY_FLAGS); }
      catch (error) {
        if (!create && missing(error)) { await rootHandle.close(); return undefined; }
        throw error;
      }
      const metadata = await handle.stat();
      if (metadata.dev !== (await rootHandle.stat()).dev || (metadata.mode & 0o077) !== 0
        || metadata.uid !== process.getuid?.()) throw new Error();
      const storage = new ExecutionStorage(root, rootHandle, handle);
      await storage.verify();
      return storage;
    } catch {
      await handle?.close();
      await rootHandle?.close();
      throw new Error('Unsafe or unavailable execution storage');
    }
  }

  async verify(): Promise<void> {
    const original = await this.rootHandle.stat(), current = await stat(this.root);
    if (current.dev !== original.dev || current.ino !== original.ino || await realpath(this.root) !== this.root
      || await realpath(fdPath(this.rootHandle)) !== this.root
      || await realpath(fdPath(this.handle)) !== `${this.root}/${STORAGE_DIRECTORY}`) {
      throw new Error('Execution storage root changed');
    }
    const named = await lstat(`${fdPath(this.rootHandle)}/${STORAGE_DIRECTORY}`), pinned = await this.handle.stat();
    if (!named.isDirectory() || named.ino !== pinned.ino || named.dev !== pinned.dev) throw new Error('Execution storage changed');
  }

  async target(name: string): Promise<string> {
    if (!/^(?:(?:checkpoint|create-checkpoint|repair-checkpoint|install-workflow|verify-workflow|repair-workflow)\.json|(?:checkpoint|runner|create|repair)\.lock|(?:check|manifest|pending|repair-backup|workflow-report)-[a-f0-9-]+\.json|completion-[a-f0-9-]+\.md)$/.test(name)) throw new Error('Unsafe storage filename');
    await this.verify();
    return `${fdPath(this.handle)}/${name}`;
  }

  async assertTarget(name: string): Promise<void> {
    try {
      const metadata = await lstat(await this.target(name));
      if (!metadata.isFile() || metadata.nlink !== 1 || (metadata.mode & 0o077) !== 0) throw new Error('Unsafe checkpoint file');
    } catch (error) { if (!missing(error)) throw error; }
  }

  async read(name: string, maxBytes: number): Promise<string | undefined> {
    let file: FileHandle | undefined;
    try {
      file = await open(await this.target(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = await file.stat();
      if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes || (before.mode & 0o077) !== 0) throw new Error();
      const buffer = Buffer.alloc(maxBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = await file.read(buffer, length, buffer.length - length, length);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      const after = await file.stat();
      if (length > maxBytes || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error();
      await this.verify();
      return buffer.subarray(0, length).toString('utf8');
    } catch (error) {
      if (missing(error)) return undefined;
      throw new Error('Unsafe or invalid checkpoint file');
    } finally { await file?.close(); }
  }

  async lock(name: 'checkpoint.lock' | 'runner.lock' | 'create.lock' | 'repair.lock'): Promise<() => Promise<void>> {
    let handle: FileHandle;
    try { handle = await open(await this.target(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch { throw new Error('Execution storage locked or unsafe'); }
    return async () => {
      try {
        const target = await this.target(name), named = await lstat(target), pinned = await handle.stat();
        if (named.ino !== pinned.ino || named.dev !== pinned.dev || !named.isFile()) throw new Error('Execution lock changed');
        await unlink(target);
      } finally { await handle.close(); }
    };
  }

  /** Same-directory exclusive temporary, fsync, rename, directory fsync: readers see whole JSON only. */
  async atomicWrite(name: string, text: string, replace: boolean): Promise<void> {
    const temporary = `pending-${randomUUID()}.json`;
    let handle: FileHandle | undefined;
    try {
      await this.assertTarget(name);
      handle = await open(await this.target(temporary), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      await handle.writeFile(text, 'utf8');
      await handle.sync();
      await this.verify();
      if (replace) {
        await this.assertTarget(name);
        await rename(await this.target(temporary), await this.target(name));
      } else {
        // UUID evidence names are exclusive; never replace another run's evidence.
        const target = await open(await this.target(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { await target.writeFile(text, 'utf8'); await target.sync(); }
        finally { await target.close(); }
      }
      await this.handle.sync();
    } finally {
      await handle?.close();
      try { await unlink(await this.target(temporary)); } catch (error) { if (!missing(error)) throw error; }
    }
  }

  async close(): Promise<void> {
    await this.handle.close();
    await this.rootHandle.close();
  }
}

/** Pin each cwd/input directory separately; reject even in-root symlinks and traversal aliases. */
export async function openExecutionDirectory(root: string, absolute: string): Promise<FileHandle> {
  assertRootPath(root);
  assertRootPath(absolute);
  if (process.platform !== 'linux' || !isAbsolute(root) || !isAbsolute(absolute)) throw new Error('Unsafe execution directory');
  const rel = relative(root, absolute);
  const parts = rel ? safeRelative(rel) : [];
  let handle = await open(root, DIRECTORY_FLAGS);
  try {
    const rootMetadata = await handle.stat();
    if (await realpath(fdPath(handle)) !== root) throw new Error();
    for (const part of parts) {
      const child = await open(`${fdPath(handle)}/${part}`, DIRECTORY_FLAGS);
      await handle.close();
      handle = child;
      if ((await handle.stat()).dev !== rootMetadata.dev) throw new Error();
    }
    if (await realpath(fdPath(handle)) !== absolute) throw new Error();
    return handle;
  } catch { await handle.close(); throw new Error('Unsafe execution directory'); }
}
