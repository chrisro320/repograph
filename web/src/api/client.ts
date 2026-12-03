import type {
  ApiError, AssetDetail, AssetMeta, AssetMetaPatch, AssetPage, BulkAssetPatch, BulkAssetResult, Cleanup,
  CleanupApplyInput, CleanupApplyResult, CleanupPlan, CommitDetail, DocDetail, DocList, EffectiveStatus,
  FileDiff, GitLog, GitStatus, GitSummary, Hygiene, MediaKind, Meta, Overview, PlannedInput, PlannedItem,
  PlannedList, PlannedPatch, PurgeInput, RefsResponse, RestoreInput, RestoreResult, TextFile, TrashList,
  TreeResponse, WriteResult,
} from '@contract';

export interface AssetQuery {
  kind?: MediaKind[];
  zone?: string[];
  status?: EffectiveStatus[];
  category?: string[];
  ref?: Array<'referenced' | 'orphan' | 'duplicate'>;
  cleanup?: Array<Cleanup | 'any'>;
  include_noise?: boolean;
  q?: string;
  sort?: 'path' | 'size' | 'mtime' | 'inbound' | '-path' | '-size' | '-mtime' | '-inbound';
  offset?: number;
  limit?: number;
}

export interface LogQuery { limit?: number; skip?: number; path?: string }

interface ReadEndpoints {
  overview(): Promise<Overview>;
  tree(path: string, includeNoise?: boolean): Promise<TreeResponse>;
  text(path: string): Promise<TextFile>;
  refs(path: string): Promise<RefsResponse>;
  assets(query?: AssetQuery): Promise<AssetPage>;
  asset(path: string): Promise<AssetDetail>;
  planned(): Promise<PlannedList>;
  cleanupPlan(): Promise<CleanupPlan>;
  trash(): Promise<TrashList>;
  docs(): Promise<DocList>;
  doc(path: string): Promise<DocDetail>;
  hygiene(): Promise<Hygiene>;
  gitSummary(): Promise<GitSummary>;
  gitStatus(): Promise<GitStatus>;
  gitLog(query?: LogQuery): Promise<GitLog>;
  gitCommit(sha: string): Promise<CommitDetail>;
  gitDiff(path: string, rev?: string): Promise<FileDiff>;
}

export type ReadMethod = keyof ReadEndpoints;
export type ReadArgs<M extends ReadMethod> = Parameters<ReadEndpoints[M]>;
export type ReadData<M extends ReadMethod> = Awaited<ReturnType<ReadEndpoints[M]>>;

type ReadTransport = {
  [M in ReadMethod]: (...args: [...ReadArgs<M>, signal?: AbortSignal]) => ReturnType<ReadEndpoints[M]>;
};

export interface Client extends ReadTransport {
  meta(signal?: AbortSignal): Promise<Meta>;
  rescan(): Promise<Meta>;
  addPlan(input: PlannedInput, revision?: string): Promise<WriteResult<PlannedItem>>;
  patchPlan(id: string, patch: PlannedPatch, revision?: string): Promise<WriteResult<PlannedItem>>;
  deletePlan(id: string, revision?: string): Promise<{ revision: string }>;
  patchAsset(path: string, patch: AssetMetaPatch, revision?: string): Promise<WriteResult<AssetMeta>>;
  patchAssets(input: BulkAssetPatch, revision?: string): Promise<WriteResult<BulkAssetResult>>;
  applyCleanup(input: CleanupApplyInput): Promise<CleanupApplyResult>;
  restoreTrash(input: RestoreInput): Promise<RestoreResult>;
  purgeTrash(input: PurgeInput): Promise<{ purged: string }>;
  fileUrl(path: string): string;
  thumbUrl(path: string, w: number, mtime: string): string;
  blobUrl(rev: string, path: string): string;
}

export class RequestError extends Error {
  constructor(readonly status: number, readonly code: ApiError['error']['code'], message: string) {
    super(message);
    this.name = 'RequestError';
  }
}
