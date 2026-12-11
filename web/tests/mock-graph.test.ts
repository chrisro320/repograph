import assert from 'node:assert/strict';
import test from 'node:test';
import { api, mockControls } from '../src/api/mock';

const scene = 'viewer/src/render';
const sim = 'viewer/src/sim';
const guide = 'docs/visual-language.md';

test('the mock joins existing groups in a single journal step and signs rule violations', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const original = await api.modules();
  const a = (await api.saveModuleGroup({ label: '畫面', paths: [scene] })).item.id;
  const b = (await api.saveModuleGroup({ label: '模擬', paths: [sim] })).item.id;
  await api.saveModuleGroup({ id: a, label: 'Chart core', paths: [scene, sim] });
  let graph = await api.modules();
  assert.deepEqual(graph.nodes.find(node => node.id === `group:${a}`)?.paths, [scene, sim]);
  assert.ok(!graph.nodes.some(node => node.id === `group:${b}`));
  await api.undo();
  graph = await api.modules();
  assert.equal(graph.nodes.find(node => node.id === `group:${a}`)?.label, '畫面');
  assert.equal(graph.nodes.find(node => node.id === `group:${b}`)?.label, '模擬');
  const packRule = original.rules.find(rule => rule.source.startsWith('pack:'))!;
  assert.ok(graph.violations.items.some(item => item.rule === packRule.id && item.target.startsWith(sim + '/')));
  await api.deleteBoundaryRule(packRule.id);
  assert.ok(!(await api.modules()).violations.items.some(item => item.rule === packRule.id));
  await api.undo();
  assert.ok((await api.modules()).violations.items.some(item => item.rule === packRule.id));
  await api.undo();
  await api.undo();
});

test('the demo publishes code references and keeps drift transactions separate from confirmation undo', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.rescan();
  t.mock.timers.tick(1050);
  const graph = await api.modules();
  const suggestion = graph.coverage.suggest!;
  const bundled = (await api.plugins()).bundled.find(plugin => plugin.id === suggestion.plugin_id)!;
  const plugin = await api.installPlugin({ path: bundled.path });
  await api.enablePlugin(plugin.id, { enabled: true, revision: plugin.revision });
  assert.equal((await api.modules()).coverage.pending, true);
  t.mock.timers.tick(1600);
  assert.ok((await api.modules()).cycles.some(cycle => cycle.includes(sim) && cycle.includes(scene)));
  const impact = await api.impact(`${sim}/survey.ts`);
  assert.ok(impact.second.groups.some(group => group.items.some(item => item.via.some(path => path.endsWith('/readout.ts')))));

  assert.equal((await api.drift(guide)).state, 'running');
  t.mock.timers.tick(1600);
  const before = (await api.drift(guide)).docs[0];
  const rename = before.findings.find(finding => finding.kind === 'renamed')!;
  assert.ok(before.findings.some(finding => finding.kind === 'changed_after'));
  await api.dismissDrift({ path: guide, basis: before.basis, dismissed: true });
  assert.equal((await api.drift(guide)).dismissed, 1);
  await api.undo();
  assert.equal((await api.drift(guide)).docs[0].basis, before.basis);

  const beforeText = (await api.text(guide)).content;
  const batch = await api.rewriteDrift({ path: guide, sha256: before.sha256!, old_path: rename.old_path, new_path: rename.new_path });
  const newLine = (await api.text(guide)).content.split('\n')[rename.line - 1];
  assert.ok(newLine.includes(rename.replacement));
  assert.ok(!newLine.includes(rename.raw));
  await assert.rejects(api.rewriteDrift({ path: guide, sha256: before.sha256!, old_path: rename.old_path, new_path: rename.new_path }), { status: 409 });
  await api.undoChange(batch.batch_id);
  assert.equal((await api.text(guide)).content, beforeText);

  mockControls.toggleReadOnly();
  try {
    await assert.rejects(api.saveModuleGroup({ label: '唯讀', paths: [scene] }), { status: 403 });
    await assert.rejects(api.dismissDrift({ path: guide, basis: before.basis, dismissed: true }), { status: 403 });
    await assert.rejects(api.rewriteDrift({ path: guide, sha256: before.sha256!, old_path: rename.old_path, new_path: rename.new_path }), { status: 403 });
  } finally { mockControls.toggleReadOnly(); }
});
