import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Taxonomy } from '@contract';
import { GalleryTags } from '../src/features/assets/GalleryFilters';
import { parseHash } from '../src/routes/index';
import { activeFilters, galleryFilterParams, galleryPageQuery, galleryRequest, galleryStatusOptions, readQuery } from '../src/features/assets/galleryQuery';
import { deferFilterEdit, galleryCardLinks, gallerySelectionClear, galleryUrl, quickLookChanges } from '../src/features/assets/galleryRoutes';
import { planningAvailable } from '../src/shared/planning';
import { galleryReviewAddress, wrappedReviewIndex } from '../src/shared/reviewNavigation';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { categoryUrl, GalleryCategoryRail } = await import('../src/features/assets/GalleryTaxonomy');
css.deregister();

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

test('the planning filter is usable with either an enabled module or existing items, never a URL alone', () => {
  const label = '交付清單';
  const requested = parseHash('#/assets?status=planned&plan=pl-00000001&kind=image').params;
  for (const [enabled, entries] of [[false, 0], [true, 0], [false, 1]] as const) {
    const planning = planningAvailable(enabled, entries);
    const filters = galleryFilterParams(requested, planning);
    const query = readQuery(filters);
    const { request } = galleryPageQuery(query, filters, planning);
    const expected = enabled || entries > 0;
    assert.equal(galleryStatusOptions(planning ? label : null).planned, expected ? label : undefined);
    assert.equal(filters.get('status'), expected ? 'planned' : null);
    assert.deepEqual(query.kind, ['image']);
    if (expected) assert.deepEqual(request.status, ['planned']);
    else assert.ok(request.status?.includes('unreviewed') && !request.status.includes('planned'));
  }
  const mixed = galleryFilterParams(new URLSearchParams('status=planned,draft'), false);
  assert.deepEqual(readQuery(mixed).status, ['draft']);
});

test('card links retain filters and encode file, set, and plan identifiers', () => {
  const params = new URLSearchParams('set=old&tag=stone&tag=paper&path=old.png&q=a+b&preview=1&plan=old&quick=old.png');
  const links = galleryCardLinks(galleryUrl(params, gallerySelectionClear));
  const id = '組 + #1';
  const path = '素材/a+b &?.png';
  const read = (value: string) => [...parseHash(value).params].sort(([a], [b]) => a.localeCompare(b));
  const expected = (changes: Record<string, string>) => read(galleryUrl(new URLSearchParams('tag=stone&tag=paper&q=a+b'), changes));
  assert.deepEqual(read(links.assetUrl(path)), expected({ quick: path }));
  assert.deepEqual(read(links.assetUrl(path, true, id)), expected({ quick: path, set: id }));
  assert.deepEqual(read(links.planUrl(id)), expected({ plan: id }));
});

test('quick look steps preserve the gallery origin in both single-file and set review', () => {
  for (const set of [null, 'gallery-a']) {
    const base = new URLSearchParams('q=art&tag=ink&tag=paper');
    const open = parseHash(galleryUrl(base, quickLookChanges('art/cover.png', set))).params;
    const step = parseHash(galleryUrl(open, quickLookChanges('art/side.png', set))).params;
    assert.equal(step.get('quick'), 'art/side.png');
    assert.equal(step.get('set'), set);
    assert.equal(step.get('path'), null);
    assert.equal(step.get('preview'), null);
    assert.deepEqual([...parseHash(galleryUrl(step, gallerySelectionClear)).params], [...base]);
  }
});

test('legacy file, set, member, and plan links open directly without a secondary drawer', () => {
  const read = (search: string) => galleryReviewAddress(new URLSearchParams(search));
  assert.deepEqual(read('path=folder%2Fcover.png'), { path: 'folder/cover.png', setId: '', showSet: false, planId: '' });
  assert.deepEqual(read('path=cover.png&preview=1'), { path: 'cover.png', setId: '', showSet: false, planId: '' });
  assert.deepEqual(read('set=group'), { path: '', setId: 'group', showSet: true, planId: '' });
  assert.deepEqual(read('set=group&preview=1'), { path: '', setId: 'group', showSet: false, planId: '' });
  assert.deepEqual(read('set=group&preview=member.png'), { path: 'member.png', setId: 'group', showSet: false, planId: '' });
  assert.deepEqual(read('set=group&quick=member.png&path=old.png&plan=old'), { path: 'member.png', setId: 'group', showSet: false, planId: '' });
  assert.deepEqual(read('plan=deliverable'), { path: '', setId: '', showSet: false, planId: 'deliverable' });
});

test('review navigation wraps by total result count, not the visible page or member boundary', () => {
  assert.equal(wrappedReviewIndex(0, 241, -1), 240);
  assert.equal(wrappedReviewIndex(240, 241, 1), 0);
  assert.equal(wrappedReviewIndex(119, 241, 1), 120);
  assert.equal(wrappedReviewIndex(120, 241, -1), 119);
  assert.equal(wrappedReviewIndex(0, 2, -1), 1);
  assert.equal(wrappedReviewIndex(1, 2, 1), 0);
  assert.equal(wrappedReviewIndex(0, 1, -1), undefined);
  assert.equal(wrappedReviewIndex(-1, 241, 1), undefined);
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
  assert.equal(query.cleanup, undefined);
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

test('returning to a gallery category clears the previous queue and inspector, not the other filters', () => {
  const params = parseHash('#/assets?tag=equipment&category=props&suggestion=building%2Ftower&set=old&preview=1&quick=cover.png').params;
  assert.deepEqual(Object.fromEntries(parseHash(categoryUrl(params, 'building')).params), { tag: 'equipment', category: 'building', descendants: '0' });
  assert.deepEqual(Object.fromEntries(parseHash(categoryUrl(params, null)).params), { tag: 'equipment' });
  assert.equal(parseHash('#/inbox?queue=assets&category=building').view, 'inbox');
});

test('new category links are direct, text search is recursive, and toggling preserves sort and review scope', () => {
  const initial = parseHash(categoryUrl(new URLSearchParams('sort=size&view=old'), 'art')).params;
  const request = (params: URLSearchParams) => {
    const filters = galleryFilterParams(params);
    return galleryPageQuery(readQuery(filters), filters, true).request;
  };
  assert.equal(initial.has('view'), false);
  assert.equal(request(initial).descendants, false);
  assert.equal(request(new URLSearchParams('category=art')).descendants, undefined);
  const searching = parseHash(galleryUrl(initial, { q: 'boat' })).params;
  assert.equal(request(searching).descendants, undefined);
  assert.equal(request(parseHash(galleryUrl(searching, { q: null })).params).descendants, false);
  const recursive = parseHash(galleryUrl(initial, { descendants: '1' })).params;
  assert.equal(request(recursive).descendants, undefined);
  assert.equal(request(recursive).sort, 'size');
  assert.equal(request(parseHash(categoryUrl(recursive, 'art/model')).params).descendants, false);
  assert.equal(request(parseHash(categoryUrl(initial, null)).params).descendants, undefined);
  assert.equal(request(parseHash(categoryUrl(initial, '_none')).params).descendants, undefined);
  const quick = galleryCardLinks(galleryUrl(initial, gallerySelectionClear)).assetUrl('boat.png', true, 'boat');
  assert.deepEqual(request(parseHash(quick).params), request(initial));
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

test('the directory shows the effective count, never a second proposal count or a duplicate queue', () => {
  const counts = { total: 14, none: 3, human: 0, agent: 0, rule: 0, set: 0, suggested: 907, suggested_sets: 908, needs_vision: 0 };
  const taxonomy: Taxonomy = { assets: [], docs: [], guide: false, max_leaf: null, tags: [], counts: { assets: counts, docs: counts } };
  const noop = () => {}, unusedWrite = async () => assert.fail('no writes during render');
  const render = () => renderToStaticMarkup(createElement(GalleryCategoryRail, { taxonomy, categories: new Map(), open: true,
    editable: false, writable: false, canJudge: false, drag: null, judgeJob: null, params: new URLSearchParams(), value: null,
    startDrag: noop, onCreateCategory: unusedWrite, onRenameCategory: unusedWrite,
    onReparentCategory: unusedWrite, onDeleteCategory: unusedWrite, onDropAssets: unusedWrite, onOpenRehome: noop }));
  assert.match(render(), /尚未建立分類。/);
  taxonomy.assets = [{ id: 'a', label: '素材', note: '', children: [], count: 11, suggested: 57, oversized: false, cover: null, previews: [] }];
  const html = render();
  assert.match(html, /href="#\/assets\?category=a&amp;descendants=0"/);
  assert.match(html, />11<\/span>/);
  assert.doesNotMatch(html, /category-rail-pending|待確認建議|已分類<\/span>|\+57|907|908/);
});
