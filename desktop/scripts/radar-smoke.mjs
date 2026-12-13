import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const [executable, output] = process.argv.slice(2);
assert(executable && output, 'Usage: node desktop/scripts/radar-smoke.mjs <packaged executable> <screenshots>');
const scratch = await mkdtemp(join(tmpdir(), 'repograph-radar-'));
const project = join(scratch, 'project');
const userData = join(scratch, 'chromium');
const file = name => join(project, name);
const original = '[Chart](old/map.md?theme=dark#top)\n\n![Photo](photo.png)\n';
const linked = original.replace('old/map.md', 'new/map.md');
const fixed = linked.replace('photo.png', 'photo.jpg');
const photo = await readFile(new URL('../../examples/demo-project/design/studies/station-proof.png', import.meta.url));
const copy = await readFile(new URL('../../examples/demo-project/design/studies/overview.jpg', import.meta.url));
let app, page;
const errors = [];
const capture = name => page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' });
const missing = name => assert.rejects(readFile(file(name)), { code: 'ENOENT' });
async function radar(count, severity) {
  const status = page.locator(`.radar-state[data-vital="${severity}"]`);
  await status.filter({ hasText: new RegExp(`^${count || ''}$`) }).waitFor();
  assert.equal(await status.locator('svg.lucide-circle-check').count(), count === 0 ? 1 : 0);
  assert.equal(await page.locator('[role="alert"]:visible').count(), 0);
}
async function overview(count, severity) {
  await page.locator('.app-sidebar a.sidebar-link.select-row[href="#/overview"]').click();
  const card = page.locator(`.ov-health[data-vital="${severity}"]`);
  await card.waitFor();
  assert.equal(await card.locator('.ov-health-issues b').evaluateAll(items => items.reduce((sum, item) => sum + Number.parseInt(item.textContent, 10), 0)), count);
  const title = await card.locator('.ov-health-main').getAttribute('title');
  await card.locator('.ov-health-main').click();
  await radar(count, severity);
  assert.equal(await page.locator('.radar-state').getAttribute('aria-label'), title);
}

try {
  await mkdir(output, { recursive: true });
  await mkdir(file('new'), { recursive: true });
  await mkdir(file('lab'));
  await writeFile(file('repograph.toml'), '[project]\nname = "Radar project"\n[references]\nextensions = ["md"]\n[zones.copies]\npaths = ["lab"]\nrole = "experiment"\n');
  await writeFile(file('README.md'), original);
  await writeFile(file('new/map.md'), '# Chart\n');
  await writeFile(file('photo.png'), photo);
  for (const name of ['lab/keep.jpg', 'lab/copy.jpg']) await writeFile(file(name), copy);
  app = await electron.launch({ executablePath: resolve(executable), args: [`--user-data-dir=${userData}`, project],
    env: { ...process.env, HOME: scratch, APPDATA: join(scratch, 'roaming'), LOCALAPPDATA: join(scratch, 'local'),
      XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'), XDG_CACHE_HOME: join(scratch, 'cache'), XDG_STATE_HOME: join(scratch, 'state') } });
  const runtime = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, userData: app.getPath('userData'), image: process.env.APPIMAGE }));
  assert(runtime.packaged);
  assert.equal(await realpath(runtime.userData), await realpath(userData));
  if (executable.endsWith('.AppImage')) assert.equal(await realpath(runtime.image), await realpath(executable));
  page = await app.firstWindow({ timeout: 65000 });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400 && response.url().includes('/api/hygiene/')) errors.push(`${response.status()} ${response.url()}`); });
  await page.locator('.ov-health[data-vital="danger"] .ov-health-main').click();
  await radar(3, 'danger');
  await page.locator('.radar-relink').click();
  await page.locator('[data-relink-to="new/map.md"]').waitFor();
  await capture('radar-link');
  await page.keyboard.press('Escape');
  await page.locator('.radar-relink[aria-expanded="false"]').waitFor();
  await page.locator('.radar-relink').click();
  await page.locator('[data-relink-to="new/map.md"]').click();
  await radar(2, 'caution');
  assert.equal(await readFile(file('README.md'), 'utf8'), linked);
  await overview(2, 'caution');
  await page.locator('[data-radar-tab="formats"]').click();
  await page.locator('[data-fix-extension="photo.png"]:enabled').waitFor();
  await capture('radar-format');
  await page.locator('[data-fix-extension="photo.png"]').click();
  await radar(1, 'caution');
  assert.equal(await readFile(file('README.md'), 'utf8'), fixed);
  assert.deepEqual(await readFile(file('photo.jpg')), photo);
  await missing('photo.png');
  await overview(1, 'caution');
  await page.locator('[data-radar-tab="duplicates"]').click();
  await page.locator('li[data-file-path="lab/keep.jpg"] .radar-keep-copy').click();
  await capture('radar-copies');
  await page.locator('.radar-recycle-line button').click();
  await radar(0, 'fine');
  await missing('lab/copy.jpg');
  assert.deepEqual(await readFile(file('lab/keep.jpg')), copy);
  await overview(0, 'fine');
  await capture('radar-clean');
  for (const [count, severity] of [[1, 'caution'], [2, 'caution'], [3, 'danger']]) {
    await page.locator('[data-manage-undo]:visible, [data-repair-undo]:visible').first().click();
    await radar(count, severity);
    await overview(count, severity);
  }
  assert.equal(await readFile(file('README.md'), 'utf8'), original);
  assert.deepEqual(await readFile(file('photo.png')), photo);
  await missing('photo.jpg');
  for (const name of ['lab/keep.jpg', 'lab/copy.jpg']) assert.deepEqual(await readFile(file(name)), copy);
  const extra = Array.from({ length: 6 }, (_, i) => `[Missing ${i}](gone-${i}.md)`);
  await writeFile(file('more.md'), extra.join('\n\n'));
  for (const i of extra.keys()) await writeFile(file(`photo-${i}.png`), Buffer.concat([photo, Buffer.from([i])]));
  for (let i = 0; i < 41; i++) {
    for (const name of ['first', 'second']) await writeFile(file(`lab/${name}-${i}.txt`), `Group ${i}`);
  }
  await page.locator('.hygiene-radar button:has(svg.lucide-refresh-cw)').click();
  await radar(56, 'danger');
  await overview(56, 'danger');
  for (const [key, count] of [['broken', 7], ['formats', 7], ['duplicates', 42]]) {
    assert.equal(await page.locator(`[data-radar-tab="${key}"] span`).textContent(), String(count));
  }
  await capture('radar-56');
  assert.deepEqual(errors, []);
  console.log('Radar passed: 3 → 2 → 1 → 0 → 1 → 2 → 3, original links and file bytes restored; 7 + 7 + 42 = 56 on both screens');
} catch (error) {
  if (page && !page.isClosed()) {
    await capture('radar-failure').catch(() => {});
    console.error(page.url(), await page.locator('[role=alert]').allTextContents(), errors);
  }
  throw error;
} finally {
  await app?.close();
  await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
}
