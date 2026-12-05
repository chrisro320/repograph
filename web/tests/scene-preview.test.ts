import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PreviewerInfo, PreviewRun, PreviewSession, PreviewSwap } from '@contract';
import { canDragPreview, latestUndoablePreviewSwap, previewApplyAction, previewComparisonCandidate, previewDrop, previewStatusLine, previewWriteText, scenePreviewer } from '../src/features/tree/scenePreviewState';
import { href, parseHash, treePreviewFileHref, treePreviewHref, treePreviewScene } from '../src/routes';

const file = (path: string) => ({ type: 'file' as const, path });
const root = 'projects/demo';
const candidate = file(`${root}/candidate.PNG`);
const target = file(`${root}/target.png`);
const baseline = { original: { sha256: null, still_trial: 0 }, root, target: null, target_extensions: ['.png', 'json'], fatal: null };
const shown = { key: 'B', trial: 2 };
const run = (state: PreviewRun['state'], message: string | null = null): PreviewRun => ({ key: 'C', trial: 3, state, message });

test('the previous rendered version stays identified when a later trial imports, reloads, or fails', () => {
  assert.equal(previewStatusLine({ current: run('importing'), shown, fatal: null }), '正在匯入 C…');
  assert.equal(previewStatusLine({ current: run('loading'), shown, fatal: null }), '正在重載場景 C…');
  assert.equal(previewStatusLine({ current: run('failed', '圖片格式錯誤'), shown, fatal: null }), 'C 載入失敗：圖片格式錯誤 · 目前顯示 B');
  assert.equal(previewStatusLine({ current: run('failed', '圖片格式錯誤'), shown: null, fatal: null }), 'C 載入失敗：圖片格式錯誤');
  assert.equal(previewStatusLine({ current: { ...run('loading'), key: 'B' }, shown, fatal: null }), '正在重載場景 B…');
  assert.equal(previewStatusLine({ current: run('ready'), shown: { key: 'C', trial: 3 }, fatal: null }), '');
});

test('a failed candidate compares the frame still on screen, not its own earlier render', () => {
  const candidates: PreviewSession['candidates'] = [
    { key: 'B', path: `${root}/blue.png`, sha256: 'b', message: null, state: 'ready', still_trial: 2 },
    { key: 'C', path: `${root}/broken.png`, sha256: 'c', message: '圖片格式錯誤', state: 'failed', still_trial: 1 },
  ];
  assert.deepEqual(previewComparisonCandidate({ current: run('failed'), shown, candidates }), { key: 'B', trial: 2 });
  assert.equal(previewComparisonCandidate({ current: run('failed'), shown: { key: 'original', trial: 0 }, candidates }), null);
  assert.equal(previewComparisonCandidate({ current: run('failed'), shown: null, candidates }), null);
});

test('dragging waits for the original still and refuses mismatched extensions, paths outside root, and a new target', () => {
  const waiting = { ...baseline, original: { ...baseline.original, still_trial: null } };
  assert.equal(canDragPreview(candidate, waiting), false);
  assert.deepEqual(previewDrop(candidate, target, waiting), { valid: false, text: '等原版畫面出來後再拖' });
  assert.equal(canDragPreview(candidate, baseline), true);
  assert.deepEqual(previewDrop(candidate, target, baseline), { valid: true, text: '用 candidate.PNG 試換 target.png' });
  assert.equal(previewDrop(candidate, file(`${root}/target.json`), baseline).text, '只能換成 .png 檔');
  assert.equal(previewDrop(candidate, file(`${root}-other/target.png`), baseline).text, '只能試換預覽根目錄內的檔案');
  assert.equal(previewDrop(file(`${root}/../target.png`), target, baseline).valid, false);
  assert.equal(previewDrop(candidate, { ...target, type: 'dir' }, baseline).valid, false);
  assert.equal(previewDrop(candidate, candidate, baseline).valid, false);
  const fixed = { ...baseline, target: target.path };
  assert.equal(previewDrop(candidate, target, fixed).valid, true);
  assert.equal(previewDrop(candidate, file(`${root}/another.png`), fixed).text, '這次比較的目標是 target.png，要換目標請先重新開始');
});

test('only real files matching a usable, enabled previewer offer the entry', () => {
  const ready: PreviewerInfo = { id: 'ready', enabled: true, error: null, description: {
    protocol: 1, label: '測試的場景預覽', scene_extensions: ['.scene'], target_extensions: ['png'], root_marker: 'project.json', keep: [],
    width: 640, height: 360, requirements: [{ id: 'render', label: '繪圖工具', ok: true, fix: null }],
  } };
  const missing: PreviewerInfo = { ...ready, id: 'missing', description: { ...ready.description!, requirements: [{
    id: 'render', label: '繪圖工具', ok: false, fix: '先安裝繪圖工具。',
  }] } };
  const scene = file(`${root}/maps/start.SCENE`);
  assert.equal(scenePreviewer(scene, [missing, { ...ready, enabled: false }, { ...ready, description: null }]), undefined);
  assert.equal(scenePreviewer(scene, [missing, ready])?.id, 'ready');
  assert.equal(scenePreviewer({ ...scene, type: 'dir' }, [ready]), undefined);
  assert.equal(scenePreviewer(file(`${root}/maps/start.scene.bak`), [ready]), undefined);
});

test('the apply label describes the exact selection and the disabled reason tracks that selection', () => {
  const facts: Pick<PreviewSession, 'current' | 'target' | 'read_only' | 'applicable' | 'fatal'> = {
    target: target.path, current: { key: 'B', trial: 2, state: 'ready', message: null }, read_only: false, applicable: true, fatal: null,
  };
  assert.deepEqual(previewApplyAction(facts), { label: '套用 B 到 target.png', reason: null });
  const blocked = { ...facts, applicable: false };
  assert.equal(previewApplyAction({ ...blocked, read_only: true }).reason, '唯讀模式不能套用');
  assert.equal(previewApplyAction({ ...blocked, current: { ...facts.current, state: 'loading' } }).reason, 'B 還在載入');
  assert.equal(previewApplyAction({ ...blocked, current: { ...facts.current, state: 'failed' } }).reason, 'B 載入失敗，無法套用');
  assert.equal(previewApplyAction({ ...blocked, current: { ...facts.current, key: 'original' } }).reason, '請先選擇試換版');
  assert.equal(previewApplyAction(blocked).reason, 'B 已套用');
});

test('preview navigation round trips a scene path without replacing the selected file or tree filters', () => {
  const current = parseHash(href('tree', { path: 'assets/icons/a.png', noise: 1 })).params;
  const scene = 'scenes/示範 & 開始.scene';
  const open = parseHash(treePreviewHref(current, scene)).params;
  assert.equal(treePreviewScene(open), scene);
  assert.equal(open.get('path'), 'assets/icons/a.png');
  assert.equal(open.get('noise'), '1');
  assert.equal(treePreviewHref(open, null), href('tree', current));
  const expired = parseHash(treePreviewFileHref(open, scene)).params;
  assert.equal(treePreviewScene(expired), null);
  assert.equal(expired.get('path'), scene);
  assert.equal(expired.get('noise'), '1');
});

test('successful writes distinguish a completed disk change from a failed project refresh', () => {
  const swap: PreviewSwap = { id: 'x', ts: '2026-12-05T00:00:00Z', scene: `${root}/example.scene`, target: target.path,
    candidate: candidate.path, from_sha: 'before', to_sha: 'after', state: 'applied', undoable: true };
  assert.deepEqual(previewWriteText({ swap, refreshed: true, refresh_error: null }, 'B'), { done: '已套用 B', written: null, warning: null });
  assert.deepEqual(previewWriteText({ swap, refreshed: false, refresh_error: '索引讀取失敗。' }, 'B'),
    { done: '已套用 B', written: '已寫入 target.png', warning: '重新整理失敗：索引讀取失敗。' });
  const restored = { ...swap, state: 'restored' as const, undoable: false };
  assert.deepEqual(previewWriteText({ swap: restored, refreshed: false, refresh_error: '索引讀取失敗。' }),
    { done: '已復原 target.png', written: null, warning: '重新整理失敗：索引讀取失敗。' });
});

test('reopening offers the newest eligible undo, not the newest incompatible or restored record', () => {
  const swap: PreviewSwap = { id: 'latest', ts: '2026-12-05T00:00:00Z', scene: `${root}/example.scene`, target: target.path,
    candidate: candidate.path, from_sha: 'before', to_sha: 'after', state: 'applied', undoable: true };
  const older = { ...swap, id: 'older', ts: '2026-12-04T00:00:00Z' };
  assert.equal(latestUndoablePreviewSwap([{ ...swap, id: 'changed', undoable: false }, swap, older])?.id, swap.id);
  assert.equal(latestUndoablePreviewSwap([{ ...swap, state: 'restored', undoable: false }, older])?.id, older.id);
  assert.equal(latestUndoablePreviewSwap([{ ...older, undoable: false }]), undefined);
});
