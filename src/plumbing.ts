import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { isAbsolute } from 'node:path';

/** Git failed. Show users the message and keep the diagnostic for local debugging. */
export class GitError extends Error {
  override readonly name = 'GitError';
  constructor(
    readonly operation: string,
    readonly status: number | string | null,
    readonly diagnostic: string,
  ) {
    super(`git ${operation} failed (${status ?? 'interrupted'}).`);
  }
}

/** Internal adapter. All command arguments come from this package, never a shell. */
export class Git {
  constructor(readonly directory: string) {
    if (!isAbsolute(directory)) throw new TypeError('Expected an absolute repository path.');
  }

  run(
    args: [string, ...string[]],
    input?: Uint8Array,
    overrides: NodeJS.ProcessEnv = {},
  ): Promise<Buffer> {
    // Do not inherit a developer's identity, hooks, aliases, index or remotes.
    const env = {
      PATH: process.env.PATH,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_ATTR_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LITERAL_PATHSPECS: '1',
      LC_ALL: 'C',
      TZ: 'UTC',
      ...overrides,
    };
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        [
          '-c',
          `core.hooksPath=${devNull}`,
          '-c',
          'gc.auto=0',
          '-c',
          'maintenance.auto=false',
          '-c',
          'protocol.allow=never',
          '-c',
          'core.ignoreCase=false',
          '-c',
          'core.precomposeUnicode=false',
          '--git-dir=.',
          ...args,
        ],
        {
          cwd: this.directory,
          env,
          encoding: 'buffer',
          maxBuffer: 32 * 1024 * 1024,
          timeout: 30_000,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            reject(
              new GitError(
                args[0],
                error.code ?? null,
                stderr.toString().slice(0, 2048).trim() || error.message,
              ),
            );
          } else {
            resolve(stdout);
          }
        },
      );
      // A child that exits early can close its end of stdin before we finish writing.
      child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EPIPE') reject(err);
      });
      child.stdin?.end(input);
    });
  }

  async line(args: [string, ...string[]], input?: Uint8Array, env?: NodeJS.ProcessEnv) {
    return (await this.run(args, input, env)).toString().trim();
  }
}

export function oid(value: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value) || /^0+$/.test(value))
    throw new TypeError('Expected a full, lowercase SHA-1 object ID.');
  return value;
}

export function ref(name: string) {
  if (
    typeof name !== 'string' ||
    name.length > 200 ||
    name === 'HEAD' ||
    name.includes('..') ||
    name
      .split('/')
      .some((part) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part) || /(\.|\.lock)$/i.test(part))
  )
    throw new TypeError('Invalid branch name.');
  return `refs/heads/${name}`;
}

export function filePath(value: string) {
  if (
    typeof value !== 'string' ||
    !value ||
    Buffer.byteLength(value) > 4096 ||
    Buffer.from(value).toString() !== value ||
    /[\0\\]/.test(value) ||
    value
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  )
    throw new TypeError('Expected a relative UTF-8 file path outside Git metadata.');
  return value;
}

export type Author = {
  name: string;
  email: string;
  /** Whole seconds since the Unix epoch. Defaults to now. */
  timestamp?: number;
};

export function identity({ name, email, timestamp = Math.floor(Date.now() / 1000) }: Author) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 256 ||
    typeof email !== 'string' ||
    !email.trim() ||
    email.length > 320 ||
    /[\0\r\n<>]/.test(name + email) ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0
  )
    throw new TypeError('Invalid commit identity.');
  return {
    GIT_AUTHOR_NAME: name,
    GIT_COMMITTER_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: `@${timestamp} +0000`,
    GIT_COMMITTER_DATE: `@${timestamp} +0000`,
  };
}
