// Repograph HTTP/CLI JSON contract — single source of truth for every JSON shape.
// Rust serde structs mirror these types field-for-field (snake_case, same names).
// Conventions:
//   - Paths are repo-relative POSIX strings without leading "./" or "/" ("" = repo root).
//   - Dates are ISO 8601 strings in UTC ("2026-12-03T08:00:00Z").
//   - Sizes are bytes (number). Absent response values are `null`; inputs may omit optional keys.
// Semantics, endpoints and errors: see ./API.md.

// ───────────────────────── shared enums ─────────────────────────

export type ZoneRole =
  | "canonical"
  | "production"
  | "experiment"
  | "code"
  | "tool"
  | "ephemeral"
  | "archive";

export type AgentPolicy = "read_first" | "read_on_demand" | "write_here" | "ignore_by_default";

/** Media/file kind derived from extension (see API.md §Kinds). */
export type FileKind =
  | "image"
  | "model"
  | "video"
  | "audio"
  | "doc"
  | "code"
  | "data"
  | "other";

export type MediaKind = "image" | "model" | "video" | "audio";

export interface ThumbnailQuery {
  path: string;
  w?: number;
  v?: string;
  full?: boolean | 0 | 1;
}

/** Status stored in the catalog. */
export type AssetStatus = "planned" | "draft" | "in_review" | "approved" | "rejected" | "archived";

/** Status shown for a real file: catalog status, or "unreviewed" when it has no catalog entry or was never stamped. */
export type EffectiveStatus = AssetStatus | "unreviewed";

export type Cleanup = "to_clean" | "to_archive";

export type Priority = "high" | "normal" | "low";

export type ClassifyScope = "assets" | "docs";
export type CatalogSource = "human" | "agent";
export type CategorySource = CatalogSource | "rule" | "set"; // "set": inherited from the confirmed asset set the file belongs to
export type Maturity = "discussing" | "settled" | "archived";

export type ConfigSource = "repo" | "external" | "inferred";

export type JobState = "pending" | "running" | "ready" | "error";

// ───────────────────────── meta ─────────────────────────

export interface FileComposition {
  files: number;
  media: number;
  docs: number;
  code: number;
}

/** GET /api/meta — never waits for the scan. */
export interface Meta {
  version: string;
  build_commit: string | null;
  build_dirty: boolean | null;
  build_date: string;
  repo_root: string; // absolute path on disk
  repo_name: string; // directory name
  project_name: string; // config `[project].name`, else repo_name — the name shown to people (window titles, recent list)
  read_only: boolean;
  project_session: string;
  switchable: boolean;
  config_source: ConfigSource;
  config_path: string | null; // absolute; null when inferred
  packs: PackInfo[]; // enabled packs, in use order
  set_roles: { id: SetRole; label: string }[];
  review_fields: ReviewField[];
  reference_patterns: { id: string; label: string }[]; // labels for pattern:<id> refs
  planning: PlanningConfig;
  catalog_path: string; // absolute
  catalog_version: number; // advances on observed catalog content changes, independently of scans
  catalog_revision: string | null; // same token as PlannedList / write receipts; null until readable
  catalog_writable: boolean; // false when read_only or the file/dir is not writable
  taxonomy_editable: boolean; // asset tree edits allowed: catalog writable and a project config file (repo or --config) is writable
  config_creatable: boolean;
  config_home: string | null;
  judge: boolean;
  judging: JudgeFeatures;
  cache_dir: string; // absolute
  scan: ScanStatus;
  composition: FileComposition | null;
  linked_media: LinkedMedia[];
  watch: WatchStatus;
  hygiene: Progress;
  checks: { running: boolean; finished: number; plugins: string[] };
  extracts: { running: boolean; finished: number; plugins: string[] };
  panels: PanelPlugin[];
  previewers: PreviewPlugin[];
  file_actions: FileActionPlugin[];
  importers: ImporterPlugin[];
  assistants: AssistantPlugin[];
  git_available: boolean;
}

export interface PlanningConfig {
  enabled: boolean;
  label: string;
  used_in_hint_label: string;
  used_in_hint_placeholder: string;
  prompt_brief_label: string;
  prompt_brief_placeholder: string;
}

export interface ProjectEntry {
  id: string;
  name: string;
  root: string;
  config: string | null;
  catalog: string | null;
  read_only: boolean;
  last_opened_at: string | null;
  issue: string | null;
}

export interface ProjectList {
  current_id: string | null;
  recent: ProjectEntry[];
}

export interface ProjectOpened {
  changed: boolean;
  hash: string | null;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
  truncated: boolean;
}

export interface ProjectConfigInput {
  location: "data" | "repo";
}
export interface ProjectConfigCreated {
  path: string;
}
export interface KeyDocsInput {
  paths: string[];
}
export interface ScanIncludeInput {
  path: string;
}
export interface LinkedMedia {
  path: string;
  target: string;
  enabled: boolean;
}

export interface PackInfo {
  name: string;
  label: string;
  description: string;
  recommended_plugins: string[];
}

export interface ReviewField {
  id: string;
  label: string;
  type: "bool" | "text";
  protects: boolean;
  protect_label: string; // display text for field:<id>
}

export type WatchState = "active" | "recovering" | "paused";

export interface WatchStatus {
  state: WatchState;
  error: string | null;
  since: string | null; // start of the current interruption (UTC); null when active
}

/** `state` is "running" also during a background rescan, while endpoints keep serving the previous index (API.md §Scan model). */
export interface ScanStatus {
  state: JobState;
  version: number; // completed scans since start; 0 = no index yet (the only time data endpoints wait). Changes → refetch in place
  files: number;
  bytes: number;
  duration_ms: number | null;
  completed_at: string | null; // latest successful scan (UTC); null before the first published index
  error: string | null;
  carried: number; // catalog records moved to a renamed/moved file by the latest scan (API.md §Catalog v3 "Content fingerprints")
}

export interface Progress {
  state: JobState;
  done: number;
  total: number;
  error: string | null;
}

// ───────────────────────── overview ─────────────────────────

export type KindCounts = Record<FileKind, number>;

/** Counts by effective status; "planned" counts planned catalog items. */
export type StatusCounts = Record<EffectiveStatus, number>;

/** GET /api/overview */
export interface Overview {
  project: {
    name: string;
    description: string;
    key_docs: KeyDoc[];
  };
  totals: {
    files: number;
    bytes: number;
    kinds: KindCounts;
  };
  zones: ZoneSummary[]; // config order; unzoned files are reported under id "_unzoned"
  ignored_dirs: { path: string; source: string; line: number }[];
  ephemeral_hotspots: SizeEntry[]; // top non-overlapping ephemeral directories by bytes
  health: Health;
  catalog: {
    planned: number;
    planned_fulfilled: number;
    by_status: StatusCounts; // over media files + planned items
  };
  git: GitSummary | null;
}

export interface CoverPreview {
  path: string;
  mtime: string;
}

export interface KeyDoc {
  path: string;
  title: string; // first markdown H1, else file name
  exists: boolean;
  maturity: Maturity | null;
  has_newer_version: boolean;
  newer_version_missing: boolean;
}

export interface ZoneSummary {
  id: string;
  label: string;
  role: ZoneRole;
  agent_policy: AgentPolicy;
  description: string;
  paths: string[]; // prefixes
  inferred: boolean;
  files: number;
  bytes: number;
  kinds: KindCounts;
  recent_files: number;
  review_todo: number; // media in zone with status in_review + planned items targeting the zone
  cover: CoverPreview | null; // representative raster image in zone, if any
}
export interface Health {
  hygiene_state: JobState; // fields below are null until "ready"
  broken_refs: number; // non-noise sources only (BrokenRef.source_noise = false)
  duplicate_groups: number | null;
  duplicate_wasted_bytes: number | null;
  orphan_assets: number; // non-noise media only (Orphan.noise = false)
  naming_violations: number;
  format_mismatches: number; // non-noise only
  bloat: SizeEntry[];
}

export interface SizeEntry {
  path: string;
  bytes: number;
  files: number;
  zone: string | null;
  role: ZoneRole | null;
  noise: boolean;
}

// ───────────────────────── tree ─────────────────────────

/** GET /api/tree?path=&include_noise= — one directory level, dirs first then by name. */
export interface TreeResponse {
  path: string;
  children: TreeNode[];
}

export interface TreeNode {
  name: string;
  path: string;
  type: "dir" | "file";
  size: number; // aggregated for dirs
  files: number | null; // dirs: recursive file count
  kind: FileKind | null; // files only
  zone: string | null;
  role: ZoneRole | null;
  noise: boolean; // noise dir/file or ephemeral / ignore_by_default zone
  git: GitFileState | null;
  has_children: boolean;
}

export type GitFileState = "tracked" | "untracked" | "ignored";

// ───────────────────────── files & refs ─────────────────────────

/** GET /api/text?path= — text preview, capped at 512 KiB. */
export interface TextFile {
  path: string;
  content: string;
  truncated: boolean;
  language: string; // "markdown" | "typescript" | "json" | ... | "plaintext"
  size: number;
}

export interface StructureFile {
  path: string;
  root: StructureNode | null;
  error: string | null;
  truncated: StructureTruncation;
}

export interface StructureTruncation {
  input: boolean;
  depth: boolean;
  nodes: boolean;
  links: boolean;
  parser: boolean;
}

export type StructureNode =
  | { kind: "object"; count: number; entries: { key: string; value: StructureNode }[] }
  | { kind: "array"; count: number; items: StructureNode[] }
  | { kind: "string"; value: string; paths: string[] }
  | { kind: "number" | "datetime"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "null" };

export type RefKind =
  | "md_link" // [text](target)
  | "md_image" // ![alt](target)
  | "html_attr" // src= / href=
  | "css_url" // url(...)
  | "import" // import/require/export-from specifier starting with ./ or ../
  | "mention" // path-like string in backticks/quotes/plain text
  | `extractor:${string}`
  | `pattern:${string}`; // whole match of a configured reference pattern

export interface Ref {
  from: string; // source file path
  line: number; // 1-based
  col: number; // 1-based, UTF-16 code units
  raw: string; // exactly as written (for md links: the href, anchor included)
  kind: RefKind;
  origin?: ExtractOrigin;
  strength?: "formal" | "informal";
  target: string | null; // resolved repo-relative path (anchor/query stripped); null for external or when it escapes the repo root
  anchor: string | null; // "#..." part without "#"
  target_type: "file" | "dir" | "missing" | "external";
  broken: boolean; // unresolved internal target under the rules in API.md §References
}

export type RefMatch =
  | "exact" // ref targets the queried path
  | "via_dir" // ref targets an ancestor directory of the queried path
  | "inside"; // queried path is a dir; ref targets something inside it

export interface RefHit extends Ref {
  match: RefMatch;
  source: RefSource;
}

/** GET /api/refs?path= and `repograph refs --json` */
export interface RefsResponse {
  path: string;
  type: "file" | "dir" | "missing";
  inbound: RefHit[]; // sources outside noise first, then by from, line
  outbound: Ref[]; // refs written in the file (dir: in any file inside it)
}

export interface ExtractOrigin { plugin_id: string; revision: string }
export interface ExtractSymbol { name: string; kind: string | null; line: number | null; scope: string | null }
export interface FileExtracts {
  path: string;
  contributions: { origin: ExtractOrigin; facets: Record<string, unknown>; symbols: ExtractSymbol[] }[];
}

export type ModuleKind = "dir" | "group" | "loose" | "rest";
export interface ModuleNode {
  id: string;
  kind: ModuleKind;
  label: string;
  paths: string[];
  files: number;
  kinds: Partial<Record<FileKind, number>>;
  layer: number;
  order: number;
  cycle: number | null;
  drill: boolean;
  context?: true;
}
export interface ModuleEdge {
  from: string;
  to: string;
  refs: number;
  files: number;
  cycle: boolean;
  rule: string | null;
  violations: number;
}
export interface BoundaryRule {
  id: string;
  label: string;
  from: string[];
  to: string[];
  source: "project" | `pack:${string}`;
  enabled: boolean;
}
export interface BoundaryViolation {
  rule: string;
  from: string;
  line: number;
  col: number;
  raw: string;
  kind: RefKind;
  target: string;
  from_module: string;
  to_module: string;
}
export interface ModuleCoverage {
  code_files: number;
  covered: number;
  pending: boolean;
  suggest: { plugin_id: string; name: string; files: number; installed: boolean } | null;
}
export interface ModuleGraph {
  scope: string | null;
  docs: boolean;
  nodes: ModuleNode[];
  edges: ModuleEdge[];
  cycles: string[][];
  rules: BoundaryRule[];
  violations: { total: number; items: BoundaryViolation[] };
  coverage: ModuleCoverage;
}
export interface ModuleQuery {
  scope?: string;
  docs?: boolean;
}
export interface ModuleGroupInput {
  id?: string;
  label: string;
  paths: string[];
}
export interface BoundaryRuleInput {
  id?: string;
  label?: string;
  from: string[];
  to: string[];
  enabled?: boolean;
}

export interface ImpactLine {
  line: number;
  kind: RefKind;
  target: string;
}
export interface ImpactItem {
  path: string;
  kind: FileKind;
  refs: number;
  lines: ImpactLine[];
  via: string[];
}
export interface ImpactGroup {
  module: string;
  label: string;
  kind: ModuleKind;
  files: number;
  refs: number;
  items: ImpactItem[];
}
export interface ImpactHop {
  files: number;
  refs: number;
  groups: ImpactGroup[];
  complete: boolean;
}
export interface Impact {
  path: string;
  type: "file" | "dir" | "missing";
  files: number;
  direct: ImpactHop;
  second: ImpactHop;
}

export interface DriftCommit {
  sha: string;
  short: string;
  date: string;
  subject: string;
}
export type DriftFinding =
  | { kind: "renamed"; line: number; col: number; raw: string; old_path: string; new_path: string; replacement: string; commit: DriftCommit | null }
  | { kind: "gone"; line: number; col: number; raw: string; old_path: string; commit: DriftCommit | null }
  | { kind: "removed_name"; line: number; name: string; evidence: { commit: DriftCommit | null; path: string; text: string } }
  | { kind: "changed_after"; line: number; target: string; commits: number; lines: number; last: DriftCommit };
export interface DocDrift {
  path: string;
  title: string;
  sha256: string | null;
  since: DriftCommit | null;
  basis: string;
  findings: DriftFinding[];
}
export interface DriftReport {
  state: JobState;
  git: boolean;
  complete: boolean;
  docs: DocDrift[];
  dismissed: number;
}
export interface DriftDismissInput {
  path: string;
  basis: string;
  dismissed: boolean;
}
export interface DriftRewriteInput {
  path: string;
  sha256: string;
  old_path: string;
  new_path: string;
}

export type ContextFocus =
  | { kind: "impact"; path: string }
  | { kind: "module"; id: string }
  | { kind: "rule"; id: string }
  | { kind: "drift"; path: string };
export interface FocusPointer {
  path: string;
  line?: number;
  note: string;
}
export interface FocusView {
  kind: ContextFocus["kind"];
  title: string;
  pointers: FocusPointer[];
  total: number;
}

// ───────────────────────── taxonomy ─────────────────────────

/** GET /api/taxonomy */
export interface Taxonomy {
  assets: TaxNode[];
  docs: TaxNode[];
  tags: { id: string; label: string; count: number }[]; // count = media files (same population as node counts) carrying the tag
  guide: boolean; // a guide is configured and readable
  max_leaf: number | null; // configured leaf count limit; null disables the check
  counts: { assets: CoverageCounts; docs: CoverageCounts };
  unjudged_previews?: {
    asset_counts?: Partial<Record<MediaKind, number>>;
    assets: Pick<AssetItem, "path" | "kind" | "mtime">[];
    docs: Pick<DocSummary, "path" | "title" | "excerpt">[];
  };
}

export interface TaxNode {
  id: string; // full slash-separated id
  label: string;
  note: string;
  children: TaxNode[];
  count: number; // effective categories at or below this node
  suggested: number; // assets: proposed sets (by set category) + ungrouped suggestions in the subtree; docs: pending documents
  oversized: boolean; // leaf only, count > max_leaf when a limit is configured
  cover: CoverPreview | null; // representative raster image in subtree (assets only)
  previews: CoverPreview[];
}
export interface CoverageCounts {
  total: number;
  human: number;
  agent: number;
  set: number; // inherited from a confirmed set (always 0 for docs)
  rule: number;
  none: number;
  suggested: number; // overlaps the effective-category counts above
  suggested_sets: number; // non-noise proposed sets + ungrouped suggestions (never confirmed sets); equals suggested for docs
  needs_vision: number; // subset of suggested
  unjudged: number;
  disputed: number;
}

export interface Suggestion {
  category: string | null;
  tags: string[];
  maturity: Maturity | null;
  needs_vision: boolean;
  reason: string;
  confidence: number; // 0..1 inclusive
  by: string; // submitter label
  model?: string;
  at: string;
  sha256: string | null; // original work-order content, verified on submission; served as null if the suggestion is no longer current
}

export interface SecondOpinion {
  sha256: string;
  suggestion_at: string;
  category: string | null;
  reason: string | null;
  provider: string;
  model: string;
  confidence: number;
  judged_at: string | null;
  accepted_first?: Suggestion;
}

interface FileClassification {
  category: string | null; // accepted file category, else confirmed set category, else matching rule
  category_source: CategorySource | null;
  category_unknown: boolean; // stored id is no longer in this scope's tree
  suggestion: Suggestion | null; // pending; not an effective classification; null when void (content changed since)
  unit: UnitRef | null;
}

// ───────────────────────── taxonomy editing (asset tree) ─────────────────────────
// Each write below is ONE undoable step (POST /api/undo). It rewrites the project config file (format-preserving) and
// the catalog together, and the server reloads, so HTTP, CLI and work orders see the change at once. Nodes declared
// only by a pack are not editable (`409 conflict`). No confirmation round-trips: safety is undo.

/** POST /api/taxonomy/assets → 201 WriteResult<TaxNodeRef>. `paths`/`sets` move into the new node in the same step. */
export interface TaxCreateInput {
  parent: string | null; // null = top level
  label: string; // nonblank; the id segment is generated (ASCII slug of the label, else a short generated slug), unique among siblings
  note?: string;
  paths?: string[];
  sets?: string[];
}

/** PATCH /api/taxonomy/assets?id= → WriteResult<TaxNodeRef>. A new parent changes the id of the node and its subtree;
 * stored file categories, set categories, pending suggestions and asset rules follow. Label/note edits keep the id. */
export interface TaxPatchInput {
  label?: string;
  note?: string;
  parent?: string | null; // null = top level; must not be the node itself or below it
}

/** DELETE /api/taxonomy/assets?id= → WriteResult<TaxNodeRef | null>. Removes the node and its subtree; everything that
 * pointed into it (file and set categories, suggestions, rules) moves to the parent, returned as `item`
 * (`null` for a top-level node: categories and suggestions become null, rules are dropped). Repository files are never touched. */
export interface TaxNodeRef {
  id: string;
}

export interface RenameAssetInput {
  path: string;
  name: string;
}

export interface RenameAssetResult {
  path: string;
  broken_refs: number;
}

/** POST /api/assets/move → WriteResult<{ moved: number }>: one step for a whole selection (drag or Move to…).
 * Files get a `human` category and lose their pending suggestion; sets get the category, a proposed set is
 * confirmed, and members drop their own category and suggestion to inherit the set's. Unknown path or set id → `400 bad_request`, nothing written. */
export interface MoveInput {
  category: string | null; // null = unsorted
  paths: string[];
  sets: string[];
}

/** POST /api/undo → { revision }. Restores config + catalog from before the latest undoable write: every HTTP write that
 * changed the catalog or config, except `/api/classify/submit` (model runs). `409 conflict` when nothing is left to undo,
 * or when the catalog or config changed since by another writer (CLI, model run). In memory; restart clears it. */
export interface UndoResult {
  revision: string;
  files: boolean;
}

export interface RehomeInput {
  target: string; // asset category to fill
  sources: string[]; // asset category ids (subtrees); "_none" = unsorted
  note?: string; // boundary hint for the model; PATCH the node first to keep it
}

export interface JudgeJob {
  state: "idle" | "running" | "done" | "error";
  target: string | null;
  total: number; // candidate files
  done: number;
  suggested: number; // suggestions written for target
  error: string | null;
}

export interface JudgeFeatures {
  plugin: string | null;
  label: string | null;
  draft_taxonomy: boolean;
  classify: boolean;
  rerank: boolean;
}

export interface JudgePlanInput {
  work: "classify";
  kinds: ClassifyScope[];
}

export interface JudgePlan {
  work: "classify";
  kinds: ClassifyScope[];
  bootstrap: ClassifyScope[];
  items: { assets: number; docs: number };
  free_models: string[];
  paid: { label: string; max_usd: number } | null;
  token: string;
}

export interface JudgeBatchInput {
  token: string;
  allow_paid: boolean;
}

export type JudgeBatchState = "organizing" | "running" | "cancelling" | "paused" | "applying" | "done" | "cancelled" | "error";

export interface JudgeBatch {
  id: string;
  state: JudgeBatchState;
  kinds: ClassifyScope[];
  total: number;
  done: number;
  agreed: number;
  disputed: number;
  failed: number;
  skipped: number;
  placed: number;
  cost_usd: number;
  max_usd: number | null;
  undoable: boolean;
  started: string;
  finished: string | null;
  error: string | null;
}

export interface JudgeAnswer {
  category: string | null;
  label: string | null;
  confidence: number;
  reason: string;
  model: string;
}

export interface JudgeDispute {
  kind: ClassifyScope;
  path: string;
  title: string;
  sha256: string;
  first: JudgeAnswer;
  second: JudgeAnswer | null;
}

export interface JudgeDisputes {
  items: JudgeDispute[];
  total: number;
}

export interface JudgeDisputeQuery {
  kind?: ClassifyScope;
  limit?: number;
  offset?: number;
}

export interface JudgeResolveInput {
  items: { kind: ClassifyScope; path: string; sha256: string; category: string }[];
}

export type PluginPoint = "judge" | "extractor" | "previewer" | "panel" | "check" | "file_action" | "importer" | "workbench" | "assistant";

export interface PluginExtension {
  point: PluginPoint;
  version: 1;
  commands?: string[];
}

export interface PluginPermission {
  kind: "read" | "network" | "cost" | "exec" | "gpu" | "stage_write";
  target: string;
  purpose: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  author: string;
  source_url?: string;
  version: string;
  api_version: 1;
  extensions: PluginExtension[];
  permissions: PluginPermission[];
  program?: string;
  timeout_ms?: number;
}

export interface PluginResult {
  ok: boolean;
  at: string;
  message: string;
  fix: "retry" | "reinstall" | "settings" | null;
}

export interface PluginDetail {
  id: string;
  name: string;
  description: string;
  author: string | null;
  author_verified: false;
  version: string | null;
  source: "package" | "local_registration";
  source_url: string | null;
  extensions: PluginExtension[];
  permissions: PluginPermission[];
  permissions_approved: boolean;
  enabled: boolean;
  recommended: boolean;
  revision: string;
  previous_version: string | null;
  last_result: PluginResult | null;
  programs: PluginProgram[];
  writable_dirs?: string[];
  sources?: string[];
}

export interface PluginProgram {
  name: string;
  purpose: string;
  path: string | null;
  custom: boolean;
  problem: string | null;
}

export interface PackImpactMetric { count: number; examples: string[] }
export interface PackImpact {
  zone_changed: PackImpactMetric;
  kind_changed: PackImpactMetric;
  cover_priority_changed: PackImpactMetric;
  set_keys_changed: PackImpactMetric;
  set_roles_changed: PackImpactMetric;
  broken_refs_resolved: PackImpactMetric;
  units_added: PackImpactMetric;
  sidecar_pairs_added: PackImpactMetric;
  family_pairs_added: PackImpactMetric;
  newly_protected: PackImpactMetric;
  newly_excluded: PackImpactMetric;
}
export interface PackSuggestion extends Pick<PackInfo, 'name' | 'label' | 'description'> {
  evidence: PackState['evidence'];
  impact: PackImpact;
}
export interface PackSuggestions { pending: boolean; packs: PackSuggestion[] }
export interface PackSuggestionInput { dismissed: boolean }

export type PackSource = 'config' | 'project' | 'user' | 'bundled';
export interface PackState extends PackInfo {
  source: PackSource;
  path: string;
  enabled: boolean;
  project_default: boolean;
  choice: boolean | null;
  required_by: string[];
  suggested: boolean;
  dismissed: boolean;
  impact: PackImpact | null;
  evidence: { rule: number | null; condition: 'marker' | 'all' | 'any'; marker: string; path: string }[];
}
export interface PackInstallInput { content: string; replace?: boolean }
export interface PackInstalled { name: string; label: string; path: string; previous: string | null }
export interface PackRemoved { name: string; content: string }
export interface PackLibraryResult<T> { item: T; packs: PackState[] }

export interface BundledPlugin extends Pick<PluginDetail, 'id' | 'name' | 'description' | 'permissions'> {
  path: string;
  version: string;
  status: 'not_installed' | 'installed' | 'different_version';
}

export interface PluginList {
  installed: PluginDetail[];
  bundled: BundledPlugin[];
  recommended_missing: string[];
  packs: PackState[];
  read_only: boolean;
  warning: string | null;
}

export interface PluginInstallInput { path: string }
export interface PluginRevision { revision: string }
export interface PluginEnableInput extends PluginRevision { enabled: boolean }
export interface PluginProgramInput { path: string }
export interface PackChoiceInput { choice: boolean | null }

export interface JudgeRehomeItem {
  target: { id: string; label: string; note: string };
  note: string;
  item: { path: string; sha256: string; current: { id: string; label: string } | null };
}

export type JudgeRehomeReply = { decision: "keep" } | { decision: "suggest"; confidence: number; reason: string };

export interface JudgeToolList {
  tools: string[];
  read_only: boolean;
}

/** GET /api/tools/{id} / CLI `describe`. Only advertise commands the tool actually implements. */
export interface JudgeToolDescription {
  name: string;
  version: string;
  capabilities: ("settings" | "list_models" | "test_connection" | "judge_set" | "rehome" | "estimate" | "draft_taxonomy" | "classify" | "rerank" | "model_sources")[];
  settings_schema: { model_order: "ordered_model_ids" } | null;
}

export interface JudgeModel {
  id: string;
  label: string;
  api: string;
  is_free: boolean;
  modalities: string[];
  note: string | null;
  context_length?: number;
}

/** GET /api/tools/{id}/models / CLI `models`. A local-only list still includes the configured models. */
export interface JudgeModels {
  models: JudgeModel[];
  catalog_status: "complete" | "local_only";
  source_status?: Record<string, "complete" | "local_only">;
}

/** GET or PUT /api/tools/{id}/config / CLI `config get|set`. Status is for the saved primary model. */
export interface JudgeToolConfig {
  model_order: string[];
  key_status: "configured" | "missing";
  sources?: JudgeModelSource[];
  source_presets?: JudgeSourcePreset[];
  removed?: string;
  model?: ToolAssistantSettings["model"];
  thinking?: ToolAssistantSettings["thinking"];
}

export interface JudgeSourcePreset {
  kind: string;
  label: string;
  base: string;
  key: "required" | "optional" | "none";
}

export interface JudgeModelSource {
  id: string;
  kind: string;
  label: string;
  base: string;
  key_status: "configured" | "missing" | "not_needed";
  local: boolean;
}

export interface JudgeSourceInput {
  kind: string;
  base: string;
  key?: string;
}

/** Only model IDs are writable. Reject a stale order rather than overwriting another save or undo. */
export interface JudgeToolUpdate {
  model_order: string[];
  expected_order: string[];
  manual_model?: string;
}

export interface JudgeSourceUpdate {
  base?: string;
  key?: string;
}

export interface JudgeSourceModel {
  id: string;
  context_length?: number;
  api?: string;
  label?: string;
  is_free?: boolean;
  modalities?: string[];
  note?: string | null;
}

export interface JudgeSourceModels {
  status: "complete" | "failed";
  models: JudgeSourceModel[];
  error?: string;
}

export interface ToolAssistantSettings {
  model: { source: string; id: string } | null;
  thinking: "off" | "low" | "medium" | "high" | null;
}

export interface JudgeConnection {
  ok: true;
}

export interface JudgeEstimateInput {
  work: "classify" | "draft";
  assets: number;
  docs: number;
  lanes: 1 | 2;
  item_chars?: Partial<Record<ClassifyScope, number>>;
}

export interface JudgeEstimateReply {
  free_models: string[];
  distinct_free: boolean;
  paid: { label: string; max_usd: number; max_usd_per_call: number } | null;
}

export interface JudgeClassifyItem {
  lane: "first" | "second";
  avoid_models: string[];
  allow_paid: boolean;
  budget_usd: number;
  categories: { id: string; label: string; note: string; path: string }[];
  guide: string | null;
  item: { kind: ClassifyScope; path: string; sha256: string; title: string; excerpt: string | null; image: boolean };
}

export type JudgeUnavailable = { decision: "unavailable"; code: "no_model" | "budget" | "provider"; message: string; cost_usd: number | null };

export type JudgeClassifyReply =
  | { decision: "category"; category: string; confidence: number; reason: string; model: string; cost_usd: number | null }
  | { decision: "none"; confidence: number; reason: string; model: string; cost_usd: number | null }
  | JudgeUnavailable;

export interface JudgeDraftInput {
  kind: ClassifyScope;
  allow_paid: boolean;
  budget_usd: number;
  guide: string | null;
  existing: { id: string; label: string; note: string; parent: string | null }[];
  max_leaf: number | null;
  samples: { key: string; path: string; title: string; excerpt: string | null; image: boolean }[];
}

export type JudgeDraftReply = {
  nodes: { key: string; parent: string | null; label: string; note: string; existing: string | null; examples: string[] }[];
  reason: string;
  model: string;
  cost_usd: number | null;
} | JudgeUnavailable;

export interface JudgeRerankInput {
  question: string;
  candidates: { key: string; path: string; text: string }[];
}

export type JudgeRerankReply = {
  order: { key: string; reason: string }[];
  model: string;
} | JudgeUnavailable;

// ───────────────────────── assets & catalog ─────────────────────────

/** GET /api/assets — paged media list. */
export interface AssetPage {
  total: number;
  offset: number;
  items: AssetItem[];
  layout?: number[]; // full sorted result, height / width in thousandths; 0 = unknown
  layout_width?: number[]; // full sorted result, native pixel width; 0 = unknown
  position?: number; // matched ordinal for path_at or set_at
  next_set?: number; // ordinal of the next collapsed set after set_at
}

export interface AssetItem extends FileClassification {
  path: string;
  linked?: true;
  name: string;
  kind: MediaKind;
  ext: string; // lowercase, no dot
  size: number;
  mtime: string;
  zone: string | null;
  width: number | null; // images only, from header
  height: number | null;
  status: EffectiveStatus;
  fields: Record<string, boolean | string>;
  tags: string[];
  cleanup: Cleanup | null;
  inbound: number;
  dup_group: string | null; // sha256 hex of the duplicate group once hygiene is ready
  content_changed: boolean; // stored status is approved but the content differs from status_sha256 → effective status in_review ("Content changed, review required")
  disagreement?: boolean;
  has_provenance: boolean;
  protect: ProtectReason[]; // empty = may enter the cleanup basket (API.md §Cleanup)
  set: SetRef | null; // the asset set this file belongs to (proposed or confirmed)
}

/** GET /api/asset?path= */
export interface AssetDetail extends AssetItem {
  meta: AssetMeta | null;
  refs: RefHit[]; // inbound
  duplicates: string[]; // other paths with identical content
  git_last: CommitBrief | null; // last commit touching the file
}

export interface Provenance {
  tool: string; // generation tool
  model: string; // model and version
  prompt: string; // full prompt
  seed: string; // string to keep large/opaque seeds exact
  ref_ids: string; // reference image ids
  human_edit_note: string; // manual editing notes
}

/** Catalog entry for an existing file (key = repo-relative path). */
export interface AssetMeta {
  status: EffectiveStatus; // never "planned"; "unreviewed" until a patch sets a status
  category: string | null;
  category_source: CatalogSource | null;
  review_note: string;
  tags: string[];
  cleanup: Cleanup | null;
  provenance: Provenance | null;
  fields: Record<string, boolean | string>;
  suggestion: Suggestion | null;
  second_opinion?: SecondOpinion;
  sha256: string | null; // content this record describes; finds the file again after a move
  status_sha256: string | null; // content when the status was last set
  updated_at: string;
}

/** Document metadata lives only in the catalog; never written to the document. */
export interface DocMeta {
  category: string | null;
  category_source: CatalogSource | null;
  maturity: Maturity | null;
  maturity_source: CatalogSource | null;
  replaced_by?: string;
  drift_ack?: string;
  second_opinion?: SecondOpinion;
  note: string;
  suggestion: Suggestion | null;
  sha256: string | null; // content this record describes; finds the file again after a move
  updated_at: string;
}

/** Planned (not yet produced) asset. */
export interface PlannedEntry {
  id: string; // "pl-" + 8 lowercase hex, server-generated
  title: string;
  category: string | null;
  target_path: string; // where the file is expected to land
  used_in_hint: string;
  prompt_brief: string;
  priority: Priority;
  status: AssetStatus; // "planned" until produced; may move like any asset
  note: string;
  created_at: string;
  updated_at: string;
}

/** On-disk `.repograph/catalog.json` (pretty JSON, 2-space indent, keys sorted, trailing newline). v2 files load with `sets: {}` and are written back as v3. */
export interface CatalogFile {
  version: 3;
  planned: PlannedEntry[]; // ordered by created_at
  assets: Record<string, AssetMeta>;
  docs: Record<string, DocMeta>;
  sets: Record<string, AssetSet>; // key = set id
  dismissed_folder_sets?: string[]; // membership fingerprints of dissolved folder-rule sets; omitted when empty
}

/** API view of a planned item. */
export interface PlannedItem extends PlannedEntry {
  fulfilled: boolean; // a file now exists at target_path
}

/** `repograph catalog list --json`; with a status filter, docs (which have no status) are omitted from the map. */
export interface CatalogListing extends CatalogFile {
  planned: PlannedItem[];
}

/** GET /api/catalog/planned */
export interface PlannedList {
  revision: string;
  items: PlannedItem[];
}

export interface PlannedInput {
  title: string;
  category?: string | null;
  target_path: string;
  used_in_hint?: string;
  prompt_brief?: string;
  priority?: Priority;
  note?: string;
}

/** PATCH /api/catalog/planned/:id — any subset of PlannedInput plus status. */
export type PlannedPatch = Partial<PlannedInput> & { status?: AssetStatus };

/** PATCH /api/catalog/asset?path= — provenance replaces as a whole; fields are patched by key. */
export interface AssetMetaPatch {
  status?: AssetStatus;
  category?: string | null;
  review_note?: string;
  tags?: string[];
  cleanup?: Cleanup | null;
  provenance?: Provenance | null;
  fields?: Record<string, boolean | string | null>; // null removes that key
  allow_protected?: boolean;
}

/** PATCH /api/catalog/doc?path= */
export interface DocMetaPatch {
  category?: string | null;
  maturity?: Maturity | null;
  replaced_by?: string | null;
  note?: string;
}

/** POST /api/suggestions/accept or /api/suggestions/dismiss. */
export interface SuggestionPaths {
  paths: string[];
}

export interface SuggestionAcceptResult {
  accepted: string[];
  skipped: { path: string; reason: "no_suggestion" | "unknown_category" | "not_found" }[];
}

export interface SuggestionDismissResult {
  dismissed: string[];
  skipped: { path: string; reason: "no_suggestion" | "not_found" }[];
}

export interface SuggestionBatchInput {
  action: "accept" | "dismiss";
  sets: string[];
  paths: string[];
}

export interface SuggestionBatchResult {
  groups: number;
  files: number;
  skipped: SuggestionAcceptResult["skipped"];
}

export interface WriteResult<T> {
  revision: string; // new catalog revision
  item: T;
}

// ───────────────────────── docs ─────────────────────────

/** GET /api/docs */
export interface DocList {
  docs: DocSummary[];
}

export interface DocContentMatch {
  path: string;
  title: string;
  snippet: string;
  source: string | null;
}
export interface DocContent {
  matches: DocContentMatch[];
}

export interface SearchQuery {
  q: string;
  kind?: "files" | "symbols" | "text";
  match?: "literal" | "terms";
  limit?: number;
  include_noise?: boolean;
}
export interface SearchResults {
  match: "literal" | "terms";
  files: { path: string; hidden: boolean }[];
  symbols: { path: string; name: string; kind: string | null; scope: string | null; line: number | null; origin: { plugin_id: string; revision: string } }[];
  text: { path: string; line: number; column: number; snippet: string; ranges: [number, number][]; excerpt: string | null }[];
  partial: boolean;
}

export interface SearchRerankInput {
  q: string;
  candidates: { key: string; path: string; line: number | null }[];
}

export interface SearchRerank {
  order: { key: string; reason: string }[];
  model: string;
}

export type DocMaturityCounts = Record<Maturity | "none", number>;
export interface DocShelfCategory {
  id: string;
  label: string;
  direct: DocMaturityCounts; // directly assigned non-unit documents only
  latest?: string;
}
/** GET /api/docs/shelves */
export interface DocShelves {
  counts: DocMaturityCounts;
  recent: Pick<DocSummary, "path" | "title" | "mtime">[]; // at most five, newest first
  current: Pick<DocSummary, "path" | "title">[];
  categories: DocShelfCategory[]; // project order, parents before children, including empty categories
  uncategorized: DocMaturityCounts;
  removed: Record<string, DocMaturityCounts>;
  units: Record<string, DocMaturityCounts>; // keyed by unit directory
  suggestions: Record<string, DocMaturityCounts>; // unclassified non-unit documents, by exact proposed category
}
export type DocScope = { scope: "all" | "uncategorized" } | { scope: "category" | "removed" | "suggested" | "unit"; id: string };
export type DocPageQuery = DocScope & { page?: number; maturity?: Maturity | "none" };
/** GET /api/docs/page */
export interface DocPage extends DocList {
  total: number;
  revision: string;
}
/** GET /api/docs/suggestions?id= */
export interface DocSuggestionPaths {
  paths: string[];
  revision: string;
}

interface ClassifiedDoc extends FileClassification {
  path: string;
  title: string;
  maturity: Maturity | null; // null = undetermined
  maturity_source: CatalogSource | null;
  replaced_by?: { path: string; title: string };
  pending_replaced_by?: string;
}

export interface DocSummary extends ClassifiedDoc {
  excerpt: string; // first readable paragraph, shortened in the index; empty when the file has no prose
  zone: string | null;
  size: number;
  mtime: string;
  headings: number;
  outbound: number;
  broken: number;
}

/** GET /api/doc?path= */
export interface DocDetail extends ClassifiedDoc {
  replaces: { path: string; title: string }[];
  markdown: string;
  headings: Heading[];
  links: Ref[]; // outbound refs of this file, all kinds
  inbound: RefHit[];
  revision: string; // catalog revision this document's category/maturity/suggestion were read from; send as If-Match on doc writes
}

export interface Heading {
  level: number; // 1-6
  text: string;
  slug: string; // GitHub-style slug (keeps CJK)
  line: number;
}

// ───────────────────────── units ─────────────────────────

export interface UnitRef {
  type: string; // configured unit type id
  id: string; // repo-relative unit directory path
  title: string;
}

/** GET /api/units */
export interface UnitList {
  types: UnitType[];
}

export interface UnitType {
  id: string;
  label: string;
  groups: { id: string; label: string; accepts_moves?: true; units: UnitSummary[] }[];
}

export interface UnitSummary extends UnitRef {
  status: string | null;
  status_label: string | null;
  group: string; // group id
  docs: number;
  media: number;
  files: number;
  bytes: number;
  mtime: string;
}

/** GET /api/unit?type=&id= — member arrays replace the summary's docs/media counts. */
export interface UnitDetail extends Omit<UnitSummary, "docs" | "media"> {
  manifest: string; // repo-relative file path
  docs: DocSummary[];
  linked_docs: DocSummary[];
  media: AssetItem[];
  other: { path: string; size: number }[];
}

/** POST /api/unit/move with If-Match: catalog_revision. Returns WriteResult<{ id: string }> (new directory path). */
export interface UnitMoveInput {
  type: string;
  id: string;
  group: string;
}

// ───────────────────────── asset sets ─────────────────────────

/** Member role inside a set. Derived from media kind and file-name words unless overridden in `AssetSet.roles`. */
export type SetRole = string;

/** proposed = awaiting one confirmation for the whole set; confirmed = reviewed. */
export type SetState = "proposed" | "confirmed";

/** Catalog entry (key = id). */
export interface AssetSet {
  id: string; // "set-" + 8 lowercase hex, server-generated
  title: string;
  state: SetState;
  category: string | null; // proposed sets: the proposed category; members inherit it once confirmed
  members: string[]; // repo-relative paths, display order
  cover: string | null; // member shown on the collapsed card; null = first member in role order
  roles: Record<string, SetRole>; // overrides only, key = member path
  note: string;
  reason: string; // proposer's reason; empty for manual sets
  confidence: number | null; // proposer's 0..1 confidence; null for manual or folder-rule sets
  by: string; // proposer label, "rule:subject-folder" for automatic folder proposals, or "human"
  created_at: string;
  updated_at: string;
}

/** Set membership as seen from one file. */
export interface SetRef {
  id: string;
  title: string;
  state: SetState;
  role: SetRole; // this file's role
  size: number; // member count
  matching_size?: number;
  matching_members?: string[];
  previews: string[]; // up to 3 other member paths, role order
  kinds: MediaKind[]; // distinct member kinds
}

/** GET /api/sets?state=&q= — ordered by title. */
export interface SetList {
  revision: string;
  items: SetSummary[];
}

export interface SetSummary extends Omit<AssetSet, "members" | "roles" | "cover"> {
  cover: string; // resolved cover path
  size: number;
  kinds: MediaKind[];
}

/** GET /api/set?id= */
export interface SetDetail extends AssetSet {
  revision: string;
  cover_path: string; // resolved cover
  items: (AssetItem & { role: SetRole })[]; // members in display order; missing files omitted
  missing: string[]; // member paths no longer on disk
}

/** POST /api/sets — manual set, created confirmed. Paths already in another set move to this one. */
export interface SetCreateInput {
  title: string;
  paths: string[]; // at least 2 media paths
  category?: string | null;
}

export type StackItem = { path: string } | { set: string };
/** POST /api/sets/stack — combine the dragged source and its drop target in one undoable write. */
export interface SetStackInput {
  source: StackItem;
  target: StackItem;
}
export type SetStackResult = Pick<SetSummary, "id" | "title" | "size">;

/** PATCH /api/set?id= → WriteResult<SetDetail | null>; null when removal dissolves the set. */
export interface SetPatch {
  title?: string;
  category?: string | null;
  cover?: string | null;
  note?: string;
  roles?: Record<string, SetRole | null>; // null removes an override
  add?: string[]; // moved out of any other set
  remove?: string[]; // a set left with fewer than 2 members is dissolved
}

/** POST /api/set/confirm?id= — confirms a proposal, optionally with another category.
 * Confirmation clears every member's pending file suggestion without changing explicit file categories. */
export interface SetConfirmInput {
  category?: string | null;
}

/** How an ungrouped asset matched an existing set in `/api/set/similar`. */
export type SimilarSource = "same_folder" | "visual";

/** GET /api/set/similar?id=&limit=24 — ungrouped non-noise media that may belong to this set:
 * qualified subject-folder siblings first (`source: "same_folder"`), then visual fingerprint matches (`source: "visual"`). */
export interface SetSimilar {
  revision: string; // catalog revision observed when listing suggestions; send as If-Match when adding suggested members
  ready: boolean; // false while fingerprints are still being computed; visual matches may be partial, retry later
  items: (AssetItem & { source: SimilarSource; distance: number | null; match: string })[]; // distance 0..64 when both fingerprints exist, else null; match = related member path
}

/** GET /api/sets/folder?path= — ungrouped non-noise media in the same folder as `path`, for creating a set from a folder. */
export interface FolderSetPreview {
  revision: string; // catalog revision observed when building this preview; send as If-Match on POST /api/sets
  folder: string; // parent directory path ("" for repo root)
  suggested_title: string; // folder basename ("" for repo root)
  subject_folder: boolean; // true when the folder qualifies as a single-subject folder (safe to preselect all)
  items: AssetItem[]; // ungrouped non-noise media in `folder`, ordered by path
}
export interface SetCandidateReview {
  revision: string;
  ready: boolean;
  items: SetCandidateGroup[];
}

export interface SetCandidateGroup {
  key: string;
  title: string;
  clues: string[];
  members: Pick<AssetItem, "path" | "kind" | "mtime" | "size">[];
}

export interface SetCandidateDismissalInput {
  key: string;
  dismissed: boolean;
}

/** `repograph sets candidates --json` — structural and visual clues for a proposer (agent or tool). */
export interface SetCandidateBatch {
  taxonomy: Pick<TaxNode, "id" | "label" | "note">[]; // asset scope, flattened
  guide: string;
  items: SetCandidate[];
}

export interface SetCandidate {
  key: string; // stable id of the cluster for this scan
  paths: string[]; // media not yet in any set
  clues: string[];
}

/** stdin for `repograph sets propose --by LABEL`. Writes proposed sets; paths already in a confirmed set are rejected. */
export interface SetProposalSubmission {
  items: {
    title: string;
    paths: string[];
    category: string | null;
    roles?: Record<string, SetRole>;
    reason: string;
    confidence: number;
  }[];
}

export interface SetProposalResult {
  written: number;
  rejected: { index: number; error: string }[];
}

// ───────────────────────── classify CLI ─────────────────────────

/** `repograph classify pending --json` */
export interface ClassifyBatch {
  scope: ClassifyScope;
  taxonomy: Pick<TaxNode, "id" | "label" | "note">[]; // flattened, this scope only
  tags: Taxonomy["tags"];
  guide: string;
  remaining: number; // matching items after this page
  items: ClassifyItem[];
}

export interface ClassifyItem {
  path: string;
  sha256: string; // SHA-256 of the file this work order describes
  kind: FileKind;
  ext: string;
  zone: string | null;
  zone_role: ZoneRole | null;
  size: number;
  width: number | null;
  height: number | null;
  unit: UnitRef | null;
  rule_category: string | null;
  siblings: string[]; // up to 8 other file names in the directory
  inbound: { from: string; line: number; text: string; match: "exact" }[];
  excerpt: string | null;
}

/** stdin for `repograph classify submit --by LABEL`, or body of POST /api/classify/submit?by=LABEL (same rules, not undoable). */
export interface ClassifySubmission {
  items: {
    path: string;
    sha256: string; // copy from the work order, never compute a replacement at submission
    category?: string | null;
    tags?: string[];
    maturity?: Maturity | null;
    needs_vision?: boolean;
    reason: string;
    confidence: number;
  }[];
}

export interface ClassifySubmitResult {
  revision: string;
  written: number;
  requeued: string[]; // content changed: claim fresh evidence before judging these paths again
  rejected: { path: string; error: string }[];
}

/** `repograph classify status --json` — per-scope counts and distinct oversized leaf ids. */
export type ClassifyStatus = Taxonomy["counts"] & { oversized: string[] };

// ───────────────────────── hygiene ─────────────────────────

/** GET /api/hygiene and `repograph hygiene --json`. Lists are complete (UI pages client-side). */
export interface Hygiene {
  state: JobState;
  progress: Progress;
  hotspots: SizeEntry[];
  duplicates: DuplicateGroup[]; // sorted by wasted desc; empty (0-byte) files are never duplicate candidates
  duplicate_wasted_bytes: number;
  orphans: Orphan[]; // media with no exact ref from an analysed, non-ephemeral source (API.md §Usage); "not found in analysed sources", not proof of non-use
  broken: BrokenRef[]; // all broken refs, noise sources included (UI hides them by default)
  naming_enabled: boolean;
  naming: NamingViolation[];
  format_mismatches: FormatMismatch[]; // content magic bytes contradict the extension (e.g. JPEG saved as .png)
  ref_scope: RefScope; // which files were read as reference sources, so an orphan's evidence can be judged
}

export type HygieneRepairInput =
  | { kind: 'broken'; path: string; line: number; col: number; raw: string; new_path: string }
  | { kind: 'format'; path: string; detected: string }
  | { kind: 'unlink'; path: string; line: number; col: number; raw: string };

export interface HygieneRepairBatchInput {
  items: HygieneRepairInput[];
}

export interface RepairSkip {
  path: string;
  reason: string;
}

export interface HygieneRepairBatch extends AppliedChange {
  repaired: number;
  skipped: RepairSkip[];
}

export interface DeduplicateInput {
  hash: string;
  keep: string;
  paths: string[];
}

export interface SpaceEntry extends SizeEntry {
  directory: boolean;
  managed_media: boolean;
}
export interface SpaceLevel {
  path: string;
  children: SpaceEntry[];
  noise_files: number;
}

export type FindingSeverity = 'info' | 'warning' | 'error';
export interface CheckFinding {
  rule_id: string;
  severity: FindingSeverity;
  path: string;
  line?: number;
  message: string;
  quick_fix_action?: string;
}
export interface PluginCheck {
  id: string;
  name: string;
  state: 'running' | 'ready' | 'error';
  findings: CheckFinding[];
  error: string | null;
  missing_tools: string[];
}
export interface PluginChecks {
  checks: PluginCheck[];
}

export type PanelMount = 'file_detail' | 'review_drawer' | 'unit_detail' | 'overview';
export interface PanelPlugin {
  id: string;
  revision: string;
  title: string;
  icon: string;
  mounts: PanelMount[];
  extensions: string[];
}
export type PanelValue = string | number | boolean | null;
export type PanelBlock =
  | { kind: 'kv'; label?: string; entries: [string, PanelValue][] }
  | { kind: 'tree' | 'badge_list' | 'file_links'; label?: string; entries: string[] }
  | { kind: 'metric_bar'; label?: string; entries: [string, number, number][] }
  | { kind: 'table'; label?: string; columns: string[]; rows: PanelValue[][] };
export interface PanelCard {
  id: string;
  title: string;
  icon: string;
  state: 'ready' | 'error';
  blocks: PanelBlock[];
  error: string | null;
}
export interface PanelList {
  panels: PanelCard[];
}

export interface PreviewPlugin {
  id: string;
  revision: string;
  extensions: string[];
  modes: string[];
}
export interface PreviewPage {
  plugin: string;
  mode: 'paged_frames' | 'raster_frame' | 'table_grid';
  page: number;
  page_count: number | null;
  width: number | null;
  height: number | null;
  frame: string | null;
  columns: string[] | null;
  rows: PanelValue[][] | null;
}
export interface FileActionPlugin {
  plugin: string;
  revision: string;
  id: string;
  label: string;
  extensions: string[];
  multi_select: boolean;
}
export interface ImporterPlugin {
  plugin: string;
  revision: string;
  label: string;
}
export interface FileActionInput {
  plugin: string;
  action: string;
  paths: string[];
}
export interface ImportInput {
  plugin: string;
  source: string;
  dest: string;
}
export interface PlannedFile {
  path: string;
  op: 'replace' | 'create' | 'delete_to_trash';
  before: number | null;
  after: number | null;
  derived_from: string | null;
  diff: string | null;
  truncated: boolean;
}
export interface ChangePlan {
  plan_id: string | null;
  label: string;
  summary: string;
  skipped: number;
  files: PlannedFile[];
}
export interface AppliedChange {
  batch_id: string;
  label: string;
  files: number;
}
export interface ChangeBatch {
  id: string;
  label: string;
  created: number;
  files: number;
}
export interface AssistantPlugin {
  plugin: string;
  revision: string;
  label: string;
}
export interface AssistantSessionInput { revision: string; topic: string }
export interface AssistantSession {
  session_id: string;
  label: string;
}
export interface AssistantTurnInput {
  text: string;
  paths: string[];
  images: string[];
  focus?: ContextFocus[];
}
export interface AssistantTopic {
  id: string;
  plugin: string;
  title: string;
  created: number;
  updated: number;
}
export interface AssistantTopicInput { plugin: string }
export interface AssistantTopicRename { title: string }
export interface AssistantImageInput { data: string }
export interface AssistantImageReceipt { name: string }
export interface AssistantLink {
  path: string;
  line?: number;
}
export type AssistantRecord =
  | { role: "user"; text: string; paths: string[]; images: string[]; at: number }
  | { role: "assistant"; text: string; links: AssistantLink[]; proposals: ChangePlan[]; error: string | null; cancelled: boolean; incomplete: boolean; at: number };
export type AssistantEvent =
  | { event: "text_delta"; data: { text: string } }
  | { event: "text_rewind"; data: { length: number } }
  | { event: "status"; data: { text: string } }
  | { event: "evidence_links"; data: { links: AssistantLink[] } }
  | { event: "proposal"; data: ChangePlan }
  | { event: "turn_done"; data: { cancelled: boolean; incomplete: boolean } }
  | { event: "error"; data: { code: string; message: string; session_closed: boolean } };
export interface ContextPacket {
  version: 1;
  project: {
    name: string;
    description: string;
    key_docs: string[];
    zones: { id: string; label: string; role: ZoneRole; agent_policy: AgentPolicy; paths: string[]; description: string }[];
    files: number;
  };
  items: ContextItem[];
  focus?: FocusView[];
  truncated: boolean;
}
export interface ContextItem {
  path: string;
  type: "file" | "dir" | "missing";
  bytes?: number;
  kind?: FileKind;
  zone?: string;
  git?: GitFileState;
  width?: number;
  height?: number;
  private_key?: true;
  files?: number;
  inbound?: RefEvidence;
  outbound?: { total: number; refs: { target: string; line: number; kind: string; broken: boolean }[] };
}

/** Reference sources by lowercase extension ("" = none), non-noise files only, sorted by files desc. */
export interface RefScope {
  analysed: { ext: string; files: number }[]; // every file actually searched for references, whatever its kind (e.g. gd/tscn configured as sources)
  skipped: { ext: string; files: number; reason: "extension" | "too_large" }[]; // doc/code/data files not searched: extension not in references.extensions or any pattern, or over the 2 MiB cap
}

export interface DuplicateGroup {
  hash: string; // sha256 hex
  size: number; // per copy
  paths: string[]; // sorted
  wasted: number; // size * (paths.length - 1)
  noise: boolean;
}

export interface Orphan {
  path: string;
  size: number;
  kind: MediaKind;
  zone: string | null;
  role: ZoneRole | null;
  via_dir: number; // folder-pointer refs covering it (target is an ancestor dir)
  ephemeral_refs: number; // exact refs from ephemeral sources only (task notes, build output)
  noise: boolean; // the file is a noise path or in an ephemeral / ignore_by_default zone
}

export interface BrokenRef extends Ref {
  source_zone: string | null;
  source_noise: boolean; // source is a noise path or in an ephemeral / ignore_by_default zone
}

export interface FormatMismatch {
  path: string;
  ext: string; // lowercase extension as named
  detected: string; // format detected from content: "png" | "jpg" | "webp" | "gif" | "glb" | "mp4" | …
  size: number;
  zone: string | null;
  noise: boolean;
}

export interface NamingViolation {
  path: string;
  zone: string;
  rule: string;
}

// ───────────────────────── cleanup ─────────────────────────

/** Why a file may not enter the cleanup basket (API.md §Cleanup). */
export type ProtectReason = "used" | "approved" | "protected_zone" | `field:${string}`;

export type CleanupRisk = "safe" | "review" | "protected";

export type RefSource = "official" | "informal" | "ephemeral";

export interface EvidenceRef {
  from: string;
  line: number;
  kind: RefKind;
  source: RefSource;
  origin?: ExtractOrigin;
}

export interface RefEvidence {
  hard: EvidenceRef[];
  hard_total: number;
  soft: EvidenceRef[];
  soft_total: number;
  via_dir: number;
}

export interface CleanupCandidate {
  path: string;
  size: number; // including sidecars
  kind: FileKind;
  zone: string | null;
  role: ZoneRole | null;
  git: GitFileState | null;
  sha256: string;
  risk: CleanupRisk;
  reasons: ProtectReason[]; // non-empty iff risk = "protected"
  evidence: RefEvidence;
  notes: string[]; // user-facing lines, e.g. "2 other files have the same content", "Only mentioned by working files", "Not in git; cannot be recovered after permanent deletion"
  sidecars: string[]; // existing files matched by the configured sidecar templates
  duplicates: string[]; // other paths with identical content
}

/** GET /api/cleanup/plan — every existing file whose catalog entry has cleanup = "to_clean". */
export interface CleanupPlan {
  items: CleanupCandidate[];
  bytes: number; // sum over non-protected items
  protected: number;
}

export interface DiscardInput {
  paths: string[];
  reason?: string;
}

/** POST /api/cleanup/apply — sha256 values come from the plan the user confirmed. */
export interface CleanupApplyInput {
  items: { path: string; sha256: string; acknowledge_reasons?: ProtectReason[]; acknowledge_hard_refs?: number }[];
  reason: string;
}

export interface TrashItem {
  path: string; // original repo-relative path
  size: number;
  sha256: string;
  sidecars: string[];
  git: GitFileState | null;
  acknowledged_reasons: ProtectReason[];
}

export interface TrashBatch {
  id: string; // "tr-YYYYMMDD-HHMMSS-xxxx"
  created_at: string;
  reason: string;
  items: TrashItem[];
  restored: string[]; // paths already restored from this batch
  bytes: number; // still held in the trash
}

export interface CleanupSkip {
  path: string;
  reason: "changed" | "protected" | "missing" | "not_in_basket" | "occupied" | "missing_in_trash";
}

export interface CleanupApplyResult {
  batch: TrashBatch | null; // null when every item was skipped
  skipped: CleanupSkip[];
}

/** GET /api/trash */
export interface TrashList {
  batches: TrashBatch[]; // newest first
  bytes: number;
}

/** POST /api/trash/restore — omit `paths` to restore the whole batch. */
export interface RestoreInput {
  batch_id: string;
  paths?: string[];
}

export interface RestoreResult {
  restored: string[];
  skipped: CleanupSkip[];
}

/** POST /api/trash/purge — permanent; `confirm` must equal `batch_id`. */
export interface PurgeInput {
  batch_id: string;
  confirm: string;
}

/** PATCH /api/catalog/assets — one write for many files (e.g. add a selection to the basket). */
export interface BulkAssetPatch {
  paths: string[];
  patch: AssetMetaPatch;
}

export interface RejectedAsset {
  path: string;
  zone: string | null;
  role: ZoneRole | null;
  reasons: ProtectReason[];
  evidence: RefEvidence;
}

export interface BulkAssetResult {
  updated: string[]; // every accepted unique path, including ones that already had the patched values
  rejected: RejectedAsset[];
}

// ───────────────────────── git ─────────────────────────

export interface CommitBrief {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}

/** GET /api/git/summary */
export interface GitSummary {
  branch: string | null; // null when detached
  upstream: string | null;
  ahead: number;
  behind: number;
  head: CommitBrief | null; // null in an empty repo
  changed: number; // tracked files with changes
  untracked: number;
}

/** GET /api/git/status */
export interface GitStatus {
  changes: ChangeEntry[];
}

export interface ChangeEntry {
  path: string;
  old_path: string | null;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";
  staged: boolean; // change present in the index
  kind: FileKind;
}

/** GET /api/git/log?limit=&skip=&path= */
export interface GitLog {
  commits: GitLogEntry[];
  has_more: boolean;
  branches: string[];
  lanes: (string | null)[] | null;
}

export interface GitLogEntry extends LogEntry {
  parents: string[];
  body_preview: string;
  decorations: string;
  sample_paths: string[];
  cached_summary: string | null;
}

export interface LogEntry extends CommitBrief {
  files_changed: number;
  insertions: number;
  deletions: number;
}

/** GET /api/git/commit?sha= */
export interface CommitDetail extends LogEntry {
  body: string;
  parents: string[];
  files: CommitFile[];
}

export interface CommitNote {
  sha: string;
  text: string;
  assistant: string;
  at: number;
}
export interface CommitNoteInput { plugin: string; revision: string }

export interface CommitFile {
  path: string;
  old_path: string | null;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | "typechange";
  additions: number | null; // null for binary
  deletions: number | null;
  binary: boolean;
  kind: FileKind;
}

/** Revision side of a diff; rev "WORKTREE" means the working tree (read via /api/file). */
export interface DiffSide {
  rev: string;
  path: string;
}

/** GET /api/git/diff?path=&rev= (rev = "WORKTREE" or a commit sha) */
export interface FileDiff {
  path: string;
  rev: string;
  kind: FileKind;
  binary: boolean;
  before: DiffSide | null; // null when added
  after: DiffSide | null; // null when deleted
  diff: string; // unified diff text; "" when binary
  truncated: boolean; // diff capped at 1 MiB
}

// ───────────────────────── errors ─────────────────────────

export type ErrorCode =
  | "bad_request"
  | "bad_path"
  | "not_found"
  | "read_only"
  | "conflict"
  | "scanning"
  | "git_unavailable"
  | "protected"
  | "internal"
  | "tool_missing"
  | "sandbox_unavailable"
  | "plugin_launch_failed"
  | "plugin_protocol"
  | "plugin_timeout"
  | "invalid_source"
  | "quota_exceeded"
  | "unavailable"
  | "open_failed"
  | "project_switched";

export interface ApiError {
  error: { code: ErrorCode; message: string; field?: string };
}
