# Git file history

[![@fi3ld-org/git on npm](https://img.shields.io/npm/v/@fi3ld-org/git)](https://www.npmjs.com/package/@fi3ld-org/git)

Add version history to a Node.js editor. Save several files in one commit, try a change on another branch and read an old version without touching a working directory.

[Palette Studio](https://github.com/fi3ld-org/git/blob/main/demo/server.mjs) is a small example. Each dot on the right represents a commit. Pick one to see the colors and files saved at that point. The orange line shows where the `dusk` experiment branched off from `main`.

[Try Palette Studio in your browser](https://diciminuti.github.io/#git) · The browser demo simulates Git in memory. Run it locally to work with a real Git repository.

[![Palette Studio showing a sunset print and five saved color palettes. The dusk branch diverges from main after the second commit.](https://raw.githubusercontent.com/fi3ld-org/git/main/docs/preview.png)](https://diciminuti.github.io/#git)

## Install

```sh
pnpm add @fi3ld-org/git
```

With npm, run `npm install @fi3ld-org/git`. Use Node.js 22.14 or newer with Git 2.30 or newer on your path.

## Use it in your app

The package is an ES module with TypeScript declarations. TypeScript projects need the Node types. Use `pnpm add -D @types/node` if they are missing.

Save this as `recipe.mjs` and run `node recipe.mjs` once in a directory where `recipes.git` does not exist.

```js
import { FileHistory } from '@fi3ld-org/git'

const store = await FileHistory.init('recipes.git')
const author = { name: 'Sam', email: 'sam@example.com' }

const first = await store.commit({
  branch: 'main',
  expectedHead: null,
  author,
  message: 'Save the original recipe',
  changes: [{ path: 'tea.txt', content: 'Black tea with lemon' }],
})

await store.branch('iced', first)
const next = await store.commit({
  branch: 'iced',
  expectedHead: first,
  author,
  message: 'Try a cold brew',
  changes: [{ path: 'tea.txt', content: 'Green tea with ice' }],
})

console.log((await store.read(first, 'tea.txt')).toString()) // Black tea with lemon
console.log((await store.read(next, 'tea.txt')).toString())  // Green tea with ice
```

You can inspect the same data with ordinary Git.

```sh
git --git-dir=recipes.git log --graph --all --oneline --decorate
git --git-dir=recipes.git show main:tea.txt
```

## Keep an edit from overwriting someone else's work

When opening a document, keep the full revision ID returned by `store.head(branch)` alongside its contents. Pass that same ID as `expectedHead` when saving. Reading the latest ID immediately before a save defeats the check.

A save prepares a tree in a separate temporary index, creates a commit and asks Git to advance the branch only if it still points at the expected parent. If another writer moved it first, catch `HeadConflict`. Keep the local edit, load the new version and let the user reconcile them. The rejected commit may remain as an unreachable object until Git performs maintenance.

## API at a glance

All methods are asynchronous. Revision arguments take a full lowercase commit ID.

| Call | Result |
| --- | --- |
| `FileHistory.init(path)` | Create a bare store in a new directory. Its parent must exist. |
| `FileHistory.open(path)` | Reopen a store created earlier. |
| `store.branches()` | Branches as `{ name, oid }` records. |
| `store.head(branch)` | Current commit ID, or `null` if the branch is absent. |
| `store.branch(name, from)` | Create a new branch at a commit. Existing branches are never reset. |
| `store.commit({ branch, expectedHead, author, message, changes })` | New commit ID. Use `null` only to start a new history. |
| `store.files(at)` | The snapshot's `{ path, oid }` records. Here each `oid` identifies a file blob. |
| `store.read(at, path)` | A Node `Buffer`, or `null` for a missing path. |
| `store.history(at, { limit, offset })` | Revisions with ID, parents, author name, Unix timestamp and subject. Defaults to 50 entries from offset zero. Maximum page size is 100. |

A change is `{ path, content }` for text or a `Uint8Array`, or `{ path, remove: true }` for deletion. One path can appear once per commit. To turn a file into a folder, remove the file and add its children in the same commit. An author has a name, email and optional integer timestamp in seconds.

## When to choose this

Choose this API for an editor where one Save action should write multiple files as a revision, even if another branch is open in another tab. The [conditional update](https://git-scm.com/docs/git-update-ref) is a Git primitive. The library connects that check to your editor's saved revision and file changes.

For a general wrapper around Git commands in an existing checkout, see [simple-git](https://github.com/steveukx/git-js). For a pure JavaScript implementation that can run in a browser, see [isomorphic-git](https://isomorphic-git.org/).

## Scope and tradeoffs

This package adapts FI3LD's local Git operations for app-owned stores. It keeps the temporary index, byte-preserving writes and conditional branch updates. The public API focuses on regular UTF-8 paths, file contents and separate lines of history.

- Run on a trusted Node host. Pick the repository directory yourself. Keep authorization, limits on total storage and backups in the calling application. Only open stores you control.
- Use ordinary files up to 16 MiB each. Writes inspect the current tree. A read looks up only the requested path. Command output is limited to 32 MiB with a 30-second timeout per process. This design suits small document collections.
- Branches use ASCII letters, digits, underscores, dots, slashes and hyphens, subject to [validation](https://github.com/fi3ld-org/git/blob/main/src/plumbing.ts). The store uses SHA-1 object IDs. There is no checkout, remote transport, merging, symlink or submodule support.
- Commits preserve previous contents and author details. Removing a file in a later revision does not erase it from history.

## Run the demo locally

You need Node.js 22.14+, pnpm 10.24.0 and Git 2.30+ on your path. The library uses the Git executable and has no runtime npm dependencies.

```sh
git clone https://github.com/fi3ld-org/git.git
cd git
pnpm install
pnpm demo
```

Open [Palette Studio](http://127.0.0.1:4179/).

1. Choose **Try warm sandstone** in the history. Click **New branch** and call it `morning`.
2. Change the sun color, describe the edit and click **Commit changes**.
3. Open **palette.css** and **palette.json**. Both files reflect the new colors.
4. Switch to `main`. Its palette is unchanged. Go back to `morning` to find your edit.

The demo creates a temporary repository under the system temp directory. Refreshing the tab keeps your commits. Stopping the server with Ctrl+C removes the demo repository. The library itself keeps stores on disk until you remove them.

Prefer a terminal? Run `pnpm build && node examples/recipe.mjs` for [a two-branch example](https://github.com/fi3ld-org/git/blob/main/examples/recipe.mjs) with a stale write.

<details>
<summary>Install a local build in another project</summary>

After installing dependencies in the clone, run `pnpm pack`. In a project next to `git/`, install the archive with either package manager.

```sh
pnpm add ../git/fi3ld-org-git-0.1.0.tgz
# or
npm install ../git/fi3ld-org-git-0.1.0.tgz
```

</details>

## Verify the example

```sh
pnpm check
pnpm test
pnpm exec playwright install chromium
pnpm test:browser
pnpm screenshot
```

[Integration tests](https://github.com/fi3ld-org/git/blob/main/tests/store.test.mjs) run against real local Git repositories. The [browser test](https://github.com/fi3ld-org/git/blob/main/tests/browser.mjs) exercises two tabs competing to save, branch creation, old revisions, restoring colors, touch and automated accessibility checks. `pnpm screenshot` runs the same workflow and saves the initial print to `docs/preview.png`.

[MIT](https://github.com/fi3ld-org/git/blob/main/LICENSE)
