import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreviewCandidate, PreviewScenes, PreviewSession, PreviewSwap } from '@contract';
import { sceneSelection, stageView, writeView } from '../src/features/scene-swap/sceneSwapState';

const target = 'maps/landscape.json';
const scenes: PreviewScenes = { previewer: 'demo', target, using: [], others: ['maps/village.scene', 'maps/castle.scene'] };
const first: PreviewCandidate = { key: 'A', path: 'candidates/forest.json', sha256: 'forest', state: 'ready', message: null, still_trial: 1 };
const second: PreviewCandidate = { key: 'B', path: 'candidates/sunset.json', sha256: 'sunset', state: 'untried', message: null, still_trial: null };
const before = { id: 'session', trial: 1, key: 'A' };
const waiting: PreviewSession = {
  id: before.id, version: 4, previewer: 'demo', label: '示範', scene: 'maps/village.scene', root: 'maps',
  target_extensions: ['json'], target, width: 640, height: 360, original: { sha256: 'original', still_trial: 0 },
  candidates: [first, second], current: { trial: 2, key: 'B', state: 'loading', message: null }, shown: { trial: 1, key: 'A' },
  applicable: false, fatal: null, read_only: false,
};

test('switching files keeps the last frame until the new frame is painted', () => {
  const original: PreviewSession = { ...waiting, current: { trial: 0, key: 'original', state: 'ready', message: null },
    shown: { trial: 0, key: 'original' } };
  const preflight = stageView(original, { ...before, trial: 0, key: 'original' }, false);
  assert.equal(preflight.applyLabel, '就用這個');
  assert.equal(preflight.apply, undefined);
  const request = { path: 'alternate/red.png' };
  const loading = { ...request, run: { id: waiting.id, trial: 2 } };
  const pending = stageView(waiting, before, false);
  assert.equal(pending.visible, 1);
  assert.equal(pending.caption, '正在換上 sunset.json…');
  assert.equal(stageView(waiting, before, false, request).caption, '正在換上 red.png…');
  assert.equal(stageView(waiting, before, false, loading).caption, '正在換上 red.png…');
  const ready: PreviewSession = { ...waiting, applicable: true, shown: { trial: 2, key: 'B' },
    current: { ...waiting.current, state: 'ready' }, candidates: [first, { ...second, state: 'ready', still_trial: 2 }] };
  const notPainted = stageView(ready, before, false, loading);
  assert.equal(notPainted.visible, 1);
  assert.equal(notPainted.caption, '正在換上 red.png…');
  assert.equal(notPainted.apply, undefined);
  const painted = { ...before, trial: 2, key: 'B' };
  const visible = stageView(ready, painted, false, loading);
  assert.equal(visible.visible, 2);
  assert.equal(visible.caption, '現在看到：B sunset.json');
  assert.deepEqual(visible.apply, { kind: 'shown', key: 'B', trial: 2 });
  assert.equal(stageView(ready, painted, true).visible, 0);
  assert.equal(stageView(ready, painted, true).apply, undefined);
});

test('a failed trial allows only the last good candidate to be reselected for apply', () => {
  const message = '格式不完整。';
  const failed: PreviewSession = { ...waiting, current: { ...waiting.current, state: 'failed', message },
    candidates: [first, { ...second, state: 'failed', message }] };
  const view = stageView(failed, before, false);
  assert.equal(view.visible, 1);
  assert.equal(view.caption, '現在看到：A forest.json');
  assert.equal(view.applyLabel, '就用 A');
  assert.deepEqual(view.apply, { kind: 'reselect', key: 'A', path: first.path });
  const failedFromOriginal = { ...failed, shown: { key: 'original', trial: 0 } };
  assert.equal(stageView(failedFromOriginal, { ...before, key: 'original', trial: 0 }, false).apply, undefined);
  assert.equal(view.failure, message);
});

test('only a swap predating this dialog appears in history', () => {
  const swap: PreviewSwap = { id: 'swap', ts: '', target, candidate: second.path, scene: waiting.scene, from_sha: 'original',
    to_sha: 'sunset', state: 'applied', undoable: true };
  assert.deepEqual(writeView({ state: 'applied', key: 'B' }, [swap], false, null), {
    undo: swap, history: undefined, message: '已換上 B，專案裡的檔案已更新',
  });
  assert.deepEqual(writeView(undefined, [swap], false, null), {
    undo: swap, history: undefined, message: '換上去之後，隨時可以一鍵還原',
  });
  assert.equal(writeView(undefined, [swap], false, swap.id).history, swap);
  assert.equal(writeView(undefined, [swap], true, swap.id).undo, undefined);
  assert.deepEqual(writeView({ state: 'restored' }, [{ ...swap, state: 'restored', undoable: false }, swap], false, swap.id), {
    undo: undefined, history: undefined, message: '已還原成原本的',
  });
});

test('unreferenced files let the user choose a scene instead of opening an unrelated one', () => {
  assert.deepEqual(sceneSelection(scenes), { options: scenes.others, selected: undefined, needsChoice: true });
  assert.deepEqual(sceneSelection(scenes, scenes.others[1]), { options: scenes.others, selected: scenes.others[1], needsChoice: false });
  const using = ['maps/current.scene'];
  assert.deepEqual(sceneSelection({ ...scenes, using }), { options: [...using, ...scenes.others], selected: using[0], needsChoice: false });
});
