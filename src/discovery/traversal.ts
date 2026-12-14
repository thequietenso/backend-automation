import { constants } from 'node:fs';
import { open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { createHash } from 'node:crypto';
import type { FileEvidence } from '../contracts/inventory.js';

const MAX_DEPTH = 16;
const MAX_ENTRIES = 10_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const excludedDirectories = new Set(['node_modules', 'dist', 'build', 'coverage', 'generated', '__generated__', 'vendor', 'artifacts', 'out', 'tmp', 'temp', 'logs', 'certs']);
const sensitiveName = /(?:secret|credential|password|private|certificate|\.generated\.|\.g\.)|(?:^|[._-])(?:env|key|config)(?:[._-]|$)/i;
const fdPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
function inRoot(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('../');
}
function supported(name: string): boolean {
  return name === 'package.json' || name === 'package-lock.json' || name === 'npm-shrinkwrap.json'
    || name === 'schema.prisma' || /\.(?:ts|tsx|mts|cts)$/.test(name);
}
export interface DiscoveredFile { evidence: FileEvidence; content: string; }
export interface TraversalResult { files: DiscoveredFile[]; uncertainties: Set<string>; }

/** Linux descriptor-relative traversal. No target symlink is followed, including intermediate segments.
 * Fail closed without procfs; path-check-then-read is not a safe fallback for untrusted trees.
 */
export async function discoverFiles(root: string): Promise<TraversalResult> {
  if (process.platform !== 'linux') throw new Error('Safe discovery currently requires Linux procfs');
  const files: DiscoveredFile[] = [];
  const uncertainties = new Set<string>();
  let entries = 0, bytes = 0;
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let rootHandle: FileHandle;
  try { rootHandle = await open(root, directoryFlags); }
  catch { throw new Error('Cannot safely open workspace root'); }
  async function checkHandle(handle: FileHandle): Promise<boolean> {
    return inRoot(root, await realpath(fdPath(handle)));
  }
  async function readSupported(path: string, relativePath: string): Promise<void> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = await handle.stat();
      if (!before.isFile()) { uncertainties.add('special-file-skipped'); return; }
      if (before.nlink > 1) { uncertainties.add('hardlink-skipped'); return; }
      if (!await checkHandle(handle)) { uncertainties.add('root-boundary-skipped'); return; }
      if (before.size > MAX_FILE_BYTES) { uncertainties.add('file-size-limit'); return; }
      if (bytes + before.size > MAX_TOTAL_BYTES) { uncertainties.add('total-byte-limit'); return; }
      // Never read an unbounded stream, even if another process grows the file after stat.
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const result = await handle.read(buffer, length, buffer.length - length, length);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      if (length > MAX_FILE_BYTES) { uncertainties.add('file-size-limit'); return; }
      if (bytes + length > MAX_TOTAL_BYTES) { uncertainties.add('total-byte-limit'); return; }
      const after = await handle.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
        uncertainties.add('file-changed-during-read'); return;
      }
      bytes += length;
      const content = buffer.subarray(0, length);
      if (content.includes(0)) { uncertainties.add('binary-file-skipped'); return; }
      files.push({evidence:{path:relativePath, digest:createHash('sha256').update(content).digest('hex')}, content:content.toString('utf8')});
    } catch { uncertainties.add('file-unreadable-or-unsafe'); }
    finally { await handle?.close(); }
  }
  async function walk(handle: FileHandle, prefix: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) { uncertainties.add('depth-limit'); return; }
    if (!await checkHandle(handle)) { uncertainties.add('root-boundary-skipped'); return; }
    try {
      const directory = await opendir(fdPath(handle));
      for await (const entry of directory) {
        if (++entries > MAX_ENTRIES) { uncertainties.add('entry-limit'); break; }
        const name = entry.name;
        if (name.startsWith('.') || sensitiveName.test(name) || /[\x00-\x1f\x7f\\]/.test(name)) continue;
        if (entry.isSymbolicLink()) { uncertainties.add('symlink-skipped'); continue; }
        const path = `${fdPath(handle)}/${name}`, relativePath = prefix + name;
        if (entry.isDirectory()) {
          if (excludedDirectories.has(name.toLowerCase())) continue;
          let child: FileHandle | undefined;
          try {
            child = await open(path, directoryFlags);
            // Do not cross mounts into unrelated filesystems.
            if ((await child.stat()).dev !== (await rootHandle.stat()).dev) { uncertainties.add('mount-skipped'); continue; }
            await walk(child, relativePath + '/', depth + 1);
          } catch { uncertainties.add('directory-unreadable-or-unsafe'); }
          finally { await child?.close(); }
        } else if (entry.isFile() && supported(name)) {
          await readSupported(path, relativePath);
        } else if (!entry.isFile()) { uncertainties.add('special-file-skipped'); }
      }
    } catch { uncertainties.add('directory-unreadable-or-unsafe'); }
  }
  try {
    if (await realpath(fdPath(rootHandle)) !== root) throw new Error('Workspace root changed');
    await walk(rootHandle, '', 0);
  } catch { throw new Error('Safe discovery requires a stable root and accessible Linux procfs'); }
  finally { await rootHandle.close(); }
  files.sort((a, b) => a.evidence.path < b.evidence.path ? -1 : a.evidence.path > b.evidence.path ? 1 : 0);
  return {files, uncertainties};
}
