import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DocShelves, DocSummary, UnitSummary, UnitType } from '@contract';
import { navigation } from '../src/app/registry';
import { changeNavPlacement, readNavPreferences, saveNavPreferences, undoNavPlacement } from '../src/app/navPreferences';
import { directorySections, readDocLocation, shelfCount, shelfKey, shelfSection } from '../src/features/docs/groups';
import { href, parseHash } from '../src/routes';
import { DocShelf } from '../src/features/docs/DocShelf';

const mtime = '2026-06-01T00:00:00Z';
const none = { discussing: 0, settled: 0, archived: 0, none: 0 };
function doc(path: string, patch: Partial<DocSummary> = {}): DocSummary {
  return { path, title: path, excerpt: '', category: null, category_source: null, category_unknown: false, maturity: null, maturity_source: null,
    unit: null, suggestion: null, size: 20, mtime, headings: 1, broken: 0, outbound: 0, zone: null, ...patch };
}

test('only duplicate reading-card titles carry their shortest distinguishing parent directories', () => {
  const docs = ['north/maps/TASK.md', 'south/maps/TASK.md', 'journal/notes.md'].map(path => doc(path, { title: path.split('/').at(-1)! }));
  const html = renderToStaticMarkup(createElement(DocShelf, { docs, maturity: null, shelf: '', list: false }));
  assert.match(html, /<h3>TASK\.md<\/h3><small>north\/maps<\/small>/);
  assert.match(html, /<h3>TASK\.md<\/h3><small>south\/maps<\/small>/);
  assert.doesNotMatch(html, /<small>journal<\/small>/);
});
const first: UnitSummary = { type: 'visits', id: 'visits/六月 & 七月', title: '海岸紀錄', status: 'open', status_label: '整理中', group: 'open', docs: 2, media: 1, files: 4, bytes: 100, mtime };
const second: UnitSummary = { ...first, id: 'visits/earlier', status: null, status_label: null, group: 'other', docs: 1 };
const types: UnitType[] = [
  { id: 'visits', label: '踏查場次', groups: [{ id: 'open', label: '整理中', units: [first] }, { id: 'other', label: '其他', units: [second] }] },
  { id: 'albums', label: '照片集', groups: [{ id: 'other', label: '其他', units: [] }] },
];

test('movable unit cards offer an explicit destination, including an empty group', async () => {
  const css = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  try {
    const { Directory } = await import('../src/features/units/Units');
    const extra = { ...first, id: 'third', status: 'waiting', status_label: '等候校對' };
    const type = { ...types[0], groups: [
      { id: 'open', label: '整理中', units: [first, extra] }, ...types[0].groups.slice(1), { id: 'later', label: '封存', units: [] },
      { id: 'done', label: '結案', accepts_moves: true as const, units: [] },
    ] };
    const html = renderToStaticMarkup(createElement(Directory, { type }));
    assert.match(html, /data-count="2" aria-label="整理中"/);
    assert.match(html, /<h2\b[^>]*>整理中<\/h2><small\b[^>]*>2 項<\/small>/);
    assert.doesNotMatch(html, /結案/);
    assert.doesNotMatch(html, /移到分組/);
    const move = { revision: 'r1', drop: () => {} };
    const writable = renderToStaticMarkup(createElement(Directory, { type, move }));
    assert.match(writable, /移動「海岸紀錄」/);
    assert.match(writable, /aria-label="移到分組"><button\b[^>]*>結案/);
    assert.match(writable, /aria-label="結案"[^>]*>.*這組目前沒有單元/);
    const unconfigured = renderToStaticMarkup(createElement(Directory, { type: types[0], move }));
    assert.doesNotMatch(unconfigured, /移到分組/);
    assert.match(html, /等候校對/);
    assert.doesNotMatch(html, /封存|未設定狀態/);
    assert.match(renderToStaticMarkup(createElement(Directory, { type: types[1] })), /尚無單元/);
  } finally { css.deregister(); }
});

test('shelf metadata alone builds the directory, with descendants, unit groups and pending counts kept separate', () => {
  const summary: DocShelves = { counts: { ...none, none: 7, settled: 1 }, recent: [], current: [],
    categories: [
      { id: 'methods', label: '方法', direct: { ...none, none: 1 }, latest: '訪談' },
      { id: 'methods/field', label: '田野', direct: { ...none, settled: 1 } },
      { id: 'findings', label: '發現', direct: none },
    ], units: { [first.id]: { ...none, none: 2 }, [second.id]: { ...none, none: 1 } },
    removed: { 'old/id': { ...none, none: 1 } }, uncategorized: { ...none, none: 2 },
    suggestions: { 'methods/field': { ...none, none: 1 } } };
  const sections = directorySections(summary, types);
  assert.deepEqual(sections.map(s => [s.label, shelfCount(s.counts)]),
    [['方法', 2], ['發現', 0], ['未分類', 2], ['已移除的類別', 1], ['踏查場次', 3], ['照片集', 0]]);
  assert.deepEqual(sections[0].scope, { scope: 'category', id: 'methods' });
  assert.equal(sections[0].latest, '訪談');
  assert.equal(shelfCount(sections[0].counts, 'settled'), 1);
  for (const [parts, expected] of [
    [['category:methods', 'category:methods/field'], { scope: 'category', id: 'methods/field' }],
    [['uncategorized', 'suggested:methods/field'], { scope: 'suggested', id: 'methods/field' }],
    [['removed', 'old/id'], { scope: 'removed', id: 'old/id' }],
    [['type:visits', 'open', first.id], { scope: 'unit', id: first.id }],
  ] as const) {
    const shelf = [...parts].reduce(shelfKey, '');
    const location = readDocLocation(parseHash(href('docs', { shelf, maturity: 'none', page: 2, view: 'kept' })).params);
    assert.deepEqual(shelfSection(sections, location.shelf)?.scope, expected);
    assert.equal(location.page, 2);
    assert.equal(location.maturity, 'none');
    assert.equal(location.view, 'kept');
  }
  assert.equal(shelfSection(sections, 'missing'), undefined);
  const finished = shelfKey('uncategorized', 'suggested:findings');
  assert.equal(shelfSection(sections, finished)?.label, '建議歸入 發現');
  assert.equal(shelfCount(shelfSection(sections, finished)!.counts), 0);
});

test('reading links from page two retain the result scope, and a default route does not impersonate all documents', () => {
  const route = readDocLocation(new URLSearchParams('all=1&page=2&maturity=settled&view=kept'));
  const html = renderToStaticMarkup(createElement(DocShelf, { docs: [doc('item.md')], ...route, list: true }));
  const link = parseHash(/href="([^"]+)"/.exec(html)![1].replaceAll('&amp;', '&')).params;
  assert.equal(link.get('path'), 'item.md');
  assert.deepEqual(readDocLocation(link), route);
  assert.equal(readDocLocation(new URLSearchParams()).all, undefined);
  assert.equal(readDocLocation(new URLSearchParams('page=-2')).page, undefined);
});

test('media composition promotes the gallery only at both count and share thresholds', () => {
  const rich = { files: 80, media: 8, docs: 16, code: 37 };
  const { primary, maintenance } = navigation(types, rich, true);
  assert.deepEqual(primary.map(entry => entry.key), ['overview', 'assets', 'docs']);
  assert.deepEqual(maintenance.map(entry => entry.key), ['tree', 'git', 'hygiene', 'cleanup', 'units:visits', 'units:albums']);
  for (const sparse of [{ ...rich, media: 7 }, { ...rich, files: 81 }, { ...rich, media: 0 }]) {
    const { primary, maintenance } = navigation(types, sparse, false);
    assert.deepEqual(primary.map(entry => entry.key), ['overview', 'tree', 'units:visits', 'units:albums', 'docs']);
    assert.deepEqual(maintenance.map(entry => entry.key), ['assets', 'hygiene', 'cleanup']);
  }
  const bare = navigation([], { files: 0, media: 0, docs: 0, code: 0 }, false);
  assert.deepEqual(bare.primary.map(entry => entry.key), ['overview', 'tree']);
  assert.deepEqual(bare.maintenance.map(entry => entry.key), ['docs', 'assets', 'hygiene', 'cleanup']);
  const docsOnly = navigation([], { files: 20, media: 0, docs: 20, code: 0 }, false);
  assert.deepEqual(docsOnly.primary.map(entry => entry.key), ['overview', 'docs', 'tree']);
});

test('declared units keep distinct links to their directories even when empty', () => {
  const { primary } = navigation(types, { files: 20, media: 0, docs: 4, code: 6 }, true);
  const units = primary.filter(entry => entry.view === 'units');
  assert.deepEqual(units.map(entry => [entry.type, entry.section.label]), [['visits', '踏查場次'], ['albums', '照片集']]);
  for (const entry of units) {
    const directory = parseHash(href(entry.view, { type: entry.type }));
    assert.equal(directory.view, 'units');
    assert.equal(directory.params.get('type'), entry.type);
    assert.equal(directory.params.has('id'), false);
  }
  const detail = parseHash(href('units', { type: first.type, id: first.id }));
  assert.deepEqual([detail.view, detail.params.get('type'), detail.params.get('id')], ['units', first.type, first.id]);
});

test('personal placement overrides automatic composition independently per project and can be restored', () => {
  const files = new Map<string, string>();
  const storage = {
    getItem: (key: string) => files.get(key) ?? null,
    setItem: (key: string, value: string) => { files.set(key, value); },
    removeItem: (key: string) => { files.delete(key); },
  };
  const composition = { files: 58, media: 0, docs: 16, code: 37 };
  const placement = (root: string) => navigation(types, composition, false, readNavPreferences(root, storage));
  const automatic = placement('/first').primary.map(entry => entry.key);
  const previous = readNavPreferences('/first', storage);
  saveNavPreferences('/first', { tree: 'tools', assets: 'primary', 'units:albums': 'tools', git: 'primary' }, storage);
  const pinned = placement('/first');
  assert.deepEqual(pinned.primary.map(entry => entry.key), ['overview', 'units:visits', 'docs', 'assets']);
  assert.deepEqual(pinned.maintenance.map(entry => entry.key), ['tree', 'units:albums', 'hygiene', 'cleanup']);
  assert.deepEqual(placement('/second').primary.map(entry => entry.key), automatic);
  saveNavPreferences('/first', previous, storage);
  assert.deepEqual(placement('/first').primary.map(entry => entry.key), automatic);
});

test('unpin replaces the pin receipt and undo restores the intermediate pinned placement', () => {
  const pinned = changeNavPlacement({ docs: 'tools' }, 'assets', '資產畫廊', 'primary');
  const unpinned = changeNavPlacement(pinned.value, 'assets', '資產畫廊', 'tools');
  assert.equal(pinned.notice?.message, '已將「資產畫廊」固定至主要導覽');
  assert.equal(unpinned.notice?.message, '已將「資產畫廊」移到工具選單');
  const restored = undoNavPlacement(unpinned);
  assert.deepEqual(restored.value, { docs: 'tools', assets: 'primary' });
  assert.equal(restored.notice, undefined);
});
