import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetItem, BulkAssetResult, PlannedItem, ReviewField, SetRef } from '@contract';
import { SelectionBar } from '../src/features/assets/SelectionBar';
import type { SelectionState } from '../src/features/assets/gallerySelection';
import { protectionText } from '../src/shared/protection';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { AssetPlate, PlannedPlate } = await import('../src/features/assets/GalleryPlates');
const { SetMemberCard, SetPlate } = await import('../src/features/assets/SetPlate');
css.deregister();

const reviewFields: ReviewField[] = [{ id: 'keep', label: '保留', protects: true, type: 'bool', protect_label: '已確認保留' }];

const asset: AssetItem = { path: 'art/hero.png', name: 'hero.png', kind: 'image', ext: 'png', size: 1542, mtime: '2026-12-03',
  zone: null, width: 100, height: 200, status: 'approved', content_changed: false, category: null, tags: [], cleanup: null, inbound: 4,
  fields: { keep: true }, unit: null, suggestion: null, category_unknown: false, category_source: null, set: null,
  dup_group: null, has_provenance: true, protect: ['approved', 'used', 'field:keep', 'protected_zone'] };
const plan: PlannedItem = { id: 'pl-10203040', title: '夜間渡口', status: 'planned', target_path: 'art/ford.png', category: null,
  fulfilled: true, used_in_hint: '', prompt_brief: '', priority: 'normal', note: '', created_at: '2026-12-03', updated_at: '2026-12-03' };
const unexpected = () => assert.fail('rendering must not write or navigate');
const navigation = { href: '#/assets?path=art%2Fhero.png', current: false, rememberOrigin: unexpected };
const previewHref = `${navigation.href}&preview=1`;

function bar(state: SelectionState, readonlyReason: string | null = null) {
  return renderToStaticMarkup(createElement(SelectionBar, { state, readonlyReason, hasMedia: true, reviewFields,
    collect: unexpected, clear: unexpected, submit: unexpected, dismiss: unexpected, create: unexpected, join: unexpected, move: null }));
}

test('a replaced approval shows the reason for review on its plate', () => {
  const html = renderToStaticMarkup(createElement(AssetPlate, { asset: { ...asset, status: 'in_review', content_changed: true },
    navigation, previewHref, stamp: null, reviewFields, choice: null }));
  assert.match(html, /內容已變，待複核/);
});

test('protection reasons remain accessible; only selection mode adds the lock and check controls', () => {
  const make = (picked: boolean | null) => renderToStaticMarkup(createElement(AssetPlate, { asset, navigation, previewHref, stamp: null, reviewFields,
    choice: picked === null ? null : { picked, disabled: false, toggle: unexpected } }));
  const reason = `受保護：${protectionText(asset.protect, reviewFields)}`;
  const browsing = make(null);
  assert.ok(browsing.includes(reason));
  assert.match(browsing, /<a [^>]*href="#\/assets\?path=/);
  assert.match(browsing, /aria-label="快看 hero\.png"/);
  assert.doesNotMatch(browsing, /aria-pressed=|data-selection="lock"/);
  for (const picked of [false, true]) {
    const html = make(picked);
    assert.match(html, /data-selection="lock"/);
    assert.ok(html.includes(`aria-label="${reason}"`));
    const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(id && html.includes(`id="${id}" class="plate-lock-note">${reason}`));
    assert.ok(html.includes(`aria-pressed="${picked}"`));
    assert.match(html, /<img\b/);
    assert.doesNotMatch(html, /<a\b/);
  }
});

test('classification, pending proposals, and their reasons stay off browsing cards', () => {
  const suggestion = { category: 'building/tower', tags: [], maturity: null, needs_vision: true, reason: '待看圖',
    confidence: 0.6, by: '人員', at: '2026-12-03T12:00:00Z', sha256: null };
  for (const value of [asset, { ...asset, suggestion }, { ...asset, category: 'building', category_source: 'rule' as const, suggestion }]) {
    const html = renderToStaticMarkup(createElement(AssetPlate, { asset: value, navigation, previewHref, stamp: null, choice: null, reviewFields }));
    assert.match(html, /plate-name[^>]*>hero\.png/);
    assert.match(html, /class="atlas-status" data-tone="good"/);
    assert.doesNotMatch(html, /依規則判定|待確認建議|未分類|需看圖|待看圖|plate-category|plate-suggested/);
  }
});

test('group cards offer quick preview and enable approval only for writable proposed sets', () => {
  const set: SetRef = { id: 'set-00000001', title: '風車', size: 2, state: 'proposed', role: 'concept', previews: [], kinds: ['image'] };
  const render = (value: SetRef, writable: boolean) => renderToStaticMarkup(createElement(SetPlate, {
    set: value, cover: asset, href: '#/assets?set=set-00000001', previewHref, current: false, rememberOrigin: unexpected, approve: writable ? unexpected : undefined,
    menu: unexpected,
  }));
  assert.match(render(set, true), /aria-label="快看 風車"/);
  assert.match(render(set, true), /待核准素材組 · 1 件可閱/);
  assert.match(render({ ...set, state: 'confirmed' }, true), /class="set-plate-count">素材組 · 1 件可閱/);
  assert.doesNotMatch(render(set, true), /set-more-count/);
  assert.match(render(set, true), /class="atlas-status" data-tone="warm" title="待核准素材組"/);
  assert.match(render(set, true), /<button\b(?![^>]* disabled=)[^>]* aria-label="整套核准 風車"/);
  assert.match(render(set, false), /<button\b[^>]* disabled=""[^>]* aria-label="整套核准 風車"/);
  assert.doesNotMatch(render({ ...set, state: 'confirmed' }, true), /aria-label="(?:整套核准|已核准) 風車"/);
});

test('even a fulfilled demand remains a disabled, non-navigating demand card during selection', () => {
  const html = renderToStaticMarkup(createElement(PlannedPlate, { plan, navigation, selecting: true }));
  assert.match(html, /<button [^>]*disabled=""[^>]*aria-label="待生需求「夜間渡口」不列入選取"/);
  assert.doesNotMatch(html, /<a\b|data-select-path=/);
  assert.match(renderToStaticMarkup(createElement(PlannedPlate, { plan, navigation, selecting: false })), /<a [^>]*href=/);
});

test('read-only and unwritable keep selection available but disable and explain the basket write', () => {
  const state: SelectionState = { draft: { route: '#/assets', revision: 'r1', paths: new Set([asset.path]), anchor: asset.path }, working: null, notice: null };
  for (const reason of ['唯讀模式，無法加入清理籃。', '型錄無法寫入，無法加入清理籃。']) {
    const html = bar(state, reason);
    assert.match(html, /<button [^>]*data-selection="submit"[^>]*disabled=""[^>]*aria-describedby="gallery-selection-hint">(?:<svg\b.*?<\/svg>)?加入清理籃<\/button>/);
    assert.match(html, /data-selection="join-set"[^>]*disabled=""/);
    assert.match(html, /role="status">已選 1 件<\/strong>/);
    assert.match(html, /data-selection="all"[^>]*>全選結果<\/button>/);
    assert.doesNotMatch(html, /data-selection="(?:all|clear)"[^>]*disabled=/);
    assert.ok(html.match(/<p id="gallery-selection-hint">([^]*?)<\/p>/)?.[1].endsWith(reason));
  }
});

test('joining an existing set requires a selected file, not the minimum for creating a set', () => {
  const draft = { route: '#/assets', revision: 'r1', paths: new Set([asset.path]), anchor: asset.path };
  const state: SelectionState = { draft, working: null, notice: null };
  const html = bar(state);
  assert.match(html, /data-selection="join-set"[^>]*>.*加入素材組…<\/button>/);
  assert.doesNotMatch(html, /data-selection="join-set"[^>]*disabled=/);
  assert.match(html, /<button [^>]*disabled=""[^>]*aria-describedby="gallery-selection-hint"[^>]*>[^<]*(?:<svg\b.*?<\/svg>)?組成一組<\/button>/);
  assert.match(bar({ ...state, draft: { ...draft, paths: new Set() } }), /data-selection="join-set"[^>]*disabled=""/);
});

test('member cards retain their review link until selecting and identify files in the basket', () => {
  const props = { item: { ...asset, cleanup: 'to_clean' as const }, caption: '概念圖 v1', href: navigation.href, picked: false, selecting: false, disabled: false, toggle: unexpected, preview: unexpected };
  const browsing = renderToStaticMarkup(createElement(SetMemberCard, props));
  assert.match(browsing, /<a href="#\/assets\?path=art%2Fhero\.png".+審閱 hero\.png/);
  assert.match(browsing, /role="checkbox" aria-checked="false"/);
  assert.match(browsing, /已在清理籃/);
  assert.match(browsing, /概念圖 v1/);
  assert.match(browsing, /class="member-fullname"[^>]*>hero\.png/);
  const selected = renderToStaticMarkup(createElement(SetMemberCard, { ...props, picked: true, selecting: true }));
  assert.match(selected, /<a role="button".+aria-pressed="true"/);
  assert.match(selected, /role="checkbox" aria-checked="true"/);
  assert.doesNotMatch(selected, /href=/);
});

test('cleanup rejection reasons explain protections and fall back to the field label or ID', () => {
  assert.equal(protectionText(['used', 'protected_zone', 'approved', 'field:keep', 'field:historic', 'field:gone'], [
    ...reviewFields, { id: 'historic', label: '典藏', protects: true, type: 'bool' },
  ]), '有正式內容直接引用這個檔案；位於正式文件區、正式素材或程式工程分區；審閱已通過；已確認保留；典藏；欄位 gone 啟用了保護');
});

test('partial receipt reports both counts and every rejected path with all its server reasons, plus a basket deep link', () => {
  const result: BulkAssetResult = { updated: ['art/draft.png'], rejected: [
    { path: 'art/hero.png', reasons: ['used', 'approved'] }, { path: 'release/key.png', reasons: ['protected_zone', 'field:keep'] },
  ] };
  const html = bar({ draft: null, working: null, notice: { kind: 'result', result } });
  assert.match(html, /data-selection="outcome"/);
  assert.match(html, /已列入清理籃 1 件；未加入 2 件/);
  for (const { path, reasons } of result.rejected) {
    assert.ok(html.includes(`data-selection-rejected="${path}"><code>${path}</code><span>${protectionText(reasons, reviewFields)}</span>`));
  }
  assert.match(html, /href="#\/cleanup"/);
  assert.doesNotMatch(html, /data-selection="submit"/);
});
