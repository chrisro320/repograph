import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewFields } from '../src/features/review/ReviewFields';
import { emptyProvenance, fieldsOf } from '../src/features/review/catalog';

const fields = { ...fieldsOf(null), review_note: '保留此草稿', tags: ['A, B'],
  provenance: { ...emptyProvenance, tool: '繪圖板', seed: '000123', steam_ai_disclose: true } };
const unexpectedAction = () => assert.fail('rendering a review must never write');

test('read-only review keeps saved and draft contents accessible in a disabled fieldset', () => {
  const html = renderToStaticMarkup(createElement(ReviewFields, { fields, tagInput: '尚未加入', inferredCategory: '推斷分類',
    disabled: true, dirty: true, inBasket: false, edit: unexpectedAction, save: unexpectedAction }));
  assert.match(html, /<fieldset disabled="">/);
  assert.match(html, /<textarea[^>]*data-review="review_note"[^>]*>保留此草稿<\/textarea>/);
  assert.match(html, /aria-label="移除標籤：A, B"/);
  assert.match(html, /data-review="tags"[^>]*value="尚未加入"/);
  assert.match(html, /規則推斷：推斷分類/);
  for (const key of Object.keys(emptyProvenance)) assert.ok(html.includes(`data-review="${key}"`), key);
  assert.match(html, /data-review="seed"[^>]*value="000123"/);
  assert.match(html, /data-review="steam_ai_disclose"[^>]*checked=""/);
  assert.match(html, /data-review="save"[^>]*disabled=""/);
});
