import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const [executable, screenshots] = process.argv.slice(2);
assert(executable && screenshots && process.argv.length === 4,
  'Usage: node desktop/scripts/smoke.mjs <packaged executable> <screenshot directory>');

const labels = {
  en: ['Key documents', 'Gallery', 'Document shelf'],
  'zh-CN': ['核心文档', '资产画廊', '文档书架'],
  'zh-TW': ['核心文件', '資產畫廊', '文件書架'],
};
const projectName = 'Ternline Field Atlas';
const fixture = fileURLToPath(new URL('../../examples/demo-project', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'repograph-desktop-smoke-'));
const project = join(scratch, 'demo-project');
const userData = join(scratch, 'chromium');
const failures = new Set();
let app, page, closing = false;
let stage = 'launch';
let stderr = '';

function record(message) {
  if (message.type() !== 'error') return;
  const { url, lineNumber } = message.location();
  failures.add(`Console error: ${message.text()}${url ? ` (${url}:${lineNumber + 1})` : ''}`);
}

function assertHealthy() {
  assert.equal(failures.size, 0, [...failures].join('\n'));
}

async function openView(route) {
  await page.locator(`.app-sidebar a.sidebar-link:is([href="#/${route}"], [href^="#/${route}?"])`).click();
}

try {
  await cp(fixture, project, { recursive: true });
  await mkdir(screenshots, { recursive: true });
  app = await electron.launch({
    executablePath: resolve(executable),
    args: [`--user-data-dir=${userData}`, project],
    env: {
      ...process.env,
      APPDATA: join(scratch, 'roaming'),
      LOCALAPPDATA: join(scratch, 'local'),
      XDG_CONFIG_HOME: join(scratch, 'config'),
      XDG_DATA_HOME: join(scratch, 'data'),
      XDG_CACHE_HOME: join(scratch, 'cache'),
      XDG_STATE_HOME: join(scratch, 'state'),
    },
    timeout: 45_000,
  });
  app.process().stderr?.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-8000); });
  app.on('close', () => { if (!closing) failures.add('Packaged app exited unexpectedly'); });
  app.on('console', record);
  const context = app.context();
  context.on('console', record);
  context.on('weberror', error => failures.add(`Page error: ${error.error().stack}`));
  const watchPage = target => target.on('crash', () => failures.add(`Renderer crashed: ${target.url()}`));
  context.on('page', watchPage);
  context.pages().forEach(watchPage);
  context.setDefaultTimeout(20_000);

  const runtime = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, userData: app.getPath('userData') }));
  assert.equal(runtime.packaged, true, 'Smoke must launch the packaged app');
  assert.equal(await realpath(runtime.userData), await realpath(userData), 'Electron user data was not isolated');
  stage = 'open demo project';
  page = await app.firstWindow({ timeout: 65_000 });
  await page.getByRole('heading', { name: projectName, exact: true }).waitFor();
  assert.equal(await page.evaluate(() => typeof window.repographDesktop?.version), 'string', 'Desktop preload failed');
  for (const message of await page.consoleMessages({ filter: 'all' })) record(message);
  for (const error of await page.pageErrors({ filter: 'all' })) failures.add(`Page error: ${error.stack}`);
  assertHealthy();

  for (const [locale, [keyDocs, gallery, shelf]] of Object.entries(labels)) {
    stage = `select ${locale}`;
    await openView('settings');
    await page.locator('[role="tab"][href="#/settings?section=appearance"]').click();
    const radio = page.locator(`input[name="appearance-language"][value="${locale}"]`);
    await radio.waitFor({ state: 'attached' });
    if (!await radio.isChecked()) {
      await Promise.all([page.waitForEvent('load'), page.locator('label').filter({ has: radio }).click()]);
    }
    await page.locator(`html[lang="${locale}"]`).waitFor({ state: 'attached' });
    assert.equal((await context.cookies(page.url())).find(cookie => cookie.name === 'repograph-locale')?.value, locale);

    const views = [
      ['overview', 'overview', page.getByRole('heading', { name: projectName, exact: true }), page.getByRole('heading', { name: keyDocs, exact: true })],
      ['assets', 'gallery', page.getByRole('heading', { name: gallery, exact: true }), page.locator('.gallery-page .plate-cell .plate:not(.plate-placeholder):not(.plate-retry)').first()],
      ['docs', 'documents', page.getByRole('heading', { name: shelf, exact: true }), page.locator('.docs-page .doc-recent a[data-doc-path]').first()],
    ];
    for (const [route, name, heading, content] of views) {
      stage = `${locale} ${name}`;
      await openView(route);
      await heading.waitFor();
      await content.waitFor();
      assert.equal(await page.locator('.work-main:visible .message.failure:visible').count(), 0, 'View rendered an error');
      const output = join(screenshots, `${locale}-${name}.png`);
      await page.screenshot({ path: output, animations: 'disabled', scale: 'css' });
      assertHealthy();
      console.log(`Passed: ${stage} (${output})`);
    }
  }
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(screenshots, 'failure.png'), timeout: 3000 }).catch(() => {});
    console.error(`Last page: ${page.url()}`);
  }
  if (stderr) console.error(`Electron stderr:\n${stderr}`);
  if (failures.size) console.error([...failures].join('\n'));
  throw new Error(`Packaged desktop smoke failed: ${stage}`, { cause: error });
} finally {
  try {
    closing = true;
    await app?.close();
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
assertHealthy();
console.log('Packaged desktop smoke passed with zero console errors, page errors or renderer crashes');
