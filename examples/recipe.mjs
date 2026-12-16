import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileHistory, HeadConflict } from '@fi3ld-org/git';

const folder = await mkdtemp(join(tmpdir(), 'recipe-'));
try {
  const store = await FileHistory.init(join(folder, 'recipes.git'));
  const author = { name: 'Sam', email: 'sam@example.com' };

  const base = await store.commit({
    branch: 'main',
    expectedHead: null,
    author,
    message: 'Save the original recipe',
    changes: [{ path: 'tea.txt', content: 'Black tea with lemon' }],
  });

  await store.branch('iced', base);
  const latest = await store.commit({
    branch: 'iced',
    expectedHead: base,
    author,
    message: 'Try a cold brew',
    changes: [{ path: 'tea.txt', content: 'Green tea with ice' }],
  });

  console.log((await store.read(base, 'tea.txt')).toString());
  console.log((await store.read(latest, 'tea.txt')).toString());

  // A second tab still has the old revision. Its save cannot overwrite the first.
  try {
    await store.commit({
      branch: 'iced',
      expectedHead: base,
      author,
      message: 'Add honey',
      changes: [{ path: 'tea.txt', content: 'Black tea with lemon and honey' }],
    });
  } catch (error) {
    if (!(error instanceof HeadConflict)) throw error;
    console.log(`Newer revision on ${error.branch}. Review it before saving.`);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
