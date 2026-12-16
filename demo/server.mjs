import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileHistory, HeadConflict } from '../dist/index.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/studio.js', ['studio.js', 'text/javascript']],
]);

const author = { name: 'Palette Studio', email: 'studio@example.com' };
const isPalette = (colors) =>
  Array.isArray(colors) &&
  colors.length === 5 &&
  colors.every((color) => typeof color === 'string' && /^#[\da-fA-F]{6}$/.test(color));

async function save(store, branch, expectedHead, colors, message, timestamp) {
  const tokens = colors.map((hex, i) => `  --ink-${i + 1}: ${hex};`).join('\n');
  return store.commit({
    branch,
    expectedHead,
    message,
    author: { ...author, timestamp },
    changes: [
      { path: 'palette.json', content: JSON.stringify(colors, null, 2) + '\n' },
      { path: 'palette.css', content: `:root {\n${tokens}\n}\n` },
    ],
  });
}

// Real commits, with stable dates so that the initial demo can be reproduced.
async function seed(store) {
  const first = await save(
    store,
    'main',
    null,
    ['#e2efe9', '#edc663', '#87bfae', '#377685', '#113453'],
    'Sketch the valley',
    1750000000,
  );
  const second = await save(
    store,
    'main',
    first,
    ['#f5e6ca', '#eda633', '#c99b73', '#849968', '#1f4742'],
    'Try warm sandstone',
    1750003600,
  );
  await save(
    store,
    'main',
    second,
    ['#f9e1b4', '#ef742d', '#ce8054', '#53756d', '#172f3f'],
    'Choose golden hour',
    1750007200,
  );
  await store.branch('dusk', second);
  const blue = await save(
    store,
    'dusk',
    second,
    ['#ffd4c0', '#ff6454', '#b77890', '#62406c', '#302049'],
    'Cool the shadows',
    1750010800,
  );
  await save(
    store,
    'dusk',
    blue,
    ['#fbd0ad', '#ff5438', '#e58267', '#734867', '#292445'],
    'Deepen the twilight',
    1750014400,
  );
}

async function state(store) {
  const branches = await store.branches();
  const revisions = new Map();
  for (const { oid } of branches) {
    for (const rev of await store.history(oid, { limit: 60 })) {
      if (!revisions.has(rev.oid)) revisions.set(rev.oid, rev);
    }
  }
  const ordered = [...revisions.values()].sort((a, b) => b.timestamp - a.timestamp);
  return { branches, revisions: ordered };
}

async function requestBody(req) {
  const body = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new RangeError();
    body.push(chunk);
  }
  return JSON.parse(Buffer.concat(body).toString('utf8'));
}

export async function start(port = 0) {
  const temp = await mkdtemp(join(tmpdir(), 'palette-studio-'));
  const cleanup = () => rm(temp, { recursive: true, force: true });
  try {
    const store = await FileHistory.init(join(temp, 'palette.git'));
    await seed(store);
    const cache = new Map();
    const snapshot = async () => {
      const data = await state(store);
      for (const revision of data.revisions) {
        const { oid } = revision;
        if (!cache.has(oid)) {
          const bytes = await store.read(oid, 'palette.json');
          cache.set(oid, JSON.parse(bytes.toString()));
        }
        revision.colors = cache.get(oid);
      }
      return data;
    };
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      function json(status, data) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      }
      if (req.headers.host !== server.address()?.address + ':' + server.address()?.port)
        return json(403, { error: 'Use the loopback address printed by the server.' });
      try {
        const asset = assets.get(req.url);
        if (req.method === 'GET' && asset) {
          const content = await readFile(new URL(asset[0], import.meta.url));
          res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
          return res.end(content);
        }
        if (req.method === 'GET' && req.url === '/api/history') return json(200, await snapshot());
        const match = /^\/api\/files\/([a-f0-9]{40})\/(palette\.(?:json|css))$/.exec(req.url);
        if (req.method === 'GET' && match) {
          const bytes = await store.read(match[1], match[2]);
          return json(200, { content: bytes.toString() });
        }
        if (req.method !== 'POST' || !['/api/save', '/api/branch'].includes(req.url))
          return json(404, { error: 'Unknown route.' });
        if (
          req.headers.origin !== `http://${req.headers.host}` ||
          req.headers['content-type'] !== 'application/json'
        )
          return json(403, { error: 'Use the local editor.' });

        const { branch, base, colors, message } = await requestBody(req);
        if (
          typeof branch !== 'string' ||
          !/^[a-z][a-z0-9-]{0,23}$/.test(branch) ||
          typeof base !== 'string' ||
          !/^[a-f0-9]{40}$/.test(base)
        )
          return json(400, { error: 'Use a branch name like evening-sky.' });
        const data = await state(store);
        if (!data.revisions.some((r) => r.oid === base))
          return json(400, { error: 'Unknown base.' });
        if (req.url === '/api/branch') {
          if (data.branches.length >= 8)
            return json(400, { error: 'Restart the demo to create more branches.' });
          await store.branch(branch, base);
        } else {
          if (
            !isPalette(colors) ||
            typeof message !== 'string' ||
            !message.trim() ||
            message.length > 80 ||
            /[\0\r\n]/.test(message)
          )
            return json(400, { error: 'Check the palette and enter a short commit message.' });
          await save(store, branch, base, colors, message.trim());
        }
        return json(200, await snapshot());
      } catch (error) {
        if (error instanceof HeadConflict)
          return json(409, {
            error:
              req.url === '/api/branch'
                ? 'That branch already exists.'
                : 'Branch changed. Reload to review the latest commit.',
          });
        return json(400, { error: 'Could not apply that request.' });
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      async close() {
        await new Promise((resolve) => server.close(resolve));
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const demo = await start(Number(process.env.PORT ?? 4179));
  console.log(
    `Palette Studio  ${demo.url}\nTemporary Git history. Stop with Ctrl+C to discard this session.`,
  );
  const stop = async () => {
    await demo.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
