import type {
  AppliedChange, AssistantEvent, AssistantImageInput, AssistantImageReceipt, AssistantRecord, AssistantSession, AssistantSessionInput, AssistantTopic, AssistantTopicInput, AssistantTopicRename,
  AssistantTurnInput, BoundaryRule, BoundaryRuleInput, ChangeBatch, ChangePlan, DriftDismissInput, DriftReport, DriftRewriteInput, FileActionInput, Impact, ImportInput,
  DeduplicateInput, HygieneRepairBatch, HygieneRepairBatchInput, HygieneRepairInput, ModuleGraph, ModuleGroupInput, ModuleQuery,
  JudgeModels, JudgeToolConfig, JudgeToolDescription, JudgeToolList,
  JudgeBatch, JudgeBatchInput, JudgeDisputeQuery, JudgeDisputes, JudgePlan, JudgePlanInput, JudgeResolveInput,
  PackChoiceInput, PackState, PluginDetail, PluginEnableInput, PluginInstallInput, PluginList, PluginProgramInput, PluginRevision,
  PackSuggestions, PackSuggestionInput, PackInstallInput, PackInstalled, PackRemoved, PackLibraryResult,
  ApiError, AssetDetail, AssetItem, AssetMeta, AssetMetaPatch, AssetPage, BulkAssetPatch, BulkAssetResult, Cleanup,
  CleanupApplyInput, CleanupApplyResult, CleanupPlan, DiscardInput, CommitDetail, CommitNote, CommitNoteInput, DocContent, DocDetail, DocList, DocMeta, DocMetaPatch, EffectiveStatus,
  DocPage, DocPageQuery, DocShelves, DocSuggestionPaths, Maturity,
  SearchQuery, SearchResults, SearchRerank, SearchRerankInput,
  FileDiff, FileExtracts, FolderSetPreview, GitLog, GitStatus, GitSummary, Hygiene, JudgeJob, MediaKind, Meta, MoveInput, RenameAssetInput, RenameAssetResult, Overview, PanelList, PanelMount, PlannedInput, PlannedItem, PluginChecks, PreviewPage,
  PlannedList, PlannedPatch, PurgeInput, RefsResponse, RehomeInput, RestoreInput, RestoreResult, SuggestionAcceptResult, SuggestionDismissResult, SuggestionBatchInput, SuggestionBatchResult,
  SetCandidateDismissalInput, SetCandidateReview,
  SetConfirmInput, SetCreateInput, SetDetail, SetList, SetPatch, SetSimilar, SetStackInput, SetStackResult, SetState,
  KeyDocsInput, LinkedMedia, ProjectConfigCreated, ProjectConfigInput, ScanIncludeInput,
  SpaceLevel, StructureFile, TaxCreateInput, TaxNodeRef, TaxPatchInput, Taxonomy, TextFile, TrashList, TreeResponse, UndoResult, UnitDetail, UnitList, UnitMoveInput, WriteResult,
} from '@contract';

export interface AssetQuery {
  kind?: (MediaKind | 'psd')[];
  zone?: string[];
  status?: EffectiveStatus[];
  category?: string[];
  descendants?: boolean;
  suggested?: boolean;
  suggestion?: string;
  sets?: 'collapse';
  tag?: string[];
  ref?: Array<'referenced' | 'orphan' | 'duplicate'>;
  cleanup?: Array<Cleanup | 'any'>;
  include_noise?: boolean;
  q?: string;
  sort?: 'path' | 'size' | 'mtime' | 'inbound' | '-path' | '-size' | '-mtime' | '-inbound';
  offset?: number;
  orphan_class?: 'silent' | 'indirect';
  layout?: boolean;
  path_at?: string;
  set_at?: string;
  limit?: number;
}

export interface AssetSuggestionPreview {
  items: Pick<AssetItem, 'path' | 'suggestion' | 'set' | 'disagreement'>[];
  revision: string;
}

export interface SetQuery { state?: SetState; q?: string }
export interface LogQuery { limit?: number; skip?: number; path?: string; scope?: string; q?: string }

interface ReadEndpoints {
  overview(): Promise<Overview>;
  tree(path: string, includeNoise?: boolean): Promise<TreeResponse>;
  text(path: string): Promise<TextFile>;
  structure(path: string): Promise<StructureFile>;
  refs(path: string): Promise<RefsResponse>;
  extracts(path: string): Promise<FileExtracts>;
  modules(query?: ModuleQuery): Promise<ModuleGraph>;
  impact(path: string, includeNoise?: boolean): Promise<Impact>;
  drift(path?: string): Promise<DriftReport>;
  panels(path: string, mount: PanelMount): Promise<PanelList>;
  preview(path: string, page: number): Promise<PreviewPage>;
  lastChange(path: string): Promise<ChangeBatch | null>;
  assets(query?: AssetQuery): Promise<AssetPage>;
  asset(path: string): Promise<AssetDetail>;
  sets(query?: SetQuery): Promise<SetList>;
  set(id: string): Promise<SetDetail>;
  setSimilar(id: string, limit?: number): Promise<SetSimilar>;
  setFolder(path: string): Promise<FolderSetPreview>;
  setCandidates(): Promise<SetCandidateReview>;
  taxonomy(): Promise<Taxonomy>;
  planned(): Promise<PlannedList>;
  cleanupPlan(): Promise<CleanupPlan>;
  trash(): Promise<TrashList>;
  docs(): Promise<DocList>;
  docShelves(): Promise<DocShelves>;
  docPage(query: DocPageQuery): Promise<DocPage>;
  docContent(q: string): Promise<DocContent>;
  search(query: SearchQuery): Promise<SearchResults>;
  searchExcerpt(path: string, plugin: string): Promise<TextFile>;
  doc(path: string): Promise<DocDetail>;
  units(): Promise<UnitList>;
  unit(type: string, id: string): Promise<UnitDetail>;
  hygiene(): Promise<Hygiene>;
  hygieneSpace(path: string, includeNoise: boolean): Promise<SpaceLevel>;
  pluginChecks(): Promise<PluginChecks>;
  gitSummary(): Promise<GitSummary>;
  gitStatus(): Promise<GitStatus>;
  gitLog(query?: LogQuery): Promise<GitLog>;
  gitCommit(sha: string): Promise<CommitDetail>;
  gitNote(sha: string): Promise<CommitNote | null>;
  gitDiff(path: string, rev?: string): Promise<FileDiff>;
  plugins(): Promise<PluginList>;
  packSuggestions(): Promise<PackSuggestions>;
  plugin(id: string): Promise<PluginDetail>;
  judgeBatch(): Promise<JudgeBatch | null>;
  judgeDisputes(query?: JudgeDisputeQuery): Promise<JudgeDisputes>;
  judgeTools(): Promise<JudgeToolList>;
  judgeTool(id: string): Promise<JudgeToolDescription>;
  judgeModels(id: string): Promise<JudgeModels>;
  judgeConfig(id: string): Promise<JudgeToolConfig>;
}

export type ReadMethod = keyof ReadEndpoints;
export type ReadArgs<M extends ReadMethod> = Parameters<ReadEndpoints[M]>;
export type ReadData<M extends ReadMethod> = Awaited<ReturnType<ReadEndpoints[M]>>;

type ReadTransport = {
  [M in ReadMethod]: (...args: [...ReadArgs<M>, signal?: AbortSignal]) => ReturnType<ReadEndpoints[M]>;
};

export interface Client extends ReadTransport {
  rerankSearch(input: SearchRerankInput, signal?: AbortSignal): Promise<SearchRerank>;
  meta(signal?: AbortSignal): Promise<Meta>;
  rescan(): Promise<Meta>;
  createProjectConfig(input: ProjectConfigInput): Promise<ProjectConfigCreated>;
  createDocCategory(input: TaxCreateInput, revision?: string): Promise<WriteResult<TaxNodeRef>>;
  setKeyDocs(input: KeyDocsInput, revision?: string): Promise<WriteResult<KeyDocsInput>>;
  includeInScan(input: ScanIncludeInput, revision?: string): Promise<WriteResult<{ include: string[] }>>;
  setLinkedMedia(input: LinkedMedia): Promise<LinkedMedia>;
  addPlan(input: PlannedInput, revision?: string): Promise<WriteResult<PlannedItem>>;
  patchPlan(id: string, patch: PlannedPatch, revision?: string): Promise<WriteResult<PlannedItem>>;
  deletePlan(id: string, revision?: string): Promise<{ revision: string }>;
  createSet(input: SetCreateInput, revision: string, unowned?: true): Promise<WriteResult<SetDetail>>;
  setCandidateDismissal(input: SetCandidateDismissalInput, revision?: string): Promise<{ revision: string }>;
  stackSet(input: SetStackInput, revision: string): Promise<WriteResult<SetStackResult>>;
  patchSet(id: string, patch: SetPatch, revision: string): Promise<WriteResult<SetDetail | null>>;
  confirmSet(id: string, input: SetConfirmInput, revision: string): Promise<WriteResult<SetDetail>>;
  deleteSet(id: string, revision: string): Promise<{ revision: string }>;
  patchAsset(path: string, patch: AssetMetaPatch, revision?: string): Promise<WriteResult<AssetMeta>>;
  patchAssets(input: BulkAssetPatch, revision?: string): Promise<WriteResult<BulkAssetResult>>;
  patchDoc(path: string, patch: DocMetaPatch, revision: string): Promise<WriteResult<DocMeta>>;
  docSuggestionPaths(id: string, maturity?: Maturity | 'none'): Promise<DocSuggestionPaths>;
  moveUnit(input: UnitMoveInput, revision: string): Promise<WriteResult<{ id: string }>>;
  acceptSuggestions(paths: string[], revision?: string): Promise<WriteResult<SuggestionAcceptResult>>;
  dismissSuggestions(paths: string[], revision?: string): Promise<WriteResult<SuggestionDismissResult>>;
  decideSuggestionBatch(input: SuggestionBatchInput, revision: string): Promise<WriteResult<SuggestionBatchResult>>;
  createAssetCategory(input: TaxCreateInput, revision?: string): Promise<WriteResult<TaxNodeRef>>;
  patchAssetCategory(id: string, patch: TaxPatchInput, revision?: string): Promise<WriteResult<TaxNodeRef>>;
  deleteAssetCategory(id: string, revision?: string): Promise<WriteResult<TaxNodeRef | null>>;
  moveAssets(input: MoveInput, revision?: string): Promise<WriteResult<{ moved: number }>>;
  renameAsset(input: RenameAssetInput, revision: string): Promise<WriteResult<RenameAssetResult>>;
  importAssets?(input: { files: File[]; category: string | null }, revision: string): Promise<WriteResult<{ paths: string[] }>>;
  saveModuleGroup(input: ModuleGroupInput, revision?: string): Promise<WriteResult<{ id: string }>>;
  deleteModuleGroup(id: string, revision?: string): Promise<{ revision: string }>;
  saveBoundaryRule(input: BoundaryRuleInput, revision?: string): Promise<WriteResult<BoundaryRule>>;
  deleteBoundaryRule(id: string, revision?: string): Promise<{ revision: string }>;
  dismissDrift(input: DriftDismissInput, revision?: string): Promise<WriteResult<{ path: string }>>;
  rewriteDrift(input: DriftRewriteInput): Promise<AppliedChange>;
  repairHygiene(input: HygieneRepairInput): Promise<AppliedChange>;
  repairHygieneBatch(input: HygieneRepairBatchInput): Promise<HygieneRepairBatch>;
  deduplicate(input: DeduplicateInput): Promise<CleanupApplyResult>;
  undo(revision?: string): Promise<UndoResult>;
  installPlugin(input: PluginInstallInput): Promise<PluginDetail>;
  removePlugin(id: string): Promise<{ id: string }>;
  enablePlugin(id: string, input: PluginEnableInput): Promise<PluginDetail>;
  rollbackPlugin(id: string, input: PluginRevision): Promise<PluginDetail>;
  setPluginProgram(id: string, name: string, input: PluginProgramInput): Promise<PluginDetail>;
  clearPluginProgram(id: string, name: string): Promise<PluginDetail>;
  choosePack(name: string, input: PackChoiceInput): Promise<PackState[]>;
  setPackSuggestion(name: string, input: PackSuggestionInput): Promise<PackSuggestionInput>;
  installPack(input: PackInstallInput): Promise<PackLibraryResult<PackInstalled>>;
  removePack(name: string): Promise<PackLibraryResult<PackRemoved>>;
  copyPack(name: string): Promise<PackLibraryResult<PackInstalled>>;
  startRehome(input: RehomeInput): Promise<JudgeJob>;
  judge(signal?: AbortSignal): Promise<JudgeJob>;
  planJudge(input: JudgePlanInput): Promise<JudgePlan>;
  startJudgeBatch(input: JudgeBatchInput): Promise<JudgeBatch>;
  cancelJudgeBatch(id: string): Promise<JudgeBatch>;
  resumeJudgeBatch(id: string): Promise<JudgeBatch>;
  resolveDisputes(input: JudgeResolveInput, revision?: string): Promise<WriteResult<{ placed: number }>>;
  applyCleanup(input: CleanupApplyInput): Promise<CleanupApplyResult>;
  discard(input: DiscardInput): Promise<CleanupApplyResult>;
  restoreTrash(input: RestoreInput): Promise<RestoreResult>;
  purgeTrash(input: PurgeInput): Promise<{ purged: string }>;
  planAction(input: FileActionInput): Promise<ChangePlan>;
  planImport(input: ImportInput): Promise<ChangePlan>;
  applyPlan(id: string): Promise<AppliedChange>;
  discardPlan(id: string): Promise<{ plan_id: string }>;
  undoChange(batchId: string): Promise<{ batch_id: string }>;
  openAssistant(plugin: string, input: AssistantSessionInput): Promise<AssistantSession>;
  assistantTurn(session: string, input: AssistantTurnInput, onEvent: (event: AssistantEvent) => void, signal?: AbortSignal): Promise<void>;
  explainCommit(sha: string, input: CommitNoteInput, onEvent: (event: AssistantEvent) => void, signal?: AbortSignal): Promise<void>;
  cancelAssistant(session: string): Promise<{ session_id: string }>;
  closeAssistant(session: string): Promise<{ session_id: string; closed: boolean }>;
  assistantTopics(signal?: AbortSignal): Promise<AssistantTopic[]>;
  createAssistantTopic(input: AssistantTopicInput): Promise<AssistantTopic>;
  renameAssistantTopic(id: string, input: AssistantTopicRename): Promise<AssistantTopic>;
  deleteAssistantTopic(id: string, operation: string): Promise<{ id: string; deleted: boolean }>;
  restoreAssistantTopic(id: string, operation: string): Promise<{ id: string; restored: boolean }>;
  assistantMessages(id: string, signal?: AbortSignal): Promise<AssistantRecord[]>;
  uploadAssistantImage(id: string, input: AssistantImageInput): Promise<AssistantImageReceipt>;
  assistantImageUrl(id: string, name: string): string;
  fileUrl(path: string, version?: string | number): string;
  fileBlob(path: string, signal?: AbortSignal): Promise<Blob>;
  thumbUrl(path: string, w: number, mtime: string): string;
  previewFrameUrl(path: string, page: number, frame: string): string;
  blobUrl(rev: string, path: string): string;
}

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export class RequestError extends Error {
  readonly serverMessage: boolean;
  readonly field?: string;
  constructor(readonly status: number, readonly code: ApiError['error']['code'], message: string, options?: { serverMessage?: boolean; cause?: UserFacingError; field?: string }) {
    super(message, { cause: options?.cause });
    this.serverMessage = options?.serverMessage === true;
    this.field = options?.field;
    this.name = 'RequestError';
  }
}
