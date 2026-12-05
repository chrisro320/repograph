import type { PreviewCandidate, PreviewerDescription, PreviewSession, PreviewStatus, PreviewSwap, PreviewWriteResult } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { isUnder, nodes, setFileSource, sourceOf } from './files';
import { delay, readOnly, requireWritable, scanAfterMove } from './jobs';
import { previewFailedCandidate, previewRefreshFailure } from './scenario';

const id = 'demo';
const key = 'repograph.mock.preview.demo';
const swapKey = 'repograph.mock.preview.swaps.v1';
const swaps: PreviewSwap[] = JSON.parse(globalThis.localStorage?.getItem(swapKey) ?? '[]');
for (let i = swaps.length - 1; i >= 0; i--) {
  const swap = swaps[i];
  if (swap.state === 'applied') setFileSource(swap.target, swap.to_sha);
}
const description: PreviewerDescription = {
  protocol: 1, label: '示範場景預覽', root_marker: 'DECISIONS.md', scene_extensions: ['md'], target_extensions: ['png'],
  keep: [], requirements: [{ id: 'renderer', label: '示範繪圖', ok: true, fix: null }], width: 640, height: 360,
};
let enabled = globalThis.localStorage?.getItem(key) !== '0';
let session: PreviewSession | null = null;
let changed = new AbortController();
let run: AbortController | undefined;
let serial = 0;
let applied: { trial: number; swapId: string } | null = null;
let conflict = false;
export const previewConflictEnabled = () => conflict;
export function setPreviewConflict(enabled: boolean) { conflict = enabled; }
const colors = ['#293745', '#308576', '#ae623d', '#586ca5', '#a55263', '#9a8439'];
const jpeg = new Map<string, Promise<Blob>>();
const extension = (path: string) => /[^/.]\.([^/.]+)$/u.exec(path)?.[1].toLowerCase();
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const status = (): PreviewStatus => ({ read_only: readOnly, previewers: [{ id, enabled, description, error: null }] });
const badRequest = (message: string) => new RequestError(400, 'bad_request', message);
const previewConflict = (message: string) => new RequestError(409, 'conflict', message);

function canUndo(swap: PreviewSwap) {
  return !readOnly && swap.state === 'applied' && sourceOf(swap.target) === swap.to_sha;
}

function writeResult(swap: PreviewSwap): PreviewWriteResult {
  globalThis.localStorage?.setItem(swapKey, JSON.stringify(swaps));
  if (!previewRefreshFailure) scanAfterMove();
  return { swap, refreshed: !previewRefreshFailure, refresh_error: previewRefreshFailure ? '示範重新整理失敗。' : null };
}

function publish(next: PreviewSession | null) {
  session = next;
  changed.abort();
  changed = new AbortController();
}

function snapshot(): PreviewSession | null {
  return session && { ...session, read_only: readOnly,
    applicable: !readOnly && session.current.state === 'ready' && session.current.key !== 'original' && session.current.trial !== applied?.trial };
}

function active() {
  if (!session) throw new RequestError(404, 'not_found', '沒有開啟的場景預覽。');
  return session;
}

function start(next: PreviewSession, selected: string, trial: number) {
  run?.abort();
  const signal = (run = new AbortController()).signal;
  const current: PreviewSession['current'] = { key: selected, trial, state: trial === 0 ? 'loading' : 'importing', message: null };
  publish({ ...next, current });
  async function render() {
    try {
      if (trial !== 0) {
        await delay(280, signal);
        const loading = active();
        publish({ ...loading, version: loading.version + 1, current: { ...current, state: 'loading' } });
      }
      await delay(380, signal);
      const ready = active();
      if (selected === previewFailedCandidate) {
        const message = '素材無法載入。';
        publish({ ...ready, version: ready.version + 1, current: { ...current, state: 'failed', message },
          candidates: ready.candidates.map(item => item.key === selected ? { ...item, state: 'failed', message } : item) });
        return;
      }
      publish({ ...ready, version: ready.version + 1, current: { ...current, state: 'ready' }, shown: { trial, key: selected },
        original: selected === 'original' ? { ...ready.original, still_trial: trial } : ready.original,
        candidates: selected === 'original' ? ready.candidates : ready.candidates.map(item => item.key === selected
          ? { ...item, state: 'ready', still_trial: trial } : item) });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  void render();
  return snapshot()!;
}

function candidateKey(index: number): string {
  const letter = String.fromCharCode(65 + index % 26);
  return index < 26 ? letter : candidateKey(Math.floor(index / 26) - 1) + letter;
}

function makeFrame(color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = description.width;
  canvas.height = description.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('無法建立示範畫面。')), 'image/jpeg');
  return promise;
}

export const previewMethods: Pick<Client, 'previewStatus' | 'enablePreviewer' | 'openPreview' | 'previewSession' |
  'closePreview' | 'previewTrial' | 'selectPreview' | 'previewFrame' | 'previewSwaps' | 'applyPreview' | 'undoPreview'> = {
  previewStatus: async signal => { signal?.throwIfAborted(); return status(); },
  enablePreviewer: async input => {
    if (input.previewer !== id) throw new RequestError(404, 'not_found', '未登記這個場景預覽外掛。');
    enabled = input.enabled;
    globalThis.localStorage?.setItem(key, enabled ? '1' : '0');
    return status();
  },
  openPreview: async input => {
    if (!enabled || input.previewer !== id) throw new RequestError(503, 'unavailable', '請先在設定中啟用場景預覽外掛。');
    if (nodes.get(input.scene)?.type !== 'file' || !description.scene_extensions.includes(extension(input.scene) ?? '')) {
      throw badRequest('這個檔案不能開啟場景預覽。');
    }
    let root = parent(input.scene);
    while (nodes.get(root ? `${root}/${description.root_marker}` : description.root_marker)?.type !== 'file') {
      if (!root) throw badRequest('找不到場景的專案根目錄。');
      root = parent(root);
    }
    applied = null;
    return start({ id: String(++serial), version: 1, previewer: id, label: description.label, scene: input.scene, root,
      target_extensions: description.target_extensions, target: null, width: description.width, height: description.height,
      original: { sha256: null, still_trial: null }, candidates: [], shown: null, applicable: false, fatal: null,
      current: { trial: 0, key: 'original', state: 'loading', message: null }, read_only: readOnly }, 'original', 0);
  },
  previewSession: async (after, signal) => {
    signal?.throwIfAborted();
    if (session && after !== undefined && session.version <= after) {
      const wake = signal ? AbortSignal.any([signal, changed.signal]) : changed.signal;
      try { await delay(15_000, wake); }
      catch (error) { if (!wake.aborted) throw error; }
      signal?.throwIfAborted();
    }
    return snapshot();
  },
  closePreview: async () => {
    const closed = !!session;
    run?.abort();
    run = undefined;
    publish(null);
    return { closed };
  },
  previewTrial: async ({ candidate, target }) => {
    const next = active();
    if (!isUnder(candidate, next.root) || !isUnder(target, next.root) || nodes.get(candidate)?.type !== 'file' || nodes.get(target)?.type !== 'file') {
      throw badRequest('請選擇預覽根目錄內的檔案。');
    }
    const ext = extension(candidate);
    if (!ext || !next.target_extensions.includes(ext) || ext !== extension(target)) throw badRequest(`只能換成 .${extension(target) ?? 'png'} 檔`);
    if (candidate === target) throw badRequest('候選檔和目標檔不能是同一個檔案。');
    if (next.target && next.target !== target) throw new RequestError(409, 'conflict', `這次比較的目標是 ${next.target}，要換目標請先重新開始`);
    if (next.original.still_trial === null) throw badRequest('等原版畫面出來後再拖');
    const sha256 = sourceOf(candidate)!;
    const existing = next.candidates.find(item => item.sha256 === sha256);
    const added: PreviewCandidate = existing ?? { key: candidateKey(next.candidates.length), path: candidate, sha256,
      state: 'untried', message: null, still_trial: null };
    return start({ ...next, target, version: next.version + 1, original: next.target ? next.original : { ...next.original, sha256: sourceOf(target) },
      candidates: existing ? next.candidates : [...next.candidates, added] }, added.key, next.current.trial + 1);
  },
  selectPreview: async ({ key: selected }) => {
    const next = active();
    if (selected !== 'original' && !next.candidates.some(item => item.key === selected)) throw badRequest('找不到這個候選檔。');
    return start({ ...next, version: next.version + 1 }, selected, next.current.trial + 1);
  },
  previewFrame: async (trial, kind, signal) => {
    signal?.throwIfAborted();
    const next = active();
    const index = next.candidates.findIndex(item => item.still_trial === trial);
    if ((trial !== next.original.still_trial && index < 0 && next.shown?.trial !== trial) ||
      (kind === 'live' && next.shown?.trial !== trial)) throw new RequestError(404, 'not_found', '場景畫面尚未產生。');
    const color = index < 0 ? colors[0] : colors[1 + index % (colors.length - 1)];
    let frame = jpeg.get(color);
    if (!frame) { frame = makeFrame(color); jpeg.set(color, frame); }
    const blob = await frame;
    signal?.throwIfAborted();
    return blob;
  },
  previewSwaps: async (target, signal) => {
    signal?.throwIfAborted();
    return { swaps: swaps.filter(swap => swap.target === target).slice(0, 20).map(swap => ({ ...swap, undoable: canUndo(swap) })) };
  },
  applyPreview: async ({ trial }) => {
    requireWritable();
    const current = snapshot();
    if (!current?.applicable || trial !== current.current.trial || !current.target || !current.original.sha256) {
      throw previewConflict('這個試換版已不能套用，請重新選擇。');
    }
    const target = current.target;
    const from = current.original.sha256;
    if (conflict || sourceOf(target) !== from) throw previewConflict('目標已更新，請以新版重新試換');
    const candidate = current.candidates.find(entry => entry.key === current.current.key)!;
    const swap: PreviewSwap = { id: crypto.randomUUID(), ts: new Date().toISOString(), target, candidate: candidate.path,
      scene: current.scene, from_sha: from, to_sha: candidate.sha256, state: 'applied', undoable: true };
    setFileSource(target, swap.to_sha);
    swaps.unshift(swap);
    applied = { trial, swapId: swap.id };
    publish({ ...current, version: current.version + 1 });
    return writeResult(swap);
  },
  undoPreview: async ({ swap_id }) => {
    requireWritable();
    const at = swaps.findIndex(swap => swap.id === swap_id);
    const current = swaps[at];
    if (!current || conflict || !canUndo(current)) throw previewConflict('目標在套用後又被修改，保留現有內容');
    setFileSource(current.target, current.from_sha);
    const swap: PreviewSwap = { ...current, state: 'restored', undoable: false };
    swaps[at] = swap;
    if (applied?.swapId === swap.id && session) {
      applied = null;
      publish({ ...session, version: session.version + 1 });
    }
    return writeResult(swap);
  },
};
