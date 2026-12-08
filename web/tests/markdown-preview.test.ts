import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { register, registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MarkdownPreview as Preview } from '../src/shared/MarkdownPreview';

const window = new Window({ url: 'http://127.0.0.1/' });
const document = window.document;
const measurements = new Set<() => void>();
class ResizeObserver {
  constructor(private readonly measure: () => void) { measurements.add(measure); }
  observe() {}
  disconnect() { measurements.delete(this.measure); }
}

let mermaidLoads = 0;
const draws: string[] = [];
const renderer = {
  config: { themeVariables: { primaryColor: '' } },
  initialize(config: typeof this.config) { this.config = config; },
  async render(_id: string, source: string) {
    draws.push(source);
    if (source.includes('!broken')) throw new Error('No diagram');
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80"><title>閱讀步驟</title><rect width="200" height="80" fill="${this.config.themeVariables.primaryColor}" /></svg>` };
  },
};
const mockedMermaid = `data:text/javascript,${encodeURIComponent('globalThis.markdownTestMermaidLoad(); export default globalThis.markdownTestMermaid;')}`;
const mermaidResolver = `data:text/javascript,${encodeURIComponent(`export function resolve(specifier, context, next) {
  if (specifier === 'mermaid') return { url: ${JSON.stringify(mockedMermaid)}, shortCircuit: true };
  return next(specifier, context);
}`)}`;
let preview: typeof Preview;
let root: Root | undefined;
let mount: HTMLDivElement;

before(async () => {
  Object.assign(globalThis, {
    window, document, ResizeObserver, markdownTestMermaid: renderer, IS_REACT_ACT_ENVIRONMENT: true,
    markdownTestMermaidLoad: () => { mermaidLoads++; },
    HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, NodeFilter: window.NodeFilter,
    DOMParser: window.DOMParser, getComputedStyle: window.getComputedStyle.bind(window),
    CSS: window.CSS, requestAnimationFrame: window.requestAnimationFrame.bind(window),
  });
  Object.defineProperties(window.HTMLElement.prototype, {
    getAnimations: { value: () => [] },
    showPopover: { value: () => {} },
  });
  register(mermaidResolver, import.meta.url);
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
    },
  });
  after(() => { hooks.deregister(); return window.close(); });
  preview = (await import('../src/shared/MarkdownPreview')).MarkdownPreview;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
});

async function show(text: string) {
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(createElement(preview, { text, path: 'notes.md', linkHref: path => `#${path}` })));
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 20 && !condition(); attempt++) await act(async () => {
    await setImmediate();
    await window.happyDOM.whenAsyncComplete();
  });
  assert.ok(condition(), mount.innerHTML);
}

test('wide reading is offered only when the inline table overflows, and presents the whole table in a dialog', async () => {
  await show('| 項目 | 說明 |\n|---|---|\n| *第一列* | [參考](guide.md) |\n| 最後一列 | 完整內容 |');
  assert.equal(mount.querySelector('button'), null);
  const scroller = mount.querySelector('.markdown-table-scroll')!;
  Object.defineProperties(scroller, { clientWidth: { value: 300 }, scrollWidth: { value: 800, configurable: true } });
  await act(async () => { for (const measure of measurements) measure(); });
  const trigger = mount.querySelector('button')!;
  assert.equal(trigger.textContent, '寬讀');
  assert.equal(scroller.getAttribute('tabindex'), '0');

  await act(async () => trigger.click());
  const dialog = mount.querySelector('dialog')!;
  assert.equal(dialog.open, true);
  assert.deepEqual([...dialog.querySelectorAll('table thead th')].map(cell => cell.textContent), ['項目', '說明']);
  assert.deepEqual([...dialog.querySelectorAll('table tbody tr')].map(row => row.textContent?.replace(/\s/g, '')), ['第一列參考', '最後一列完整內容']);
  assert.equal(dialog.querySelector('td em')?.textContent, '第一列');
  assert.equal(dialog.querySelector('td a')?.getAttribute('href'), '#guide.md');

  dialog.querySelector('button')!.focus();
  await act(async () => { dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  assert.equal(mount.querySelector('dialog[open]'), null);
  assert.ok(document.activeElement === trigger, 'closing returns focus to the wide-reading button');

  Object.defineProperty(scroller, 'scrollWidth', { value: 300 });
  await act(async () => { for (const measure of measurements) measure(); });
  assert.equal(mount.querySelector('button'), null);
  assert.equal(scroller.hasAttribute('tabindex'), false);
});

test('inline text and other fenced languages do not fetch Mermaid; oversized fences expose their source without rendering', async () => {
  const large = 'flowchart LR\n' + 'A'.repeat(16_000);
  await show('`mermaid`\n\n```text\nmermaid\n```\n\n```mermaid\n' + large + '\n```');
  assert.equal(mermaidLoads, 0);
  assert.equal(mount.querySelector('pre .language-text')?.textContent, 'mermaid\n');
  assert.match(mount.querySelector('[role=status]')?.textContent ?? '', /太大/);
  assert.equal(mount.querySelector('pre .language-mermaid')?.textContent, large);
});

test('changing only link routing preserves the open wide table and already-rendered diagram', async () => {
  const text = '| 項目 |\n|---|\n| [參考](guide.md) |\n\n```mermaid\nflowchart LR\n  A --> B\n```';
  await show(text);
  const scroller = mount.querySelector('.markdown-table-scroll')!;
  Object.defineProperties(scroller, { clientWidth: { value: 300 }, scrollWidth: { value: 800 } });
  await act(async () => { for (const measure of measurements) measure(); });
  await act(async () => mount.querySelector('button')!.click());
  await settle(() => mount.querySelectorAll('.markdown-mermaid img').length === 2);
  const dialog = mount.querySelector('dialog[open]');
  assert.ok(dialog);
  const diagram = mount.querySelector('.markdown-mermaid img')?.getAttribute('src');
  const drawCount = draws.length;

  await act(async () => {
    root?.render(createElement(preview, { text, path: 'notes.md', linkHref: path => `#/docs?path=${path}` }));
    await setImmediate();
  });
  assert.ok(dialog === mount.querySelector('dialog[open]'), 'the original wide table remains open');
  assert.equal(dialog.querySelector('a')?.getAttribute('href'), '#/docs?path=guide.md');
  assert.equal(mount.querySelector('.markdown-mermaid img')?.getAttribute('src'), diagram);
  assert.equal(draws.length, drawCount);
});

test('wide table footnotes keep unique inline ids and close the dialog before focusing the note', async () => {
  await show('| 項目 |\n|---|\n| 記錄[^note] |\n\n[^note]: 註腳內容。');
  const scroller = mount.querySelector('.markdown-table-scroll')!;
  Object.defineProperties(scroller, { clientWidth: { value: 300 }, scrollWidth: { value: 800 } });
  await act(async () => { for (const measure of measurements) measure(); });
  await act(async () => mount.querySelector('button')!.click());
  const dialog = mount.querySelector('dialog[open]')!;
  const inline = scroller.querySelector('a[data-footnote-ref]')!;
  const wide = dialog.querySelector('a[data-footnote-ref]')!;
  assert.match(inline.id, /^user-content-fnref-/);
  assert.equal(wide.hasAttribute('id'), false);
  assert.equal(mount.querySelectorAll(`[id="${inline.id}"]`).length, 1);
  const note = mount.querySelector('li[id^="user-content-fn-"]')!;
  await act(async () => wide.click());
  await settle(() => document.activeElement === note);
  assert.equal(mount.querySelector('dialog[open]'), null);
  await act(async () => note.querySelector('a[data-footnote-backref]')!.click());
  await settle(() => document.activeElement === inline);
});

test('a Mermaid fence prepares both color variants in place with one accessible image description', async () => {
  const source = 'flowchart LR\n  A --> B';
  const style = document.createElement('style');
  style.textContent = '.theme-scope[data-theme="paper"] { --accent-wash: #f2e0d8; } .theme-scope[data-theme="stone"] { --accent-wash: #3b2d2c; }';
  document.head.append(style);
  try {
    await show('# 閱讀指南\n\n```mermaid\n' + source + '\n```');
    await settle(() => mount.querySelectorAll('img').length === 2);
    assert.equal(mount.querySelector('[role=img]')?.getAttribute('aria-label'), '閱讀步驟，可捲動');
    const paper = mount.querySelector('[data-diagram-theme=paper]')!.getAttribute('src')!;
    const stone = mount.querySelector('[data-diagram-theme=stone]')!.getAttribute('src')!;
    assert.match(await resolveObjectURL(paper)!.text(), /#f2e0d8/);
    assert.match(await resolveObjectURL(stone)!.text(), /#3b2d2c/);
    assert.equal(draws.at(-1), source);
  } finally { style.remove(); }
});

test('a Mermaid rendering failure shows the original source with a localized message', async () => {
  const source = '!broken <literal>';
  await show('```mermaid\n' + source + '\n```');
  await settle(() => !!mount.querySelector('pre .language-mermaid'));
  assert.match(mount.querySelector('[role=status]')?.textContent ?? '', /無法繪製 Mermaid 圖表/);
  assert.equal(mount.querySelector('pre code')?.textContent, source);
  assert.equal(mount.querySelector('img, literal'), null);
});
