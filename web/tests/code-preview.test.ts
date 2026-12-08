import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FileExtracts } from '@contract';
import { FileOutline } from '../src/features/tree/FileOutline';
import { CodeText } from '../src/shared/CodeText';
import { highlightCode, syntaxRuns } from '../src/shared/syntax';
import { syntaxColors } from '../src/shared/syntaxColors';
import { syntaxLanguage } from '../src/shared/syntaxLanguage';
import { codeMarkup } from '../src/shared/syntaxMarkup';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { CodePreview } = await import('../src/shared/previews');
const { MarkdownPreview } = await import('../src/shared/MarkdownPreview');
css.deregister();

test('syntax follows declared labels, file variants and fence aliases without guessing unknown languages', () => {
  assert.equal(syntaxLanguage('typescript', 'ui/Widget.TSX'), 'tsx');
  assert.equal(syntaxLanguage('css', 'style.scss'), 'scss');
  assert.equal(syntaxLanguage('plaintext', 'tool/Makefile'), 'makefile');
  assert.equal(syntaxLanguage('plaintext', 'operators/example.cpp'), 'cpp');
  assert.equal(syntaxLanguage(' XML '), 'markup');
  assert.equal(syntaxLanguage('C++'), 'cpp');
  assert.equal(syntaxLanguage('mermaid'), null);
  assert.equal(syntaxLanguage('__proto__', 'data.unknown'), null);
});

test('token output is stable across other grammar loads and safely renders source, not HTML', async () => {
  const content = 'const label = "<script>&";';
  const first = syntaxRuns(await highlightCode(content, 'javascript'));
  await Promise.all([highlightCode('<node/>', 'markup'), highlightCode('const name: string = "x";', 'typescript')]);
  const second = syntaxRuns(await highlightCode(content, 'javascript'));
  assert.deepEqual(second, first);
  assert.deepEqual([...second], [0, 5, syntaxColors.indexOf('keyword'), 14, 25, syntaxColors.indexOf('string')]);
  const html = renderToStaticMarkup(createElement(CodeText, { content, highlighted: codeMarkup(content, second) }));
  assert.match(html, /<span class="syntax-string">"&lt;script&gt;&amp;"<\/span>/);
  assert.doesNotMatch(html, /<script>/);
});

test('line marks preserve multi-line comment tokens and share selectable source without line numbers', async () => {
  const content = '/* begins\n   marked\n   ends */\n';
  const runs = syntaxRuns(await highlightCode(content, 'javascript'));
  const text = { path: 'src.js', language: 'javascript', size: content.length, truncated: false, content };
  const render = (line: number) => renderToStaticMarkup(createElement(CodePreview, { text, highlighted: codeMarkup(content, runs), line }));
  const html = render(2);
  assert.deepEqual([...runs], [0, content.length - 1, syntaxColors.indexOf('comment')]);
  assert.match(html, /data-marked="2"/);
  assert.match(html, /<span class="syntax-comment">\/\* begins\n   marked\n   ends \*\/<\/span>/);
  assert.match(html, /class="code-native-source"[^>]*><span[^>]*>\/\* begins\n   marked\n   ends \*\/\n<\/span>/);
  assert.match(render(4), /data-marked="4"/);
  assert.doesNotMatch(render(0), /data-marked/);
  assert.doesNotMatch(render(5), /data-marked/);
});

test('long highlighted source keeps every character and shares multiline tokens between chunks', async () => {
  const content = `/* ${'漢字🙂<tag>&\r\n'.repeat(900)}*/`;
  const tree = await highlightCode(content, 'javascript');
  const { chunks } = codeMarkup(content, syntaxRuns(tree));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.html.startsWith('<span class="syntax-comment">')));
  const restored = chunks.map(chunk => chunk.html.replace(/<[^>]+>/g, '')).join('')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#13;', '\r').replaceAll('&amp;', '&');
  assert.equal(restored, content);
});

test('the maximum file preview keeps highlighting enabled and preserves the target line and gutter', () => {
  const end = '\nconst y = 1';
  const first = 'x'.repeat(512 * 1024 - end.length);
  const text = { path: 'script.ts', language: 'typescript', size: 512 * 1024, content: first + end, truncated: true };
  const html = renderToStaticMarkup(createElement(CodePreview, { text, line: 2 }));
  assert.doesNotMatch(html, /程式碼超過/);
  assert.match(html, /<span class="line-number"[^>]*>1\n2<\/span>/);
  assert.match(html, /data-marked="2"/);
});

test('only a Markdown fence with a supported language gets a highlighting size notice', () => {
  const long = 'x'.repeat(512 * 1024);
  const render = (text: string) => renderToStaticMarkup(createElement(MarkdownPreview, { text, path: 'readme.md', linkHref: assert.fail }));
  assert.match(render(`\`\`\`py\n${long}\n\`\`\``), /程式碼超過 524,288 字元/);
  assert.doesNotMatch(render(`\`\`\`unknown\n${long}\n\`\`\``), /程式碼超過/);
  assert.doesNotMatch(render(`\`${long}\``), /程式碼超過/);
});

test('declarations merge duplicate contributions and link only available lines', () => {
  const origin = { plugin_id: 'outline', revision: '1' };
  const early = { name: 'start', kind: 'function', line: 2, scope: null };
  const late = { name: 'later', kind: null, line: 40, scope: 'module' };
  const unplaced = { name: 'unplaced', kind: null, line: null, scope: null };
  const path = 'internal/script.ts';
  const render = (contributions: FileExtracts['contributions']) => renderToStaticMarkup(createElement(FileOutline, {
    extracts: { path, contributions }, line: 2, lineHref: line => line <= 20 ? `#/tree?line=${line}` : null, onCurrentLine: assert.fail,
  }));
  assert.equal(render([]), '');
  assert.equal(render([{ origin, facets: { format: 'text' }, symbols: [] }]), '');
  const html = render([
    { origin, facets: {}, symbols: [late, early] },
    { origin: { ...origin, plugin_id: 'other' }, facets: {}, symbols: [unplaced, early] },
  ]);
  assert.match(html, /<nav [^>]*aria-label="宣告導覽"/);
  assert.match(html, /<a [^>]*href="#\/tree\?line=2" aria-current="location"><code>start<\/code>/);
  assert.match(html, /<span class="file-outline-symbol"><code>later<\/code><span>module · 第 40 行<\/span>/);
  assert.match(html, /<span class="file-outline-symbol"><code>unplaced<\/code>/);
  assert.equal(html.match(/<code>start<\/code>/g)?.length, 1);
  assert.ok(html.indexOf('>start<') < html.indexOf('>later<'));
});

test('tree source and Markdown keep native selection and copy text when late colours arrive', async t => {
  const { Window } = await import('happy-dom');
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const window = new Window();
  Object.defineProperty(window.HTMLElement.prototype, 'animate', { value: () => ({ cancel() {} }) });
  const bindings = { window, document: window.document, ResizeObserver: window.ResizeObserver, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, bindings);
  t.after(async () => {
    for (const key of Object.keys(bindings)) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    await window.close();
  });
  const mount = window.document.createElement('div');
  window.document.body.append(mount);
  const root = createRoot(mount as unknown as HTMLElement);
  try {
    const content = Array.from({ length: 300 }, (_, i) => `const entry${i} = "${i}";\r\n`).join('');
    const text = { content, size: content.length, path: 'src.ts', language: 'typescript', truncated: false };
    await act(async () => root.render(createElement(CodePreview, { text, line: null })));
    const pre = mount.querySelector('pre')!;
    const native = pre.querySelector('code')!;
    const anchor = native.lastElementChild!.firstChild!;
    assert.equal(native.textContent, content);
    assert.match(anchor.textContent!, /entry299/);
    assert.equal(native.closest('[aria-hidden=true],[inert]'), null);
    const selection = window.getSelection()!;
    const range = window.document.createRange();
    range.setStart(anchor, 6);
    range.setEnd(anchor, 14);
    selection.addRange(range);
    pre.scrollTop = 600;
    const highlighted = codeMarkup(content, syntaxRuns(await highlightCode(content, 'typescript')));
    await act(async () => root.render(createElement(CodePreview, { text, highlighted, line: null, late: true })));
    assert.ok(pre === mount.querySelector('pre') && native === pre.querySelector('code'));
    assert.equal(pre.scrollTop, 600);
    assert.ok(selection.anchorNode === anchor);
    assert.equal(selection.getRangeAt(0).toString(), 'entry256');
    const copy = () => {
      const transfer = new window.DataTransfer();
      pre.dispatchEvent(new window.ClipboardEvent('copy', { clipboardData: transfer, bubbles: true, cancelable: true }));
      return transfer.getData('text/plain');
    };
    assert.equal(copy(), 'entry256');
    pre.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
    assert.equal(copy(), content);
    const fence = (paint: boolean) => createElement('pre', null, createElement(CodeText, { content, className: 'language-ts', late: true, highlighted: paint ? highlighted : null }));
    await act(async () => root.render(fence(false)));
    const fenced = mount.querySelector('code')!;
    const first = fenced.querySelector('.code-fence-native')!.firstElementChild!.firstChild!;
    const last = fenced.querySelector('.code-fence-native')!.lastElementChild!.firstChild!;
    const selected = window.document.createRange();
    selected.setStart(first, 6);
    selected.setEnd(last, 14);
    selection.removeAllRanges();
    selection.addRange(selected);
    const expected = content.slice(6, content.indexOf('entry256') + 'entry256'.length);
    await act(async () => root.render(fence(true)));
    assert.ok(fenced.querySelector('[inert] .syntax-keyword'));
    assert.ok(selection.anchorNode === first && selection.focusNode === last);
    assert.equal(selection.getRangeAt(0).toString(), expected);
  } finally { await act(async () => root.unmount()); }
});
