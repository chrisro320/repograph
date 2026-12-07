import type { FileKind, JobState, Meta, PackInfo } from "../../../contract/api";

export type { AssistantEvent, AssistantSession, ContextPacket } from "../../../contract/api";

export type ExtensionPointId =
  | "judge"
  | "extractor"
  | "previewer"
  | "panel"
  | "workbench"
  | "file_action"
  | "importer"
  | "check"
  | "assistant";

export type PermissionKindV2 =
  | "read"
  | "network"
  | "cost"
  | "exec"
  | "gpu"
  | "stage_write";

export type VirtualFileSource =
  | { kind: "worktree"; path: string }
  | { kind: "git_blob"; rev: string; path: string; blob_sha: string };

export interface ExtractedRefEdge {
  source_path: string;
  target: string;
  kind: string;
  origin_plugin_id: string;
  resolved_path: string | null;
}

export interface FileFacetsResponse {
  path: string;
  coarse_kind: FileKind;
  mime: string | null;
  family_id: string | null;
  family_members: string[];
  facets_by_plugin: Record<string, Record<string, unknown>>;
  text_excerpt: string | null;
  extracted_refs: ExtractedRefEdge[];
}

export type TxOperationKind = "replace" | "create" | "move" | "delete_to_trash";

export interface TxOperation {
  op: TxOperationKind;
  target_path: string;
  expected_from_sha: string | null;
  staged_file: string | null;
  sidecars: string[];
  derived_from: string | null;
}

export interface TxPlan {
  plan_id: string;
  producer_plugin_id: string;
  summary: string;
  read_only_blocked: boolean;
  operations: TxOperation[];
}

export type TxBatchState = "pending" | "applied" | "restored" | "aborted" | "unknown";

export interface TxBatchReceipt {
  batch_id: string;
  ts: string;
  producer_plugin_id: string;
  state: TxBatchState;
  undoable: boolean;
  applied_files: string[];
  preserved_sidecars: string[];
}

export interface TxUndoReceipt {
  batch_id: string;
  state: TxBatchState;
  restored_files: string[];
}

export interface WorkbenchNavItem {
  plugin_id: string;
  nav_label: string;
  nav_icon: string;
  view_noun: string;
  slot_noun: string;
  empty_hint: string;
  accepts_kinds: FileKind[];
  capabilities: string[];
}

export interface StageFrame {
  file: string;
  width: number;
  height: number;
  mime: string;
}

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WorkbenchSlot {
  id: string;
  label: string;
  group: string;
  target_path: string;
  kind: FileKind;
  swap_mode: "instant" | "reload";
  instances: number;
  natural_size: [number, number] | null;
  rects: NormalizedRect[];
}

export interface WorkbenchControl {
  id: string;
  label: string;
  kind: "select" | "toggle" | "range";
  value: string | number | boolean;
  options?: { value: string; label: string }[];
}

export interface WorkbenchOpenResponse {
  session_id: string;
  view_id: string;
  frame: StageFrame;
  controls: WorkbenchControl[];
  slots: WorkbenchSlot[];
}

export interface WorkbenchOverrideWarning {
  slot_id: string;
  code: string;
  message: string;
}

export interface WorkbenchOverrideResponse {
  request_id: number;
  frame: StageFrame;
  latency_ms: number;
  warnings: WorkbenchOverrideWarning[];
}

export type PreviewRenderMode =
  | "raster_frame"
  | "paged_frames"
  | "table_grid"
  | "waveform"
  | "structured_diff";

export interface PreviewRenderResponse {
  plugin_id: string;
  source: VirtualFileSource;
  mode: PreviewRenderMode;
  artifact_url: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  page_count: number | null;
  columns: string[] | null;
  rows: unknown[][] | null;
  peaks: number[] | null;
}

export type PanelMountPoint = "file_detail" | "review_drawer" | "unit_detail" | "overview";

export interface PanelBlock {
  kind: "kv" | "table" | "badge_list" | "file_links" | "metric_bar" | "tree";
  label?: string;
  entries?: unknown[];
  columns?: string[];
  rows?: unknown[][];
}

export interface PanelInspectResponse {
  plugin_id: string;
  mount: PanelMountPoint;
  title: string;
  blocks: PanelBlock[];
}

export interface FileActionPlanResponse {
  plugin_id: string;
  action_id: string;
  plan: TxPlan;
}

export interface ImportStageItem {
  dest_path: string;
  staged_file: string;
  derived_from: string;
  category_hint: string | null;
}

export interface ImportStageResponse {
  plugin_id: string;
  plan: TxPlan;
  staged_items: ImportStageItem[];
  dedup_skipped: number;
}

export type CheckSeverity = "error" | "warning" | "info";

export interface CheckFinding {
  plugin_id: string;
  rule_id: string;
  severity: CheckSeverity;
  path: string;
  line: number | null;
  message: string;
  quick_fix_action: string | null;
}

export interface PluginVerifyCheck {
  id: string;
  passed: boolean;
  message: string;
}

export interface PluginVerifyReport {
  plugin_id: string;
  api_version: number;
  passed: boolean;
  checks: PluginVerifyCheck[];
}

export interface ExtensionsSummary {
  read_only: boolean;
  workbenches: WorkbenchNavItem[];
  active_packs: PackInfo[];
  enabled_counts: Record<ExtensionPointId, number>;
  extraction_job: JobState;
}

export interface MetaV2Extension extends Meta {
  extensions_summary_endpoint: "/api/extensions/summary";
}
