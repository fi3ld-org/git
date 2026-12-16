import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { filePath, oid, type Git } from './plumbing.js';

export type Change =
  | { path: string; content: string | Uint8Array; remove?: never }
  | { path: string; remove: true; content?: never };

export type FileEntry = { path: string; oid: string };

export async function entries(git: Git, at: string, exact?: string): Promise<FileEntry[]> {
  // GIT_LITERAL_PATHSPECS is set by the runner. A single read can skip unrelated subtrees.
  const bytes =
    exact === undefined
      ? await git.run(['ls-tree', '-rz', '--full-tree', oid(at)])
      : await git.run(['ls-tree', '-z', '--full-tree', oid(at), '--', filePath(exact)]);
  const result: FileEntry[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const end = bytes.indexOf(0, offset);
    const tab = bytes.indexOf(9, offset);
    if (end < 0 || tab < offset || tab >= end) throw new Error('Malformed Git tree record.');
    const [mode, type, id] = bytes.subarray(offset, tab).toString('ascii').split(' ');
    if (exact !== undefined && type === 'tree') return [];
    if (mode !== '100644' || type !== 'blob' || !id)
      throw new Error('This store supports regular files only.');
    const path = bytes.subarray(tab + 1, end);
    if (!Buffer.from(path.toString()).equals(path)) throw new Error('Non-UTF-8 Git path.');
    result.push({ path: filePath(path.toString()), oid: oid(id) });
    offset = end + 1;
  }
  return result;
}

/** Copy bytes before the first await so callers can safely reuse their buffers. */
export function prepare(changes: readonly Change[]) {
  if (!Array.isArray(changes) || !changes.length)
    throw new TypeError('Expected at least one change.');
  const staged = new Map<string, Buffer | null>();
  for (const change of changes) {
    const path = filePath(change.path);
    if (staged.has(path)) throw new TypeError(`Duplicate change for ${path}.`);
    if ('remove' in change) {
      if (change.remove !== true || 'content' in change) throw new TypeError('Invalid removal.');
      staged.set(path, null);
    } else {
      const data = change.content;
      if (typeof data !== 'string' && !(data instanceof Uint8Array))
        throw new TypeError('Expected text or bytes.');
      if (Buffer.byteLength(data) > 16 * 1024 * 1024) throw new RangeError('File exceeds 16 MiB.');
      staged.set(path, Buffer.from(data));
    }
  }
  return staged;
}

// A unique index allows two writers to prepare snapshots against the same parent.
// Only the final ref update publishes a snapshot to readers of that branch.
export async function writeTree(git: Git, base: string | null, staged: Map<string, Buffer | null>) {
  const files = new Set(base ? (await entries(git, base)).map((entry) => entry.path) : []);
  for (const [file, bytes] of staged) {
    if (bytes !== null) files.add(file);
    else if (!files.delete(file)) throw new Error(`Cannot remove a missing file: ${file}`);
  }
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
      if (files.has(file.slice(0, slash))) throw new Error('A file cannot also contain children.');
    }
  }

  if (!files.size)
    return oid(await git.line(['hash-object', '-t', 'tree', '-w', '--stdin'], Buffer.alloc(0)));

  const scratch = await mkdtemp(join(tmpdir(), 'file-history-'));
  const env = { GIT_INDEX_FILE: join(scratch, 'index') };
  try {
    await git.run(base ? ['read-tree', base] : ['read-tree', '--empty'], undefined, env);
    const removals: Buffer[] = [],
      additions: Buffer[] = [];
    for (const [file, bytes] of staged) {
      if (bytes === null) {
        removals.push(Buffer.from(`0 ${'0'.repeat(40)}\t${file}\0`));
      } else {
        const id = oid(await git.line(['hash-object', '-w', '--no-filters', '--stdin'], bytes));
        additions.push(Buffer.from(`100644 ${id}\t${file}\0`));
      }
    }
    // Delete first so a file can become a directory (or vice versa) in one commit.
    await git.run(
      ['update-index', '-z', '--index-info'],
      Buffer.concat([...removals, ...additions]),
      env,
    );
    return oid(await git.line(['write-tree'], undefined, env));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
