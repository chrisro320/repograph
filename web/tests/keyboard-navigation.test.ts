import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepCell } from '../src/features/assets/wallKeys';
import type { WallCell } from '../src/features/assets/wallKeys';
import { readVisits, rememberVisit, returnableVisits, routeVisit } from '../src/shared/recentVisits';
import type { Visit } from '../src/shared/recentVisits';
import { sectionLevel, shortcutGroups } from '../src/shared/commandRegistry';
import type { RegisteredSection } from '../src/shared/commandRegistry';

const all = () => true;

function grid(count: number, columns: number, size = 100, gap = 10): WallCell[] {
  return Array.from({ length: count }, (_, i) => ({ x: (i % columns) * (size + gap), y: Math.floor(i / columns) * (size + gap), width: size, height: size }));
}

test('arrow keys walk a grid in reading order and wrap across row ends', () => {
  const cells = grid(10, 4);
  assert.equal(stepCell(cells, 5, 'ArrowRight', 300, all), 6);
  assert.equal(stepCell(cells, 5, 'ArrowLeft', 300, all), 4);
  assert.equal(stepCell(cells, 5, 'ArrowDown', 300, all), 9);
  assert.equal(stepCell(cells, 5, 'ArrowUp', 300, all), 1);
  assert.equal(stepCell(cells, 3, 'ArrowRight', 300, all), 4);
  assert.equal(stepCell(cells, 4, 'ArrowLeft', 300, all), 3);
  assert.equal(stepCell(cells, 7, 'ArrowDown', 300, all), 9);
  assert.equal(stepCell(cells, 9, 'ArrowRight', 300, all), null);
  assert.equal(stepCell(cells, 1, 'ArrowUp', 300, all), null);
  assert.equal(stepCell(cells, 6, 'Home', 300, all), 0);
  assert.equal(stepCell(cells, 6, 'End', 300, all), 9);
  assert.equal(stepCell(cells, 9, 'End', 300, all), null);
});

test('masonry steps stay in the lane vertically and move to the visually adjacent lane sideways', () => {
  const cells: WallCell[] = [
    { x: 0, y: 0, width: 100, height: 60 },
    { x: 110, y: 0, width: 100, height: 200 },
    { x: 0, y: 70, width: 100, height: 160 },
    { x: 220, y: 0, width: 100, height: 90 },
    { x: 220, y: 100, width: 100, height: 90 },
    { x: 0, y: 240, width: 210, height: 120 },
  ];
  assert.equal(stepCell(cells, 0, 'ArrowDown', 300, all), 2);
  assert.equal(stepCell(cells, 2, 'ArrowRight', 300, all), 1);
  assert.equal(stepCell(cells, 1, 'ArrowRight', 300, all), 3);
  assert.equal(stepCell(cells, 4, 'ArrowLeft', 300, all), 1);
  assert.equal(stepCell(cells, 2, 'ArrowDown', 300, all), 5);
  assert.equal(stepCell(cells, 1, 'ArrowDown', 300, all), 5);
  assert.equal(stepCell(cells, 5, 'ArrowUp', 300, all), 2);
});

test('unusable cards are skipped and page keys land about one viewport away in the same lane', () => {
  const cells = grid(40, 4);
  const files = (index: number) => index < 30;
  assert.equal(stepCell(cells, 29, 'ArrowRight', 300, files), null);
  assert.equal(stepCell(cells, 27, 'ArrowDown', 300, files), 29);
  assert.equal(stepCell(cells, 25, 'End', 300, files), 29);
  assert.equal(stepCell(cells, 1, 'PageDown', 330, all), 13);
  assert.equal(stepCell(cells, 13, 'PageUp', 330, all), 1);
  assert.equal(stepCell(cells, 37, 'PageDown', 330, all), 39);
});

function memory() {
  const saved = new Map<string, string>();
  return { saved, getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
}

test('recent visits keep the latest place of each item, newest first, per project', () => {
  const storage = memory();
  const doc: Visit = { kind: 'doc', id: 'docs/guide.md', title: '指南', hash: '#/docs?path=docs%2Fguide.md' };
  const asset: Visit = { kind: 'asset', id: 'art/hero.png', title: 'hero.png', hash: '#/assets?category=hero&path=art%2Fhero.png' };
  rememberVisit('/a', doc, storage);
  rememberVisit('/a', asset, storage);
  rememberVisit('/a', { ...doc, hash: '#/docs?path=docs%2Fguide.md&heading=setup' }, storage);
  assert.deepEqual(readVisits('/a', storage).map(visit => visit.hash), ['#/docs?path=docs%2Fguide.md&heading=setup', asset.hash]);
  assert.deepEqual(readVisits('/b', storage), []);
  for (let i = 0; i < 20; i++) rememberVisit('/a', { ...asset, id: `art/${i}.png`, hash: `#/assets?path=art%2F${i}.png` }, storage);
  const kept = readVisits('/a', storage);
  assert.equal(kept.length, 12);
  assert.equal(kept[0].id, 'art/19.png');
  storage.saved.set('repograph.recent./c', '{"broken"');
  assert.deepEqual(readVisits('/c', storage), []);
  storage.saved.set('repograph.recent./d', JSON.stringify([{ kind: 'unit', id: 'x', title: 'x', hash: '#/units' }, doc]));
  assert.deepEqual(readVisits('/d', storage), [doc]);
});

test('returning skips whatever the current page already shows', () => {
  assert.deepEqual(routeVisit('#/docs?path=docs%2Fguide.md&shelf=all'), { kind: 'doc', id: 'docs/guide.md' });
  assert.deepEqual(routeVisit('#/assets?set=s1&preview=art%2Fa.png'), { kind: 'asset', id: 'art/a.png' });
  assert.deepEqual(routeVisit('#/assets?set=s1&preview=1'), { kind: 'set', id: 's1' });
  assert.deepEqual(routeVisit('#/inbox?queue=assets&path=art%2Fb.png'), { kind: 'asset', id: 'art/b.png' });
  assert.equal(routeVisit('#/tree?path=art%2Fb.png'), null);
  const visits: Visit[] = [
    { kind: 'asset', id: 'art/a.png', title: 'a.png', hash: '#/assets?path=art%2Fa.png&preview=1' },
    { kind: 'doc', id: 'docs/guide.md', title: '指南', hash: '#/docs?path=docs%2Fguide.md' },
  ];
  assert.deepEqual(returnableVisits(visits, '#/assets?path=art%2Fa.png').map(visit => visit.id), ['docs/guide.md']);
  assert.deepEqual(returnableVisits(visits, '#/assets').map(visit => visit.id), ['art/a.png', 'docs/guide.md']);
});

test('the shortcut map lists the topmost layer first, merges same-named sections and always ends with site keys', () => {
  const entry = (title: string, level: number, keys: string[][], inDialog = false): RegisteredSection & { inDialog: boolean } => ({
    section: { title, shortcuts: keys.map(([key, label]) => ({ keys: [key], label })) }, level, anchor: null, inDialog,
  });
  const sections = [
    entry('全站', sectionLevel.site, [['?', '快捷鍵']]),
    entry('畫廊', sectionLevel.page, [['X', '勾選']]),
    entry('編輯', sectionLevel.page, [['Ctrl+Z', '復原']]),
    entry('編輯', sectionLevel.page, [['Ctrl+Z', '復原'], ['Ctrl+Y', '重做']]),
    entry('素材操作', sectionLevel.panel, [['M', '移到類別']]),
    entry('中央審閱台', sectionLevel.overlay, [['Space', '關閉']], true),
  ];
  const page = shortcutGroups(sections, candidate => !(candidate as typeof sections[number]).inDialog);
  assert.deepEqual(page.map(group => group.title), ['素材操作', '畫廊', '編輯', '全站']);
  assert.deepEqual(page[2].shortcuts.map(shortcut => shortcut.label), ['復原', '重做']);
  const dialog = shortcutGroups(sections, candidate => (candidate as typeof sections[number]).inDialog);
  assert.deepEqual(dialog.map(group => group.title), ['中央審閱台', '全站']);
});
