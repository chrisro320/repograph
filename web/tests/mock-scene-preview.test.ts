import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreviewSession } from '@contract';
import { createApiState } from '../src/api/cache';
import { api, mockControls } from '../src/api/mock';

const scene = 'docs/art/art-bible.md';
const dir = 'docs/art/ui-kit/c-kit/bars';
const target = `${dir}/bar-frame-empty.png`;
const a = `${dir}/bar-fill-crimson.png`;
const b = `${dir}/bar-fill-blue.png`;

async function ready(session: PreviewSession) {
  const signal = AbortSignal.timeout(5000);
  while (session.current.state !== 'ready') {
    assert.notEqual(session.current.state, 'failed');
    const next = await api.previewSession(session.version, signal);
    assert.ok(next);
    session = next;
  }
  return session;
}

test('the demo finds a scene from its asset and searches for compatible files across folders', async () => {
  const matching = await api.previewScenes(target);
  assert.deepEqual(matching, { previewer: 'demo', target, using: [scene] });
  assert.deepEqual((await api.previewCandidates(target)).files, [b, a, `${dir}/bar-fill-gold.png`]);
  assert.deepEqual((await api.previewCandidates(target, 'ART/REVIEW-BATCH/FIXES')).files, ['docs/art/review-batch/fixes/fix-build-mine-reserve.png']);
  const every = (await api.previewCandidates(target, '')).files;
  assert.ok(every.includes(a));
  assert.ok(every.includes('docs/art/review-batch/fixes/fix-build-mine-reserve.png'));
  assert.equal(every.includes(target), false);
});

test('only a supported file used by a scene qualifies for the preview action', async () => {
  const { loadPreviewTarget } = createApiState(api);
  assert.equal(await loadPreviewTarget(b), null);
  assert.deepEqual((await loadPreviewTarget(target))?.scenes, [scene]);

  const unavailable = createApiState({ ...api, previewScenes: async () => { throw new Error('預覽查詢失敗'); } });
  assert.equal(await unavailable.loadPreviewTarget(target), null);

  const disabled = createApiState({ ...api, previewStatus: async () => ({ previewers: [], read_only: false }) });
  assert.equal(await disabled.loadPreviewTarget(target), null);
});

test('apply writes only the chosen snapshot; conflicts protect the target and a later session can undo the write', async t => {
  t.after(async () => { mockControls.setPreviewConflict(false); await api.closePreview(); });
  const { children } = await api.tree(dir, true);
  const sizes = new Map(children.map(file => [file.path, file.size]));
  const { previewers: [previewer] } = await api.previewStatus();
  await ready(await api.openPreview({ previewer: previewer.id, scene }));
  const trialA = await api.previewTrial({ target, candidate: a });
  const trialB = await ready(await api.previewTrial({ target, candidate: b }));
  await assert.rejects(api.applyPreview({ trial: trialA.current.trial }), { status: 409 });
  mockControls.setPreviewConflict(true);
  await assert.rejects(api.applyPreview({ trial: trialB.current.trial }), { status: 409, message: '目標已更新，請以新版重新試換' });
  assert.equal((await api.tree(dir, true)).children.find(row => row.path === target)?.size, sizes.get(target));
  mockControls.setPreviewConflict(false);

  const { swap } = await api.applyPreview({ trial: trialB.current.trial });
  assert.equal(swap.candidate, b);
  assert.equal((await api.previewSession())?.applicable, false);
  assert.deepEqual((await api.tree(dir, true)).children.map(row => [row.path, row.size]),
    children.map(row => [row.path, sizes.get(row.path === target ? b : row.path)]));
  await api.undoPreview({ swap_id: swap.id });
  const afterUndo = await api.previewSession();
  assert.equal(afterUndo?.current.trial, trialB.current.trial);
  assert.equal(afterUndo?.applicable, true);
  const appliedAgain = (await api.applyPreview({ trial: trialB.current.trial })).swap;
  await api.closePreview();
  await api.openPreview({ previewer: previewer.id, scene });
  assert.equal((await api.previewSwaps(target)).swaps.find(row => row.undoable)?.id, appliedAgain.id);

  mockControls.setPreviewConflict(true);
  await assert.rejects(api.undoPreview({ swap_id: appliedAgain.id }), { status: 409, message: '目標在套用後又被修改，保留現有內容' });
  assert.equal((await api.tree(dir, true)).children.find(row => row.path === target)?.size, sizes.get(b));
  mockControls.setPreviewConflict(false);
  assert.equal((await api.undoPreview({ swap_id: appliedAgain.id })).swap.state, 'restored');
  assert.equal((await api.tree(dir, true)).children.find(row => row.path === target)?.size, sizes.get(target));
  assert.equal((await api.previewSwaps(target)).swaps.some(row => row.undoable), false);
});
