import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Taxonomy } from '@contract';
import { GalleryTags } from '../src/features/assets/GalleryFilters';
import { CategoryBreadcrumb, categoryUrl, GalleryCategoryRail, suggestionUrl } from '../src/features/assets/GalleryTaxonomy';
import { parseHash } from '../src/routes/index';
import { activeFilters, galleryRequest, readQuery } from '../src/features/assets/galleryQuery';
import { adjacentAssetChanges, deferFilterEdit, galleryUrl } from '../src/features/assets/galleryRoutes';

const route = '#/assets?q=hero&sort=-mtime';

test('the gallery collapses sets and hides archived files by default without counting either as a filter', () => {
  const initial = readQuery(new URLSearchParams());
  assert.equal(initial.sets, 'collapse');
  assert.deepEqual(activeFilters(initial), []);
  assert.ok(galleryRequest(initial, false).status?.includes('unreviewed'));
  assert.ok(!galleryRequest(initial, false).status?.includes('archived'));
  assert.deepEqual(galleryRequest(initial, true).status, []);
  const files = readQuery(new URLSearchParams('sets=files&status=archived'));
  assert.equal(files.sets, undefined);
  assert.deepEqual(galleryRequest(files, false).status, ['archived']);
  assert.deepEqual(galleryRequest(files, true).status, ['archived']);
  const params = new URLSearchParams('sets=files&archived=1');
  assert.deepEqual(Object.fromEntries(parseHash(galleryUrl(params, { set: 'set-00000001', path: null })).params),
    { sets: 'files', archived: '1', set: 'set-00000001' });
});

test('stepping onto a collapsed set keeps its cover in the gallery preview, without entering the set drawer', () => {
  const params = new URLSearchParams({ category: 'icon', path: 'first.png', preview: '1' });
  const step = (path: string, set?: string) =>
    parseHash(galleryUrl(params, adjacentAssetChanges(path, params.get('preview') === '1', set))).params;
  assert.deepEqual(Object.fromEntries(step('cover.png', 'tower')), { category: 'icon', path: 'cover.png', preview: '1' });

  params.set('set', 'tower'); // Opened from a set: keep browsing its members.
  assert.deepEqual(Object.fromEntries(step('member.png', 'tower')), { category: 'icon', path: 'member.png', preview: '1', set: 'tower' });
  params.delete('preview'); // Stepping the review queue outside the lightbox still opens the next set.
  assert.deepEqual(Object.fromEntries(step('cover.png', 'wall')), { category: 'icon', set: 'wall' });
});

test('a delayed filter does not overwrite Back, even if another Forward restores exactly the same hash', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let current = route;
  const nav = new EventTarget();
  const saved: string[] = [];
  deferFilterEdit(current, () => current, nav, () => saved.push(current), 1);
  current = '#/assets?q=hero&sort=path'; nav.dispatchEvent(new Event('hashchange'));
  current = route; nav.dispatchEvent(new Event('hashchange'));
  t.mock.timers.tick(250);
  assert.deepEqual(saved, []);
});

test('checks the snapshot even before hashchange arrives; applies an unchanged route only once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let current = route;
  const nav = new EventTarget();
  let count = 0;
  deferFilterEdit(current, () => current, nav, () => { count++; }, 1);
  current = '#/tree';
  t.mock.timers.tick(250);
  assert.equal(count, 0);
  const cancel = deferFilterEdit(current, () => current, nav, () => { count++; }, 1);
  cancel();
  const result: string[] = [];
  current = route;
  deferFilterEdit(current, () => current, nav, () => result.push(galleryUrl(parseHash(current).params, { q: '霧夜 / 渡口?' })), 1);
  t.mock.timers.tick(250);
  assert.equal(count, 0);
  assert.equal(result.length, 1);
  assert.deepEqual([...parseHash(result[0]).params], [['q', '霧夜 / 渡口?'], ['sort', '-mtime']]);
});

test('bad enum values neither filter the data nor light up a filter indicator', () => {
  const query = readQuery(parseHash('#/assets?kind=nope&status=draft,fake,draft&cleanup=none&sort=bad&ref=none').params);
  assert.deepEqual(query.kind, []);
  assert.deepEqual(query.status, ['draft']);
  assert.deepEqual(activeFilters(query), ['status']);
  assert.equal(query.sort, '-mtime');
});

test('URL taxonomy filters retain exact tags, category and suggested mode as separate filters', () => {
  const query = readQuery(parseHash('#/assets?category=character%2Fhero&tag=portrait,pickable,portrait&suggested=1').params);
  assert.deepEqual(query.category, ['character/hero']);
  assert.deepEqual(query.tag, ['portrait', 'pickable']);
  assert.equal(query.suggested, true);
  assert.equal(query.include_noise, false);
  assert.deepEqual(activeFilters(query), ['category', 'tag', 'suggested']);
});

test('suggestion breadcrumbs retain unrelated filters while switching to the parent, all proposals, or all categories', () => {
  const params = parseHash('#/assets?tag=equipment&category=props&suggestion=building%2Ftower').params;
  const query = readQuery(params);
  assert.equal(query.suggestion, 'building/tower');
  assert.deepEqual(activeFilters(query), ['category', 'tag', 'suggestion']);
  assert.deepEqual(Object.fromEntries(parseHash(suggestionUrl(params, 'building')).params), { tag: 'equipment', suggestion: 'building' });
  assert.deepEqual(Object.fromEntries(parseHash(categoryUrl(params, null)).params), { tag: 'equipment' });
  const categories = new Map([['building/tower', [{ id: 'building', label: '建築' }, { id: 'building/tower', label: '塔樓' }]]]);
  const html = renderToStaticMarkup(createElement(CategoryBreadcrumb, { categories, params, value: null, suggestion: query.suggestion }));
  assert.match(html, /href="#\/assets\?tag=equipment&amp;suggested=1">待確認建議/);
  assert.match(html, /href="#\/assets\?tag=equipment&amp;suggestion=building">建築/);
  assert.match(html, /aria-current="page" href="#\/assets\?tag=equipment&amp;suggestion=building%2Ftower">塔樓/);
});

test('tag shortcuts omit globally unused tags and disappear if all tags are unused', () => {
  const params = parseHash('#/assets?tag=equipment&suggested=1').params;
  const empty = { id: 'decor', label: '布置', count: 0 };
  const equipment = { id: 'equipment', label: '裝備', count: 12 };
  const html = renderToStaticMarkup(createElement(GalleryTags, { tags: [empty, equipment], selected: ['equipment'], params }));
  assert.doesNotMatch(html, /布置/);
  assert.match(html, /href="#\/assets\?suggested=1" aria-current="true"[^>]*>裝備 <small>全倉 12/);
  assert.equal(renderToStaticMarkup(createElement(GalleryTags, { tags: [empty], params })), '');
});

test('the category index only offers suggestion review for a configured tree with pending suggestions', () => {
  const counts = { total: 1, none: 1, human: 0, agent: 0, rule: 0, set: 0, suggested: 0, suggested_sets: 0, needs_vision: 0 };
  const taxonomy: Taxonomy = { assets: [], docs: [], guide: false, max_leaf: null, tags: [], counts: { assets: counts, docs: counts } };
  const render = (params = new URLSearchParams()) => renderToStaticMarkup(createElement(GalleryCategoryRail, { taxonomy, categories: new Map(),
    params, value: null, suggestion: undefined }));
  assert.match(render(), /此專案尚未設定類別。/);
  assert.doesNotMatch(render(), /待確認建議/);
  taxonomy.assets = [{ id: 'a', label: '素材', note: '', children: [], count: 0, suggested: 1, oversized: false }];
  taxonomy.counts.assets = { ...counts, suggested: 907, suggested_sets: 908 };
  assert.match(render(), /href="#\/assets\?suggested=1"[^>]*><span[^>]*>待確認建議/);
  assert.match(render(), /待確認建議<\/span><span class="category-rail-pending">[^]*?>908<\/span>/);
  assert.match(render(new URLSearchParams('sets=files')), /待確認建議<\/span><span class="category-rail-pending">[^]*?>907<\/span>/);
  assert.match(render(), /依類別瀏覽/);
  assert.match(render(), /<div class="category-rail-columns"><span>已分類<\/span><span>待確認<\/span><\/div>/);
  assert.match(render(), /aria-label="素材：1 件待確認建議">\+1<\/a>/);
});
