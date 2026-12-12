import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { register, registerHooks } from 'node:module';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window, type HTMLDivElement } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MarkdownPreview as Preview } from '../src/shared/MarkdownPreview';
import type AssistantMarkdown from '../src/features/assistant/AssistantMarkdown';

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
  config: { themeVariables: { primaryColor: '' }, securityLevel: '', htmlLabels: true, maxEdges: 0 },
  initialize(config: typeof this.config) { this.config = config; },
  async render(_id: string, source: string) {
    draws.push(source);
    if (source.includes('!broken')) throw new Error('No diagram');
    const width = source.includes('!wide') ? 1800 : 200;
    const label = source.includes('!html') ? '<foreignObject><div>Title</div></foreignObject>' : '<title>閱讀步驟</title>';
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${_id}" viewBox="0 0 ${width} 80">${label}<rect width="${width}" height="80" fill="${this.config.themeVariables.primaryColor}" /></svg>` };
  },
};
const mockedMermaid = `data:text/javascript,${encodeURIComponent('globalThis.markdownTestMermaidLoad(); export default globalThis.markdownTestMermaid;')}`;
const mermaidResolver = `data:text/javascript,${encodeURIComponent(`export function resolve(specifier, context, next) {
  if (specifier === 'mermaid') return { url: ${JSON.stringify(mockedMermaid)}, shortCircuit: true };
  return next(specifier, context);
}`)}`;
let preview: typeof Preview;
let assistant: typeof AssistantMarkdown;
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
  assistant = (await import('../src/features/assistant/AssistantMarkdown')).default;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  mount?.remove();
});

async function show(text: string, surface: 'document' | 'assistant' = 'document', streaming = false) {
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  await act(async () => root?.render(surface === 'assistant' ? createElement(assistant, { text, streaming })
    : createElement(preview, { text, path: 'notes.md', linkHref: path => `#${path}` })));
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 20 && !condition(); attempt++) await act(async () => {
    await setImmediate();
    await window.happyDOM.whenAsyncComplete();
  });
  assert.ok(condition(), mount.innerHTML);
}

for (const surface of ['document', 'assistant'] as const) {
  test(`${surface} parses CJK emphasis and bare breaks without rewriting code, escapes, or links`, async () => {
    const phrase = '極具黏性的**「四拍呼吸長線循環」**：';
    const literal = phrase + '<br>';
    const url = 'https://example.org/**raw**?mode=1';
    await show([
      '# 標題', phrase, '遇到*（註解）*後', '- [x] 完成', '---',
      '| 名稱 | 狀態 |\n|---|---|\n| 前**「測試」**後 | 甲<br>乙<br/>丙<br />丁 |',
      `\`${literal}\` \\<br> &lt;br&gt;`, '```text\n' + literal + '\n```',
      `前<br id="bad">中<br onclick="bad()"/>後<img src="x"><b>文字</b> [網址](${url}) [文件](guide.md) [拒絕](javascript:bad)`,
      '<script>alert(1)</script>',
    ].join('\n\n'), surface);
    assert.equal(mount.querySelector('.markdown h1')?.textContent, '標題');
    assert.equal(mount.querySelector('p strong')?.textContent, '「四拍呼吸長線循環」');
    assert.equal(mount.querySelector('p em')?.textContent, '（註解）');
    assert.equal(mount.querySelector('td strong')?.textContent, '「測試」');
    assert.ok(mount.querySelector('li.task-list-item input[disabled]'));
    assert.ok(mount.querySelector('hr'));
    assert.equal(mount.querySelectorAll('br').length, 3);
    assert.equal(mount.querySelectorAll('td br').length, 3);
    assert.equal(mount.querySelector('code')?.textContent, literal);
    assert.equal(mount.querySelector('pre code')?.textContent, literal + '\n');
    assert.equal(mount.querySelector('script, img, b, [onclick], #bad, a[href^="javascript:"]'), null);
    assert.equal(mount.querySelector('a')?.getAttribute('href'), url);
    assert.equal(mount.querySelector('a')?.getAttribute('rel'), 'noreferrer');
    assert.equal(!!mount.querySelector('a[href="#guide.md"]'), surface === 'document');
  });
}

test('standalone break lines do not consume subsequent Markdown as a raw HTML block', async () => {
  await show('<br>\n<br/>\n<br />\n## 內容\n\n前\n<br>\n後\n\n    <br>\n\n<div>\n<br>\n</div>');
  assert.equal(mount.querySelectorAll('br').length, 4);
  assert.equal(mount.querySelector('h2')?.textContent, '內容');
  assert.equal(mount.querySelector('p br')?.parentElement?.textContent?.trim(), '前\n\n後');
  assert.equal(mount.querySelector('pre code')?.textContent, '<br>\n');
});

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
    assert.equal(mount.querySelector('[role=img]')?.getAttribute('aria-label'), '閱讀步驟');
    assert.equal(mount.querySelector('button'), null);
    assert.equal(renderer.config.securityLevel, 'strict');
    assert.equal(renderer.config.htmlLabels, false);
    assert.equal(renderer.config.maxEdges, 150);
    const paper = mount.querySelector('[data-diagram-theme=paper]')!.getAttribute('src')!;
    const stone = mount.querySelector('[data-diagram-theme=stone]')!.getAttribute('src')!;
    assert.match(await resolveObjectURL(paper)!.text(), /#f2e0d8/);
    assert.match(await resolveObjectURL(stone)!.text(), /#3b2d2c/);
    assert.equal(draws.at(-1), source);
  } finally { style.remove(); }
});

test('a wide assistant diagram waits for the stream, then reuses both image URLs in the focusable dialog', async () => {
  const count = draws.length;
  const text = '```mermaid\nflowchart LR\n A --> B[!wide]\n```\n\n![image](https://example.org/blocked.png)';
  await show(text, 'assistant', true);
  assert.match(mount.querySelector('pre code')?.textContent ?? '', /!wide/);
  assert.equal(draws.length, count);
  assert.equal(mount.querySelector('img'), null);

  await act(async () => root?.render(createElement(assistant, { text, streaming: false })));
  await settle(() => mount.querySelectorAll('.markdown-mermaid img').length === 2);
  const scroller = mount.querySelector('.markdown-mermaid-scroll')!;
  Object.defineProperties(scroller, { clientWidth: { value: 300 }, scrollWidth: { value: 1800 } });
  await act(async () => { for (const measure of measurements) measure(); });
  assert.equal(scroller.getAttribute('tabindex'), '0');
  assert.equal(scroller.getAttribute('aria-label'), '閱讀步驟，可捲動');
  assert.equal(scroller.querySelector('img')?.getAttribute('width'), '1800');
  const trigger = mount.querySelector('button')!;
  await act(async () => trigger.click());
  const dialog = mount.querySelector('dialog[open]')!;
  assert.equal(dialog.querySelector('h2')?.textContent, '圖表寬讀');
  assert.equal(dialog.querySelector('.markdown-mermaid-wide')?.getAttribute('tabindex'), '0');
  assert.deepEqual([...dialog.querySelectorAll('img')].map(img => img.src), [...scroller.querySelectorAll('img')].map(img => img.src));
  assert.equal(mount.querySelector('[id^="repograph-mermaid-"]'), null);
  await act(async () => root?.render(createElement(assistant, { text: text + '\n\n完成' })));
  assert.ok(dialog === mount.querySelector('dialog[open]'));
  assert.equal(draws.length, count + 2);
  await act(async () => dialog.querySelector('button')!.click());
  assert.equal(mount.querySelector('dialog[open]'), null);
  assert.ok(document.activeElement === trigger);
});

test('a renderer returning HTML labels falls back to source', async () => {
  await show('```mermaid\nflowchart LR\n A --> B[!html]\n```');
  await settle(() => !!mount.querySelector('pre .language-mermaid'));
  assert.equal(mount.querySelector('img, foreignObject'), null);
});

test('a Mermaid rendering failure shows the original source with a localized message', async () => {
  const source = '!broken <literal>';
  await show('```mermaid\n' + source + '\n```');
  await settle(() => !!mount.querySelector('pre .language-mermaid'));
  assert.match(mount.querySelector('[role=status]')?.textContent ?? '', /無法繪製 Mermaid 圖表/);
  assert.equal(mount.querySelector('pre code')?.textContent, source);
  assert.equal(mount.querySelector('img, literal'), null);
});
