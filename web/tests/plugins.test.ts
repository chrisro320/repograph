import assert from 'node:assert/strict';
import test from 'node:test';

test('mock project permission gates every model operation and recommendations never install a program', async t => {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=plugins&mockReadOnly=0') });
  t.after(() => { if (location) Object.defineProperty(globalThis, 'location', location); else Reflect.deleteProperty(globalThis, 'location'); });
  t.mock.method(globalThis, 'fetch', () => assert.fail('demo accessed a real server'));
  const { api, judgeTools, mockControls } = await import('../src/api/mock');
  const list = await api.plugins();
  const judge = list.installed.find(p => p.enabled)!;
  assert.deepEqual(list.installed.filter(p => !p.enabled).map(p => p.id), ['file-notes']);
  assert.deepEqual(list.recommended_missing, ['image-preview']);
  const disabled = await api.enablePlugin(judge.id, { enabled: false, revision: judge.revision });
  assert.deepEqual((await api.judgeTools()).tools, []);
  assert.equal((await api.meta()).judge, false);
  for (const request of [api.judgeTool(judge.id), api.judgeModels(judge.id), api.judgeConfig(judge.id), judgeTools.test(judge.id), api.startRehome({ target: 'props', sources: ['_none'] })]) {
    await assert.rejects(request);
  }
  await api.enablePlugin(judge.id, { enabled: true, revision: disabled.revision });
  assert.equal((await judgeTools.test(judge.id)).ok, true);
  assert.equal((await api.plugin(judge.id)).last_result?.message, '測試連線完成。');
  const bundled = list.bundled.find(p => p.id === 'image-preview')!;
  assert.equal(bundled.status, 'not_installed');
  const preview = await api.installPlugin({ path: bundled.path });
  assert.equal((await api.plugins()).bundled[0].status, 'installed');
  assert.equal(preview.enabled, false);
  assert.deepEqual((await api.plugins()).recommended_missing, []);
  await api.removePlugin(preview.id);
  assert.deepEqual((await api.plugins()).recommended_missing, ['image-preview']);
  const next = await api.installPlugin({ path: '/demo/plugins/asset-judge-v2' });
  await assert.rejects(api.enablePlugin(judge.id, { enabled: true, revision: judge.revision }), { status: 409 });
  assert.equal((await api.rollbackPlugin(judge.id, { revision: next.revision })).version, judge.version);
  mockControls.toggleReadOnly();
  try {
    await assert.rejects(api.enablePlugin(judge.id, { enabled: false, revision: judge.revision }), { status: 403 });
    await assert.rejects(api.removePlugin(judge.id), { status: 403 });
    assert.deepEqual((await api.judgeTools()).tools, [judge.id]);
  } finally { mockControls.toggleReadOnly(); }
});

test('mock pack switches change the live pack list and meta, and the project default clears the choice', async t => {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=plugins&mockReadOnly=0') });
  t.after(() => { if (location) Object.defineProperty(globalThis, 'location', location); else Reflect.deleteProperty(globalThis, 'location'); });
  t.mock.method(globalThis, 'fetch', () => assert.fail('demo accessed a real server'));
  const { api, mockControls } = await import('../src/api/mock');
  const enabled = async () => (await api.meta()).packs.map(p => p.name);
  const frontend = (await api.plugins()).packs.find(p => p.name === 'frontend-design-system')!;
  assert.deepEqual([frontend.enabled, frontend.project_default, frontend.choice], [true, true, null]);
  const off = (await api.choosePack('frontend-design-system', { choice: false })).find(p => p.name === 'frontend-design-system')!;
  assert.deepEqual([off.enabled, off.choice], [false, false]);
  assert.ok(!(await enabled()).includes('frontend-design-system'));
  await api.choosePack('unity', { choice: true });
  assert.ok((await enabled()).includes('unity'));
  const back = (await api.choosePack('frontend-design-system', { choice: true })).find(p => p.name === 'frontend-design-system')!;
  assert.deepEqual([back.enabled, back.choice], [true, null]);
  await assert.rejects(api.choosePack('missing-pack', { choice: true }), { status: 404 });
  mockControls.toggleReadOnly();
  try { await assert.rejects(api.choosePack('unity', { choice: null }), { status: 403 }); }
  finally { mockControls.toggleReadOnly(); }
  await api.choosePack('unity', { choice: null });
});
