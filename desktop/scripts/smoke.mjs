import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const [executable, screenshots] = process.argv.slice(2);
assert(executable && screenshots && process.argv.length === 4,
  'Usage: node desktop/scripts/smoke.mjs <packaged executable> <screenshot directory>');

const labels = {
  en: ['Pinned documents', 'Gallery', 'Document shelf'],
  'zh-CN': ['已置顶文档', '资产画廊', '文档书架'],
  'zh-TW': ['已釘選文件', '資產畫廊', '文件書架'],
};
const projectName = 'Ternline Field Atlas';
const appImage = process.platform === 'linux' && executable.endsWith('.AppImage');
const fixture = fileURLToPath(new URL('../../examples/demo-project', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'repograph-desktop-smoke-'));
const project = join(scratch, 'demo-project');
const userData = join(scratch, 'chromium');
const failures = new Set();
let app, page, closing = false;
let stage = 'launch';
let stderr = '';

async function inspectAppImage() {
  const { image, mount } = await app.evaluate(() => ({ image: process.env.APPIMAGE, mount: process.env.APPDIR }));
  assert.equal(await realpath(image), await realpath(executable));
  const entry = await readFile(join(mount, 'Repograph.desktop'), 'utf8');
  assert.match(entry, /^StartupWMClass=io\.repograph\.AppImage$/m);
  assert.match(entry, /^Icon=io\.repograph\.desktop-g3$/m);
  const icon = await readFile(new URL('../icons/icon.png', import.meta.url));
  assert.deepEqual(await readFile(join(mount, '.DirIcon')), icon);
  assert.deepEqual(await readFile(join(mount, 'io.repograph.desktop-g3.png')), icon);

  const { origin } = new URL(page.url());
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  async function request(method, path, body) {
    const response = await fetch(`${origin}/api/${path}`, {
      method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json();
    assert(response.ok, `${path}: ${response.status} ${result.error?.message ?? ''}`);
    return result;
  }
  const plugin = await request('POST', 'plugins', { path: fileURLToPath(new URL('../../runners/decisions', import.meta.url)) });
  assert.equal(plugin.id, 'decisions');
  await request('PUT', 'plugins/decisions/enabled', { revision: plugin.revision, enabled: true });
  await request('GET', 'tools/decisions');
  const plan = await request('POST', 'judge/plan', { work: 'classify', kinds: ['docs'] });
  assert(plan.items.docs > 0);
  assert.equal(plan.paid, null);
  console.log('Passed: mounted AppImage identity, G3 and sandboxed classification estimate');
}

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

const assertNear = (actual, expected, tolerance, message) =>
  assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);

async function inspectGalleryExpansion() {
  const card = page.locator('.gallery-folder:has(img)').first();
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const group = page.locator('.hover-preview[data-expanded]:popover-open');
  await group.locator('.set-hover-members a').first().waitFor();
  const sizes = await group.evaluate(panel => ({
    width: panel.offsetWidth,
    height: panel.offsetHeight,
    widest: Math.max(...Array.from(panel.querySelectorAll('.set-hover-members a'), item => item.offsetWidth)),
    overflow: panel.querySelector('.set-hover-scroll').scrollWidth > panel.querySelector('.set-hover-scroll').clientWidth,
  }));
  assert(sizes.width <= 520 && sizes.height <= 464, `Oversized gallery preview: ${sizes.width} × ${sizes.height}`);
  assert(sizes.widest > 0 && sizes.widest <= 112, `Oversized gallery member: ${sizes.widest}`);
  assert.equal(sizes.overflow, false, 'Gallery members must fit without horizontal scrolling');
  await page.keyboard.press('Escape');
  await group.waitFor({ state: 'hidden' });
}

async function inspectScrollbars(heading, isGallery) {
  await page.locator('.window-scrollbar > .scroll-thumb').waitFor({ state: 'attached' });
  if (isGallery) await page.locator('.gallery-page .gallery-scrollbar > .scroll-thumb').waitFor({ state: 'attached' });
  const state = await heading.evaluate((element, gallery) => {
    const rect = node => node.getBoundingClientRect();
    const readRail = (rail, scroller) => {
      const thumb = rail.querySelector(':scope > .scroll-thumb');
      const track = rect(rail), handle = rect(thumb), style = getComputedStyle(thumb);
      return {
        hidden: rail.hidden, overflow: scroller.scrollHeight > scroller.clientHeight,
        visible: track.width > 0 && track.height > 0 && getComputedStyle(rail).visibility === 'visible',
        width: track.width, top: track.top, right: track.right, thumbVisible: style.visibility === 'visible',
        thumbWidth: handle.width, thumbHeight: handle.height, offset: track.right - handle.right,
        color: style.backgroundColor,
        resting: !rail.matches(':hover, :focus-visible') && !thumb.hasAttribute('data-dragging'),
      };
    };
    const root = document.scrollingElement;
    const bar = rect(document.querySelector('.window-bar'));
    const result = {
      tolerance: Math.max(1, 1 / devicePixelRatio), viewportRight: innerWidth,
      rootWidth: document.documentElement.clientWidth, barRight: bar.right, barBottom: bar.bottom,
      main: readRail(document.querySelector('.window-scrollbar'), root),
    };
    if (gallery) {
      const pane = element.closest('.gallery-page'), scroller = pane.querySelector('.gallery-scroller');
      result.gallery = readRail(pane.querySelector('.gallery-scrollbar'), scroller);
      result.galleryTop = rect(scroller).top; result.galleryRight = rect(pane).right;
    }
    return result;
  }, isGallery);

  const { tolerance, main, gallery } = state;
  const checkRail = (rail, name, top, right) => {
    assert.equal(rail.hidden, !rail.overflow, `${name} track hidden state must follow overflow`);
    assert.equal(rail.visible, rail.overflow, `${name} track visibility must follow overflow`);
    if (!rail.overflow) return null;
    assert(rail.width > rail.thumbWidth && rail.thumbWidth > 0 && rail.thumbHeight > 0 && rail.thumbVisible,
      `${name} track must have a visible thumb and a wider hit target`);
    assertNear(rail.top, top, tolerance, `${name} track top must align`);
    assertNear(rail.right, right, tolerance, `${name} track right edge must align`);
    return rail.resting ? rail : null;
  };
  assertNear(state.barRight, state.viewportRight, tolerance, 'Window bar must reach the viewport right edge');
  assertNear(state.rootWidth, state.viewportRight, tolerance, 'Root must not reserve a native scrollbar gutter');
  return { mainThumb: checkRail(main, 'Window', state.barBottom, state.viewportRight),
    galleryThumb: gallery && checkRail(gallery, 'Gallery', state.galleryTop, state.galleryRight), tolerance };
}

try {
  await cp(fixture, project, { recursive: true });
  await mkdir(screenshots, { recursive: true });
  app = await electron.launch({
    executablePath: resolve(executable),
    args: [`--user-data-dir=${userData}`, project],
    env: {
      ...process.env,
      ...(appImage && { HOME: scratch }),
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
    let mainThumb, galleryThumb, tolerance;
    for (const [route, name, heading, content] of views) {
      stage = `${locale} ${name}`;
      await openView(route);
      await heading.waitFor();
      if (route === 'assets') {
        if (locale === 'en') await inspectGalleryExpansion();
        await page.locator('.gallery-page .gallery-folder').last().scrollIntoViewIfNeeded();
      }
      await content.waitFor();
      if (route === 'assets') await content.scrollIntoViewIfNeeded();
      assert.equal(await page.locator('.work-main:visible .message.failure:visible').count(), 0, 'View rendered an error');
      const output = join(screenshots, `${locale}-${name}.png`);
      await page.screenshot({ path: output, animations: 'disabled', scale: 'css' });
      const scrollbars = await inspectScrollbars(heading, route === 'assets');
      mainThumb ??= scrollbars.mainThumb;
      galleryThumb ??= scrollbars.galleryThumb;
      tolerance = scrollbars.tolerance;
      assertHealthy();
      console.log(`Passed: ${stage} (${output})`);
    }
    stage = `${locale} scrollbar comparison`;
    if (mainThumb && galleryThumb) {
      assertNear(mainThumb.thumbWidth, galleryThumb.thumbWidth, tolerance, 'Scrollbar thumbs must have the same width');
      assertNear(mainThumb.offset, galleryThumb.offset, tolerance, 'Scrollbar thumbs must have the same right offset');
      assert.equal(mainThumb.color, galleryThumb.color, 'Scrollbar thumbs must have the same background');
    } else {
      console.log(`Scrollbar appearance comparison skipped for ${locale}: no two resting overflowing tracks`);
    }
  }
  if (appImage) {
    stage = 'AppImage launch and offline classification';
    await inspectAppImage();
    assertHealthy();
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
