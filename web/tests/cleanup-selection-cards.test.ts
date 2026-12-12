import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetItem, BulkAssetResult, PlannedItem, ReviewField, SetRef } from '@contract';
import { SelectionBar } from '../src/features/assets/SelectionBar';
import type { SelectionState } from '../src/features/assets/gallerySelection';
import { protectionText } from '../src/shared/protection';
import { basketNotice } from '../src/shared/objectBasket';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { AssetPlate, PlannedPlate } = await import('../src/features/assets/GalleryPlates');
const { SetMemberCard, SetPlate } = await import('../src/features/assets/SetPlate');
const { SelectionOutcome } = await import('../src/shared/SelectionOutcome');
css.deregister();

const reviewFields: ReviewField[] = [{ id: 'keep', label: '保留', protects: true, type: 'bool', protect_label: '已確認保留' }];

const asset: AssetItem = { path: 'art/hero.png', name: 'hero.png', kind: 'image', ext: 'png', size: 1542, mtime: '2026-12-03',
  zone: null, width: 100, height: 200, status: 'approved', content_changed: false, category: null, tags: [], cleanup: null, inbound: 4,
  fields: { keep: true }, unit: null, suggestion: null, category_unknown: false, category_source: null, set: null,
  dup_group: null, has_provenance: true, protect: ['approved', 'used', 'field:keep', 'protected_zone'] };
const plan: PlannedItem = { id: 'pl-10203040', title: '夜間渡口', status: 'planned', target_path: 'art/ford.png', category: null,
  fulfilled: true, used_in_hint: '', prompt_brief: '', priority: 'normal', note: '', created_at: '2026-12-03', updated_at: '2026-12-03' };
const unexpected = () => assert.fail('rendering must not write or navigate');
const navigation = { href: '#/assets?quick=art%2Fhero.png', current: false, rememberOrigin: unexpected };

function bar(state: SelectionState, readonlyReason: string | null = null, hasMedia = true) {
  return renderToStaticMarkup(createElement(SelectionBar, { state, readonlyReason, hasMedia, actions: null,
    collect: unexpected, clear: unexpected, exit: createElement('button', { 'data-selection': 'cancel' }, '完成選取') }));
}

test('a replaced approval shows the reason for review on its plate', () => {
  const html = renderToStaticMarkup(createElement(AssetPlate, { asset: { ...asset, status: 'in_review', content_changed: true },
    navigation, stamp: null, reviewFields, choice: null, menu: unexpected }));
  assert.match(html, /aria-label="審閱 hero\.png，內容已變，待複核"/);
  assert.match(html, /title="內容已變，待複核"/);
});

test('protection reasons remain accessible; only selection mode adds the lock and check controls', () => {
  const make = (picked: boolean | null) => renderToStaticMarkup(createElement(AssetPlate, { asset, navigation, stamp: null, reviewFields, menu: unexpected,
    choice: picked === null ? null : { picked, disabled: false, toggle: unexpected } }));
  const reason = `受保護：${protectionText(asset.protect, reviewFields)}`;
  const browsing = make(null);
  assert.ok(browsing.includes(reason));
  assert.match(browsing, /<a [^>]*href="#\/assets\?quick=art%2Fhero\.png"/);
  assert.equal(browsing.match(/<a\b/g)?.length, 1);
  assert.match(browsing, /aria-label="更多操作：hero\.png"/);
  assert.doesNotMatch(browsing, /aria-pressed=|data-selection="lock"/);
  assert.doesNotMatch(browsing, /aria-label="更多操作：hero\.png"[^>]*tabindex="-1"/);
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

test('draggable asset and set cards keep names and protection details without drag descriptions', () => {
  const drag = { start: unexpected, dragging: false };
  const item = renderToStaticMarkup(createElement(AssetPlate, { asset, navigation, stamp: null, choice: null, reviewFields, menu: unexpected, drag }));
  const set: SetRef = { id: 'set-00000001', title: '風車', size: 2, state: 'proposed', role: 'concept', previews: [], kinds: ['image'] };
  const group = renderToStaticMarkup(createElement(SetPlate, { set, cover: asset, href: navigation.href, current: false,
    rememberOrigin: unexpected, memberHref: unexpected, menu: unexpected, drag }));
  const itemLink = item.match(/<a class="plate-link"[^>]*>/)?.[0];
  const groupLink = group.match(/<a class="plate-link"[^>]*>/)?.[0];
  const mosaic = group.match(/<span class="plate-image set-mosaic"[^>]*>/)?.[0];
  assert.ok(itemLink && groupLink && mosaic);
  assert.match(itemLink, /aria-label="審閱 hero\.png，已通過"/);
  assert.match(itemLink, /aria-describedby="[^"]+"/);
  assert.match(groupLink, /aria-label="風車，待核准素材組，1 件可閱"/);
  assert.match(itemLink, /data-pointer-source="true"/);
  assert.match(groupLink, /data-pointer-source="true"/);
  assert.doesNotMatch(itemLink, /aria-description=/);
  assert.doesNotMatch(mosaic, /aria-description=/);
});

test('classification, pending proposals, and their reasons stay off browsing cards', () => {
  const suggestion = { category: 'building/tower', tags: [], maturity: null, needs_vision: true, reason: '待看圖',
    confidence: 0.6, by: '人員', at: '2026-12-03T12:00:00Z', sha256: null };
  for (const value of [asset, { ...asset, suggestion }, { ...asset, category: 'building', category_source: 'rule' as const, suggestion }]) {
    const html = renderToStaticMarkup(createElement(AssetPlate, { asset: value, navigation, stamp: null, choice: null, reviewFields, menu: unexpected }));
    assert.match(html, /plate-name[^>]*>hero\.png/);
    assert.match(html, /class="atlas-status" data-tone="good"/);
    assert.doesNotMatch(html, /依規則判定|待確認建議|未分類|需看圖|待看圖|plate-category|plate-suggested/);
  }
});

test('group cards show their available member count and the number already in the basket', () => {
  const set: SetRef = { id: 'set-00000001', title: '風車', size: 2, state: 'proposed', role: 'concept', previews: [], kinds: ['image'] };
  const render = (value: SetRef, marked: boolean) => renderToStaticMarkup(createElement(SetPlate, {
    set: value, cover: { ...asset, cleanup: marked ? 'to_clean' : null }, href: `${navigation.href}&set=${value.id}`, current: false,
    rememberOrigin: unexpected, memberHref: unexpected, menu: unexpected,
  }));
  assert.match(render(set, true), /href="#\/assets\?quick=art%2Fhero\.png&amp;set=set-00000001"/);
  assert.equal(render(set, true).match(/<a\b/g)?.length, 1);
  assert.match(render(set, true), /待核准素材組 · 1 件可閱/);
  assert.match(render({ ...set, state: 'confirmed' }, true), /class="set-plate-count">素材組 · 1 件可閱/);
  assert.doesNotMatch(render(set, true), /set-more-count/);
  assert.match(render(set, true), /class="atlas-status" data-tone="warm" title="待核准素材組"/);
  assert.match(render(set, true), /清理籃 1 件/);
  assert.doesNotMatch(render(set, false), /set-plate-basket|清理籃 0 件/);
  assert.match(render({ ...set, state: 'confirmed' }, true), /aria-label="更多操作：風車"/);
});

test('even a fulfilled demand remains a disabled, non-navigating demand card during selection', () => {
  const label = '製作需求';
  const html = renderToStaticMarkup(createElement(PlannedPlate, { plan, label, navigation, selecting: true }));
  assert.match(html, /<button [^>]*disabled=""[^>]*aria-label="製作需求「夜間渡口」不列入選取"/);
  assert.doesNotMatch(html, /<a\b|data-select-path=/);
  assert.match(renderToStaticMarkup(createElement(PlannedPlate, { plan, label, navigation, selecting: false })), /<a [^>]*href=/);
});

test('the batch dock is absent until selecting and contains the exit once active', () => {
  const idle: SelectionState = { draft: null, working: null, notice: null };
  assert.equal(bar(idle), '');
  const draft = { route: '#/assets', revision: 'r1', paths: new Set<string>(), anchor: null };
  assert.match(bar({ ...idle, draft }), /<section class="gallery-selection-bar"[^]*data-selection="cancel"[^]*完成選取[^]*<\/section>/);
  assert.doesNotMatch(bar({ ...idle, draft }), /gallery-selection-hint/);
  assert.match(bar({ ...idle, draft }, null, false), /<p id="gallery-selection-hint">[^<]+<\/p>/);
});

test('read-only sessions keep nonwriting selection controls and explain the restriction', () => {
  const state: SelectionState = { draft: { route: '#/assets', revision: 'r1', paths: new Set([asset.path]), anchor: asset.path }, working: null, notice: null };
  for (const reason of ['唯讀模式，無法加入清理籃。', '型錄無法寫入，無法加入清理籃。']) {
    const html = bar(state, reason);
    assert.match(html, /role="status">已選 1 件<\/strong>/);
    assert.match(html, /data-selection="all"[^>]*>全選結果<\/button>/);
    assert.doesNotMatch(html, /data-selection="(?:all|clear)"[^>]*disabled=/);
    assert.ok(html.match(/<p id="gallery-selection-hint">([^]*?)<\/p>/)?.[1].endsWith(reason));
  }
});

test('member cards retain their review link until selecting and identify files in the basket', () => {
  const props = { item: { ...asset, cleanup: 'to_clean' as const }, caption: '概念圖 v1', href: `${navigation.href}&set=set-00000001`, picked: false, selecting: false, disabled: false, toggle: unexpected, preview: unexpected, onFollow: unexpected, open: unexpected };
  const browsing = renderToStaticMarkup(createElement(SetMemberCard, props));
  assert.match(browsing, /<a href="#\/assets\?quick=art%2Fhero\.png&amp;set=set-00000001".+審閱 hero\.png/);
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

test('partial receipt reports both counts and every rejected path with its reasons and clickable evidence, plus a basket deep link', async () => {
  const none = { hard: [], hard_total: 0, soft: [], soft_total: 0, via_dir: 0 };
  const result: BulkAssetResult = { updated: ['art/draft.png'], rejected: [
    { path: 'art/hero.png', zone: 'art', role: 'production', reasons: ['used', 'approved'],
      evidence: { ...none, hard: [{ from: 'scenes/town.tscn', line: 5, kind: 'pattern:godot', source: 'official' }], hard_total: 1 } },
    { path: 'release/key.png', zone: 'release', role: 'production', reasons: ['protected_zone', 'field:keep'], evidence: none },
  ] };
  const admitted: string[][] = [];
  const notice = basketNotice(result, false, true, reviewFields, async paths => { admitted.push(paths); });
  const html = renderToStaticMarkup(createElement(SelectionOutcome, { outcome: notice.basket! }));
  assert.match(html, /data-selection="outcome"/);
  assert.equal(notice.message, '已加入清理籃 1 件；未加入 2 件');
  for (const { path, reasons } of result.rejected) {
    assert.ok(html.includes(`data-selection-rejected="${path}"><code>${path}</code><span>${protectionText(reasons, reviewFields)}。`));
  }
  assert.match(html, /<a href="#\/tree\?[^"]*"[^>]*><code>scenes\/town\.tscn:5<\/code><\/a>/);
  assert.match(html, /正式引用 1 處 · 移走會斷鏈/);
  assert.match(html, /無正式引用 · 僅分區保護/);
  assert.match(html, /看過證據，仍要加入這 2 件/);
  assert.match(html, /其中有 1 處正式引用/);
  await notice.basket!.admit!(result.rejected.map(item => item.path));
  assert.deepEqual(admitted, [['art/hero.png', 'release/key.png']]);
  assert.equal(notice.queueHref, '#/cleanup');
  assert.equal(notice.undoable, true);
});
