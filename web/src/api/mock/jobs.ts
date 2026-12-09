import type { FileComposition, JobState, Meta, Progress } from '@contract';
import { paths } from '../../../mock/scenarios';
import { planning } from '../../../mock/planning';
import { base } from '../../../mock/snapshot/project';
import { configuredMeta } from '../../../mock/snapshot/taxonomy';
import { RequestError } from '../client';
import { nodes } from './files';
import { graphDemo, graphGit, mockAssistant } from './graphFixtures';
import { scan } from './hygieneData';
import { catalogVersion, revision } from './revision';
import { readOnlyFlag, scenario } from './scenario';
import { roleDefinitions } from './setFacts';
import { codeExtractState, enabledPacks, judgeIds } from './plugins';

const { project } = base;
const scanMs = 1000;
const hygieneMs = 2900;
let since = Date.now() + (scenario === 'scanning' ? 120 : 0);
let previousVersion = 0;
let previousHygiene: Progress | null = null;
let finished = 0, carried = 0;
let completedAt: string | null = null;
let composition: FileComposition | null = null;
const activeWatch: Meta['watch'] = { state: 'active', error: null, since: null };
let watch: Meta['watch'] = scenario === 'watch-paused'
  ? { state: 'paused', error: '已達系統可監看檔案的數量上限。', since: new Date(since).toISOString() }
  : activeWatch;
let reconcile: ((writable: boolean) => number) | undefined;
export function registerScanCatalog(fn: (writable: boolean) => number) { reconcile = fn; }
function publish() {
  if (elapsed() >= scanMs && finished !== previousVersion + 1) {
    finished = previousVersion + 1;
    carried = reconcile?.(!readOnly) ?? 0;
    composition = { files: 0, media: 0, docs: 0, code: 0 };
    for (const node of nodes.values()) {
      if (node.type !== 'file' || node.noise) continue;
      composition.files++;
      if (node.kind === 'code') composition.code++;
      else if (node.kind === 'doc') composition.docs++;
      else if (node.kind === 'image' || node.kind === 'model' || node.kind === 'audio' || node.kind === 'video') composition.media++;
    }
    completedAt = new Date(since + scanMs).toISOString();
    if (watch.state === 'recovering') watch = activeWatch;
  }
}
let failHygiene = scenario === 'hygiene-error';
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
  if (age < scanMs) return previousHygiene?.state ?? 'pending';
  if (age < hygieneMs) return 'running';
  return failHygiene ? 'error' : 'ready';
}
export function progress(): Progress {
  if (elapsed() < scanMs && previousHygiene) return previousHygiene;
  const state = hygieneState();
  const total = scan.progress.total;
  const fraction = Math.min(1, Math.max(0, (elapsed() - scanMs) / (hygieneMs - scanMs)));
  const done = Math.floor(total * fraction * (failHygiene ? 0.5 : 1));
  return { state, total, done, error: state === 'error' ? '讀取檔案失敗，無法完成重複檔案比對。' : null };
}
let projectConfigured = scenario !== 'phase3-configless';
export function markProjectConfigured() { projectConfigured = true; }

export function meta(signal?: AbortSignal): Meta {
  signal?.throwIfAborted();
  publish();
  const ready = elapsed() >= scanMs;
  const completed = previousVersion + Number(ready);
  const root = nodes.get('')!;
  const extracts = codeExtractState();
  return {
    set_roles: roleDefinitions(),
    ...paths, ...configuredMeta, packs: enabledPacks(), version: '0.1.0', build_commit: '4a8c2d1', build_dirty: true, build_date: '2026-12-06',
    repo_name: project.name, project_name: project.name, read_only: readOnly, project_session: 'mock', switchable: false,
    config_source: projectConfigured ? 'external' : 'inferred', catalog_writable: !readOnly,
    taxonomy_editable: !readOnly && projectConfigured, config_creatable: !readOnly && !projectConfigured, config_home: null, judge: judgeIds().length > 0,
    judging: { plugin: null, label: null, draft_taxonomy: false, classify: false, rerank: false },
    catalog_version: catalogVersion(), catalog_revision: revision(),
    planning,
    composition,
    scan: { state: ready ? 'ready' : 'running', version: completed, carried, files: completed ? root.files! : 0,
      bytes: completed ? root.size : 0, duration_ms: completed ? scanMs : null, completed_at: completedAt, error: null },
    watch, hygiene: progress(), checks: { running: false, finished: 0, plugins: [] },
    extracts: { running: extracts === 'running', finished: Number(extracts === 'ready'), plugins: extracts === 'off' ? [] : ['code-symbols'] },
    panels: [], previewers: [], file_actions: [], importers: [], assistants: graphDemo ? [mockAssistant] : [], git_available: graphGit,
  };
}
function beginScan(completed: boolean) {
  previousHygiene = progress();
  publish();
  if (elapsed() >= scanMs) previousVersion++;
  failHygiene = false;
  since = Date.now() - (completed ? scanMs : 0);
}
export function scanAfterMove() { beginScan(true); }
export async function rescan() {
  beginScan(false);
  if (watch.state !== 'active') watch = { ...watch, state: 'recovering' };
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
  if (previousVersion) { publish(); return; }
  if (Date.now() < since) {
    await delay(since - Date.now(), signal);
    throw new RequestError(503, 'scanning', '專案仍在掃描，請稍後重試。');
  }
  for (let remaining = scanMs - elapsed(); remaining > 0; remaining = scanMs - elapsed()) {
    await delay(remaining, signal);
  }
  publish();
}
