import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContextFocus, DriftCommit } from '@contract';
import { edgeGeometry, mapGeometry, moduleColumns, moduleHref, nodeHeight, nodeWidth, readModuleLocation, visibleEdgeBadges } from '../src/features/tree/moduleState';
import { appendFocus, focusKey, focusLabel } from '../src/shared/assistantFocus';
import { driftCopy } from '../src/shared/driftFindings';
import { parseHash } from '../src/routes';

const commit: DriftCommit = { sha: '0123456789', short: '0123456', date: '2026-12-01T00:00:00Z', subject: '移除舊名稱' };

test('dense edge counts yield to the highest-priority count without hiding nearby separate counts', () => {
  const selected = { x: 50, y: 114, width: 30 };
  const overlaps = { x: 70, y: 132, width: 22 };
  const separateRow = { x: 49, y: 145, width: 22 };
  const separateColumn = { x: 100, y: 114, width: 22 };
  assert.deepEqual([...visibleEdgeBadges([selected, overlaps, separateRow, separateColumn])], [selected, separateRow, separateColumn]);
});

test('the map uses published order and layer regardless of arrival order', () => {
  const nodes = [{ id: 'right', layer: 0, order: 1 }, { id: 'lower', layer: 1, order: 0 }, { id: 'left', layer: 0, order: 0 }];
  const { points, width, height } = mapGeometry(nodes);
  assert.deepEqual(mapGeometry(nodes.slice().reverse()).points, points);
  const a = points.get('left')!, b = points.get('right')!, c = points.get('lower')!;
  assert.ok(b.x >= a.x + nodeWidth && b.y === a.y);
  assert.equal(c.x * 2, a.x + b.x);
  assert.ok(c.y > b.y + nodeHeight && c.y + nodeHeight < height);
  const forward = edgeGeometry(a, b, width), reverse = edgeGeometry(b, a, width);
  assert.ok(forward.y > a.y + nodeHeight && reverse.y < a.y);
  const down = edgeGeometry(a, c, width);
  assert.ok(down.y > a.y + nodeHeight && down.y < c.y);
});

test('wide layers wrap in published order without moving existing nodes on later refresh', () => {
  const wide = Array.from({ length: 14 }, (_, order) => ({ id: `module-${order}`, layer: 0, order }));
  const viewport = 790;
  const columns = moduleColumns(viewport);
  const baseline = mapGeometry(wide, columns);
  assert.ok(baseline.width * .74 <= viewport);
  const first = baseline.points.get(wide[0].id)!;
  const nextRow = baseline.points.get(wide[columns].id)!;
  assert.ok(nextRow.y >= first.y + nodeHeight + 20);
  const refreshed = mapGeometry([...wide.slice(1).map(node => ({ ...node, layer: 1, order: node.order - 1 })),
    { id: 'new', layer: 0, order: 0 }], columns, baseline);
  for (const node of wide.slice(1)) assert.deepEqual(refreshed.points.get(node.id), baseline.points.get(node.id));
  const added = refreshed.points.get('new')!;
  assert.ok([...refreshed.points.values()].every(point => point === added
    || Math.abs(point.x - added.x) >= nodeWidth || Math.abs(point.y - added.y) >= nodeHeight));
});

test('module scopes and document links survive a hash navigation round trip', () => {
  const { view, params } = parseHash(moduleHref('group:資產 + UI/面板', true));
  assert.equal(view, 'tree');
  assert.deepEqual(readModuleLocation(params), { modules: true, scope: 'group:資產 + UI/面板', docs: true });
  assert.deepEqual(readModuleLocation(parseHash(moduleHref(undefined, false)).params), { modules: true, scope: undefined, docs: false });
  assert.equal(readModuleLocation(parseHash('#/tree?path=docs%2Fguide.md').params).modules, false);
});

test('focus deduplicates the same kind and target without crowding out different investigations', () => {
  const first = { kind: 'impact', path: 'guide.md' } as const;
  const samePath = { kind: 'drift', path: first.path } as const;
  const items: ContextFocus[] = [first, { ...first }, samePath, { kind: 'module', id: 'group:guide' }, { kind: 'rule', id: 'guard' }, { kind: 'rule', id: 'extra' }];
  const attached = appendFocus([], items);
  assert.deepEqual(attached, [items[0], items[2], items[3], items[4]]);
  assert.notEqual(focusKey(first), focusKey(samePath));
  assert.match(focusLabel(samePath, '安裝指南'), /文件過期：安裝指南/);
  assert.deepEqual(appendFocus(attached.filter(entry => focusKey(entry) !== focusKey(first)), [items[5]]), [items[2], items[3], items[4], items[5]]);
});

test('drift distinguishes certain evidence from possible edits after publication', () => {
  const removed = driftCopy({ kind: 'removed_name', line: 9, name: 'legacyName', evidence: { path: 'src/index.ts', text: 'let legacyName;', commit } });
  assert.equal(removed.subject, 'legacyName');
  assert.equal(removed.commit, commit);
  assert.doesNotMatch(removed.label, /可能/);
  const possible = driftCopy({ kind: 'changed_after', line: 12, target: 'src/index.ts', commits: 3, lines: 88, last: commit });
  assert.match(possible.label, /可能/);
  assert.match(possible.detail, /3 筆提交.*88 行/);
  const renamed = driftCopy({ kind: 'renamed', line: 6, col: 1, raw: './old.md', old_path: 'docs/old.md', new_path: 'docs/new.md', replacement: './new.md', commit });
  assert.equal(renamed.detail, 'docs/new.md');
});
