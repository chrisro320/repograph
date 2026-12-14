import assert from 'node:assert/strict';
import test from 'node:test';
import { api, mockControls } from '../src/api/mock';
import { evaluateHealthVital, radarScanState } from '../src/shared/healthVital';
import { t } from '../src/i18n';
import type { Meta } from '@contract';

const clean = { hygiene_state: 'ready' as const, broken_refs: 0, format_mismatches: 0, duplicate_groups: 0 };

test('radar severity uses occurrences, mismatched files and duplicate groups, not job completion', () => {
  assert.deepEqual(evaluateHealthVital({ ...clean, broken_refs: 7, format_mismatches: 7, duplicate_groups: 42 }), {
    state: 'danger', label: t.overview.critical, summary: t.overview.issueCount(56), total: 56,
  });
  for (const key of ['broken_refs', 'format_mismatches', 'duplicate_groups']) {
    assert.equal(evaluateHealthVital({ ...clean, [key]: 1 }).state, 'caution');
  }
  assert.equal(evaluateHealthVital({ ...clean, broken_refs: 20 }).state, 'danger');
  assert.equal(evaluateHealthVital(clean).state, 'fine');
  assert.equal(evaluateHealthVital({ ...clean, duplicate_groups: null }).state, 'scanning');
  for (const state of ['pending', 'running', 'error'] as const) {
    const expected = state === 'error' ? 'danger' : 'scanning';
    assert.equal(evaluateHealthVital(clean, state).state, expected);
    assert.equal(evaluateHealthVital({ ...clean, hygiene_state: state }, 'ready').state, expected);
  }
  const meta = { scan: { state: 'ready' }, hygiene: { state: 'ready' } } as Meta;
  assert.equal(radarScanState(meta, true, null), 'running');
  assert.equal(radarScanState(meta, false, new Error()), 'error');
});

test('the interactive demo updates real fixture text, paths and duplicate evidence and reverses all three repairs', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  context.mock.timers.tick(4000);
  const report = await api.hygiene();
  const broken = report.broken.find(row => row.raw.endsWith('export-v0.md'))!;
  const before = await api.text(broken.from);
  const fix = { kind: 'broken' as const, path: broken.from, line: broken.line, col: broken.col, raw: broken.raw, new_path: 'docs/visual-language.md' };
  const format = report.format_mismatches.find(row => !row.noise)!;
  const ext = { kind: 'format' as const, path: format.path, detected: format.detected };
  const group = report.duplicates.find(row => row.paths.includes('reference/archived-route.png'))!;
  const copies = { hash: group.hash, keep: group.paths[0], paths: group.paths.slice(1) };
  mockControls.toggleReadOnly();
  try {
    for (const action of [api.repairHygiene(fix), api.repairHygiene(ext), api.deduplicate(copies)]) await assert.rejects(action, { status: 403 });
  } finally { mockControls.toggleReadOnly(); }
  const relinked = await api.repairHygiene(fix);
  assert.equal((await api.text(broken.from)).content, before.content.replace(broken.raw, '../visual-language.md'));
  assert.equal((await api.hygiene()).broken.length, report.broken.length - 1);
  await assert.rejects(api.repairHygiene(fix), { status: 409 });
  const renamed = await api.repairHygiene(ext);
  assert.equal((await api.hygiene()).format_mismatches.length, report.format_mismatches.length - 1);
  assert((await api.tree('design/studies')).children.some(node => node.name === 'station-proof.jpg'));
  const moved = await api.deduplicate(copies);
  assert(moved.batch?.items.length);
  context.mock.timers.tick(4000);
  assert((await api.tree('reference')).children.some(node => node.path === copies.keep));
  for (const item of moved.batch.items) assert(!(await api.tree('reference')).children.some(node => node.path === item.path));
  await api.restoreTrash({ batch_id: moved.batch.id });
  await api.undoChange(renamed.batch_id);
  await api.undoChange(relinked.batch_id);
  context.mock.timers.tick(4000);
  assert.deepEqual(await api.text(broken.from), before);
  const restored = await api.hygiene();
  for (const key of ['broken', 'format_mismatches', 'duplicates'] as const) assert.deepEqual(restored[key], report[key]);
});

test('removing a dead link keeps its text and undoes cleanly', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  context.mock.timers.tick(4000);
  const report = await api.hygiene();
  const link = report.broken.find(row => row.raw === 'archive/legend-draft.md')!;
  const before = await api.text(link.from);
  const line = before.content.split('\n')[link.line - 1];
  const label = line.slice(line.lastIndexOf('[', link.col - 1) + 1, line.lastIndexOf('](', link.col - 1));
  const removed = await api.repairHygiene({ kind: 'unlink', path: link.from, line: link.line, col: link.col, raw: link.raw });
  const after = (await api.text(link.from)).content.split('\n')[link.line - 1];
  assert(!after.includes(link.raw) && after.includes(label));
  context.mock.timers.tick(4000);
  assert.equal((await api.hygiene()).broken.length, report.broken.length - 1);
  await api.undoChange(removed.batch_id);
  context.mock.timers.tick(4000);
  assert.deepEqual(await api.text(link.from), before);
});

test('batch repairs apply as one undoable change and report what they skip', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  context.mock.timers.tick(4000);
  const report = await api.hygiene();
  const format = report.format_mismatches.find(row => !row.noise)!;
  const ext = { kind: 'format' as const, path: format.path, detected: format.detected };
  const links = report.broken.filter(row => row.from === 'docs/visual-language.md' && row.line === 9);
  assert.equal(links.length, 2);
  const before = await api.text('docs/visual-language.md');
  await assert.rejects(api.repairHygieneBatch({ items: [ext, { kind: 'broken', path: links[0].from, line: 9, col: links[0].col, raw: links[0].raw, new_path: 'design/studies' }] }), { status: 400 });
  const formats = await api.repairHygieneBatch({ items: [ext, ext] });
  assert.deepEqual([formats.repaired, formats.skipped.map(row => row.path)], [1, [format.path]]);
  const relinked = await api.repairHygieneBatch({ items: links.map((row, i) => ({ kind: 'broken' as const, path: row.from, line: row.line, col: row.col, raw: row.raw,
    new_path: i ? 'docs/design/offline-sync.md' : 'design/studies' })) });
  assert.deepEqual([relinked.repaired, relinked.skipped], [2, []]);
  const text = (await api.text('docs/visual-language.md')).content;
  for (const row of links) assert(!text.includes(row.raw));
  context.mock.timers.tick(4000);
  const fixed = await api.hygiene();
  assert.equal(fixed.broken.length, report.broken.length - 2);
  assert.equal(fixed.format_mismatches.length, report.format_mismatches.length - 1);
  await api.undoChange(relinked.batch_id);
  await api.undoChange(formats.batch_id);
  context.mock.timers.tick(4000);
  assert.deepEqual(await api.text('docs/visual-language.md'), before);
  const restored = await api.hygiene();
  for (const key of ['broken', 'format_mismatches'] as const) assert.deepEqual(restored[key], report[key]);
});
