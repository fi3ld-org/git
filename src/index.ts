import { mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Git, GitError, identity, ref, oid, filePath, type Author } from './plumbing.js';
import { entries, prepare, writeTree, type Change } from './snapshot.js';

export { GitError, type Author } from './plumbing.js';
export type { FileEntry, Change } from './snapshot.js';

export type Save = {
  branch: string;
  /** A full commit ID for updates, or null to create a branch from scratch. */
  expectedHead: string | null;
  message: string;
  author: Author;
  changes: readonly Change[];
};

export type Revision = {
  oid: string;
  parents: string[];
  author: string;
  timestamp: number;
  subject: string;
};

export class HeadConflict extends Error {
  override readonly name = 'HeadConflict';
  constructor(
    readonly branch: string,
    readonly expected: string | null,
    readonly actual: string | null,
  ) {
    super(`The tip of ${branch} changed. Read the new revision before retrying.`);
  }
}

/** App-owned bare Git repository. Files are addressed by revision, never by checkout. */
export class FileHistory {
  readonly #git: Git;

  private constructor(directory: string) {
    this.#git = new Git(resolve(directory));
  }

  /** Create a fresh store. Refuses any existing path, including an empty directory. */
  static async init(directory: string) {
    const store = new FileHistory(directory);
    const dir = store.#git.directory;
    await mkdir(dir, { mode: 0o700 });
    try {
      await store.#git.run([
        'init',
        '--bare',
        '--initial-branch=main',
        '--template=',
        '--object-format=sha1',
        '.',
      ]);
      return store;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** Reopen a trusted directory previously created by init. */
  static async open(directory: string) {
    const store = new FileHistory(directory);
    if (
      (await store.#git.line(['rev-parse', '--is-bare-repository'])) !== 'true' ||
      (await store.#git.line(['rev-parse', '--show-object-format'])) !== 'sha1'
    )
      throw new Error('Expected a bare SHA-1 repository.');
    return store;
  }

  async branches() {
    const raw = await this.#git.line([
      'for-each-ref',
      '--format=%(refname)%00%(objectname)',
      'refs/heads/',
    ]);
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [reference, id] = line.split('\0');
      if (!reference?.startsWith('refs/heads/') || !id) throw new Error('Malformed Git reference.');
      return { name: reference.slice('refs/heads/'.length), oid: oid(id) };
    });
  }

  async head(branch: string): Promise<string | null> {
    const reference = ref(branch);
    try {
      return oid(await this.#git.line(['rev-parse', '--verify', '--quiet', reference]));
    } catch (error) {
      if (error instanceof GitError && error.status === 1) return null;
      throw error;
    }
  }

  async #revision(id: string) {
    if ((await this.#git.line(['cat-file', '-t', oid(id)])) !== 'commit')
      throw new TypeError('Expected the ID of a commit.');
    return id;
  }

  async #publish(name: string, expected: string | null, next: string) {
    try {
      await this.#git.run([
        'update-ref',
        '--no-deref',
        ref(name),
        oid(next),
        expected ?? '0'.repeat(40),
      ]);
    } catch (error) {
      // Only map a rejected write to a conflict if the tip really has moved.
      if (error instanceof GitError && typeof error.status === 'number') {
        const actual = await this.head(name);
        if (actual !== expected) throw new HeadConflict(name, expected, actual);
      }
      throw error;
    }
    return next;
  }

  /** Create a new pointer to an existing revision. Never resets a branch. */
  async branch(name: string, from: string) {
    ref(name);
    return this.#publish(name, null, await this.#revision(from));
  }

  async commit({ branch, expectedHead, author, message, changes }: Save) {
    ref(branch);
    if (expectedHead !== null) oid(expectedHead);
    if (
      typeof message !== 'string' ||
      !message.trim() ||
      message.includes('\0') ||
      Buffer.byteLength(message) > 65536
    )
      throw new TypeError('Invalid commit message.');
    const env = identity(author);
    const staged = prepare(changes);
    const current = await this.head(branch);
    if (current !== expectedHead) throw new HeadConflict(branch, expectedHead, current);
    const tree = await writeTree(this.#git, current, staged);
    const parents = current ? ['-p', current] : [];
    const next = oid(
      await this.#git.line(['commit-tree', tree, ...parents], Buffer.from(message), env),
    );
    // The branch can change between the read above and this compare-and-swap.
    return this.#publish(branch, expectedHead, next);
  }

  async files(at: string) {
    return entries(this.#git, await this.#revision(at));
  }

  /** Missing paths return null. An empty file returns a zero-length Buffer. */
  async read(at: string, path: string): Promise<Buffer | null> {
    filePath(path);
    const entry = (await entries(this.#git, await this.#revision(at), path)).find(
      (file) => file.path === path,
    );
    return entry ? this.#git.run(['cat-file', 'blob', entry.oid]) : null;
  }

  /** Most recent first. Each page starts from the same immutable revision. */
  async history(
    at: string,
    { limit = 50, offset = 0 }: { limit?: number; offset?: number } = {},
  ): Promise<Revision[]> {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 2147483647
    )
      throw new RangeError('Invalid history page.');
    const id = await this.#revision(at);
    const records = (
      await this.#git.run([
        'log',
        '-z',
        `--max-count=${limit}`,
        `--skip=${offset}`,
        '--format=%H%x00%P%x00%an%x00%at%x00%s',
        id,
        '--',
      ])
    )
      .toString()
      .split('\0');
    if (records.pop() !== '' || records.length % 5 !== 0) throw new Error('Malformed Git history.');
    const result: Revision[] = [];
    for (let i = 0; i < records.length; i += 5) {
      const timestamp = Number(records[i + 3]);
      if (!Number.isSafeInteger(timestamp)) throw new Error('Invalid commit time.');
      result.push({
        oid: oid(records[i]!),
        parents: records[i + 1] ? records[i + 1]!.split(' ').map(oid) : [],
        author: records[i + 2]!,
        timestamp,
        subject: records[i + 4]!,
      });
    }
    return result;
  }
}
