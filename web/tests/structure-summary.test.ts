import assert from 'node:assert/strict';
import test from 'node:test';
import type { StructureNode, StructureTruncation } from '@contract';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { href } from '../src/routes';
import { StructureSummary } from '../src/shared/StructureSummary';


function render(root: StructureNode, flags: Partial<StructureTruncation> = {}) {
  return renderToStaticMarkup(createElement(StructureSummary, {
    root, pathHref: path => href('tree', { path }),
    truncated: { input: false, depth: false, nodes: false, links: false, parser: false, ...flags },
  }));
}

test('summary links only resolved values and escapes raw keys and text', () => {
  const html = render({ kind: 'object', count: 3, entries: [
    { key: '<name>', value: { kind: 'string', value: '<literal>', paths: [] } },
    { key: 'selected', value: { kind: 'string', value: './logo.svg', paths: ['資料 #1/logo.svg'] } },
    { key: 'members', value: { kind: 'string', value: 'folders/*', paths: ['folders/a', 'folders/b'] } },
  ] });
  assert.match(html, /&lt;name&gt;.*&lt;literal&gt;/);
  assert.doesNotMatch(html, /<a[^>]*>&lt;literal&gt;/);
  assert.match(html, /href="#\/tree\?path=%E8%B3%87%E6%96%99\+%231%2Flogo.svg"[^>]*>\.\/logo.svg<\/a>/);
  assert.match(html, /folders\/\*.*href="#\/tree\?path=folders%2Fa"[^>]*>folders\/a<\/a>.*href="#\/tree\?path=folders%2Fb"/);
});

test('long collections start collapsed and capped counts explain what is missing', () => {
  const html = render({ kind: 'object', count: 2, entries: [
    { key: 'items', value: { kind: 'array', count: 50, items: [{ kind: 'number', value: '9007199254740993' }] } },
    { key: 'deep', value: { kind: 'object', count: 3, entries: [] } },
  ] }, { nodes: true, depth: true, links: true });
  assert.match(html, /<details open=""><summary>.*摘要內容/);
  assert.match(html, /<details><summary>.*>items<.*列表・50 項/);
  assert.match(html, /<code class="structure-value">9007199254740993<\/code>/);
  assert.match(html, /另有 49 項未顯示/);
  assert.match(html, /物件・3 項.*未展開內容/);
  assert.match(html, /摘要只顯示部分內容/);
  assert.match(html, /只顯示部分符合的專案路徑/);
});
