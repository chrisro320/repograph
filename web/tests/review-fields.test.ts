import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReviewField } from '@contract';
import { ReviewFields } from '../src/features/review/ReviewFields';
import { emptyProvenance, fieldsOf } from '../src/features/review/catalog';

const fields = { ...fieldsOf(null), review_note: '保留此草稿', tags: ['A, B'],
  provenance: { ...emptyProvenance, tool: '繪圖板', seed: '000123' }, fields: { hold: true, owner: '美術指導' } };
const reviewFields: ReviewField[] = [
  { id: 'hold', label: '保留', type: 'bool', protects: true, protect_label: '已保留' },
  { id: 'owner', label: '審閱者', type: 'text', protects: false, protect_label: '審閱者' },
];
const unexpectedAction = () => assert.fail('rendering a review must never write');

test('read-only review keeps saved and draft contents accessible in a disabled fieldset', () => {
  const html = renderToStaticMarkup(createElement(ReviewFields, { fields, tagInput: '尚未加入', inferredCategory: '推斷分類', storedCategory: null,
    disabled: true, dirty: true, inBasket: false, categories: [], maxLeaf: null, reviewFields, edit: unexpectedAction, save: unexpectedAction }));
  assert.match(html, /<fieldset disabled="">/);
  assert.match(html, /<textarea[^>]*data-review="review_note"[^>]*>保留此草稿<\/textarea>/);
  assert.match(html, /aria-label="移除標籤：A, B"/);
  assert.match(html, /data-review="tags"[^>]*value="尚未加入"/);
  assert.match(html, /審閱類別：推斷分類/);
  for (const key of Object.keys(emptyProvenance)) assert.ok(html.includes(`data-review="${key}"`), key);
  assert.match(html, /data-review="seed"[^>]*value="000123"/);
  assert.match(html, /data-review="field-hold"[^>]*checked=""/);
  assert.match(html, /data-review="field-owner"[^>]*value="美術指導"/);
  assert.match(html, /data-review="save"[^>]*disabled=""/);
});

test('only a stored category offers clear; clearing it explains rule fallback', () => {
  const render = (inferredCategory: string | null, storedCategory: string | null, category: string | null) =>
    renderToStaticMarkup(createElement(ReviewFields, { fields: { ...fields, category }, tagInput: '', inferredCategory, storedCategory,
      disabled: false, dirty: true, inBasket: false, categories: [], maxLeaf: null, reviewFields, edit: unexpectedAction, save: unexpectedAction }));
  assert.doesNotMatch(render('building', null, null), /清除審閱類別/);
  assert.match(render(null, 'building', 'building'), /清除審閱類別.*規則接手判定/);
  assert.match(render(null, 'building', null), /儲存後會改回依規則判定/);
});
