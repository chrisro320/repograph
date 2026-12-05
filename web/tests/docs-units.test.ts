import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DocSummary, TaxNode, UnitSummary, UnitType } from '@contract';
import { navigation } from '../src/app/registry';
import { groupDocuments, matchingShelves, readMaturity, scopeDocuments, shelfDocuments, shelfKey, shelfSection } from '../src/features/docs/groups';
import type { DocSection } from '../src/features/docs/groups';
import { href, parseHash } from '../src/routes';
import { DocShelf } from '../src/features/docs/DocShelf';

const mtime = '2026-06-01T00:00:00Z';
function node(id: string, label: string, children: TaxNode[] = []): TaxNode {
  return { id, label, children, count: 99, suggested: 4, oversized: false, note: '', cover: null };
}
const taxonomy = [node('methods', '研究方法', [node('methods/field', '田野', [node('methods/field/interview', '訪談')])]), node('findings', '研究發現')];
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

test('the task directory shows only populated groups, without hiding statuses that differ from the heading', async () => {
  const css = registerHooks({ load(url, context, next) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  } });
  try {
    const { Directory } = await import('../src/features/units/Units');
    const extra = { ...first, id: 'third', status: 'waiting', status_label: '等候校對' };
    const type = { ...types[0], groups: [
      { id: 'open', label: '整理中', units: [first, extra] }, ...types[0].groups.slice(1), { id: 'later', label: '封存', units: [] },
    ] };
    const html = renderToStaticMarkup(createElement(Directory, { type }));
    assert.match(html, /data-count="2" aria-label="整理中"/);
    assert.match(html, /<h2>整理中<\/h2>/);
    assert.match(html, /等候校對/);
    assert.doesNotMatch(html.split('</header>')[1], /整理中/);
    assert.doesNotMatch(html, /封存|未設定狀態/);
    assert.match(renderToStaticMarkup(createElement(Directory, { type: types[1] })), /尚無單元/);
  } finally { css.deregister(); }
});

function allPaths(groups: DocSection[]): string[] {
  return groups.flatMap(group => [...group.docs.map(item => item.path), ...allPaths(group.children)]);
}

test('non-unit docs retain actual taxonomy ancestry, uncategorized docs and removed ids; pending suggestions never place a row', () => {
  const pending = { category: 'methods/field', maturity: 'settled', tags: [], needs_vision: false, reason: '待查', confidence: .8, by: 'editor', at: mtime, sha256: null } as const;
  const docs = [doc('findings.md', { category: 'findings', category_source: 'rule' }), doc('deep.md', { category: 'methods/field/interview' }),
    doc('at-parent.md', { category: 'methods' }), doc('unassigned.md', { suggestion: { ...pending, tags: [] } }),
    doc('removed.md', { category: 'methods/old', category_unknown: true }), doc('member.md', { unit: first, category: 'methods' })];
  const { sections, visible } = groupDocuments(docs, taxonomy, types);
  assert.deepEqual(sections.map(x => [x.label, x.count]), [['研究方法', 2], ['研究發現', 1], ['未分類', 1], ['已移除的類別', 1], ['踏查場次', 1], ['照片集', 0]]);
  assert.deepEqual(sections[0].docs.map(x => x.path), ['at-parent.md']);
  const field = sections[0].children[0];
  assert.equal(field.label, '田野');
  assert.deepEqual(field.children.map(x => [x.label, ...x.docs.map(d => d.path)]), [['訪談', 'deep.md']]);
  assert.deepEqual(sections[2].docs.map(d => d.path), ['unassigned.md']);
  assert.deepEqual(sections[2].children, []);
  assert.equal(sections[3].children[0].label, 'methods/old');
  assert.equal(visible, docs.length);
  assert.deepEqual(allPaths(sections).sort(), docs.map(x => x.path).sort());
  assert.deepEqual(shelfDocuments([sections[0]]).map(d => d.path), ['at-parent.md', 'deep.md']);
});

test('unit type, group and unit ordering come from the directory, not paths, titles, status or document categories', () => {
  const docs = [doc('earlier.md', { unit: second, category: 'methods' }), doc('first.md', { unit: first }), doc('nested.md', { unit: first, category: 'findings' })];
  const { sections } = groupDocuments(docs, taxonomy, types);
  assert.deepEqual(sections.map(x => x.label), ['踏查場次', '照片集']);
  const [open, other] = sections[0].children;
  assert.deepEqual([open.label, other.label], ['整理中', '其他']);
  assert.equal(open.children[0].label, other.children[0].label);
  assert.deepEqual(open.children[0].unit, { type: 'visits', id: first.id });
  assert.deepEqual(other.children[0].unit, { type: 'visits', id: second.id });
  assert.deepEqual(allPaths([open]), ['first.md', 'nested.md']);
  assert.deepEqual(allPaths([other]), ['earlier.md']);
  assert.equal(sections[1].count, 0);
});

test('a directory link identifies the same nested shelf after a reload, including slashes and reused group names', () => {
  const docType = (id: string): UnitType => ({ id, label: id, groups: [{ id: 'open', label: '進行中', units: [{ ...first, type: id }] }] });
  const { sections } = groupDocuments([doc('a.md', { unit: first }), doc('b.md', { unit: { ...first, type: 'albums' } })],
    taxonomy, [docType('visits'), docType('albums')]);
  for (const [type, path] of [['visits', 'a.md'], ['albums', 'b.md']]) {
    const shelf = [`type:${type}`, 'open', first.id].reduce(shelfKey, '');
    const restored = parseHash(href('docs', { shelf, maturity: 'none' })).params.get('shelf')!;
    assert.deepEqual(shelfSection(sections, restored)?.docs.map(d => d.path), [path]);
  }
  assert.equal(shelfSection(sections, 'missing/open'), undefined);
});

test('maturity filters cross category and unit shelves, count all docs, and treat only a null catalog maturity as none', () => {
  const docs = [doc('open.md', { category: 'methods', maturity: 'discussing' }), doc('reviewed.md', { maturity: 'settled' }),
    doc('old.md', { maturity: 'archived', unit: second }), doc('untouched.md', { unit: first, zone: 'archive' }), doc('progress.md', { unit: first, maturity: 'discussing' })];
  const counts = { discussing: 2, settled: 1, archived: 1, none: 1 };
  const index = groupDocuments(docs, taxonomy, types);
  for (const [key, expected] of Object.entries({ discussing: ['open.md', 'progress.md'], settled: ['reviewed.md'], archived: ['old.md'], none: ['untouched.md'] })) {
    const filter = readMaturity(parseHash(href('docs', { maturity: key })).params.get('maturity'));
    assert.equal(filter, key);
    const scope = scopeDocuments(index, '');
    const sections = matchingShelves(scope.sections, filter);
    assert.deepEqual(scope.counts, counts);
    assert.equal(scope.counts[filter!], expected.length);
    assert.deepEqual(allPaths(sections), expected);
    assert.ok(sections.every(group => group.count > 0));
  }
  const visits = scopeDocuments(index, shelfKey('', 'type:visits'));
  assert.deepEqual(visits.counts, { discussing: 1, settled: 0, archived: 1, none: 1 });
  assert.equal(visits.visible, 3);
  assert.deepEqual(matchingShelves(visits.sections, 'settled'), []);
  assert.equal(readMaturity(null), null);
  assert.equal(readMaturity('approved'), null);
});

test('primary navigation stays focused; maintenance includes all tools and the configured unit types', () => {
  const { primary, maintenance } = navigation([]);
  assert.deepEqual(primary.map(entry => entry.view), ['overview', 'assets', 'docs']);
  assert.deepEqual(maintenance.map(entry => entry.view), ['tree', 'git', 'hygiene', 'cleanup']);
  const entries = navigation(types).maintenance;
  const fixed = maintenance;
  assert.deepEqual(entries.slice(0, fixed.length), fixed);
  assert.equal(parseHash(href('settings')).view, 'settings');
  assert.deepEqual(entries.slice(fixed.length).map(entry => [entry.view, entry.type, entry.section.label]), [['units', 'visits', '踏查場次'], ['units', 'albums', '照片集']]);
  for (const entry of entries.slice(fixed.length)) {
    const directory = parseHash(href(entry.view, { type: entry.type }));
    assert.equal(directory.view, 'units');
    assert.equal(directory.params.get('type'), entry.type);
    assert.equal(directory.params.has('id'), false);
  }
  const detail = parseHash(href('units', { type: first.type, id: first.id }));
  assert.deepEqual([detail.view, detail.params.get('type'), detail.params.get('id')], ['units', first.type, first.id]);
});
