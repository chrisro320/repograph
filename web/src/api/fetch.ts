import type { ApiError, JudgeConnection, JudgeToolConfig, JudgeToolUpdate } from '@contract';
import { RequestError } from './client';
import type { Client } from './client';

function url(endpoint: string, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || (Array.isArray(value) && !value.length)) continue;
    params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  }
  return `/api/${endpoint}${params.size ? `?${params}` : ''}`;
}

async function request<T>(endpoint: string, query?: object, init?: RequestInit): Promise<T> {
  const response = await fetch(url(endpoint, query), init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new RequestError(response.status, body?.error?.code ?? 'internal', body?.error?.message ?? `${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<T>;
}

function read<T>(endpoint: string, query: object | undefined, signal?: AbortSignal): Promise<T> {
  return request(endpoint, query, { signal });
}

function write(method: string, body?: object, revision?: string): RequestInit {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (revision !== undefined) headers.set('If-Match', revision);
  return { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
}

export const mockControls: { toggleReadOnly: () => void; previewConflictEnabled: () => boolean; setPreviewConflict: (enabled: boolean) => void } | null = null;
export const api: Client = {
  meta: signal => read('meta', undefined, signal),
  rescan: () => request('rescan', undefined, write('POST')),
  overview: signal => read('overview', undefined, signal),
  tree: (path, include_noise = false, signal) => read('tree', { path, include_noise }, signal),
  text: (path, signal) => read('text', { path }, signal),
  refs: (path, signal) => read('refs', { path }, signal),
  assets: (query, signal) => read('assets', query, signal),
  asset: (path, signal) => read('asset', { path }, signal),
  sets: (query, signal) => read('sets', query, signal),
  set: (id, signal) => read('set', { id }, signal),
  setSimilar: (id, limit, signal) => read('set/similar', { id, limit }, signal),
  setFolder: (path, signal) => read('sets/folder', { path }, signal),
  createSet: (input, revision) => request('sets', undefined, write('POST', input, revision)),
  stackSet: (input, revision) => request('sets/stack', undefined, write('POST', input, revision)),
  patchSet: (id, patch, revision) => request('set', { id }, write('PATCH', patch, revision)),
  confirmSet: (id, input, revision) => request('set/confirm', { id }, write('POST', input, revision)),
  deleteSet: (id, revision) => request('set', { id }, write('DELETE', undefined, revision)),
  taxonomy: signal => read('taxonomy', undefined, signal),
  planned: signal => read('catalog/planned', undefined, signal),
  addPlan: (input, revision) => request('catalog/planned', undefined, write('POST', input, revision)),
  patchPlan: (id, patch, revision) => request(`catalog/planned/${encodeURIComponent(id)}`, undefined, write('PATCH', patch, revision)),
  deletePlan: (id, revision) => request(`catalog/planned/${encodeURIComponent(id)}`, undefined, write('DELETE', undefined, revision)),
  patchAsset: (path, patch, revision) => request('catalog/asset', { path }, write('PATCH', patch, revision)),
  patchAssets: (input, revision) => request('catalog/assets', undefined, write('PATCH', input, revision)),
  patchDoc: (path, patch, revision) => request('catalog/doc', { path }, write('PATCH', patch, revision)),
  acceptSuggestions: (paths, revision) => request('suggestions/accept', undefined, write('POST', { paths }, revision)),
  dismissSuggestions: (paths, revision) => request('suggestions/dismiss', undefined, write('POST', { paths }, revision)),
  createAssetCategory: (input, revision) => request('taxonomy/assets', undefined, write('POST', input, revision)),
  patchAssetCategory: (id, patch, revision) => request('taxonomy/assets', { id }, write('PATCH', patch, revision)),
  deleteAssetCategory: (id, revision) => request('taxonomy/assets', { id }, write('DELETE', undefined, revision)),
  moveAssets: (input, revision) => request('assets/move', undefined, write('POST', input, revision)),
  undo: () => request('undo', undefined, write('POST')),
  startRehome: input => request('judge/rehome', undefined, write('POST', input)),
  judge: signal => read('judge', undefined, signal),
  cleanupPlan: signal => read('cleanup/plan', undefined, signal),
  applyCleanup: input => request('cleanup/apply', undefined, write('POST', input)),
  trash: signal => read('trash', undefined, signal),
  restoreTrash: input => request('trash/restore', undefined, write('POST', input)),
  purgeTrash: input => request('trash/purge', undefined, write('POST', input)),
  docs: signal => read('docs', undefined, signal),
  docShelves: signal => read('docs/shelves', undefined, signal),
  docPage: (query, signal) => read('docs/page', query, signal),
  docSuggestionPaths: (id, maturity) => read('docs/suggestions', { id, maturity }),
  doc: (path, signal) => read('doc', { path }, signal),
  units: signal => read('units', undefined, signal),
  unit: (type, id, signal) => read('unit', { type, id }, signal),
  moveUnit: (input, revision) => request('unit/move', undefined, write('POST', input, revision)),
  hygiene: signal => read('hygiene', undefined, signal),
  gitSummary: signal => read('git/summary', undefined, signal),
  gitStatus: signal => read('git/status', undefined, signal),
  gitLog: (query, signal) => read('git/log', query, signal),
  gitCommit: (sha, signal) => read('git/commit', { sha }, signal),
  gitDiff: (path, rev = 'WORKTREE', signal) => read('git/diff', { path, rev }, signal),
  judgeTools: signal => read('tools', undefined, signal),
  judgeTool: (id, signal) => read(tool(id), undefined, signal),
  judgeModels: (id, signal) => read(`${tool(id)}/models`, undefined, signal),
  judgeConfig: (id, signal) => read(`${tool(id)}/config`, undefined, signal),
  previewStatus: signal => read('preview', undefined, signal),
  previewScenes: (path, signal) => read('preview/scenes', { path }, signal),
  previewCandidates: (target, q, signal) => read('preview/candidates', { target, q }, signal),
  enablePreviewer: input => request('preview/enabled', undefined, write('PUT', input)),
  openPreview: input => request('preview/session', undefined, write('POST', input)),
  previewSession: (after, signal) => read('preview/session', { after }, signal),
  closePreview: () => request('preview/session', undefined, write('DELETE')),
  previewTrial: input => request('preview/trial', undefined, write('POST', input)),
  selectPreview: input => request('preview/select', undefined, write('POST', input)),
  applyPreview: input => request('preview/apply', undefined, write('POST', input)),
  undoPreview: input => request('preview/undo', undefined, write('POST', input)),
  previewSwaps: (target, signal) => read('preview/swaps', { target }, signal),
  previewFrame: async (trial, kind, signal) => {
    const response = await fetch(url('preview/frame', { trial, kind }), { signal, cache: 'no-store' });
    if (!response.ok) throw new RequestError(response.status, response.status === 404 ? 'not_found' : 'internal', '無法取得場景畫面。');
    return response.blob();
  },
  fileUrl: (path, v) => url('file', { path, v }),
  fileBlob: async (path, signal) => {
    const response = await fetch(url('file', { path }), { signal, redirect: 'error' });
    if (!response.ok) throw new RequestError(response.status, 'internal', `${response.status} ${response.statusText}`);
    return response.blob();
  },
  thumbUrl: (path, w, v) => `/api/thumb?path=${encodeURIComponent(path)}&w=${w}&v=${encodeURIComponent(v)}`,
  blobUrl: (rev, path) => rev === 'WORKTREE' ? url('file', { path }) : url('git/blob', { rev, path }),
};

const tool = (id: string) => `tools/${encodeURIComponent(id)}`;
export const judgeTools = {
  save: (id: string, input: JudgeToolUpdate) => request<JudgeToolConfig>(`${tool(id)}/config`, undefined, write('PUT', input)),
  test: (id: string) => request<JudgeConnection>(`${tool(id)}/test`, undefined, write('POST', {})),
};
