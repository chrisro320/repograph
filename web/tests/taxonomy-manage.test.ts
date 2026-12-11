import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaxNode } from '@contract';
import { api as http } from '../src/api/fetch';
import { api as mock } from '../src/api/mock';
import { clearUndoStack } from '../src/api/mock/undo';
import {
  buildMovePayload,
  defaultRehomeSources,
  rehomeSourceOptions,
  resolveCategoryDropParent,
  rewriteCategoryPrefix,
} from '../src/features/assets/taxonomyManage';
import { isMoveShortcut, isTypingTarget, isUndoShortcut, shortcutLabel, usesFieldKey } from '../src/shared/shortcuts';
import {
  ALL_CATEGORIES,
  categoryRows,
  CREATE_CATEGORY,
  indexCategories,
  pickerKey,
  pickerOptions,
  UNCATEGORIZED,
} from '../src/shared/taxonomy';

function node(id: string, label: string, count = 2, suggested = 0, children: TaxNode[] = []): TaxNode {
  return { id, label, note: '', count, suggested, oversized: false, children, cover: null, previews: [] };
}

test('category drop-position computes new parent and rejects self, descendants and no-ops', () => {
  assert.equal(resolveCategoryDropParent('building/tower', null), null);
  assert.equal(resolveCategoryDropParent('building', null), undefined);
  assert.equal(resolveCategoryDropParent('building/tower', 'props'), 'props');
  assert.equal(resolveCategoryDropParent('building', 'props'), 'props');
  assert.equal(resolveCategoryDropParent('building', 'building'), undefined);
  assert.equal(resolveCategoryDropParent('building', 'building/tower'), undefined);
  assert.equal(resolveCategoryDropParent('building', 'building/tower/projectile'), undefined);
  assert.equal(resolveCategoryDropParent('building/tower', 'building'), undefined);
  assert.equal(resolveCategoryDropParent('building', 'buildings'), 'buildings');
  assert.equal(resolveCategoryDropParent('root/item', 'root'), undefined);
  assert.equal(resolveCategoryDropParent('props', 'root'), 'root');
  assert.equal(resolveCategoryDropParent('root/item', null), null);

  assert.equal(rewriteCategoryPrefix('building/tower', 'building', 'solo/building', 'reparent'), 'solo/building/tower');
  assert.equal(rewriteCategoryPrefix('building', 'building', 'solo/building', 'reparent'), 'solo/building');
  assert.equal(rewriteCategoryPrefix('buildings/tower', 'building', 'solo/building', 'reparent'), 'buildings/tower');
  assert.equal(rewriteCategoryPrefix('building/tower/projectile', 'building/tower', 'building', 'delete'), 'building');
  assert.equal(rewriteCategoryPrefix('building/tower', 'building', null, 'delete'), null);
});

test('move payload from mixed selection deduplicates and drops member paths already covered by a selected set', () => {
  const setByPath: Record<string, string | null> = {
    'art/a.png': 'set-1',
    'art/b.png': 'set-1',
    'art/c.png': 'set-2',
    'art/d.png': null,
  };
  const catByPath: Record<string, string | null> = {
    'art/c.png': 'props/passive',
    'art/d.png': null,
  };
  const catBySet: Record<string, string | null> = {
    'set-1': 'building/tower',
  };

  const mixed = buildMovePayload({
    paths: ['art/a.png', 'art/c.png', 'art/d.png', 'art/c.png', 'art/b.png'],
    sets: ['set-1', 'set-1'],
    setOfPath: p => setByPath[p],
    sourceOfPath: p => catByPath[p],
    sourceOfSet: id => catBySet[id],
    singleLabel: 'ignored when count > 1',
  });

  assert.deepEqual(mixed, {
    paths: ['art/c.png', 'art/d.png'],
    sets: ['set-1'],
    count: 3,
    singleLabel: undefined,
    sourceCategories: ['props/passive', UNCATEGORIZED, 'building/tower'],
  });

  const single = buildMovePayload({
    paths: ['art/d.png'],
    sourceOfPath: () => null,
    singleLabel: 'd.png',
  });
  assert.deepEqual(single, {
    paths: ['art/d.png'],
    sets: [],
    count: 1,
    singleLabel: 'd.png',
    sourceCategories: [UNCATEGORIZED],
  });
});

test('shortcut labels show the platform modifier without changing accepted key events', () => {
  assert.equal(shortcutLabel('Z', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), '⌘Z');
  assert.equal(shortcutLabel('K', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), '⌘K');
  assert.equal(shortcutLabel('Z', 'Mozilla/5.0 (X11; Linux x86_64)'), 'Ctrl+Z');
  assert.equal(shortcutLabel('Shift+O', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), '⇧⌘O');
  assert.equal(shortcutLabel('Shift+O', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Ctrl+Shift+O');
  assert.equal(shortcutLabel('Z', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Ctrl+Z');
});

test('undo and move keyboard guards ignore typing targets, IME composition, wrong modifiers and open dialogs', () => {
  const key = (overrides: Partial<Parameters<typeof isUndoShortcut>[0]>) => ({
    key: 'z',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: { tagName: 'BODY' } as unknown as EventTarget,
    ...overrides,
  });

  assert.equal(isUndoShortcut(key({ ctrlKey: true })), true);
  assert.equal(isUndoShortcut(key({ metaKey: true, key: 'Z' })), true);
  assert.equal(isUndoShortcut(key({ ctrlKey: true, shiftKey: true })), false);
  assert.equal(isUndoShortcut(key({ ctrlKey: true, altKey: true })), false);
  assert.equal(isUndoShortcut(key({ ctrlKey: true, isComposing: true })), false);
  assert.equal(isUndoShortcut(key({ ctrlKey: true, defaultPrevented: true })), false);

  for (const target of [
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'DIV', getAttribute: (name: string) => name === 'contenteditable' ? '' : null },
    { tagName: 'SPAN', getAttribute: (name: string) => name === 'role' ? 'combobox' : null },
    { tagName: 'SPAN', closest: (sel: string) => sel.includes('contenteditable') ? {} : null },
  ]) {
    assert.equal(isTypingTarget(target as unknown as EventTarget), true);
    assert.equal(isUndoShortcut(key({ ctrlKey: true, target: target as unknown as EventTarget })), false);
    assert.equal(isMoveShortcut(key({ key: 'm', target: target as unknown as EventTarget })), false);
  }

  const inDialog = { tagName: 'BUTTON', closest: (sel: string) => sel === 'dialog[open]' ? {} : null } as unknown as EventTarget;
  assert.equal(isUndoShortcut(key({ ctrlKey: true, target: inDialog })), false);
  assert.equal(isMoveShortcut(key({ key: 'm', target: inDialog })), false);
  const pickerRow = { tagName: 'DIV', matches: (selector: string) => selector === '[data-picker-row]', closest: () => true } as unknown as EventTarget;
  assert.equal(isUndoShortcut(key({ ctrlKey: true, target: pickerRow })), true);
  const select = { tagName: 'SELECT' };
  assert.equal(isMoveShortcut(key({ key: 'm', target: select as unknown as EventTarget })), false);
  assert.equal(isUndoShortcut(key({ metaKey: true, target: select as unknown as EventTarget })), true);
  assert.equal(isUndoShortcut(key({ ctrlKey: true, target: { ...select, closest: () => true } as unknown as EventTarget })), false);
  for (const type of ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week']) {
    const target = { tagName: 'INPUT', type } as unknown as EventTarget;
    assert.equal(isUndoShortcut(key({ ctrlKey: true, target })), false, type);
  }
  for (const type of ['checkbox', 'radio', 'button', 'range', 'file', 'color', 'submit', 'reset', 'image']) {
    const target = { tagName: 'INPUT', type } as unknown as EventTarget;
    assert.equal(isUndoShortcut(key({ ctrlKey: true, target })), true, type);
    assert.equal(usesFieldKey({ key: ' ', target }), true, type);
    assert.equal(usesFieldKey({ key: 'ArrowRight', target }), true, type);
  }

  assert.equal(isMoveShortcut(key({ key: 'm' })), true);
  assert.equal(isMoveShortcut(key({ key: 'M' })), true);
  assert.equal(isMoveShortcut(key({ key: 'm', ctrlKey: true })), false);
  assert.equal(isMoveShortcut(key({ key: 'm', metaKey: true })), false);
  assert.equal(isMoveShortcut(key({ key: 'm', shiftKey: true })), false);
});

test('TreePicker create row becomes the Enter target when no node matches and sits last when partial matches exist', () => {
  const tree = [node('building', '建築', 5, 0, [node('building/tower', '塔樓', 2)]), node('props', '道具', 3)];
  const all = { id: ALL_CATEGORIES, label: '未分類', parent: null, depth: 0 };
  const createRow = { id: CREATE_CATEGORY, label: '新增「單體」', parent: null, depth: 0 };

  const none = pickerOptions(categoryRows(tree, '單體', new Set()), '單體', all, [], createRow);
  assert.deepEqual(none.rows.map(r => r.id), [CREATE_CATEGORY]);
  assert.deepEqual(pickerKey('Enter', none.rows, CREATE_CATEGORY), { kind: 'select', id: CREATE_CATEGORY });

  const partialCreate = { id: CREATE_CATEGORY, label: '新增「塔」', parent: null, depth: 0 };
  const partial = pickerOptions(categoryRows(tree, '塔', new Set()), '塔', all, [], partialCreate);
  assert.deepEqual(partial.rows.map(r => r.id), ['building', 'building/tower', CREATE_CATEGORY]);
  assert.deepEqual(pickerKey('ArrowDown', partial.rows, 'building/tower'), { kind: 'move', id: CREATE_CATEGORY });
  assert.deepEqual(pickerKey('End', partial.rows, 'building'), { kind: 'move', id: CREATE_CATEGORY });

  const unfiltered = pickerOptions(categoryRows(tree, '', new Set()), '', all, [], null);
  assert.equal(unfiltered.rows.some(r => r.id === CREATE_CATEGORY), false);
});

test('rehome source preselection prefers moved-from hints, then useful nearby or populated sources', () => {
  const tree = [
    node('building', '建築', 12, 3, [node('building/tower', '塔樓', 5), node('building/home', '民宅', 4)]),
    node('props', '道具', 4, 5),
    node('solo', '單體', 1, 0),
    node('empty', '空類', 0, 0),
  ];
  const idx = indexCategories(tree);

  const soloOpts = rehomeSourceOptions(tree, idx, 'solo', 6);
  assert.equal(soloOpts.some(o => o.id === 'solo'), false);
  assert.deepEqual(defaultRehomeSources(soloOpts, 'solo', ['props/passive', UNCATEGORIZED], 6), ['props', UNCATEGORIZED]);
  assert.deepEqual(defaultRehomeSources(soloOpts, 'solo', [], 6), [UNCATEGORIZED]);
  assert.deepEqual(defaultRehomeSources(rehomeSourceOptions(tree, idx, 'solo', 0), 'solo', [], 0), ['building']);

  const childOpts = rehomeSourceOptions(tree, idx, 'building/tower', 0);
  assert.equal(childOpts.some(o => o.id === 'building/tower'), false);
  assert.deepEqual(defaultRehomeSources(childOpts, 'building/tower', [], 0), ['building']);

  const emptyParentTree = [
    node('parent', '上層', 0, 0, [node('parent/target', '目標', 0)]),
    node('other', '其他', 3),
  ];
  const emptyParentOptions = rehomeSourceOptions(emptyParentTree, indexCategories(emptyParentTree), 'parent/target', 2);
  assert.deepEqual(defaultRehomeSources(emptyParentOptions, 'parent/target', [], 2), [UNCATEGORIZED]);
  const noUncategorized = rehomeSourceOptions(emptyParentTree, indexCategories(emptyParentTree), 'parent/target', 0);
  assert.deepEqual(defaultRehomeSources(noUncategorized, 'parent/target', [], 0), ['other']);
  const emptyTree = [node('target', '目標', 0), node('empty', '空類', 0)];
  assert.deepEqual(defaultRehomeSources(rehomeSourceOptions(emptyTree, indexCategories(emptyTree), 'target', 0), 'target', [], 0), [UNCATEGORIZED]);
});

test('HTTP transport maps all taxonomy management, move, undo and judge endpoints to the contract', async t => {
  const calls: { url: string; method: string; ifMatch: string | null; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: address,
      method: init?.method ?? 'GET',
      ifMatch: headers.get('If-Match'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    return new Response(JSON.stringify({ revision: 'r9', item: { id: 'solo', moved: 1 }, state: 'idle', target: null, total: 0, done: 0, suggested: 0, error: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  await http.createAssetCategory({ parent: null, label: '單體' }, 'r1');
  await http.patchAssetCategory('solo', { label: '場景單體', note: '獨立物件', parent: 'props' }, 'r2');
  await http.deleteAssetCategory('props/solo', 'r3');
  await http.moveAssets({ category: 'props', paths: ['a.png'], sets: [] }, 'r4');
  await http.undo();
  await http.startRehome({ target: 'props', sources: ['building', '_none'], note: '獨立物件' });
  await http.judge();

  assert.deepEqual(calls, [
    { url: '/api/taxonomy/assets', method: 'POST', ifMatch: 'r1', body: { parent: null, label: '單體' } },
    { url: '/api/taxonomy/assets?id=solo', method: 'PATCH', ifMatch: 'r2', body: { label: '場景單體', note: '獨立物件', parent: 'props' } },
    { url: '/api/taxonomy/assets?id=props%2Fsolo', method: 'DELETE', ifMatch: 'r3', body: null },
    { url: '/api/assets/move', method: 'POST', ifMatch: 'r4', body: { category: 'props', paths: ['a.png'], sets: [] } },
    { url: '/api/undo', method: 'POST', ifMatch: null, body: null },
    { url: '/api/judge/rehome', method: 'POST', ifMatch: null, body: { target: 'props', sources: ['building', '_none'], note: '獨立物件' } },
    { url: '/api/judge', method: 'GET', ifMatch: null, body: null },
  ]);
});

test('mock project edits and a complete judge proposal batch can each be undone', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  clearUndoStack();
  await mock.rescan();
  t.mock.timers.tick(3000);
  const plugin = await mock.installPlugin({ path: '/demo/plugins/asset-judge' });
  await mock.enablePlugin(plugin.id, { enabled: true, revision: plugin.revision });

  const meta = await mock.meta();
  assert.equal(meta.taxonomy_editable, true);
  assert.equal(meta.judge, true);

  const beforeTax = await mock.taxonomy();
  const sample = (await mock.assets({ limit: 2 })).items[0];
  const originalCategory = sample.category;

  const revision = (await mock.planned()).revision;
  const created = await mock.createAssetCategory({ parent: null, label: '樹木', note: '獨立大件' }, revision);
  const child = await mock.createAssetCategory({ parent: created.item.id, label: '枯樹' }, revision);
  assert.equal((await mock.planned()).revision, revision);
  assert.equal((await mock.asset(sample.path)).category, originalCategory);
  assert.deepEqual((await mock.taxonomy()).assets.find(item => item.id === created.item.id)?.children.map(item => [item.id, item.count]),
    [[child.item.id, 0]]);
  await mock.undo();
  assert.deepEqual((await mock.taxonomy()).assets.find(item => item.id === created.item.id)?.children, []);
  await mock.moveAssets({ paths: [sample.path], sets: [], category: created.item.id });
  const movedDetail = await mock.asset(sample.path);
  assert.equal(movedDetail.category, created.item.id);
  assert.equal(movedDetail.category_source, 'human');
  assert.equal(movedDetail.suggestion, null);

  const reparented = await mock.patchAssetCategory(created.item.id, { parent: 'instrument' });
  assert.ok(reparented.item.id.startsWith('instrument/'));
  assert.equal((await mock.asset(sample.path)).category, reparented.item.id);

  const deleted = await mock.deleteAssetCategory(reparented.item.id);
  assert.deepEqual(deleted.item, { id: 'instrument' });
  assert.equal((await mock.asset(sample.path)).category, 'instrument');

  await mock.undo();
  assert.equal((await mock.asset(sample.path)).category, reparented.item.id);
  await mock.undo();
  assert.equal((await mock.asset(sample.path)).category, created.item.id);
  await mock.undo();
  assert.equal((await mock.asset(sample.path)).category, originalCategory);
  assert.ok((await mock.taxonomy()).assets.some(item => item.id === created.item.id));
  await mock.undo();
  assert.equal((await mock.taxonomy()).assets.length, beforeTax.assets.length);

  await assert.rejects(mock.undo(), { status: 409, code: 'conflict' });

  const temp = await mock.createAssetCategory({ parent: null, label: '暫存測試類' });
  const job = await mock.startRehome({ target: temp.item.id, sources: ['illustration', 'instrument', '_none'] });
  t.mock.timers.tick(300);
  const mid = await mock.judge();
  assert.equal(mid.state, 'running');
  assert.ok(mid.done > 0 && mid.done < mid.total);
  t.mock.timers.tick(300);
  t.mock.timers.tick(300);
  const finished = await mock.judge();
  assert.equal(finished.state, 'done');
  await mock.undo();
  assert.equal((await mock.assets({ suggested: true, suggestion: temp.item.id })).total, 0);

  await mock.deleteAssetCategory(temp.item.id);
});
