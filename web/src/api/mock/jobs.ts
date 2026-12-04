import type { JobState, Meta, Progress } from '@contract';
import { paths } from '../../../mock/scenarios';
import { base } from '../../../mock/snapshot/project';
import { configuredMeta } from '../../../mock/snapshot/taxonomy';
import { RequestError } from '../client';
import { nodes } from './files';
import { scan } from './hygieneData';
import { readOnlyFlag, scenario } from './scenario';

const { project } = base;
const scanMs = 1000;
const hygieneMs = 2900;
// A scan may start just after the UI observes a ready index. Let the first batch of
// data reads time out together, then let a retry await the replacement index.
let timeoutPending = scenario === 'scanning';
let failHygiene = scenario === 'hygiene-error';
let since = Date.now() - (timeoutPending ? hygieneMs : 0);
const elapsed = () => Math.max(0, Date.now() - since);
declare const __MOCK_READ_ONLY__: boolean;
const defaultReadOnly = typeof __MOCK_READ_ONLY__ === 'boolean' && __MOCK_READ_ONLY__;
export let readOnly = (readOnlyFlag ?? globalThis.localStorage?.getItem('repograph.mockReadOnly') ?? (defaultReadOnly ? '1' : '0')) === '1';
export function toggleMockReadOnly() {
  readOnly = !readOnly;
  globalThis.localStorage?.setItem('repograph.mockReadOnly', readOnly ? '1' : '0');
}
export function requireWritable() {
  if (readOnly) throw new RequestError(403, 'read_only', '目前為唯讀模式，無法寫入。');
}
export function hygieneState(): JobState {
  const age = elapsed();
  if (age < scanMs) return 'pending';
  if (age < hygieneMs) return 'running';
  return failHygiene ? 'error' : 'ready';
}
export function progress(): Progress {
  const state = hygieneState();
  const total = scan.progress.total;
  const fraction = Math.min(1, Math.max(0, (elapsed() - scanMs) / (hygieneMs - scanMs)));
  const done = Math.floor(total * fraction * (failHygiene ? 0.5 : 1));
  return { state, total, done, error: state === 'error' ? '讀取檔案失敗，無法完成重複檔案比對。' : null };
}
export function meta(signal?: AbortSignal): Meta {
  signal?.throwIfAborted();
  const ready = elapsed() >= scanMs;
  const root = nodes.get('')!;
  return {
    ...paths, ...configuredMeta, version: '0.1.0', repo_name: project.name, read_only: readOnly,
    config_source: 'external', catalog_writable: !readOnly, taxonomy_editable: !readOnly, judge: true,
    scan: { state: ready ? 'ready' : 'running', files: Math.floor(Math.min(1, elapsed() / scanMs) * root.files!),
      bytes: Math.floor(Math.min(1, elapsed() / scanMs) * root.size), duration_ms: ready ? scanMs : null, error: null },
    hygiene: progress(), git_available: true,
  };
}
export async function rescan() {
  timeoutPending = false;
  failHygiene = false;
  since = Date.now();
  return meta();
}

export function delay(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', abort);
    resolve();
  }, ms);
  function abort() {
    clearTimeout(timer);
    reject(signal!.reason);
  }
  signal?.addEventListener('abort', abort, { once: true });
  return promise;
}

export async function waitForScan(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (timeoutPending) {
    await delay(120, signal);
    if (timeoutPending) {
      timeoutPending = false;
      since = Date.now();
    }
    throw new RequestError(503, 'scanning', '專案仍在掃描，請稍後重試。');
  }
  for (let remaining = scanMs - elapsed(); remaining > 0; remaining = scanMs - elapsed()) {
    await delay(remaining, signal);
  }
}
