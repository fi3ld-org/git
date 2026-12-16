import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { start } from '../demo/server.mjs';

const capture = process.argv.includes('--capture');
const require = createRequire(import.meta.url);
const browser = await chromium.launch();
const app = await start();
const errors = [];

async function open(width, height, hasTouch = false) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') });
  await page.goto(app.url);
  await page.waitForSelector('#log button');
  const metrics = await page.evaluate(() => [document.body.scrollWidth, innerWidth]);
  assert.ok(metrics[0] <= metrics[1], `Horizontal overflow at ${width}px`);
  return page;
}

async function accessibility(page) {
  const violations = await page.evaluate(async () => {
    const report = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
  });
  assert.deepEqual(violations, []);
}

try {
  const page = await open(1440, 955);
  const control = (name) => page.getByRole('button', { name, exact: true });
  const branch = page.locator('#branch');
  const active = page.locator('#selected');
  const shadow = page.getByLabel('Edit sun color');
  const initial = await active.textContent();
  assert.equal(await branch.inputValue(), 'dusk');
  assert.equal(await page.locator('#log button').count(), 5);
  assert.equal(await shadow.inputValue(), '#ff5438');
  if (capture) await page.screenshot({ path: 'docs/preview.png', fullPage: true });
  await accessibility(page);
  await page.getByText('Choose golden hour', { exact: true }).click();
  assert.equal(await shadow.inputValue(), '#ef742d');
  assert.equal(await page.locator('#state').textContent(), 'Past revision');
  await control('palette.css').click();
  await page.locator('#source[open]').waitFor();
  assert.match(await page.locator('#source pre').textContent(), /--ink-2: #ef742d/);
  await page.keyboard.press('Escape');
  await control('New branch').click();
  await page.getByLabel('Branch name').fill('dusk');
  await control('Create branch').click();
  await page.getByText('That branch already exists.').waitFor();
  await page.getByLabel('Branch name').fill('spring');
  await control('Create branch').click();
  await page.locator('#prompt').waitFor({ state: 'hidden' });
  assert.equal(await branch.inputValue(), 'spring');
  const old = await active.textContent();

  // Two tabs start from the same head.
  const second = await open(1160, 810);
  await second.locator('#branch').selectOption('spring');
  await shadow.fill('#aa2266');
  await control('Reset colors').click();
  assert.equal(await shadow.inputValue(), '#ef742d');
  await shadow.fill('#22ccbb');
  await page.getByLabel('Commit message').fill('Make a turquoise sun');
  await control('Commit changes').click();
  await page.getByText('Make a turquoise sun', { exact: true }).waitFor();
  assert.notEqual(await active.textContent(), old);

  await second.getByLabel('Edit sun color').fill('#cc0000');
  await second.getByLabel('Commit message').fill('This edit is stale');
  await second.getByRole('button', { name: 'Commit changes' }).click();
  await second.getByRole('status').filter({ hasText: 'Branch changed' }).waitFor();
  assert.equal(await second.getByLabel('Edit sun color').inputValue(), '#cc0000');

  await page.reload();
  await page.waitForSelector('#log button');
  assert.equal(await active.textContent(), initial);
  await branch.selectOption('spring');
  assert.equal(await shadow.inputValue(), '#22ccbb');
  await control('palette.json').click();
  await page.locator('#source[open]').waitFor();
  assert.equal(JSON.parse(await page.locator('#source pre').textContent())[1], '#22ccbb');
  await control('Close').click();
  await page.getByText('Choose golden hour', { exact: true }).click();
  await control('Use these colors').click();
  await control('Commit changes').click();
  await page.getByText(`Restore colors from ${old}`, { exact: true }).waitFor();
  assert.equal(await shadow.inputValue(), '#ef742d');
  assert.equal(await page.getByText('Make a turquoise sun', { exact: true }).count(), 1);

  const mobile = await open(375, 812, true);
  await mobile.getByText('Sketch the valley', { exact: true }).tap();
  assert.equal(await mobile.locator('#state').textContent(), 'Past revision');
  await accessibility(mobile);
  assert.deepEqual(errors, []);
  console.log(
    'Palette Studio passed: snapshots, two branches, concurrent tabs, restore, touch and axe.',
  );
} finally {
  await browser.close();
  await app.close();
}
