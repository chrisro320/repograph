import type { ApiError, FolderListing, JudgeConnection, JudgeSourceInput, JudgeSourceModels, JudgeSourceUpdate, JudgeToolConfig, JudgeToolDescription, JudgeToolUpdate, Meta, PluginList, ProjectList, ProjectOpened, ToolAssistantSettings } from '@contract';
import { RequestError } from './client';
import type { Client } from './client';
import { readEvents } from './events';

function url(endpoint: string, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || (Array.isArray(value) && !value.length)) continue;
    params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  }
  return `/api/${endpoint}${params.size ? `?${params}` : ''}`;
}

async function failure(response: Response) {
  const body = (await response.json().catch(() => null)) as ApiError | null;
  const error = body?.error;
  const structured = typeof error?.code === 'string' && typeof error.message === 'string';
  return new RequestError(response.status, structured ? error.code : 'internal',
    structured ? error.message : `${response.status} ${response.statusText}`, { serverMessage: structured, field: structured && typeof error.field === 'string' ? error.field : undefined });
}

async function request<T>(endpoint: string, query?: object, init?: RequestInit): Promise<T> {
  const response = await fetch(url(endpoint, query), init);
  if (!response.ok) throw await failure(response);
  return response.json() as Promise<T>;
}

function read<T>(endpoint: string, query: object | undefined, signal?: AbortSignal): Promise<T> {
  return request(endpoint, query, { signal });
}

let projectSession: string | undefined;

function write(method: string, body?: object, revision?: string): RequestInit {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (revision !== undefined) headers.set('If-Match', revision);
  if (projectSession) headers.set('X-Repograph-Project', projectSession);
  return { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
}

export const projects = {
  list: (signal?: AbortSignal) => read<ProjectList>('projects', undefined, signal),
  open: (id: string, signal?: AbortSignal) => request<ProjectOpened>('projects/switch', undefined, { ...write('POST', { id }), signal }),
  openFolder: (root: string, signal?: AbortSignal) => request<ProjectOpened>('projects/open', undefined, { ...write('POST', { root }), signal }),
  setReadOnly: (read_only: boolean, signal?: AbortSignal) => request<ProjectOpened>('projects/read-only', undefined, { ...write('POST', { read_only }), signal }),
  remove: (id: string) => request<ProjectList>(`projects/${encodeURIComponent(id)}`, undefined, write('DELETE')),
  restore: (id: string) => request<ProjectList>(`projects/${encodeURIComponent(id)}/restore`, undefined, write('POST')),
  browse: (path: string | null, signal?: AbortSignal) => read<FolderListing>('projects/browse', { path: path ?? undefined }, signal),
};

export const mockControls: { toggleReadOnly: () => void } | null = null;
export const api: Client = {
  meta: async signal => {
    const meta = await read<Meta>('meta', undefined, signal);
    projectSession ??= meta.project_session;
    return meta;
  },
  rescan: () => request('rescan', undefined, write('POST')),
  overview: signal => read('overview', undefined, signal),
  tree: (path, include_noise = false, signal) => read('tree', { path, include_noise }, signal),
  text: (path, signal) => read('text', { path }, signal),
  structure: (path, signal) => read('structure', { path }, signal),
  refs: (path, signal) => read('refs', { path }, signal),
  extracts: (path, signal) => read('extracts', { path }, signal),
  modules: (query, signal) => read('modules', query, signal),
  impact: (path, include_noise = false, signal) => read('impact', { path, include_noise }, signal),
  drift: (path, signal) => read('drift', { path }, signal),
  saveModuleGroup: (input, revision) => request('modules/groups', undefined, write('POST', input, revision)),
  deleteModuleGroup: (id, revision) => request('modules/groups', { id }, write('DELETE', undefined, revision)),
  saveBoundaryRule: (input, revision) => request('modules/rules', undefined, write('POST', input, revision)),
  deleteBoundaryRule: (id, revision) => request('modules/rules', { id }, write('DELETE', undefined, revision)),
  dismissDrift: (input, revision) => request('drift/dismiss', undefined, write('POST', input, revision)),
  rewriteDrift: input => request('drift/rewrite', undefined, write('POST', input)),
  panels: (path, mount, signal) => read('panels', { path, mount }, signal),
  preview: (path, page, signal) => read('preview', { path, page }, signal),
  lastChange: (path, signal) => read('tx', { path }, signal),
  planAction: input => request('actions/plan', undefined, write('POST', input)),
  planImport: input => request('imports/plan', undefined, write('POST', input)),
  applyPlan: id => request(`plans/${encodeURIComponent(id)}/apply`, undefined, write('POST')),
  discardPlan: id => request(`plans/${encodeURIComponent(id)}`, undefined, write('DELETE')),
  undoChange: id => request(`tx/${encodeURIComponent(id)}/undo`, undefined, write('POST')),
  openAssistant: (plugin, input) => request(`assistants/${encodeURIComponent(plugin)}/sessions`, undefined, write('POST', input)),
  assistantTurn: async (session, input, onEvent, signal) => {
    const response = await fetch(`/api/assistant-sessions/${encodeURIComponent(session)}/turns`, { ...write('POST', input), signal });
    if (!response.ok || !response.body) throw await failure(response);
    await readEvents(response.body, onEvent);
  },
  explainCommit: async (sha, input, onEvent, signal) => {
    const response = await fetch(url('git/note', { sha }), { ...write('POST', input), signal });
    if (!response.ok || !response.body) throw await failure(response);
    await readEvents(response.body, onEvent);
  },
  cancelAssistant: session => request(`assistant-sessions/${encodeURIComponent(session)}/cancel`, undefined, write('POST')),
  closeAssistant: session => request(`assistant-sessions/${encodeURIComponent(session)}`, undefined, write('DELETE')),
  assistantTopics: signal => read('assistant-topics', undefined, signal),
  createAssistantTopic: input => request('assistant-topics', undefined, write('POST', input)),
  renameAssistantTopic: (id, input) => request(`assistant-topics/${encodeURIComponent(id)}`, undefined, write('PATCH', input)),
  deleteAssistantTopic: (id, operation) => request(`assistant-topics/${encodeURIComponent(id)}`, { operation }, { ...write('DELETE'), keepalive: true }),
  restoreAssistantTopic: (id, operation) => request(`assistant-topics/${encodeURIComponent(id)}/restore`, { operation }, { ...write('POST'), keepalive: true }),
  assistantMessages: (id, signal) => read(`assistant-topics/${encodeURIComponent(id)}/messages`, undefined, signal),
  uploadAssistantImage: (id, input) => request(`assistant-topics/${encodeURIComponent(id)}/images`, undefined, write('POST', input)),
  assistantImageUrl: (id, name) => `/api/assistant-topics/${encodeURIComponent(id)}/images/${encodeURIComponent(name)}`,
  assets: (query, signal) => read('assets', query, signal),
  asset: (path, signal) => read('asset', { path }, signal),
  sets: (query, signal) => read('sets', query, signal),
  set: (id, signal) => read('set', { id }, signal),
  setSimilar: (id, limit, signal) => read('set/similar', { id, limit }, signal),
  setFolder: (path, signal) => read('sets/folder', { path }, signal),
  setCandidates: signal => read('sets/candidates', undefined, signal),
  createSet: (input, revision, unowned) => request('sets', unowned ? { unowned } : undefined, write('POST', input, revision)),
  setCandidateDismissal: (input, revision) => request('sets/candidates/dismiss', undefined, write('POST', input, revision)),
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
  decideSuggestionBatch: (input, revision) => request('suggestions/batch', undefined, write('POST', input, revision)),
  createAssetCategory: (input, revision) => request('taxonomy/assets', undefined, write('POST', input, revision)),
  createDocCategory: (input, revision) => request('taxonomy/docs', undefined, write('POST', input, revision)),
  createProjectConfig: input => request('project/config', undefined, write('POST', input)),
  setKeyDocs: (input, revision) => request('project/key-docs', undefined, write('PUT', input, revision)),
  includeInScan: (input, revision) => request('project/scan-include', undefined, write('POST', input, revision)),
  setLinkedMedia: input => request('project/linked-media', undefined, write('PUT', input)),
  patchAssetCategory: (id, patch, revision) => request('taxonomy/assets', { id }, write('PATCH', patch, revision)),
  deleteAssetCategory: (id, revision) => request('taxonomy/assets', { id }, write('DELETE', undefined, revision)),
  moveAssets: (input, revision) => request('assets/move', undefined, write('POST', input, revision)),
  renameAsset: (input, revision) => request('assets/rename', undefined, write('POST', input, revision)),
  importAssets: ({ files, category }, revision) => {
    const body = new FormData();
    for (const file of files) body.append('files', file);
    const headers = new Headers(write('POST', undefined, revision).headers);
    headers.delete('Content-Type');
    return request('assets/import', { category: category ?? undefined }, { method: 'POST', headers, body });
  },
  undo: revision => request('undo', undefined, write('POST', undefined, revision)),
  startRehome: input => request('judge/rehome', undefined, write('POST', input)),
  judge: signal => read('judge', undefined, signal),
  judgeBatch: signal => read('judge/batch', undefined, signal),
  judgeDisputes: (query, signal) => read('judge/disputes', query, signal),
  planJudge: input => request('judge/plan', undefined, write('POST', input)),
  startJudgeBatch: input => request('judge/batches', undefined, write('POST', input)),
  cancelJudgeBatch: id => request(`judge/batches/${encodeURIComponent(id)}/cancel`, undefined, write('POST')),
  resumeJudgeBatch: id => request(`judge/batches/${encodeURIComponent(id)}/resume`, undefined, write('POST')),
  resolveDisputes: (input, revision) => request('judge/disputes/resolve', undefined, write('POST', input, revision)),
  cleanupPlan: signal => read('cleanup/plan', undefined, signal),
  applyCleanup: input => request('cleanup/apply', undefined, write('POST', input)),
  discard: input => request('cleanup/discard', undefined, write('POST', input)),
  trash: signal => read('trash', undefined, signal),
  restoreTrash: input => request('trash/restore', undefined, write('POST', input)),
  purgeTrash: input => request('trash/purge', undefined, write('POST', input)),
  docs: signal => read('docs', undefined, signal),
  docShelves: signal => read('docs/shelves', undefined, signal),
  docPage: (query, signal) => read('docs/page', query, signal),
  docContent: (q, signal) => read('docs/content', { q }, signal),
  search: (query, signal) => read('search', query, signal),
  rerankSearch: (input, signal) => request('search/rerank', undefined, { ...write('POST', input), signal }),
  searchExcerpt: (path, plugin, signal) => read('search/excerpt', { path, plugin }, signal),
  docSuggestionPaths: (id, maturity) => read('docs/suggestions', { id, maturity }),
  doc: (path, signal) => read('doc', { path }, signal),
  units: signal => read('units', undefined, signal),
  unit: (type, id, signal) => read('unit', { type, id }, signal),
  moveUnit: (input, revision) => request('unit/move', undefined, write('POST', input, revision)),
  hygiene: signal => read('hygiene', undefined, signal),
  repairHygiene: input => request('hygiene/repair', undefined, write('POST', input)),
  repairHygieneBatch: input => request('hygiene/repair/batch', undefined, write('POST', input)),
  deduplicate: input => request('hygiene/deduplicate', undefined, write('POST', input)),
  hygieneSpace: (path, include_noise, signal) => read('hygiene/space', { path, include_noise }, signal),
  pluginChecks: signal => read('hygiene/checks', undefined, signal),
  gitSummary: signal => read('git/summary', undefined, signal),
  gitStatus: signal => read('git/status', undefined, signal),
  gitLog: (query, signal) => read('git/log', query, signal),
  gitCommit: (sha, signal) => read('git/commit', { sha }, signal),
  gitNote: (sha, signal) => read('git/note', { sha }, signal),
  gitDiff: (path, rev = 'WORKTREE', signal) => read('git/diff', { path, rev }, signal),
  plugins: signal => read<PluginList>('plugins', undefined, signal),
  plugin: (id, signal) => read(plugin(id), undefined, signal),
  installPlugin: input => request('plugins', undefined, write('POST', input)),
  removePlugin: id => request(plugin(id), undefined, write('DELETE')),
  enablePlugin: (id, input) => request(`${plugin(id)}/enabled`, undefined, write('PUT', input)),
  rollbackPlugin: (id, input) => request(`${plugin(id)}/rollback`, undefined, write('POST', input)),
  setPluginProgram: (id, name, input) => request(`${plugin(id)}/programs/${encodeURIComponent(name)}`, undefined, write('PUT', input)),
  clearPluginProgram: (id, name) => request(`${plugin(id)}/programs/${encodeURIComponent(name)}`, undefined, write('DELETE')),
  choosePack: (name, input) => request(`packs/${encodeURIComponent(name)}`, undefined, write('PUT', input)),
  packSuggestions: signal => read('packs/suggestions', undefined, signal),
  setPackSuggestion: (name, input) => request(`packs/${encodeURIComponent(name)}/suggestion`, undefined, write('PUT', input)),
  installPack: input => request('packs', undefined, write('POST', input)),
  removePack: name => request(`packs/${encodeURIComponent(name)}`, undefined, write('DELETE')),
  copyPack: name => request(`packs/${encodeURIComponent(name)}/copy`, undefined, write('POST', {})),
  judgeTools: signal => read('tools', undefined, signal),
  judgeTool: (id, signal) => read(tool(id), undefined, signal),
  judgeModels: (id, signal) => read(`${tool(id)}/models`, undefined, signal),
  judgeConfig: (id, signal) => read(`${tool(id)}/config`, undefined, signal),
  fileUrl: (path, v) => url('file', { path, v }),
  fileBlob: async (path, signal) => {
    const response = await fetch(url('file', { path }), { signal, redirect: 'error' });
    if (!response.ok) throw new RequestError(response.status, 'internal', `${response.status} ${response.statusText}`);
    return response.blob();
  },
  thumbUrl: (path, w, v) => `/api/thumb?path=${encodeURIComponent(path)}&w=${w}&v=${encodeURIComponent(v)}`,
  previewFrameUrl: (path, page, frame) => `/api/preview/frame?path=${encodeURIComponent(path)}&page=${page}&v=${encodeURIComponent(frame)}`,
  blobUrl: (rev, path) => rev === 'WORKTREE' ? url('file', { path }) : url('git/blob', { rev, path }),
};

const plugin = (id: string) => `plugins/${encodeURIComponent(id)}`;
const tool = (id: string) => `tools/${encodeURIComponent(id)}`;
export const judgeTools = {
  save: (id: string, input: JudgeToolUpdate) => request<JudgeToolConfig>(`${tool(id)}/config`, undefined, write('PUT', input)),
  describe: (id: string) => request<JudgeToolDescription>(`${tool(id)}`),
  config: (id: string) => request<JudgeToolConfig>(`${tool(id)}/config`),
  sourceModels: (id: string, source: string) => request<JudgeSourceModels>(`${tool(id)}/models`, { source }),
  saveAssistant: (id: string, input: ToolAssistantSettings) => request<JudgeToolConfig>(`${tool(id)}/config`, undefined, write('PUT', input)),
  test: (id: string) => request<JudgeConnection>(`${tool(id)}/test`, undefined, write('POST', {})),
  addSource: (id: string, input: JudgeSourceInput) => request<JudgeToolConfig>(`${tool(id)}/sources`, undefined, write('POST', input)),
  updateSource: (id: string, source: string, input: JudgeSourceUpdate) => request<JudgeToolConfig>(`${tool(id)}/sources/${encodeURIComponent(source)}`, undefined, write('PATCH', input)),
  removeSource: (id: string, source: string) => request<JudgeToolConfig>(`${tool(id)}/sources/${encodeURIComponent(source)}`, undefined, write('DELETE')),
  restoreSource: (id: string, source: string) => request<JudgeToolConfig>(`${tool(id)}/sources/${encodeURIComponent(source)}/restore`, undefined, write('POST', {})),
};
