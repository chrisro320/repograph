import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Cleanup } from '@contract';
import { ReviewBasket } from '../src/features/review/ReviewBasket';
import { protectionText } from '../src/shared/protection';
import { href, parseHash } from '../src/routes';

const base = { value: null as Cleanup | null, inBasket: false, disabled: false, readOnly: false, reason: null, change: assert.fail };
test('review explains all protections and never offers a bypass', () => {
  const reason = protectionText(['used', 'approved', 'field:retained', 'protected_zone'],
    [{ id: 'retained', label: '內部副本', type: 'bool', protects: true, protect_label: '內部副本必須保留' }]);
  const html = renderToStaticMarkup(createElement(ReviewBasket, { ...base, reason }));
  for (const words of ['直接引用', '審閱已通過', '內部副本必須保留', '正式文件區']) assert.ok(html.includes(words));
  assert.match(html, /<option[^>]*value="to_clean"[^>]*disabled="">待清理（加入清理籃）<\/option>/);
  assert.match(html, /<option value="to_archive">待封存<\/option>/);
});
test('adding is a catalog marker, readonly disables it, and existing markers navigate to the basket', () => {
  const render = (overrides: Partial<typeof base>) => renderToStaticMarkup(createElement(ReviewBasket, { ...base, ...overrides }));
  assert.doesNotMatch(render({}), /<select[^>]*disabled=/);
  assert.match(render({}), /不會移動檔案/);
  assert.match(render({ readOnly: true }), /唯讀模式下無法更動清理標記/);
  assert.match(render({ readOnly: true }), /<select[^>]*disabled=""/);
  assert.match(render({ value: 'to_clean', inBasket: true }), /href="#\/cleanup"/);
  assert.match(render({ value: 'to_clean', inBasket: true }), /value="to_clean" selected=""/);
  assert.equal(parseHash(href('cleanup', { tab: 'trash' })).params.get('tab'), 'trash');
});
