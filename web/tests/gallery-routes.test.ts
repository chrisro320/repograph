import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CategoryBreadcrumb, categoryUrl, suggestionUrl } from '../src/features/assets/GalleryTaxonomy';
import { parseHash } from '../src/routes/index';
import { activeFilters, readQuery } from '../src/features/assets/galleryQuery';
import { deferFilterEdit, galleryUrl } from '../src/features/assets/galleryRoutes';

const route = '#/assets?q=hero&sort=-mtime';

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
