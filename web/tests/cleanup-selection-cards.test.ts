import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetItem, BulkAssetResult, PlannedItem, ReviewField, SetRef } from '@contract';
import { SelectionBar } from '../src/features/assets/SelectionBar';
import type { SelectionState } from '../src/features/assets/gallerySelection';
import { protectionText } from '../src/shared/protection';

// A static import loads the contact image's CSS before Node's rendering hook is registered.
const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { AssetPlate, PlannedPlate } = await import('../src/features/assets/GalleryPlates');
const { SetMemberCard, SetPlate } = await import('../src/features/assets/SetPlate');
css.deregister();

const reviewFields: ReviewField[] = [{ id: 'keep', label: '保留', protects: true, type: 'bool', protect_label: '已確認保留' }];
const categories = new Map();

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
    collect: unexpected, clear: unexpected, submit: unexpected, dismiss: unexpected, create: unexpected, join: unexpected, expandedForSelection: false }));
}

test('a replaced approval shows the reason for review on its plate', () => {
  const html = renderToStaticMarkup(createElement(AssetPlate, { asset: { ...asset, status: 'in_review', content_changed: true },
    navigation, previewHref, stamp: null, categories, reviewFields, choice: null }));
  assert.match(html, /內容已變，待複核/);
});

test('protected media always expose every reason and keep review links only in browsing mode', () => {
  const make = (picked: boolean | null) => renderToStaticMarkup(createElement(AssetPlate, { asset, navigation, previewHref, stamp: null, categories, reviewFields,
    choice: picked === null ? null : { picked, disabled: false, toggle: unexpected } }));
  for (const html of [make(null), make(false), make(true)]) {
    assert.match(html, /data-selection="lock"/);
    assert.ok(html.includes(`aria-label="受保護：${protectionText(asset.protect, reviewFields)}"`));
    const [description, category] = html.match(/aria-describedby="([^"]+)"/)?.[1].split(' ') ?? [];
    assert.ok(description && html.includes(`id="${description}" class="plate-lock-note">受保護：${protectionText(asset.protect, reviewFields)}`));
    assert.ok(category && html.includes(`class="plate-classification" id="${category}"`));
    assert.match(html, /<img\b/);
  }
  assert.match(make(null), /<a [^>]*href="#\/assets\?path=/);
  assert.match(make(null), /class="plate-expand icon-button" href="#\/assets\?path=art%2Fhero.png&amp;preview=1"/);
  assert.doesNotMatch(make(null), /aria-pressed=/);
  assert.match(make(true), /<button [^>]*data-select-path="art\/hero.png"[^>]*aria-pressed="true"/);
  assert.match(make(false), /aria-pressed="false"/);
  assert.doesNotMatch(make(false), /<a\b/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(AssetPlate, { asset: { ...asset, protect: [] }, navigation, previewHref, choice: null, stamp: null, categories, reviewFields })), /data-selection="lock"/);
});

test('media cards distinguish rule results, different proposals, missing categories, and vision review', () => {
  const labels = new Map([
    ['building', [{ id: 'building', label: '建築' }]],
    ['building/tower', [{ id: 'building', label: '建築' }, { id: 'building/tower', label: '塔樓' }]],
  ]);
  const suggestion = { category: 'building/tower', tags: [], maturity: null, needs_vision: true, reason: '待看圖',
    confidence: 0.6, by: '人員', at: '2026-12-03T12:00:00Z', sha256: null };
  const render = (value: AssetItem) => renderToStaticMarkup(createElement(AssetPlate, {
    asset: value, navigation, previewHref, stamp: null, choice: null, categories: labels, reviewFields,
  }));
  const proposedOnly = render({ ...asset, suggestion });
  assert.equal((proposedOnly.match(/class="plate-category(?:[" ])/g) ?? []).length, 1);
  assert.doesNotMatch(proposedOnly, /未分類/);
  const both = render({ ...asset, category: 'building', category_source: 'rule', suggestion });
  assert.equal((both.match(/class="plate-category(?:[" ])/g) ?? []).length, 2);
  assert.match(both, /class="plate-category"[^>]*><span aria-hidden="true">建築</);
  assert.match(both, /依規則判定/);
  assert.match(both, /class="plate-category plate-suggested" title="建議：建築 › 塔樓"><span aria-hidden="true">建議：塔樓<\/span><span class="visually-hidden">建議：建築 › 塔樓<\/span>/);
  assert.match(both, /class="plate-vision">需看圖/);
  const unchanged = render({ ...asset, category: suggestion.category, suggestion });
  assert.doesNotMatch(unchanged, /plate-suggested/);
  assert.match(unchanged, /class="plate-category" title="建築 › 塔樓"><span aria-hidden="true">塔樓<\/span><span class="visually-hidden">建築 › 塔樓<\/span>/);
  assert.match(unchanged, /需看圖/);
  assert.match(render({ ...asset, category: 'removed', category_unknown: true, suggestion }), /⚠ removed/);
  assert.match(render({ ...asset, suggestion: { ...suggestion, category: null } }), />待確認建議</);
  assert.match(render({ ...asset, category: 'building' }), /class="plate-category"[^>]*><span aria-hidden="true">建築</);
  assert.match(render(asset), /class="plate-category"[^>]*><span aria-hidden="true">未分類</);
});

test('group cards show the proposal label only before confirmation', () => {
  const set: SetRef = { id: 'set-00000001', title: '風車', size: 2, state: 'proposed', role: 'concept', previews: [], kinds: ['image'] };
  const render = (value: SetRef) => renderToStaticMarkup(createElement(SetPlate, {
    set: value, cover: asset, href: '#/assets?set=set-00000001', current: false, rememberOrigin: unexpected,
  }));
  assert.match(render(set), /建議成組/);
  assert.doesNotMatch(render({ ...set, state: 'confirmed' }), /建議成組/);
});

test('even a fulfilled demand remains a disabled, non-navigating demand card during selection', () => {
  const html = renderToStaticMarkup(createElement(PlannedPlate, { plan, navigation, selecting: true, categories }));
  assert.match(html, /<button [^>]*disabled=""[^>]*aria-label="待生需求「夜間渡口」不列入選取"/);
  assert.doesNotMatch(html, /<a\b|data-select-path=/);
  assert.match(renderToStaticMarkup(createElement(PlannedPlate, { plan, navigation, selecting: false, categories })), /<a [^>]*href=/);
});

test('read-only and unwritable keep selection available but disable and explain the basket write', () => {
  const state: SelectionState = { draft: { route: '#/assets', revision: 'r1', paths: new Set([asset.path]), anchor: asset.path }, working: null, notice: null };
  for (const reason of ['唯讀模式，無法加入清理籃。', '型錄無法寫入，無法加入清理籃。']) {
    const html = bar(state, reason);
    assert.match(html, /data-selection="submit"[^>]*disabled=""[^>]*aria-describedby="gallery-selection-hint"/);
    assert.match(html, /data-selection="join-set"[^>]*disabled=""/);
    assert.match(html, /加入清理籃（1）<\/button>/);
    assert.match(html, /data-selection="all"[^>]*>全選目前篩選/);
    assert.doesNotMatch(html, /data-selection="(?:all|clear)"[^>]*disabled=/);
    assert.ok(html.includes(reason));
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
  const props = { item: { ...asset, cleanup: 'to_clean' as const }, href: navigation.href, picked: false, selecting: false, disabled: false, toggle: unexpected };
  const browsing = renderToStaticMarkup(createElement(SetMemberCard, props));
  assert.match(browsing, /<a href="#\/assets\?path=art%2Fhero\.png".+審閱 hero\.png/);
  assert.match(browsing, /role="checkbox" aria-checked="false"/);
  assert.match(browsing, /已在清理籃/);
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
