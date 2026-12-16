import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileHistory, GitError, HeadConflict } from '../dist/index.js';

const author = { name: 'Jo Rivera', email: 'jo@example.com', timestamp: 1700000000 };
const file = (path, content) => ({ path, content });
const save = (db, expectedHead, changes, options = {}) =>
  db.commit({
    author,
    expectedHead,
    branch: 'main',
    message: 'Edit notes',
    changes,
    ...options,
  });

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), 'history-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, 'archive with spaces.git');
  const db = await FileHistory.init(directory);
  return { db, directory, temp };
}

test('reopen the bare store and inspect it with stock Git', async (t) => {
  const { db, directory, temp } = await fixture(t);
  assert.deepEqual(await db.branches(), []);
  assert.equal(await db.head('main'), null);
  const id = await save(db, null, [file('docs/ice.md', 'Water'), file('empty', '')]);
  const reopened = await FileHistory.open(directory);
  assert.equal(await reopened.head('main'), id);
  assert.equal(await reopened.read(id, 'missing'), null);
  assert.equal(await reopened.read(id, 'docs'), null);
  assert.equal((await reopened.read(id, 'docs/ice.md')).toString(), 'Water');
  assert.equal(await reopened.read(id, 'docs/*'), null);
  assert.deepEqual(await reopened.read(id, 'empty'), Buffer.alloc(0));
  assert.deepEqual(
    (await reopened.files(id)).map((f) => f.path),
    ['docs/ice.md', 'empty'],
  );
  const git = (...args) =>
    execFileSync('git', ['--git-dir', directory, ...args], { encoding: 'utf8' }).trim();
  assert.equal(git('show', 'main:docs/ice.md'), 'Water');
  assert.equal(git('rev-parse', '--is-bare-repository'), 'true');
  assert.equal(git('fsck', '--strict'), '');
  assert.equal((await readdir(directory)).includes('index'), false);
  await assert.rejects(FileHistory.init(directory), { code: 'EEXIST' });
  await assert.rejects(FileHistory.open(temp), GitError);
  assert.equal(await db.head('main'), id);
});

test('branches share a parent but keep independent file contents', async (t) => {
  const { db } = await fixture(t);
  const base = await save(db, null, [file('note', 'cold')]);
  await db.branch('variants/warm', base);
  const next = await save(db, base, [file('note', 'warm')], { branch: 'variants/warm' });
  assert.deepEqual(await db.branches(), [
    { name: 'main', oid: base },
    { name: 'variants/warm', oid: next },
  ]);
  assert.equal((await db.read(base, 'note')).toString(), 'cold');
  assert.equal((await db.read(next, 'note')).toString(), 'warm');
  await assert.rejects(db.branch('variants/warm', base), HeadConflict);
  assert.equal(await db.head('variants/warm'), next);
});

test('a stale write and a second initial save both report the latest head', async (t) => {
  const { db } = await fixture(t);
  const one = await save(db, null, [file('note', 'first')]);
  const two = await save(db, one, [file('note', 'second')]);
  for (const previous of [null, one]) {
    await assert.rejects(save(db, previous, [file('note', 'stale')]), (error) => {
      assert.ok(error instanceof HeadConflict);
      assert.equal(error.expected, previous);
      assert.equal(error.actual, two);
      assert.equal(error.branch, 'main');
      return true;
    });
  }
  assert.equal(await db.head('main'), two);
});

test('two independent writers cannot overwrite each other', async (t) => {
  const { db, directory } = await fixture(t);
  const second = await FileHistory.open(directory);
  const base = await save(db, null, [file('note', 'initial')]);
  const results = await Promise.allSettled(
    [db, second].map((store, i) =>
      save(store, base, [file('note', String(i)), file('extra', String(i))]),
    ),
  );
  const wins = results.filter((entry) => entry.status === 'fulfilled');
  assert.equal(wins.length, 1);
  assert.ok(results.find((entry) => entry.status === 'rejected').reason instanceof HeadConflict);
  const top = await db.head('main');
  assert.equal(wins[0].value, top);
  assert.deepEqual(await db.read(top, 'note'), await db.read(top, 'extra'));
  assert.equal((await db.history(top)).length, 2);
});

test('byte buffers, tabs, line breaks and Unicode round-trip without filters', async (t) => {
  const { db } = await fixture(t);
  const path = '☁/theme\tday\nlight';
  const data = new Uint8Array([0, 10, 13, 127, 254, 255]);
  const pending = save(db, null, [file(path, data), file('-x', 'x'), file('[*]', 'literal')]);
  data.fill(0);
  const id = await pending;
  assert.deepEqual(await db.read(id, path), Buffer.from([0, 10, 13, 127, 254, 255]));
  assert.equal((await db.read(id, '[*]')).toString(), 'literal');
  assert.equal((await db.read(id, '-x')).toString(), 'x');
});

test('explicit removals allow file-to-folder conversion in either order', async (t) => {
  const { db } = await fixture(t);
  const id = await save(db, null, [file('guide', '1')]);
  const dir = await save(db, id, [file('guide/a', '2'), { path: 'guide', remove: true }]);
  assert.equal((await db.read(dir, 'guide/a')).toString(), '2');
  const flat = await save(db, dir, [file('guide', '3'), { path: 'guide/a', remove: true }]);
  assert.equal((await db.read(flat, 'guide')).toString(), '3');
  const empty = await save(db, flat, [{ path: 'guide', remove: true }]);
  assert.deepEqual(await db.files(empty), []);
  assert.equal((await db.read(id, 'guide')).toString(), '1');
});

test('invalid batches leave the previous revision intact', async (t) => {
  const { db } = await fixture(t);
  const base = await save(db, null, [file('chapter', 'a')]);
  for (const changes of [
    [],
    [file('x', 'old'), file('x', 'new')],
    [file('chapter/title', 'oops')],
    [{ path: 'missing', remove: true }],
    [{ path: 'chapter', remove: true, content: 'x' }],
    [{ path: 'x', content: 42 }],
    [file('x', new Uint8Array(16 * 1024 * 1024 + 1))],
    ...[
      '',
      '.',
      '..',
      '.git/config',
      'a/.GIT/b',
      '/etc',
      'a//b',
      'a/../b',
      'a\\b',
      'a\0b',
      '\ud800',
    ].map((p) => [file(p, 'x')]),
  ])
    await assert.rejects(save(db, base, changes));
  assert.equal(await db.head('main'), base);
});

test('history reflects immutable parentage, time, author and pagination', async (t) => {
  const { db } = await fixture(t);
  const base = await save(db, null, [file('a', '1')]);
  const next = await save(db, base, [file('a', '2')], {
    message: 'Reword intro\n\nDetailed changes',
  });
  const revisions = await db.history(next);
  assert.deepEqual(revisions[0], {
    oid: next,
    parents: [base],
    author: author.name,
    timestamp: author.timestamp,
    subject: 'Reword intro',
  });
  assert.deepEqual(await db.history(next, { limit: 1, offset: 1 }), [revisions[1]]);
  assert.deepEqual(await db.history(next, { offset: 5 }), []);
  for (const page of [{ offset: -1 }, { limit: 0 }, { limit: 101 }, { limit: 2.1 }])
    await assert.rejects(db.history(next, page), RangeError);
});

test('invalid identity, message and references are rejected before publishing', async (t) => {
  const { db } = await fixture(t);
  const change = [file('a', '1')];
  for (const branch of [
    '--help',
    'HEAD',
    'a..b',
    'a/.b',
    'branch.lock',
    'x:y',
    'a/',
    'a b',
    'a\nb',
    'x//y',
  ])
    await assert.rejects(save(db, null, change, { branch }), TypeError);
  for (const message of ['', '   ', '\0', 'x'.repeat(65537)])
    await assert.rejects(save(db, null, change, { message }), TypeError);
  for (const field of [{ name: '' }, { email: 'e\nx' }, { timestamp: 1.5 }, { name: 'A<B>' }])
    await assert.rejects(save(db, null, change, { author: { ...author, ...field } }), TypeError);
  await assert.rejects(save(db, undefined, change), TypeError);
  assert.equal(await db.head('main'), null);
  const id = await save(db, null, change);
  const blob = (await db.files(id))[0].oid;
  for (const value of ['HEAD', id.slice(0, 7), 'main:note', '--help', blob, '0'.repeat(40)]) {
    await assert.rejects(db.branch('test', value), TypeError);
    await assert.rejects(db.history(value), TypeError);
  }
  assert.equal(await db.head('test'), null);
});
