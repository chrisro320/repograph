import type { PreviewCandidate, PreviewerDescription, PreviewSession, PreviewStatus, PreviewSwap, PreviewWriteResult } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { isUnder, nodes, pathRefs, setFileSource, sourceOf } from './files';
import { delay, readOnly, requireWritable, scanAfterMove } from './jobs';
import { previewFailedCandidate, previewRefreshFailure, scenario } from './scenario';

const id = 'demo';
const key = 'repograph.mock.preview.demo';
const swapKey = 'repograph.mock.preview.swaps.v1';
const swaps: PreviewSwap[] = JSON.parse(globalThis.localStorage?.getItem(swapKey) ?? '[]');
for (let i = swaps.length - 1; i >= 0; i--) {
  const swap = swaps[i];
  if (swap.state === 'applied') setFileSource(swap.target, swap.to_sha);
}
const description: PreviewerDescription = {
  protocol: 1, label: '示範場景預覽', root_marker: 'DECISIONS.md', scene_extensions: ['md'], target_extensions: ['png', 'json'],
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
const colors = ['#caa575', '#64988a', '#a36750', '#778bba', '#ac7480', '#b69a54'];
const jpeg = new Map<string, Promise<Blob>>();
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const extension = (path: string) => /[^/.]\.([^/.]+)$/u.exec(fileName(path))?.[1].toLowerCase();
const stem = (path: string) => fileName(path).replace(/\.[^.]+$/, '').toLowerCase();
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const status = (): PreviewStatus => ({ read_only: readOnly, previewers: [{ id, enabled, description, error: null }] });
const badRequest = (message: string) => new RequestError(400, 'bad_request', message);
const previewConflict = (message: string) => new RequestError(409, 'conflict', message);
const demoScene = 'docs/art/art-bible.md';
const demoFolder = 'docs/art/ui-kit/c-kit/bars';

function requirePreviewer(previewer = id) {
  if (!enabled || previewer !== id) throw new RequestError(503, 'unavailable', '請先在設定中啟用場景預覽外掛。');
}

function rootFor(path: string) {
  for (let root = parent(path);; root = parent(root)) {
    if (nodes.get(root ? `${root}/${description.root_marker}` : description.root_marker)?.type === 'file') return root;
    if (!root) throw badRequest('這個檔案不在可預覽的專案裡');
  }
}

function indexedFiles(ext: string, root: string) {
  return [...nodes.values()].filter(file => file.type === 'file' && isUnder(file.path, root) && extension(file.path) === ext)
    .map(file => file.path).sort();
}

function targetExtension(path: string) {
  const ext = extension(path);
  if (!ext || !description.target_extensions.includes(ext) || nodes.get(path)?.type !== 'file') {
    throw badRequest('這個檔案不在可預覽的專案裡');
  }
  return ext;
}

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
      if (previewFailedCandidate !== null && (selected === previewFailedCandidate ||
        ready.candidates.some(item => item.key === selected && item.path === previewFailedCandidate))) {
        const message = '這個檔案的內容格式不完整。';
        publish({ ...ready, version: ready.version + 1, current: { ...current, state: 'failed', message },
          candidates: ready.candidates.map(item => item.key === selected ? { ...item, state: 'failed', message } : item) });
        return;
      }
      publish({ ...ready, version: ready.version + 1, current: { ...current, state: 'ready' }, shown: { trial, key: selected },
        original: selected === 'original' ? { ...ready.original, still_trial: trial } : ready.original,
        candidates: selected === 'original' ? ready.candidates : ready.candidates.map(item => item.key === selected
          ? { ...item, state: 'ready', still_trial: trial, message: null } : item) });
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
  const width = canvas.width;
  const height = canvas.height;
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#182833');
  sky.addColorStop(.65, '#527575');
  sky.addColorStop(1, '#e7b18a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const polygon = (fill: string, points: [number, number][]) => {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  polygon('#e8ba90', [[468, 55], [486, 55], [501, 70], [501, 88], [486, 103], [468, 103], [453, 88], [453, 70]]);
  polygon('#537466', [[0, 222], [82, 128], [136, 172], [211, 100], [277, 169], [358, 126], [450, 214], [566, 129], [640, 196], [640, 360], [0, 360]]);
  polygon('#2d5149', [[0, 248], [86, 203], [190, 218], [288, 166], [373, 212], [478, 188], [640, 244], [640, 360], [0, 360]]);
  polygon('#254038', [[0, 274], [159, 241], [307, 263], [507, 227], [640, 258], [640, 360], [0, 360]]);
  polygon('#54706a', [[376, 253], [417, 256], [355, 279], [402, 299], [321, 327], [346, 360], [225, 360], [288, 320], [372, 298], [328, 277]]);
  for (const [x, y, size] of [[44, 277, 29], [105, 290, 26], [177, 258, 23], [212, 304, 27], [491, 259, 23], [559, 305, 30], [605, 278, 26]]) {
    polygon('#172c29', [[x, y - size], [x + size * .6, y], [x - size * .6, y]]);
    ctx.fillRect(x - 2, y, 4, size * .3);
  }
  polygon('#182523', [[224, 263], [303, 242], [458, 270], [414, 294], [306, 282], [244, 280]]);
  polygon('#634d42', [[253, 204], [302, 189], [302, 269], [253, 254]]);
  polygon('#8a725e', [[302, 189], [424, 208], [424, 262], [302, 269]]);
  polygon('#42362e', [[345, 226], [374, 228], [374, 266], [345, 267]]);
  polygon('#e8ba90', [[276, 222], [284, 221], [284, 237], [276, 236]]);
  polygon('#e8ba90', [[392, 228], [405, 230], [405, 243], [392, 242]]);
  polygon(color, [[227, 210], [284, 147], [411, 161], [445, 215], [302, 203]]);
  polygon('#ffffff32', [[284, 147], [411, 161], [445, 215], [302, 203]]);
  polygon('#191d29', [[303, 201], [445, 213], [445, 218], [302, 207], [227, 213], [227, 209]]);
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('無法建立示範畫面。')), 'image/jpeg');
  return promise;
}

export const previewMethods: Pick<Client, 'previewStatus' | 'previewScenes' | 'previewCandidates' | 'enablePreviewer' | 'openPreview' |
  'previewSession' | 'closePreview' | 'previewTrial' | 'selectPreview' | 'previewFrame' | 'previewSwaps' | 'applyPreview' | 'undoPreview'> = {
  previewStatus: async signal => { signal?.throwIfAborted(); return status(); },
  previewScenes: async (target, signal) => {
    signal?.throwIfAborted();
    requirePreviewer();
    targetExtension(target);
    if (scenario === 'scene-swap') await delay(500, signal);
    const root = rootFor(target);
    const scenes = indexedFiles('md', root).filter(path => !path.split('/').some(part => part.startsWith('.')));
    const inbound = new Set(pathRefs(target).inbound.filter(ref => ref.match === 'exact').map(ref => ref.from));
    if (target === `${demoFolder}/bar-frame-empty.png` || target === `${demoFolder}/village-look-default.json`) inbound.add(demoScene);
    return { previewer: id, target, using: scenes.filter(path => inbound.has(path)) };
  },
  previewCandidates: async (target, q, signal) => {
    signal?.throwIfAborted();
    requirePreviewer();
    const files = indexedFiles(targetExtension(target), '').filter(path => path !== target && !isUnder(path, '.repograph'));
    if (q !== undefined) return { target, files: files.filter(path => path.toLowerCase().includes(q.toLowerCase())).slice(0, 100) };
    const name = stem(target);
    const similarNames = files.filter(path => stem(path).includes(name) || name.includes(stem(path)));
    return { target, files: [...new Set([...similarNames, ...files.filter(path => parent(path) === parent(target))])].slice(0, 24) };
  },
  enablePreviewer: async input => {
    if (input.previewer !== id) throw new RequestError(404, 'not_found', '未登記這個場景預覽外掛。');
    enabled = input.enabled;
    globalThis.localStorage?.setItem(key, enabled ? '1' : '0');
    return status();
  },
  openPreview: async input => {
    requirePreviewer(input.previewer);
    if (nodes.get(input.scene)?.type !== 'file' || !description.scene_extensions.includes(extension(input.scene) ?? '')) {
      throw badRequest('這個檔案不能開啟場景預覽。');
    }
    const root = rootFor(input.scene);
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
    if (!isUnder(target, next.root) || nodes.get(candidate)?.type !== 'file' || nodes.get(target)?.type !== 'file') {
      throw badRequest('這個檔案不在可預覽的專案裡');
    }
    const ext = extension(candidate);
    if (!ext || !next.target_extensions.includes(ext) || ext !== extension(target)) throw badRequest(`只能換成 .${extension(target)} 檔`);
    if (candidate === target) throw badRequest('不能換成同一個檔案。');
    if (next.target && next.target !== target) throw previewConflict(`這次在比較 ${fileName(next.target)}，要換另一個檔案請先重新開始。`);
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
