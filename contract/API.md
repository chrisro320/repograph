# Repograph contract

Shared by the Rust backend (`crates/`, Cargo workspace) and the web UI (`web/`). JSON shapes live in [`api.ts`](api.ts); this file holds endpoints, semantics and rules. Product choices: [`../DECISIONS.md`](../DECISIONS.md).

## Layout & boundaries

- Rust crates (`crates/repograph-core`, `crates/repograph-server`, `crates/repograph`): downward dependencies enforced by Cargo (`repograph-core` has no HTTP/CLI crates); `web/dist/` is embedded via `rust-embed` (`allow_missing`).
- Frontend (`web/src/`): layered (`app`, `routes`, `api`, `design`, `shared`, `features/*`) enforced by `web/lint/`; only `api/` knows backend endpoints.
- Built-in opt-in packs live in `packs/`; external presets live in `presets/<project>/`. Dev server: backend `127.0.0.1:7878`, Vite `5173` proxying `/api`.
## Scan model

- `scan.gitignore` (boolean, default `true`): prune ignored paths in any folder, with or without Git. From lowest to highest priority: the [built-in fallback patterns](../crates/repograph-core/defaults/ignore), `.git/info/exclude`, then `.gitignore` and `.ignore` at each level (deeper rules win). Use gitignore syntax including `!` negation; re-include a parent directory before re-including its children. Tracked files remain visible. Directories bearing a valid `CACHEDIR.TAG` signature are skipped.
- `scan.default_ignores` (boolean, default `true`): set to `false` to disable just the fallback patterns. Set `scan.gitignore = false` to index ignored files as noise. In Git worktrees, indexed files also have a separate `git: tracked | untracked | ignored` state from `git ls-files`.
- `scan.include` (array of normalized repo-relative paths or globs, default `[]`) and explicit zone paths from the project, external config or enabled packs override ignores. A matched directory includes its subtree; a matched file does not rescue its siblings. Included files are not noise merely because they were ignored. `scan.exclude` and reserved paths always win.
- `GET /api/overview` returns `ignored_dirs: { path: string, source: string, line: number }[]` for wholly skipped top-level directories, sorted by path. `source` is the repo-relative ignore file or `builtin:defaults/ignore`; `line` is one-based (1 for a cache tag signature). It omits explicit exclusions and does not walk skipped trees to estimate counts.
- `POST /api/project/scan-include` (`ScanIncludeInput`) adds one directory listed in `ignored_dirs` to `[scan] include` in the project config (same config requirement, rescan and undo as `PUT /api/project/key-docs`) and returns `WriteResult<{ include: string[] }>`; a path not currently skipped is `400`.
- `ZoneSummary.recent_files` counts the zone's files whose modification time is within the last 30 days when the overview is built; the overview map uses it for the activity lens.
- `scan.exclude`: names or repo-relative prefixes skipped regardless of ignore settings (default empty; `.git` and `.repograph/trash` are always excluded). `scan.noise_dirs` and `scan.noise_files` (both default empty) mark matching paths as noise without skipping them. `ephemeral` and `ignore_by_default` zones are also noise. Tree and gallery hide noise by default.
- Data endpoints wait only for the **first** scan (up to 30 s, then `503 scanning`). `/api/meta` never waits. `POST /api/rescan` re-walks the repo and restarts hygiene; allowed in read-only mode because it writes nothing to the repo.
- **External changes:** the server watches the repo (OS notifications, debounced ~1 s); changes below ignored, excluded or metadata paths don't trigger scans. Changes to active ignore rules, including `.git/info/exclude`, trigger a rescan. A rescan builds a new index in the background while every endpoint keeps answering from the previous one, then swaps atomically and increments `ScanStatus.version`. Clients compare `version` to refetch once, in place: they never replace the current page with a full-screen loading state after the first index exists. No incremental parsing: a rescan is a full walk.
- `scan.completed_at` is the UTC timestamp of the latest successful index publication. It is `null` before the first success and does not change during a scan or on failure.
- `Meta.composition` excludes noise from every count, including the denominator `files` (all indexed, non-noise files). Counts use the resolved file kind, including pack and project overrides: `media` sums `image`, `model`, `video` and `audio`; `docs` counts `doc`; `code` counts `code`. It is `null` before the first published index and stays paired with `scan.version` during a rescan.
- **Watcher health:** `watch.state` is `active` during normal operation, `paused` when the OS watcher cannot attach, and `recovering` when notifications were lost or a reattached watcher is verifying the index. During an interruption, `watch.since` keeps the UTC time of the first failure and `watch.error` describes the cause. Both are `null` when active.
- Lost notifications trigger an immediate full walk. The server retries attachment with backoff (5, 10, 30, then 60 seconds); `POST /api/rescan` also requests an immediate retry when degraded. Only a successful full walk **after** attachment, without a further watcher error, restores `active`. Clients poll degraded metadata as frequently as a running scan.
- **Catalog changes** (CLI, HTTP or another writer, including an external `--catalog`) do not require a scan. `/api/meta` samples the catalog independently: `catalog_version` advances when new content is observed; `catalog_revision` identifies the same snapshot as a catalog write receipt or planned list. Mounted catalog views refresh in place, once per revision; file-only readers do not refetch.
- Hygiene (hashing, orphans, naming) runs after the scan as a background job with `Progress`; endpoints return partial data with `state != "ready"` instead of blocking.

## Kinds

| Kind | Extensions |
|---|---|
| image | png jpg jpeg webp gif bmp tga svg avif |
| model | glb gltf fbx obj blend |
| video | mp4 webm mov m4v |
| audio | wav mp3 ogg flac m4a |
| doc | md markdown |
| code | ts tsx js jsx mjs cjs mts rs py cs html css scss sh |
| data | json toml yaml yml csv cfg txt po |
| other | everything else |

Media = image, model, video, audio.

## Zones

- A zone owns repo-relative path prefixes (`"docs/art"` owns `docs/art` and everything below; `"DECISIONS.md"` owns one file). The longest matching prefix wins, so nested zones carve out of parents. Files matching no zone (only possible below a top-level directory that a configured zone partly covers) get zone `null` and are summarised under id `_unzoned`.
- Inference uses indexed file kinds across each top-level subtree, including project/pack kind overrides. Undeclared dot directories without tracked files (except reserved metadata), ignored directories included just for inspection, and names listed in `infer.ephemeral_dirs` (default empty) are `ephemeral` + `ignore_by_default`. A directory containing an immediate `infer.code_markers` file (default `package.json`, `Cargo.toml`), or with a strict code majority, is `code` + `write_here`. A document majority is `canonical` + `read_first`; a media majority is `production` + `read_on_demand`. A tracked dot directory with a data majority is project configuration (`tool` + `read_on_demand`). Other data-dominant, mixed, unknown and empty folders are `experiment` + `read_on_demand`; names and timestamps alone do not imply archives or tools. Root files form a `canonical` + `read_first` zone.
- **With a config, inference still fills the gaps:** after every scan, each top-level directory that no configured zone path touches (neither the directory itself, an ancestor, nor anything below it), and the root-level files no configured zone owns, get inferred zones by the same rules (`inferred: true`; an id taken by a configured zone gets a `-` suffix). Configured zones always win, so a directory created tomorrow appears in the gallery, coverage and `classify pending` at the next scan without editing the config.
- A zone describes **where** a file lives; `canonical` means 「正式文件區」, not that the document is settled or ready to use.

## Config layering and packs

`<repo>/repograph.toml` or `--config <file>` (source `external`) configures the project. Without either, a `repograph.toml` beside an external catalog (`--catalog <dir>/catalog.json` outside the repo → `<dir>/repograph.toml`, `Meta.config_home`) is used as the external config; the CLI resolves it the same way. With none, infer zones and enable **no packs** unless a person switched one on. The trunk has no project-, engine-, platform- or workflow-specific rules; customisation is TOML data, never commands or executable plugins.

1. Apply trunk defaults, the packs in top-level `use = [...]` order without the ones a person switched off, then packs a person switched on (by name), then the project file. Later scalar values win.
2. For an ordinary list, start with the project list **if present** (even `[]`), otherwise the trunk default. Append contributions from each enabled pack, in order, keeping the first occurrence of each distinct entry.
3. Merge id-keyed entries (zones, nodes within each taxonomy scope, tags, unit types, reference patterns, structured path rules, review fields) by id: a later layer replaces the **whole entry**. Order: entries the project file declares come first, in the project's order (a project entry that replaces a pack entry takes the project's slot); entries only packs declare follow, in pack order. So a project's own zones always lead the list and pack defaults never jump ahead of them. Duplicate ids within one declaration layer/scope are errors, not overrides.
4. Resolve pack name `N` in `<config directory>/packs/N.toml`, then `<repo>/.repograph/packs/N.toml`, then the person's library `$XDG_DATA_HOME/repograph/packs/N.toml` (default `~/.local/share`), then the bundled directory (`packs/` beside the executable, else the source tree's `packs/` for development builds); first found wins. Nothing is compiled into the binary. An unknown pack fails startup with its name. Names and ids are lowercase ASCII slugs (category paths below). `repograph packs list [path] [--json]` shows every available pack with its source (`config`, `project`, `user`, `bundled`), path and state; `repograph packs install <file> [--replace]` validates a pack file and copies it into the library; `repograph packs remove <name>` deletes a library pack.
5. Human pack choices: `$XDG_DATA_HOME/repograph/pack-choices.json` (default `~/.local/share/repograph/`, never inside a project) maps each canonical project root to `{ "<pack>": true | false }`; a missing entry follows `use`. Every settings load (server scans, CLI commands, taxonomy edits) applies the choices of that machine. A choice naming a pack that no longer exists is ignored. A pack pulled in by another enabled pack's `extends` stays enabled even when switched off.

A pack accepts the project schema **except** `[project]` and `use`. Its `[pack]` table has `name`, `label`, `description`, `detect`, and optionally `pack_version` (1 or 2, default 1), `extends` (parent pack names, loaded first; cycles are errors) and `recommended_plugins` (plugin ids). `detect = ["marker", "*.ext"]` suggests a pack if any listed file marker matches; an empty or omitted list never matches. A basename matches anywhere, a marker containing `/` is repo-relative, and globs support `*`, `?`, character classes, alternatives in braces and recursive `**/`. Ignored files (`.gitignore`, `.git/info/exclude`) cannot provide or veto evidence, even when included in the scan.

For compound conditions use `detect = { rules = [{ all = ["manifest"], any = ["*.layout", "*.theme"], not = ["disabled"], scope = "directory" }] }`. Rules are alternatives in declaration order. Within a rule every `all` marker, at least one `any` marker (when nonempty), and no `not` marker must match; at least one positive marker is required. The scope is `"repo"` (default) or `"directory"` (all tests apply to files with the same immediate parent). Patterns still match repo-relative paths; a leading `/` anchors a structured marker to the repository root, even for a single basename. At most 1,024 markers total, each at most 4,096 bytes.

Detection supplies candidates for `init`, Settings, and impact estimates. `GET /api/plugins` (`packs`) and `PUT /api/packs/:name` return `evidence` for each candidate: up to three `{ rule, condition, marker, path }` items from one satisfied rule and scope, or `[]` for a miss. `path` is repo-relative; `rule` is the zero-based rule index (`null` for the old list); `condition` is `all`, `any` or `marker` (old list). Each item is a positive witness; negative conditions have no matching file. `init` prints suggestions as comments, including the **commented** `# use = [...]` line. Opening a repo or generating a config never activates a detected pack, and `recommended_plugins` never installs or enables anything. `Meta.packs` lists only enabled packs (`name`, `label`, `description`, `recommended_plugins`).

`pack@2` adds, all as data:
- `[kinds]`: lowercase extension (no dot) → `FileKind`; packs apply in `use` order, the project file last. Without an override, the extension decides; only files whose extension gives no answer are sniffed from an 8 KiB header (magic bytes). An explicit `other` is never overridden by sniffing.
- `[[families]]`: `id`, `label`, `pattern` (regex; the first capture group is the family key). Files sharing a key form a logical family of at least two members; P0 exposes them to the trunk only and does not change asset sets.
- `[[references.resolvers]]`, each tied to a reference pattern via `pattern`: `json_aliases` (`file`, JSON `pointer`, optional `base_pointer`, `suffixes`), `manifest_name` (`file`, `pointer` naming a package), `sidecar_key` (`sidecar`, `key`) and `file_stem` (`extension`). `[[references.patterns]].try` lists candidate targets containing `{path}`; a leading `/` is repo-relative, otherwise relative to the source file.
- `cleanup.sidecars` templates may use `{stem}` (path without its last extension) as well as `{path}`.

`[[structure.paths]]` can be declared in a project or pack. `id` is a lowercase slug; `glob` matches a normalized repo-relative file path (`*` does not cross `/`; use `**/` to match any directory). `key` is the full dotted key from the data root, with `*` matching exactly one key or one array element. The first matching rule applies. The optional `base` sets the only directory to try, relative to the repository root (`"."` for the root). Without `base`, the file's directory is tried first, then the repository root. A matching string can name a single path or a glob; only indexed files and directories are linked. For example:

```toml
[[structure.paths]]
id = "member-directories"
glob = "**/workspace.toml"
key = "workspace.members.*"
base = "."
```

Private keys: a file whose header is a PEM private key, or a PEM container with a private-key section anywhere within 2 MiB (larger PEM containers count as keys), stays listed but its content is never read into excerpts, references, documents, previews, work orders, `/api/git/blob` or `/api/git/diff`.

**Bundled packs (opt-in only):** [Godot references and sidecars](../packs/godot.toml), [web public directories](../packs/web-public.toml), plus `pack@2` packs for other repository types (`ai-ml-research`, `backend-api-iac`, `creative-3d-media`, `dbt-sql`, `docs-knowledge`, `embedded-kicad`, `frontend-design-system`, `gitops-k8s`, `mobile-crossplatform`, `oss-sdk-compliance`, `polyglot-monorepo`, `unity`). Personal or single-platform packs are not bundled: the Steam disclosure field and OMP work units live beside the preset that uses them (`presets/rogue-rpg/packs/`) and can be installed into a person's library. The same mechanisms are available in a project file without a pack.

```toml
use = []

[project]
name = "示例專案"                      # default: repo dir name
description = ""
key_docs = ["DECISIONS.md", "docs/design.md"]

[scan]
exclude = [".git", "node_modules"]
noise_dirs = ["dist"]
noise_files = ["*.log"]

[zones.docs]                           # table order = display order
label = "設計文件"
paths = ["docs"]
role = "canonical"
agent_policy = "read_first"
description = "設計與決策文件"
naming_rule = '^([a-z0-9][a-z0-9._-]*|README\.md)$' # optional filename regex
```

Unknown config keys warn on stderr and are ignored; invalid regexes, globs, enum values or taxonomy references fail startup with the file and key named.

## Taxonomy and document maturity

Zones, category, maturity and unit membership are independent. There is one primary category per file, chosen from separate project-defined asset and document trees; neither tree is prepopulated.

In `repograph.toml`, an optional `[[classification]]` entry assigns matching files to a ticket scope, not a category. The first matching repo-relative path glob wins (`*` does not cross `/`; `**` can). Unmatched paths keep the defaults: media → `assets`, Markdown → `docs`, everything else omitted. Scanner exclusions still apply, Repograph metadata cannot be added by a rule, and asset tickets omit noise. A ticket scope does not change a file's kind, enable a format reader, or add a preview to the gallery or bookshelf.

```toml
[[classification]]
glob = "deliverables/**"
scope = "docs"

[[classification]]
glob = "attachments/**"
scope = "assets"
```

```toml
[taxonomy]
guide = "GUIDE.md"                     # relative to the config file, not the repo root
max_leaf = 60                          # optional integer; omit to disable the leaf-size check

[[taxonomy.assets]]
id = "building"
label = "建築"
note = "可放進關卡的建築物"              # picker tooltip and agent work order
[[taxonomy.assets]]
id = "building/tower"
label = "塔樓"

[[taxonomy.docs]]
id = "design"
label = "遊戲設計"

[[taxonomy.tags]]                      # optional controlled vocabulary
id = "pickable"
label = "可拾取"

[[taxonomy.rules]]
scope = "assets"                       # assets | docs
glob = "assets/towers/**"               # repo-relative
category = "building/tower"
```

- Declare nodes in a flat list, parent before child. Full ids match `[a-z0-9_-]+(/[a-z0-9_-]+)*`; `_none` is reserved for filtering. Missing parent, duplicate id within a scope/layer or a rule pointing outside its scope's tree → startup error naming the key. An omitted `note` reads as `""`.
- Effective category: accepted file category (`human` or `agent`), else the non-null category of its **confirmed** asset set (source `set`), else the matching rule with the longest glob (UTF-8 length; first effective rule on a tie), else `null`. Pending suggestions and proposed sets never win. A stored or inherited id removed from the tree remains effective with `category_unknown: true`. New non-null category assignments must name an existing node in the appropriate tree.
- `GET /api/taxonomy` returns nested roots, tags, guide availability and coverage by scope. `TaxNode.count` counts **files** with effective categories at or below the node. Asset `TaxNode.suggested` counts **review cards** targeting the subtree: one per proposed set (its own category only) or ungrouped file with a suggestion. Doc `suggested` counts individual documents. Asset counts cover non-noise media; doc counts cover all indexed docs.
- **Coverage:** `human + agent + set + rule + none = total` counts files (`set = 0` for docs); `suggested` counts actual pending file suggestions and `needs_vision` the flagged subset. For assets, `suggested_sets` equals the `total` of `/api/assets?suggested=1&sets=collapse&include_noise=0`, including null-category proposals. For docs, `suggested_sets = suggested`. The HTTP default for `include_noise` remains `1` in all modes.
- `Taxonomy.max_leaf` is the configured integer or `null`. A node is `oversized` **only** if it has no children, a limit is set and `count > max_leaf`; suggestions do not count toward the limit. This is a prompt to subdivide, not a validation error.
- Document maturity is `discussing` (討論中), `settled` (定案), `archived` (封存) or `null` (未判定). Only `docs[path].maturity` in the catalog decides it; no inference from path, zone or unit status, and no edits to the source document.

### Taxonomy editing and undo

- The asset tree is editable from the UI when `Meta.taxonomy_editable`. Each edit rewrites `[[taxonomy.assets]]` (and affected `[[taxonomy.rules]]`) in the **project config file** with a format-preserving TOML editor (comments and other tables untouched; a new node goes right after its parent's last descendant, a new top-level node at the end), then applies the catalog migration, both in one step, and reloads the taxonomy. Pack-only nodes → `409 conflict`.
- A writable project without a config has `Meta.config_creatable`. `POST /api/project/config` (`ProjectConfigInput`) creates an empty config — `location: "data"` at `Meta.config_home` (never inside the repo; `400` when the catalog lives in the repo), `location: "repo"` at `<repo>/repograph.toml` — rebinds undo to it, rescans and returns `201 ProjectConfigCreated`; an existing config → `409 conflict`, read-only → `403`. An empty config behaves exactly like the inferred one, and earlier undo steps stay undoable.
- A new id segment is the lowercase ASCII slug of the label, or `cat-` + 8 hex digits for labels without an ASCII slug. Add `-2`, `-3`, … to avoid sibling collisions. Rename/note keep the id. Reparent preserves the last segment, rewriting the prefix throughout the subtree: file, planned and set categories, pending file suggestions, and asset rule targets follow. A proposed set's category is its suggestion. Delete moves references to the parent; for a top-level node categories and file suggestions become `null` and its asset rules are dropped.
- `POST /api/assets/move` is the one write behind drag-and-drop and 「移到…」: files get a `human` category and their suggestion is cleared; sets get the category, proposed sets are confirmed. `TaxCreateInput.paths/sets` does the same into the new node within the create step.
- `POST /api/taxonomy/docs` (`TaxCreateInput` without `paths`/`sets`) adds a doc category the same way, under the same writability rules; doc categories are create-only from the UI. `PUT /api/project/key-docs` (`KeyDocsInput`) rewrites `[project] key_docs` (≤ 24 repo-relative paths, each an indexed file or one already configured), rescans, and returns `WriteResult<{ paths: string[] }>`; both are undoable like taxonomy edits, and undoing any config change rescans so project settings follow.
- **Undo:** before every HTTP write that changes the catalog or config (except `/api/classify/submit`), the server keeps the previous config text and catalog bytes plus the revision the write produced, last 50 steps in memory. `POST /api/undo` restores the latest step atomically (config + catalog, then reload) only if the current catalog revision and config text still equal what that write produced; otherwise `409 conflict` (nothing is changed). If the request includes `If-Match`, its catalog revision must also match the current revision or the server returns `409 conflict` without undoing anything. No redo.

### 本機外掛與判讀（第一版）

外掛是人從設定選取的資料夾。`plugin.toml` 的欄位與型別見 `PluginManifest`；`id` 是 1–64 個 ASCII 英數、`-` 或 `_`。`description` 與權限 `purpose` 用一般人看得懂的繁體中文。`version` 是作者的版本字串；主程式 `api_version` 和每個入口的 `version` 分別核對。`source_url` 是不含帳密的 HTTP(S) 網址；`program` 是包內可執行檔的相對路徑，不是命令（腳本以 `#!/usr/bin/env <直譯器>` 開頭，直譯器另以 `exec` 宣告）。`permissions` 必填，沒有權限填 `[]`：`read` 說明讀取的資料（`project_readonly` 表示唯讀掛載整個專案），`network` 每項列一個網域，`cost` 列可能費用，`exec` 列要用的本機程式名稱，`gpu` 說明顯示卡用途，`stage_write`（`staged_patches`）表示只寫入暫存區，各附用途。各入口另有自己的選填區塊（如 `[extractor]`、`[check]`），以及 `required_capabilities`／`optional_capabilities`：主程式不支援某個必要能力就拒絕執行並說出名稱，不認得的選填能力略過。

| 入口 | 版本 | 生命週期 | 現況 |
|---|---|---|---|
| `judge` | 1 | 單次 | 判讀模型、模型設定、連線測試與重新歸位 |
| `extractor` | 1 | 批次串流 | 命令列 `repograph extract`；文件內文搜尋，見下方內文擷取 |
| `check` | 1 | 批次串流 | 命令列 `repograph check`；健檢雷達的外掛健檢分頁 |
| `file_action` | 1 | 單次 | 命令列 `repograph action`；專案結構檔案頁的動作按鈕，乾跑預覽後經交易引擎寫入 |
| `previewer` | 1 | 單次 | 命令列 `repograph preview`；專案結構檔案頁的逐頁預覽 |
| `panel` | 1 | 單次 | 專案結構檔案頁的摘要卡 |
| `importer` | 1 | 批次串流 | 命令列 `repograph import`；專案結構資料夾列的匯入按鈕（需 `stage_write`），乾跑預覽後經交易引擎寫入 |
| `workbench` | 1 | 常駐工作階段 | 只解析格式，執行時回「尚未支援」 |

只複製可讀的普通檔案；不追蹤連結，不執行安裝腳本。每份包最多 128 MiB、4,096 個項目、64 層，清單最多 64 KiB。`$XDG_DATA_HOME/repograph/plugins`（預設 `~/.local/share/repograph/plugins`）存 `packages/<版本代號>/`、`settings/<id>/` 及 `registry.json`。主程式鎖定後一次替換登記檔，現版與上一版分開；換作者、來源、用途或增加功能與權限，須各專案重新授權。移除只刪已安裝的副本與授權，不碰來源資料夾或使用者設定。所有作者皆未驗證。`[project].recommended_plugins = ["…"]` 只作推薦，不能用它安裝或開啟程式；啟用名單依實際專案根路徑存在本機，不隨專案複製。

`GET /api/plugins` 的 `bundled` 僅列出主程式指定的內附外掛資料夾（`REPOGRAPH_BUNDLED_EXTENSIONS` 絕對路徑）下、通過套件驗證的直接子目錄。與本機登記同名的套件無法安裝，不列入選項。未提供目錄時為 `[]`。每筆包含 `id`、`name`、`description`、`permissions`、`version`、`path` 與 `status`（`not_installed`、`installed` 同版、`different_version` 已有其他版）。列出不等於安裝；人選擇後，以原有 `POST /api/plugins` 與該 `path` 安裝。新安裝不會授權任何專案。

`GET /api/plugins` 回 `PluginList`；`packs` 列出所有可用規則包（內建與規則包目錄）的 `PackState`：實際 `enabled`、`project_default`（專案 `use`）、`choice`（這台電腦的人為選擇，`null` 為依專案）、`required_by`（因 `extends` 需要它的已啟用規則包）、`suggested`（`detect` 相符）與 `evidence`（命中的條件與專案相對路徑，最多三項；未命中為空）。`PUT /api/packs/{name}` 接受 `PackChoiceInput`，與專案預設相同的選擇會清除；存檔前先以新組合載入設定，無法使用回 `400`，未知規則包回 `404`；成功後等重新掃描完成，再回新的 `PackState[]`。`GET /api/plugins/{id}` 回 `PluginDetail`。列表和詳情只讀資料，不啟動外掛。`POST /api/plugins` 接受 `PluginInstallInput`（使用者選的絕對路徑），回 `201 PluginDetail`；新安裝預設全部專案關閉。`PUT /api/plugins/{id}/enabled` 接受 `PluginEnableInput`、`POST /api/plugins/{id}/rollback` 接受 `PluginRevision`，兩者皆回新詳情。`revision` 必須是人剛查看的版本，過期回 `409`；反向設定開關即可復原。停用、換版、`DELETE /api/plugins/{id}`（回 `{id}`）都會撤回正在使用的權限；其他服務執行中的外掛也會檢查授權，儲存建議前再鎖定確認。管理、規則包開關及模型設定寫入均受同源、JSON 與唯讀保護。
`PackState.source` 是實際生效的來源：`config`（設定檔旁 `packs/`）、`project`（`.repograph/packs/`）、`user`（這台電腦的個人規則包）、`bundled`（附帶）；`path` 為該檔案位置。`POST /api/packs` 接受 `PackInstallInput`（規則包檔案內容；同名且內容不同時需 `replace: true`，否則 `409`），驗證後寫入個人規則包並回 `PackLibraryResult<PackInstalled>`，`previous` 為被取代的舊內容（沒有則 `null`），供復原時寫回。`DELETE /api/packs/{name}` 只刪除個人規則包，回 `PackLibraryResult<PackRemoved>`（含刪除前內容）；附帶或專案內的規則包回 `404`，只能關閉。`POST /api/packs/{name}/copy` 把目前生效的同名規則包複製到個人規則包以便修改，已在個人規則包回 `400`。三者若會讓目前專案的設定無法載入，會還原檔案並回 `400`；成功後等重新掃描完成再回應，`packs` 為新的 `PackState[]`。唯讀模式一律拒絕。

`GET /api/packs/suggestions` 回 `{pending, packs}`。`pending` 表示本次背景估算尚未結束，可稍後再查；不必等它才讀取總覽。`packs` 只列出實際命中、尚未啟用、未被隱藏且至少一項非零的規則包，依各項計數加總遞減、同分按 `name` 遞增。每項為 `{name,label,description,evidence,impact}`。設定列表另有 `dismissed` 與 `impact`；全零為已估算但無影響，尚未估算、逾時、無法估算或不適用（含已啟用、未命中、已隱藏）皆為 `null`，不會當作有影響。完成掃描後才開始估算；只比較已掃描的檔案，沿用專案與其他規則包的優先順序，不會重掃目錄。每包最多約兩秒、每輪約十二秒，超時不發佈部分數字。

`impact` 每個欄位均為 `{count,examples}`；`examples` 是最多三個不同專案相對路徑，零項為 `[]`。`zone_changed` 計算分區識別碼或角色改變的檔案，`kind_changed` 是種類改變，`broken_refs_resolved` 是原先失效而可連到檔案或目錄的引用筆數（例子為來源檔），`units_added` 是新增單元數（例子為清單檔）。`sidecar_pairs_added` 是新增主檔與附屬檔配對數，`family_pairs_added` 是新增同家族成員配對數。`newly_protected` 估算因分區、正式引用、附屬檔或現有審閱欄位而新增清理保護的檔案，不寫入審閱資料或重新雜湊檔案；`newly_excluded` 是新增掃描排除或預設隱藏的檔案。`cover_priority_changed` 計算命名偏好改變的點陣封面候選檔案或封面角色順位改變的素材組成員，不代表一定換封面；`set_keys_changed` 是未分組、非雜訊媒體的檔名或資料夾分組名稱判讀改變數，不等於新組數；`set_roles_changed` 是媒體在素材組的有效角色判讀改變數，含尚未加入素材組的媒體。不同指標可包含同一檔案。

`PUT /api/packs/{name}/suggestion` 傳 `{dismissed:true|false}`，回傳相同物件，未知名稱回 `404`。隱藏不等於停用；偏好依專案存在專案外的 `$XDG_DATA_HOME/repograph/pack-dismissals.json`，恢復顯示會重新考慮該包。唯讀專案可查詢及隱藏本機建議，但不能變更規則包開關。

舊 `~/.config/repograph/tools.toml` 始終只讀，不必轉換。每筆 `[tools.ID]`（絕對 `path`、選填 `timeout_ms`）視為已安裝且預設啟用，能按專案停用；不能從控制台覆寫或移除這份登記。`source: "local_registration"` 的空權限清單表示原登記沒有揭露，不表示不讀資料或不收費。登記格式錯誤以 `warning` 說明，不擋住其他已安裝外掛。

判讀名單 `GET /api/tools` 只含本專案啟用的判讀外掛。`GET /api/tools/{id}`、`GET …/models`、`GET|PUT …/config`、`POST …/test` 分別呼叫 `describe`、`models`、`config get|set`、`test --image FILE`。沿用 `JudgeTool*` 型別、模型主備順序與 `expected_order`（存檔與復原都檢查）；只測已儲存的主要模型，視模型能力使用內建圖或文字測試題，不傳專案資料。程式每次呼叫只收一份 JSON，最多回 1 MiB，預設時限 15 秒，可設 `timeout_ms = 100…120000`。超時、退出失敗、回答不完整會中止該次子程序（`504` 或 `502`）；`last_result` 保留本服務最近一次的結果、時間、原因與處理方式，不傳回原始診斷或金鑰。

**各外掛的模型來源。** 已啟用並支援 `model_sources` 的判讀外掛及 `tools.toml` 本機登記的助理各自保存來源與金鑰，不共用來源或設定。`config get` 可回 `sources`（`id`、`kind`、`label`、`base`、`key_status`、`local`）與 `source_presets`（`kind`、`label`、預設 `base`、`key: required|optional|none`）；供應商名稱與預設網址只來自該外掛。`POST /api/tools/{id}/sources`（`JudgeSourceInput`：`kind`、`base`、選填 `key`）、`PATCH …/sources/{source}`（`JudgeSourceUpdate`：`base`、`key` 至少擇一）、`DELETE …/sources/{source}`、`POST …/sources/{source}/restore` 分別送 `config set` 的 `add_source`、`update_source: {id,base?,key?}`、`remove_source`、`restore_source`，並回更新後的 `JudgeToolConfig`。未提供的欄位維持原值；金鑰只寫給外掛，不回傳或記錄。

`GET /api/tools/{id}/models?source=<來源>` 送 `models` 的 `{source}`，回 `JudgeSourceModels`：`{status,models,error?}`，`status` 為 `complete` 或 `failed`，模型項目的 `id` 為來源回傳的原始識別碼，另可附 `api`、`label`、`is_free`、`modalities`、`note`、`context_length`。未指定 `source` 時沿用原有 `JudgeModels`。向供應商查詢只由外掛發出，不由主程式連線。

主程式檢查新增／修改的 `http` 或 `https` 網址（不含帳密、IP 寫法正規化）。資料夾安裝版的來源有專屬連線綁定：新增後綁定，修改時換綁確切的主機與埠，外掛拒絕或未回報該來源時恢復原綁定；移除解除該來源的綁定，復原只綁回原本的網址。本機登記的助理沿用既有本機網路及設定目錄，來源不變更代理權限。

本機助理也使用同一組 `GET /api/tools/{id}`、`GET …/models`、`GET|PUT …/config`；設定回應額外含 `model: {source,id}` 或 `null`、`thinking: off|low|medium|high` 或 `null`。更新時傳其中一個或兩個欄位；`null` 代表使用該項的預設。判讀更新仍接受 `model_order`、`expected_order`，並可附當次新增的 `manual_model`（包含來源的完整識別碼，必須已在新順序內）。

Linux 使用 bubblewrap，缺少隔離環境時不執行外掛。資料夾安裝的程式只能取得自己的唯讀套件、執行環境、專屬設定，以及該次功能提供的資料；僅 `config set` 可寫專屬設定。重新歸位還須有讀取用途。程式沒有主機網路；有連線用途時，透過 `HTTPS_PROXY`／`HTTP_PROXY`，只准連到所列網域的公開位址、443 埠，不准連本機或內網；唯一例外是使用者為該外掛加入的模型來源，可連到該確切主機與埠（含本機與區網）。`describe`、`config get` 不開放連線。費用說明不是扣款上限。本機舊登記則沿用原本信任的個人環境與網路（包括本機模型）；主機檔案唯讀，只有儲存設定時開放本機判讀設定目錄，登記檔仍唯讀。

**執行期（P0）。** 已安裝的外掛資料夾由監管器啟動：先送 `handshake`（`protocol_version: 1`、必要與選填能力），再依入口送 NDJSON 請求（`extract_batch`、`run_checks`、`plan_action`、`render_preview`、`inspect_target`、`stage_import`），每個請求帶 `source: {"kind":"worktree_file"}`；之後加入 Git 歷史版本來源時只新增 `kind`，線上格式不變。沙箱一律是 bubblewrap：專案唯讀掛在 `/repo`（需 `project_readonly`），每次執行一個專案外的暫存區（需 `stage_write`），外掛包唯讀，系統只提供 `/usr/bin/env`、`sh` 和已宣告且在專案外解析的 `exec` 程式；`exec` 在 PATH 上解析時略過相對路徑與專案內目錄，使用者可在本機為每個外掛、每個程式設定覆寫路徑，設了卻失效時報錯不退回 PATH。P0 支援單檔或依賴系統函式庫的程式，啟動失敗時說明修復方式，絕不在沙箱外執行。每次執行是獨立的行程群組，逾時（`timeout_ms`）、取消或主程式結束都會結束整個群組。同一外掛連續 3 次崩潰或回應異常就暫停 60 秒，成功一次歸零；狀態存在外掛庫 `runtime/<id>/breaker.json`，命令列與伺服器共用。

**缺少的程式（P1）。** 宣告的 `exec` 程式在 PATH 找不到、也沒有設覆寫路徑時，外掛照常啟動，只是沙箱裡沒有那個程式；外掛自行略過相關工作，主程式把缺少的程式名稱回報在 `missing_tools`（`repograph check` 的 JSON 與 `/api/hygiene/checks` 都有）。覆寫路徑失效仍然報錯。`PluginDetail.programs` 逐一列出外掛宣告的程式：`path` 是目前會用的執行檔（覆寫路徑或 PATH 找到的；覆寫失效時仍顯示該路徑），`custom` 表示有覆寫，`problem` 是找不到或覆寫失效時的說明與修復方式。`PUT /api/plugins/{id}/programs/{name}`（`PluginProgramInput`，專案外可執行檔的絕對路徑）設定覆寫、`DELETE` 同一路徑清除，兩者都回新詳情；覆寫存在本機、所有專案共用，移除外掛時一併刪除。桌面版的選資料夾與選程式都用系統對話框，只開放給目前可寫入的專案頁。

**健檢外掛（`check@1`，P1）。** `GET /api/hygiene/checks` 回傳 `PluginChecks`：本專案每個已啟用的 `check` 外掛各一筆 `PluginCheck`（`state`、`findings`、`error`、`missing_tools`）。結果跟著掃描版本：每次掃描後第一次讀取時才在背景執行，範圍是所有非雜訊、非 `.repograph` 的檔案（每批 128 個 `scope_paths`）；停用或換版的外掛立即撤下結果。`/api/meta` 的 `checks` 列出已啟用的健檢外掛（`plugins`，`id:revision`）、是否仍在執行（`running`）與完成次數（`finished`），網頁只在 `plugins` 不為空時讀取這個端點，並在 `finished` 或 `plugins` 改變時重新整理。

**擷取（`extractor@1`，P1）。** 每次掃描後，伺服器在背景執行已啟用的擷取器。只處理符合 `extensions`、未超過 `max_file_mb` 的非雜訊檔案，略過私鑰與專案中繼資料。以 `<cache_dir>/derived/<外掛>/<revision>/files/<專案內路徑>/<sha256>.json` 快取整筆結果：不同位置即使內容相同也可能有不同的連結。只把未命中的檔案送進 `extract_batch`，每批最多 16 個；`items` 可以為空，未回傳的檔案寫入 `null` 負快取。某批失敗只略過那一批；斷路器開啟就停到下次掃描。停用、移除或換版會撤下舊結果。

`refs` 的每筆資料為 `{target, kind, line?, strength?}`；內部目標使用專案相對路徑，也接受外部網址。`line` 從 1 起算，未提供時顯示第 1 行；沒有欄位座標，`col` 為 1。`strength` 為 `formal`（預設）或 `informal`。只有正式來源的正式邊會觸發清理保護，非正式邊不會把來源分區升級。每個外掛完成後，結果加入共用參照圖；`GET /api/refs` 的這些邊帶有 `kind: "extractor:<外掛回傳的 kind>"`、`strength`、`origin: {plugin_id, revision}`，內建與規則包的邊沒有 `origin`。斷鏈、孤兒、引用數與清理使用同一批結果。

`refs` 另可附 `alternatives: [string]`：依序的備選目標，主程式取 `target` 與備選中第一個已索引的路徑（例如 `mod x;` 的 `x.rs`、`x/mod.rs`），都不存在時以 `target` 判定。外掛只回報對得到專案內位置的引用；第三方套件與標準函式庫不回報。目標不在索引、但位於被排除的路徑（`.gitignore`、`scan.exclude`、預設略過）時，比照內建引用：磁碟上存在為 `external`，不存在為 `missing`，兩者都不算斷鏈。同一來源檔、同一行、同一目標已有內建或規則包的引用時，不再加入外掛那一筆。

擷取器可在 `[extractor]` 宣告 `context = ["<glob>", …]`：解析時會讀到的專案設定檔（例如路徑別名、工作區成員）。省略或空陣列沿用原目錄。非空時快取目錄改為 `<revision>-<16 位十六進位>`，後者是符合 glob 的已索引非私鑰檔案依路徑排序、逐筆串接 UTF-8 路徑、NUL 與 32 位元組內容 sha256 後所得的 sha256 前 16 碼。任何一個設定檔變動就整批重新擷取，舊目錄在新結果發布後刪除。離線指令以同樣方式計算目錄。glob 語法同 `[[structure.paths]].glob`。

離線 `repograph refs`、`context`、`hygiene`、`cleanup plan/apply` 不會啟動擷取器。這些指令只讀取仍啟用、版本與檔案內容指紋皆相符的快取；尚未產生快取的檔案只使用內建與規則包的引用。網頁執行清理時，若擷取仍在進行，會要求使用者稍後重新確認。

`GET /api/extracts?path=<專案內檔案>` 是唯讀查詢，回傳 `FileExtracts`：`{path, contributions: [{origin: {plugin_id, revision}, facets: {...}, symbols: [{name, kind, line, scope}]}]}`。依外掛識別碼排序，未擷取或負快取為空陣列；檔案不存在回 404。`facets` 保留 JSON 物件；符號輸入可以是原有的名稱字串，或 `{name, kind?, line?, scope?}`。輸出中缺少的 `kind`、`line`、`scope` 為 `null`，行號從 1 起算。

**內文搜尋。** `/api/meta` 的 `extracts`（`plugins`、`running`、`finished`）同健檢；每批完成就寫入快取、加入內文搜尋並更新 `finished`。`GET /api/docs/content?q=` 回傳 `DocContent`：Markdown 文件的完整原文，加上外掛擷取的 `text_excerpt`（同一路徑以 Markdown 為準），以空白分詞、每個詞都要出現在標題、路徑或內文（ASCII 不分大小寫），依「全部詞在標題 → 其餘在路徑 → 整句出現在內文 → 詞分散在內文」排序，最多 20 筆；`snippet` 是第一個詞前後的原文（空白壓成一格，截斷處加 `…`），`source` 是擷取外掛名稱，Markdown 為 `null`。

**全專案搜尋。** `GET /api/search?q=&kind=files|symbols|text&match=literal|terms&limit=&include_noise=` 回傳 `SearchResults`；省略 `kind` 同時查三組，每組預設 10 筆、最多 50 筆。查詢最多 128 字元。預設 `match=literal`：檔案與宣告以不分大小寫的子序列比對，優先檔名、連續與字首命中；內容逐行比對不分大小寫的字面字串。`match=terms` 則以 Unicode 字母和數字切出字詞；漢字、平假名、片假名、韓文字元的連續字串採重疊的雙字組，2–4 字也保留整串。忽略單字元、去除重複，最多取前 12 個字詞。檔名、路徑、宣告或文字行含任一字詞即命中，同組依不同的命中字詞加權排序，越少項目命中的字詞權重越高；同分維持原本的順序。回應 `match` 顯示實際比對方式。Ctrl+K 沒有完全相符的結果且至少有兩個字詞時，自動顯示部分字詞的命中。
平常隱藏的路徑排後且有 `hidden`。宣告只來自已發布的擷取外掛，附名稱、類型、範圍、行號及外掛版本。內容搜尋包括大小不超過 512 KiB 的可預覽文字和各外掛發布的擷取摘錄；不讀私鑰，預設不查平常隱藏的檔案。`line` 與 `column` 從 1 起算，`ranges` 涵蓋摘要中命中的文字，為從 0 起算、不含結尾的 UTF-16 區段；欄位同樣以 UTF-16 計數。內容超過筆數限制或掃描到 200 毫秒時回 `partial: true`；在 `terms` 模式，三組共用這段掃描時間。`excerpt` 為 `null` 時行號屬於原始檔案，否則為擷取外掛 ID，用 `GET /api/search/excerpt?path=&plugin=` 取得對應摘錄的 `TextFile`。

**摘要卡（`panel@1`，P1）。** `/api/meta` 的 `panels` 列出本專案已啟用的摘要卡外掛（`id`、`revision`、`title`、`icon`、可掛載位置 `mounts`、副檔名 `extensions`，空清單代表所有檔案），網頁只在目前檔案的副檔名與位置相符時才呼叫 `GET /api/panels?path=&mount=`；沒有相符外掛時回 `{"panels":[]}`，不啟動任何外掛。每個相符外掛各回一張 `PanelCard`，同時執行、互不拖累：先以 `<cache_dir>/derived/<外掛>/<revision>/panel-<mount>-<sha256>.json` 查快取，沒有才送 `inspect_target`（`path`、`mount`）。外掛只能回 `title` 與至少一個 `blocks`，每個區塊的 `kind` 決定格式：`kv` 為 `[標籤, 純量]`、`tree` 與 `badge_list` 為文字、`file_links` 為專案相對路徑、`metric_bar` 為 `[標籤, 值, 上限]`（`0 ≤ 值 ≤ 上限`、上限大於 0）、`table` 為 `columns` 文字加上與欄數等寬的純量 `rows`；不合格整張卡視為外掛回應異常。失敗的外掛只把自己那張卡變成 `state: "error"` 與錯誤說明，其他卡照常顯示；成功結果才寫入快取。外掛停用或換版時，網頁依 `panels` 的 `id:revision` 改變重新讀取。

**逐頁預覽（`previewer@1`，P1）。** `/api/meta` 的 `previewers` 列出本專案已啟用、能用主幹支援模式（`paged_frames`、`raster_frame`、`table_grid`）預覽的外掛（`id`、`revision`、`extensions`、`modes`）；網頁只在目前檔案的副檔名相符時才呼叫 `GET /api/preview?path=&page=`（`page` 從 1 起算，預設 1）。依外掛 `id` 排序取第一個相符的外掛，模式依 `paged_frames` → `raster_frame` → `table_grid` 選第一個它宣告的，送 `render_preview`（`path`、`mode`、`page`、`width: 1024`）。圖片模式外掛回暫存區內的 `artifact_file`（PNG／JPEG／WebP、16 MiB 內）與 `width`、`height`，可另附 `page_count`；`table_grid` 只回 `columns` 與純量 `rows`、不得附圖。不合格的回覆、外掛失敗或超出頁數都是 `502`。每頁的 `PreviewPage` 與圖片以 `<cache_dir>/derived/<外掛>/<revision>/preview-<sha256>-<page>-1024.{json,img}` 快取；`frame` 為 `<revision>-<sha256>-<page>`，圖片由 `GET /api/preview/frame?path=&page=&v=<frame>` 提供，內容不變所以標記為永久快取。網頁在專案結構的檔案預覽以這個預覽取代內建預覽，可用上一頁、下一頁按鈕與方向鍵翻頁，新頁畫好之前保留舊頁。

**交易引擎。** `file_action`／`importer` 的外掛只寫暫存區並回傳 `operations`（`replace`／`create`／`delete_to_trash`，`replace` 與 `delete_to_trash` 必須附 `expected_from_sha`）；主程式把暫存路徑轉成暫存區內的相對路徑，拒絕 `..`、跑出暫存區與符號連結，再交給 `TxEngine`：取得 `.repograph/tx.lock`、逐檔核對前像、先備份原檔與配對附屬檔、寫入 `.repograph/tx/<批次>/journal.json`（`pending`），再以原子改名逐檔替換，完成後改為 `applied`。伺服器啟動與每次取得交易鎖時，會把中斷的 `pending` 批次逆序還原。復原（`repograph tx undo <批次>`）只在每個目標仍是當時寫入的內容時才進行，否則整批拒絕、保留較新的版本。唯讀模式只允許乾跑。清理籃與回收區共用同一把交易鎖，格式與行為不變。

**改檔與匯入（`file_action@1`、`importer@1`，P1）。** `/api/meta` 的 `file_actions` 列出本專案已啟用外掛的每個動作（`plugin`、`revision`、`id`、`label`、`extensions`、`multi_select`），`importers` 列出已啟用的匯入外掛（`plugin`、`revision`、`label`）；唯讀模式網頁不顯示這些按鈕。兩者都先乾跑：`POST /api/actions/plan`（`FileActionInput`）送 `plan_action`；`POST /api/imports/plan`（`ImportInput`，`source` 是外部資料夾的絕對路徑，唯讀掛在沙箱 `/source`，`dest` 是專案內的資料夾）送 `stage_import`，同名同內容的檔案略過、同名不同內容以 `replace` 取代並附前像。兩者都回 `ChangePlan`：外掛的 `summary`、略過數 `skipped`、逐檔 `PlannedFile`（`op`、前後大小、`derived_from`）；文字檔取代時 `diff` 是三行上下文的統一差異（單檔 512 KiB 內，超過 400 行截斷並標 `truncated`）。有變更時 `plan_id` 指向保留的暫存區（記憶體內最多 8 份、15 分鐘），沒有變更時為 `null`、什麼都不保留。`POST /api/plans/{id}/apply` 只提交這份暫存區，回 `AppliedChange`（`batch_id`、`label`、`files`），日誌記下 `label` 與 `created`，完成後重新掃描；預覽過期或不存在回 `404`，目標檔案在預覽後被改過回 `409`。`DELETE /api/plans/{id}` 丟棄暫存區。`GET /api/tx?path=` 回最近一次改過這個檔案、尚未復原、且檔案仍是當時內容的 `ChangeBatch`，否則 `null`；`POST /api/tx/{id}/undo` 整批復原並重新掃描，條件同命令列。外掛回報的 `tool_missing`、`invalid_source` 回 `422`，`quota_exceeded` 回 `413`。

**專案助理（`assistant@1`）。** `/api/meta` 的 `assistants` 列出本專案已啟用且能在這台機器執行的助理外掛（`plugin`、`revision`、`label`），只讀登記、不啟動行程；清單為空時網頁沒有助理按鈕，也不發任何助理請求。對話以主題保存：`GET /api/assistant-topics` 依最近使用列出本專案的主題（`AssistantTopic`：`id`、`plugin`、`title`、`created`、`updated`），`POST /api/assistant-topics`（`AssistantTopicInput`：`plugin`）開新主題，`PATCH /api/assistant-topics/{id}`（`AssistantTopicRename`：`title`，最多 60 字）改名，`DELETE /api/assistant-topics/{id}` 結束它的對話並刪除主題；第一個問題的前 40 字自動成為標題。主題存在使用者資料夾（`$XDG_DATA_HOME/repograph/assistant/<專案>-<雜湊>/<主題>/`），從不寫進專案；`GET /api/assistant-topics/{id}/messages` 回整段問答紀錄（`AssistantRecord`，紀錄由伺服器依串流事件寫入；已無法套用的提案 `plan_id` 為 `null`），伺服器重開後紀錄還在，助理也仍記得先前內容。`POST /api/assistant-topics/{id}/images`（`AssistantImageInput`：base64 的 `data`，10 MB 以內，依內容判斷只收 PNG、JPEG、WebP、GIF）把圖片存進主題並回 `name`，`GET /api/assistant-topics/{id}/images/{name}` 取回。`POST /api/assistants/{plugin}/sessions`（`AssistantSessionInput`：`revision`、`topic`）為主題開常駐對話，回 `AssistantSession`（`session_id`、`label`）；同一主題重開沿用同一段對話，主題屬於別的助理回 `409 conflict`；每個專案最多 2 段對話，第 3 段會回收最久沒用的閒置對話，兩段都在回答時回 `429 busy`；閒置超過外掛的 `idle_timeout_sec`（預設 600 秒）自動關閉，之後再問會接續同一主題的記憶。`POST /api/assistant-sessions/{id}/turns`（`AssistantTurnInput`：`text` 1–20000 字、`paths` 專案內路徑、`images` 最多 4 個已上傳的圖片名稱）回 `text/event-stream`；`paths` 裡的圖片與影片另外附上最多 8 張 1024 px 預覽（沿用縮圖管線，PSD、EXR、TGA 與影片封面也看得到）。事件有 `text_delta`、`text_rewind`（`length`：回答只保留開頭這麼多個 UTF-16 單位，模型重試時用來收回半截文字）、`status`、`evidence_links`（不在索引裡的路徑會被濾掉）、`proposal`（主機驗證過的 `ChangePlan`，標籤為「助理名稱的修改」），最後一定是 `turn_done`（`cancelled`；`incomplete` 表示回答被模型的輸出上限截斷）或 `error`（`code`、`message`、`session_closed`）。回答期間伺服器每 10 秒送一行 `: keep-alive`，網頁 30 秒收不到任何資料就視為連線中斷，停止這次回答並告知使用者。送給外掛的上下文就是 `repograph context --paths … --json` 印出的 `ContextPacket`。提案只能透過暫存區提出 `create`、`replace`、`delete_to_trash`，後兩者必須附讀取時的 `expected_from_sha`，提案當下檔案已不同就拒絕這份提案；提案和改檔預覽存在同一個暫存區，用 `POST /api/plans/{id}/apply`、`DELETE /api/plans/{id}`、`POST /api/tx/{id}/undo` 套用、丟棄或整批復原。同一段對話一次只能回答一個問題（否則 `409 conflict`）；對話已結束回 `410 closed`，網頁會為同一主題重開對話再送一次。`POST /api/assistant-sessions/{id}/cancel` 停止目前的回答，斷開事件串流也會停止；`DELETE /api/assistant-sessions/{id}` 結束對話，主題保留。唯讀模式可以對話、管理主題與檢視提案，套用與復原回 `403`。`error` 的 `code` 為 `upstream_unavailable` 表示外掛連不上它使用的模型服務，`unsupported_input` 表示目前的模型看不到附上的圖片；外掛當掉、停用或換版時回答以 `crashed` 或 `stopped` 結束。

命令列 `repograph extract|check <外掛> [路徑…]`、`repograph action <外掛> <路徑…> [--dry-run]`、`repograph preview <外掛> <路徑> [--page N] [--out 圖檔]`、`repograph import <外掛> <來源資料夾> <專案內目的資料夾> [--dry-run]`、`repograph tx undo <批次>` 都接受 `--repo`、`--config`、`--catalog`、`--read-only`、`--json`；`preview` 回 `PreviewPage` 加上 `image`（有 `--out` 且為圖片模式時寫入的路徑，否則 `null`），`import` 與 `action` 同樣回摘要、`operations` 與 `batch_id`（乾跑或沒有變更時為 `null`）。`repograph context --paths <路徑…> [--repo] [--json]` 印出助理收到的同一份 `ContextPacket`。結束碼：0 成功、2 參數或格式錯誤、3 唯讀或未授權、4 前像或復原衝突、5 外掛崩潰／逾時／回應異常、6 `check` 有達到 `--severity`（預設 `error`）的診斷。

### 重新歸位

CLI 和桌面啟動參數 `--judge ID` 只從已啟用的判讀外掛中選擇，不接受路徑或命令。不指定時，依識別碼排序，在人開始工作時從 `describe.capabilities` 找出第一個支援 `rehome` 者；單純開專案不探測程式。無候選回 `501`，同時只許一份工作（`409`）。`POST /api/judge/rehome` 回 `202 JudgeJob`，`GET /api/judge` 顯示進度及錯誤。

主程式對來源子樹中未成組的點陣圖製作縮圖。一次工作啟動一次 `rehome --image FILE`；每張圖在 stdin 寫一行 `JudgeRehomeItem`，該檔只含本張縮圖。stdout 必須回一行 `JudgeRehomeReply`，收到回答才換圖；各張單獨計時，結束時關閉 stdin。不給專案根路徑、伺服器網址或清冊。`suggest` 的信心須在 0–1 且理由不可空白。工作正常結束後，主程式只將信心 ≥ 0.8、仍未成組且內容指紋未變的項目一次存成待確認建議，不直接改分類；可用 `/api/undo` 一步復原。外掛不能指定其他寫入路徑、執行 Git 或刪除原檔。

### 單張素材的獨立複核

`judge@1` 版號與 `rehome` 命令不變。獨立複核是判讀器的離線 `run`／`apply`，不是 `rehome`：不讓模型看到原建議，分開回答類別和一句理由。結果檔新增選填的 `judgement_reason` 與 `judged_at`（單筆完成時間）；舊工具未提供就留空，不以紀錄的 `reason`（失敗原因）或整批時間代替。

`GET /api/assets` 保留原有的 `suggestion`，複核只加 `disagreement` 布林值，不附第二方明細。`GET /api/asset` 的 `meta.second_opinion` 為 `SecondOpinion`，只回與當前素材指紋及原建議時間相符者。待確認時第一方在 `suggestion`；兩方同類且第二方信心達門檻時，原建議完整移到 `second_opinion.accepted_first`，不再列入待辦。沒有第二方、換圖或換建議時不傳第二方。舊服務可能不傳清單標記。

### 分類草稿、整批判讀與搜尋排序

**能力宣告。** 判讀外掛在 `plugin.toml` 的 `extensions = [{ point = "judge", version = 1, commands = [...] }]` 宣告支援的命令（`rehome`、`estimate`、`draft_taxonomy`、`classify`、`rerank`）；`describe.capabilities` 回同一組。`/api/meta.judging`（`JudgeFeatures`）只讀已啟用外掛的清單，不啟動程式：每個命令各自採用 `--judge` 指定且已啟用並宣告該命令的外掛，未指定時採用依識別碼排序的第一個符合者；三個布林值表示各命令是否有符合者。`plugin` 與 `label` 顯示分類工作選定者，否則依序顯示草稿、排序或估算的選定者。沒有宣告的命令，網頁不顯示入口，伺服器回 `501`。本機登記（`tools.toml`）的舊判讀工具只有 `rehome`。

**花費。** 每項工作先 `POST /api/judge/plan`（`JudgePlanInput`）：伺服器算出要送的件數（`classify`：所選種類中 `unjudged` 的檔案，所選種類沒有任何類別時回 `400`；`draft`：要給模型看的樣本數），以 `estimate` 問外掛，回 `JudgePlan`：依序嘗試的免費模型、是否有兩個不同的免費模型（`distinct_free`），以及付費備援的名稱與整項工作兩方合計的最壞花費 `paid.max_usd`（美元，無付費設定時為 `null`）。`token` 綁定這些數字，10 分鐘後或件數改變後使用回 `409`。開始時帶 `allow_paid`：只有人看過並確認 `max_usd` 才為 `true`；外掛只在某一件的所有免費模型都失敗後才改用付費模型，且累計花費不得超過確認的上限，超過就回 `unavailable`／`budget`。外掛回報每次呼叫的 `cost_usd`（無法得知時為 `null`，伺服器以估計值累計）。每次呼叫前只保留剩餘額度與外掛估計的單次最高花費 `paid.max_usd_per_call` 兩者中較低者；依回報結算，若呼叫中斷或重啟而未收到回覆，保守扣除這次保留額度，不再重複使用。
上限按每種資料可用的最貴付費模型估算：分類為件數乘以判讀方數，草稿算一次呼叫。伺服器在 `estimate` 帶 `item_chars`（各種類最大一件請求的字數），外掛以兩倍請求大小計算輸入，不以模型可接受的最長輸入估算；外掛另回 `paid.max_usd_per_call`（各種類單次上限的最大值），每方或草稿的 `budget_usd` 取該值與總餘額的較小者，失敗的付費嘗試按該次請求大小的上限從這份額度扣除。
`classify`、`draft_taxonomy` 與 `rerank` 無法回答時一律回 `JudgeUnavailable`，以 `no_model`、`budget` 或 `provider` 分別表示沒有適用模型、餘額不足或供應商未能完成判讀。

**分類草稿。** `POST /api/taxonomy/drafts`（`TaxonomyDraftInput`，`token` 來自 `work: "draft"` 的計畫，`kinds` 恰好一種）回 `202 TaxonomyDraft`，`GET /api/taxonomy/drafts/{id}` 輪詢，草稿只存在記憶體 60 分鐘，`DELETE` 丟棄；同時只有一份草稿，新的取代舊的；整批判讀進行或暫停時回 `409`。伺服器挑樣本：素材最多 40 張 640 px 縮圖（依資料夾分層抽樣，排除雜訊與私鑰檔），文件最多 80 份（標題、標題階層與前 600 字）；`guide` 為 `[taxonomy] guide` 的內文（8 KiB 內）；現有類別以 `existing` 傳入。外掛命令 `draft_taxonomy --images DIR`（`JudgeDraftInput` → `JudgeDraftReply`），`DIR` 內為 `<key>.jpg`。回覆的節點依 `parent` 組成樹、父節點在前，`existing` 指向現有類別者在編輯器中唯讀，`examples` 是樣本鍵、伺服器轉成每節點最多 4 個 `{ path, title }`。網頁讓人改名、改說明、刪除、移動、新增節點後 `POST /api/taxonomy/drafts/{id}/adopt`（`TaxonomyAdoptInput`，帶目前 `revision`）：新節點的識別碼依 `TaxCreateInput` 的規則由名稱產生，現有節點必須保留原鍵、名稱與父節點；一次寫入專案設定與清冊，回 `WriteResult<{ created }>`，`POST /api/undo` 一步還原；樹在草稿之後被改過回 `409`。草稿只建立類別，不放檔案。

採用後，草稿仍可用原識別碼讀取，直到網頁的復原提示關閉後 `DELETE` 或草稿到期。再次採用前，清冊版本與分類樹都必須回到採用前的狀態，否則回 `409`；網頁復原採用後重新開啟仍保有編輯內容的草稿。

**整批判讀。** `POST /api/judge/batches`（`JudgeBatchInput`，`token` 來自 `work: "classify"` 的計畫）回 `202 JudgeBatch`；同時只有一批，另一批進行或暫停時、草稿產生中回 `409`。外掛命令 `classify --image FILE` 與 `rehome` 一樣逐行交換：每件先送 `lane: "first"`，再送 `lane: "second"` 並在 `avoid_models` 帶第一方實際使用的模型；第二方看不到第一方的答案，必須換一個模型，沒有可用的就回 `unavailable`／`no_model`。素材附 640 px 縮圖（`FILE` 內容逐件替換），文件只送路徑、標題與前 1,500 字（排除私鑰檔）。`categories` 列出該種類的所有節點，`path` 為以「 / 」連接的上層名稱。`category` 必須是清單內的識別碼，信心 0–1，理由不可空白、4 KiB 內；不合格的回覆視為該方失敗。判定：兩方給同一類別且信心都 ≥ 0.8 → `agreed`；答案不同、任一方低於 0.8、或只有一方回答 → `disputed`；兩方都沒有回答 → `failed`，檔案保持 `unjudged`。進度存在使用者資料夾 `$XDG_DATA_HOME/repograph/judge/<專案>-<雜湊>/`，從不寫進專案；伺服器重開後，未完成的批次為 `paused`，只能由人 `POST /api/judge/batches/{id}/resume` 繼續（沿用已確認的上限與已花費金額），不自動花錢。`POST /api/judge/batches/{id}/cancel` 在目前這件完成後停止，並套用已判讀的結果。`GET /api/judge/batch` 回進行中或暫停的批次，否則回本次啟動以來最後一批，沒有則 `null`。

**套用與復原。** 批次結束或取消時（`applying`），伺服器以一次清冊寫入套用全部結果：`agreed` 的檔案設定類別（`category_source: "agent"`），清掉待確認建議，第一方答案存入 `second_opinion.accepted_first`、第二方存為 `second_opinion`；`disputed` 的檔案以第一方為 `suggestion`（類別可為 `null`，表示沒有合適類別）、第二方為 `second_opinion`（只有一方時不寫）。批次建議的 `by` 為 `batch:<id>`，`model` 記錄出具建議的模型；第二方判定沒有合適類別時 `category` 為 `null`。素材與文件都使用 `SecondOpinion`（`DocMeta.second_opinion` 為新增欄位）。判讀後內容已變、已搬走或已被人分類的檔案略過並計入 `skipped`。`POST /api/undo` 一步還原整批；`undoable` 表示這次套用仍是最近一次可復原的寫入。

**需要你決定。** `GET /api/judge/disputes`（`JudgeDisputeQuery`）回 `JudgeDisputes`：尚未分類、待確認建議附有不同意、信心不足或缺少第二方意見的檔案，依路徑排序，兩方各附類別、名稱、信心、理由與模型。`POST /api/judge/disputes/resolve`（`JudgeResolveInput`，可一次多筆）把檔案放入人選的類別（`category_source: "human"`），清除建議與第二方意見，回 `WriteResult<{ placed }>`；任一檔內容指紋不符回 `409`、整批不寫；一步可復原。

**計數。** `CoverageCounts.unjudged` 是沒有有效類別、也沒有待確認建議的檔案（從未判讀，或每一方都失敗）；`disputed` 是上述「需要你決定」的件數。專案總覽依此顯示「有 N 個新檔案未分類」與「N 個需要你決定」；送出判讀一定由人按下並確認花費，沒有自動送出。

**搜尋排序。** `POST /api/search/rerank`（`SearchRerankInput`：問題與目前結果中最多 30 筆的 `key`、`path`、`line`）回 `SearchRerank`。伺服器從索引組出每筆文字（檔名、所在標題或宣告，以及該行前後共 400 字以內，排除私鑰檔與被忽略的檔案），以外掛命令 `rerank`（`JudgeRerankInput` → `JudgeRerankReply`）只用免費模型排序；回覆中不在候選內的鍵與重複鍵丟棄，可省略不相關的候選。沒有 `rerank` 判讀外掛回 `501`；新的請求取消舊的；逾時 20 秒回 `504`。

## Units

Unit types are opt-in data. Each `roots` glob matches repo-relative **directories**; a match becomes a unit only when its `manifest` file exists directly inside it.

```toml
[[units]]
id = "collection"
label = "合集"
roots = ["collections/*", "collections/archive/*"]
manifest = "README.md"
title = "frontmatter:title"            # or "h1"; fallback = directory name
status = "frontmatter:status"          # absent value = null

[[units.groups]]
id = "archived"
label = "封存"
under = "collections/archive"
status_labels = { open = "已歸檔" }
on_enter = { move_to = "collections/archive" }
[[units.groups]]
id = "active"
label = "進行中"
status = ["open", "editing"]
on_enter = { move_to = "collections", set_status = "open", set_checkbox = { label = "擱置", checked = false } }

[units.status_labels]
open = "進行中"
editing = "編修中"
```

Every member (including the manifest) gets one `UnitRef { type, id, title }`; `id` is the unit directory path. Unit ownership does not nest: deepest matching unit wins, declared type order breaks a tie. Groups match **in declaration order**, first `under` path-prefix or `status` list match wins; unmatched → `other` (其他). For display, status groups come first, then location-only groups, each in configured order, then `other`.

`status_label` looks up the raw manifest `status` in the matched group's optional `status_labels` map, then in the unit type's `status_labels`, then uses the raw value. A missing status stays `null`. These labels change neither the manifest nor group matching. Directory cards omit the status label when it equals the group heading.

`/api/units` returns configured types, groups and unit summaries (doc/media counts, total files, bytes and newest member `mtime`). `/api/unit?type=&id=` returns the same identity, status, group and totals, but replaces the doc/media counts with member arrays; `other` holds remaining files and `manifest` links to the manifest path.

An optional group `on_enter` declares at least one operation: `move_to` is a repo-relative parent (the unit keeps its directory name), `set_status` writes the type's `frontmatter:<field>` selector, and `set_checkbox` sets the first top-level Markdown `- [ ] label` / `- [x] label` with that exact text. If absent, the marker is inserted before the first subheading. `intro_only = true` inside `set_checkbox` restricts matching to that introduction so a later checklist is never edited. Unspecified operations do nothing. `/api/units` marks these groups with `accepts_moves: true`; show them even when empty. Other groups are not drop targets.

`POST /api/unit/move` requires `If-Match: <catalog_revision>` from `/api/meta` and body `UnitMoveInput` (`type`, current directory `id`, destination `group`); it returns `{ revision, item: { id } }` with the resulting directory path after a rescan. Only indexed units and configured destinations are accepted. Existing destinations are never overwritten; an occupied name or stale revision returns `409`, and read-only mode returns `403`. The move, manifest edits and catalog path updates share one `/api/undo` step. Undo restores the directory and original manifest bytes; a changed catalog, config, unit or occupied original location yields `409` without applying the undo.

## References

Built-in extractors scan files in `references.extensions` (default `md`, `ts`, `tsx`, `js`, `mjs`, `html`, `css`, `json`, `toml`); each configured pattern scans its own `extensions`. Both use the same 2 MiB cap and UTF-8 lossy decoding. Repograph's own metadata is never a reference source: everything under `.repograph/`, plus the active catalog and its sibling `cleanup-log.jsonl` wherever `--catalog` puts them. These files are noise; marking a file cannot itself protect it. Extraction per `RefKind`:

- `md_link` / `md_image`: inline links and images, plus reference-style definitions; skipped inside fenced code blocks.
- `html_attr`: `src`, `href`, `poster`, `data-src` attribute values in html/md/tsx/jsx.
- `css_url`: `url(...)` in css and `<style>` blocks.
- `import`: `import … from`, `import(…)`, `require(…)`, `export … from` specifiers starting with `./` or `../`. A missing literal resolves by appending (never replacing) `.ts .tsx .js .jsx .mjs .json` — `./terrain.worker` → `terrain.worker.ts` — then `/index.*`.
- `pattern:<id>`: a `[[references.patterns]]` regex. It scans the pattern's `extensions`, or every `references.extensions` entry when `extensions` is omitted. When the regex has capture groups, the target token is the first group that participated in the match (so quoted forms may contain spaces); otherwise the whole match. `Meta.reference_patterns` maps ids to their configured UI labels. Do not double-count a token already extracted as a link, attribute or import.
- `mention`: path-like tokens in backticks, quotes or plain text — no whitespace, contains `/` or ends with a known extension, not a URL, not solely `/` and `.`. Allowed characters: letters and digits of any script, `- _ . ~ / @ +`, and pattern characters. An unresolved mention is `broken` only if it ends with `/` or a known extension AND its first segment is an existing top-level entry or `.`/`..`. Tokens with `<`, `>`, `{`, `}`, `*`, `${…}` or `%s`/`%d` resolve to their longest static directory prefix (`assets/icons/<id>.png` → `assets/icons/`), keeping `raw` as written.
- Mention and configured pattern tokens lose trailing punctuation before resolution: `. , ; : ! ? ) ] ' "` and CJK `。，、；：！？）」』`. For scheme-rooted tokens skip an empty suffix or one made only of dots, slashes or ellipses.

```toml
[[references.patterns]]
id = "library"
label = "素材庫引用"
extensions = ["md", "cfg"]
regex = '''library://[^\s"'<>)\]]+'''

[[references.roots]]
prefix = "library://"
base = { nearest_ancestor_with = "library.toml", fallback_single = true }

[[references.roots]]
prefix = "/"
base = { nearest_ancestor_with = "site.toml" }
try = ["static", "."]
```

Resolution: strip `#anchor` and `?query` for **all** references; URL-decode. A configured prefix consumes that prefix and resolves the remainder under the source's nearest ancestor containing the marker. If none and `fallback_single = true`, use the marker's directory only if exactly one exists in the repo. Probe `try` subdirectories in order (`["."]` by default). A `/` path finally tries the repo root, also when no mapping exists; a mapped scheme with no base is unresolved but not broken. Unmapped `scheme:` URLs and `//host` URLs are external.

Other links, attributes, CSS URLs and imports resolve relative to the source file's directory. Mentions try it then each ancestor to the repo root, nearest first. Normalise `.`/`..`; escaping the root is `missing` and `broken`. Existing directories get `target_type: "dir"`; existing targets inside an excluded path are `external`, never broken. A pure `#anchor` targets the source file itself; anchor validity is not checked. Template strings with `${…}` use the static directory prefix as for mentions.

Inbound lookup for path P (`RefHit.match`): `exact` when target == P; `via_dir` when target is an ancestor dir of P other than the repo root (a ref to the root never makes everything "referenced"); `inside` when P is a dir and target is below P. A dir query returns all three kinds, so a whole folder can be checked before it moves.

Usage (drives orphans, `Health.orphan_assets` and `ref=referenced|orphan`): a media file is **used** when it has at least one `exact` inbound ref whose source is not a noise dir/file and not in an `ephemeral` zone. Folder pointers (`via_dir`) and refs from ephemeral sources stay visible in refs lists and `AssetItem.inbound`, but do not make a file used. `Orphan.via_dir` / `Orphan.ephemeral_refs` separate 「已分析來源中未發現引用」 from 「只被資料夾或過程檔提到」. An orphan only means no reference was found in the analysed sources: `Hygiene.ref_scope` lists, by extension, the non-noise doc/code/data files that were searched and those that were not (extension not configured, or over the 2 MiB cap), so the UI can show how complete the evidence is.

Strength (drives cleanup protection, never hygiene): each `exact` ref is graded by its source file. The source is `ephemeral` when it is a noise path or sits in an `ephemeral` zone, `informal` in an `experiment`, `tool` or `archive` zone, otherwise `official` (including unzoned files). A ref is **hard** when its source is `official` and it is structural (`md_link`, `md_image`, `html_attr`, `css_url`, `import`, `pattern:<id>`) or a `mention` inside a code or data file. Everything else is **soft**: informal or ephemeral sources, and plain-text mentions inside documents. `via_dir` pointers are never hard.

Noise for hygiene headlines: a broken ref whose source is a noise path or sits in an `ephemeral` / `ignore_by_default` zone has `source_noise: true`; an orphan that is itself such a file has `noise: true`. Both stay in `Hygiene` lists (the UI hides them by default with a toggle), but `Health.broken_refs` and `Health.orphan_assets` count only non-noise entries, so third-party addons, task notes and build output never inflate the overview.

Health defaults to managed content. `Hygiene.hotspots` ranks up to 30 directories by the bytes and files of their non-noise files only (`noise: false`; nested directories allowed), plus up to 30 top-most noise directories with their full size (`noise: true`); the list is sorted by `bytes`. A `DuplicateGroup` has `noise: true` when fewer than two of its copies are non-noise files. `Hygiene.duplicate_wasted_bytes` still sums every group, while `Health.duplicate_groups`, `Health.duplicate_wasted_bytes` and `Health.bloat` (top 3 non-noise hotspots) cover managed content only; the radar hides noise entries until the user shows them, and `repograph hygiene` prints only managed hotspots and duplicates.

Format mismatches: during hygiene every media file's first bytes are checked against its extension (png, jpg/jpeg, webp, gif, glb, mp4/m4v/mov, wav, ogg); a contradiction becomes a `FormatMismatch` (e.g. a JPEG named `.png`). Engines and build tools pick importers by extension, so these files break pipelines silently. `noise` follows the orphan rule; `Health.format_mismatches` counts non-noise entries.

## Modules, impact and drift

One dependency graph serves the module map, boundary rules, impact and assistant focus. It is built from the shared reference index (built-in, pack and `extractor@1` rows); trunk never parses a programming language.

**Dependency rows.** A `Ref` is a dependency row when its source is a managed file (not noise, not metadata, zone role not `ephemeral`/`ignore_by_default`), it is not `broken`, `target_type` is `file` or `dir` with an indexed target other than the source, `strength` is not `informal`, and its kind is `md_link`, `md_image`, `html_attr`, `css_url`, `import`, `pattern:<id>`, `extractor:<kind>`, or a `mention` inside a `code`/`data` file. Mention and pattern tokens with template markers (`<`, `>`, `{`, `}`, `*`, `${…}`, `%s`/`%d`) only point at a static prefix and are never dependency rows. Rows with the same `from`, `line` and `target` count once. A directory target means the module owning that directory; when the directory contains several modules the row is skipped. For impact a directory target from an `extractor:<kind>` row also reaches every file directly inside it (package imports); links and mentions of folders never do.

**Modules.** Membership: a file belongs to the first node whose `paths` entry it is equal to or `below` (`paths::below`), human groups first. Population: managed files only. Start with top-level directories and `loose:.` for root files. Rank splittable automatic directories by internal dependency rows (both endpoints inside the node), then file count, then path. Once there are at least 10 nodes, a split requires strictly more than one eighth of the dependency rows in the population (the whole project, or the inside of the drilled node). A directory with zero internal rows can split only in the fallback below 10 nodes; among these, larger file counts come first. A split exposes child directories and a `loose:<dir>` node for direct files; collapse single-child chains to the deepest directory that still contains all members. Fold siblings below 1% of managed files with no external dependency edge into `rest:<parent>`; reclaim such siblings before limiting a split for lack of space. If a full split still exceeds 25 nodes, reserve one slot for a drillable `rest:<dir>` and use the other available slots for child directories with the most incident dependency rows (internal, incoming or outgoing, counted once per child), then the most files, then path. Fold the remaining children and any direct files that did not fit into that remainder. Try the next candidate if even one child plus the remainder cannot fit. Stop when no eligible split fits. `id`: the directory path for `dir`, `group:<id>`, `loose:<dir>`, `rest:<parent>` (the root is `.`). `label`: basename (root `dir`: project name), the human label, or the directory for `loose`/`rest`; the web formats `loose`/`rest` as 「<dir> 的檔案」/「<dir> 的其他資料夾」.
When pinned groups exceed the available slots, keep the groups with the most files (ties by id), fold overflow into a drillable `rest` node retaining the original groups, and use remaining slots for automatic nodes.
Inside a `group:<id>` drill-in, `loose` and `rest` node ids always end in `@group:<id>` to distinguish them from contextual nodes; their paths and labels do not change.

**Graph.** `GET /api/modules?scope=&docs=` returns `ModuleGraph`. Edges aggregate dependency rows between different nodes (`refs` rows, `files` distinct sources). Rows whose source kind is `doc` are left out unless `docs=1`. `cycles` are the strongly connected components with more than one node, ordered by first id; `ModuleNode.cycle` indexes it and `ModuleEdge.cycle` marks edges inside one. Layout is computed by the server and is a pure function of nodes and edges: condense cycles, give every node the length of its longest dependency chain to a node that depends on nothing (`layer` = max chain − own chain, so `0` is the top row and dependents sit above dependencies), then order each layer by two barycenter sweeps with id as tiebreak. `scope=<id>` drills into one node: its inside is derived the same way under its `paths` (≤ 25 nodes, `drill` tells whether a node can be opened), and each top-level node connected to the inside is added once with `context: true`, edges crossing the scope aggregated to it. Unknown scope: `404`. `coverage` counts managed `code` files in scope, those whose extension an enabled `extractor@1` plugin declaring output `refs` handles, whether such a plugin has not finished this scan (`pending`), and `suggest`: the installed-but-disabled or bundled-not-installed extractor with `refs` output that would cover most of the rest (`null` when nothing would help). The UI offers it as a one-click enable (install first when `installed: false`); consent stays per project.

**Human structure.** `[[modules.groups]]` (`id`, `label`, `paths`) and `[[modules.rules]]` (`id`, `label`, `from`, `to`, `enabled`, default `true`) are keyed arrays merged by `id` (project over packs). `POST /api/modules/groups` upserts a group (merge = union of the selected nodes' `paths`, rename = one node's `paths` with a new label; generated id `g-<8 hex>`) → `WriteResult<{ id }>`; `DELETE /api/modules/groups?id=` → `{ revision }`. `POST /api/modules/rules` upserts a rule (generated id `r-<8 hex>`) → `WriteResult<BoundaryRule>`; `DELETE /api/modules/rules?id=` removes a project rule, and for a pack rule writes a project override with `enabled = false`. Paths must be indexed directories or files (`400` otherwise). Saving a group moves its selected paths out of other groups and removes groups left without paths. The move and upsert form one journal entry. All four operations use the project config journal: the first edit on a configless project uses the existing create-config flow, read-only is `403`, and `POST /api/undo` reverts each step.

**Boundaries.** An enabled rule is broken by a dependency row whose source is below a `from` path but not below any `to` path, whose target is below a `to` path, and whose source kind is not `doc`. `ModuleGraph.violations` lists every violation of the whole project (ignoring `scope`/`docs`), `total` plus up to 500 `items` ordered by `from`, `line`; `ModuleEdge.rule`/`violations` mark the edges carrying them. `repograph modules --check` prints each violation as `from:line → target (rule)` and exits `1` when any exist, `0` otherwise.

**Impact.** `GET /api/impact?path=&include_noise=` returns `Impact` for a file or directory (a directory covers the managed files below it; `include_noise=1` also lets noise and ephemeral sources in). `direct` = files outside the query with dependency rows into it; `second` = files outside the query and `direct` with rows into a `direct` file. Document sources are included; they appear but rarely propagate. Each hop groups files by top-level module (`files` desc, then id); `items` ≤ 30 per group by `refs` desc then path, `lines` ≤ 3 ascending source lines into the previous hop, `via` (second hop) ≤ 3 direct files it reaches. Totals always count everything visited; the walk stops after 200,000 rows or 250 ms, setting `complete: false` on the unfinished hop. Missing path with no inbound rows: `404`.

**Drift.** `GET /api/drift?path=` returns `DriftReport` from a background job that runs after each scan publish and HEAD change (one at a time, cancelled by a newer generation; Git calls time out after 10 s each and read ≤ 16 MiB, otherwise `complete: false`). Documents are managed `doc` files. `since` is the document's last commit; a document with uncommitted changes or no commit has no `removed_name`/`changed_after` findings. Findings (by line):
- `renamed` (certain): a broken `md_link`, `md_image`, `html_attr` or `mention` whose target (or nearest gone ancestor) Git history (`-M`, whole history, ≤ 20,000 commits) shows renamed to a path that exists now, following chains. `replacement` rewrites `raw` in the same style (relative stays relative to the document, root-anchored stays, anchor and query kept). `commit` is the renaming commit.
- `gone` (certain): such a broken reference without a rename; `commit` is the deleting commit when Git knows it.
- `removed_name` (certain): an inline code span in the document that is an identifier of ≥ 4 characters (`[A-Za-z_][A-Za-z0-9_]*`, the last segment of `a::b`/`a.b` forms; never a path) which occurs in no managed non-doc text file and no published extractor symbol now, but appears as a whole word on a removed line of `git diff -U0 <since> -- <managed non-doc files>`; `evidence` names the removing commit (`git log -S`, `null` when the removal is uncommitted), path and line text (≤ 200 characters).
- `changed_after` (possible, the UI says 「可能」): an exact dependency row from the document to a non-doc file that changed in ≥ 3 commits or ≥ 80 added+removed lines after `since`; `last` is the newest of them.
Without Git only `gone` is reported (`git: false`). `basis` = first 16 hex of sha256 over the document's sha256 and each finding's kind, subject and evidence (commit or target content sha256). `POST /api/drift/dismiss {path, basis, dismissed}` stores or clears catalog `DocMeta.drift_ack` (journaled, undo via `POST /api/undo`); a document whose `drift_ack` equals its current `basis` is hidden and counted in `dismissed`, so any change to it or its subjects shows it again. `POST /api/drift/rewrite {path, sha256, old_path, new_path}` re-reads the document (`409` if its sha256 differs), rewrites every broken reference whose target is `old_path` or below it, and applies the edit through `TxEngine` as one batch labelled 「更新文件中的路徑」 → `AppliedChange`; `POST /api/tx/{id}/undo` reverts it.

**Assistant focus.** `AssistantTurnInput.focus` (≤ 4 entries) asks the server to add `ContextPacket.focus`: one `FocusView` per entry, resolved on the current index, with a zh-TW `title`, up to 40 `pointers` (`path`, optional `line`, a short zh-TW `note` such as 「直接引用 · <module>」, 「第二層 · 經由 <path>」, 「違反 <rule>」, 「已改名為 <path>」) and `total` before capping. `impact` lists the impact items, `module` the node's inbound and outbound rows, `rule` its violations, `drift` the document's findings. Pointers only: never file content. Unknown targets are skipped; the packet keeps its other limits.

## Catalog v3

- Default `<repo>/.repograph/catalog.json`; `--catalog <file>` overrides. A missing file reads as `{ "version": 3, "planned": [], "assets": {}, "docs": {}, "sets": {} }`. An existing v2 catalog loads as v3 with empty `sets`, without touching disk. The first actual write saves the original bytes at `<catalog>.v2-backup.json` (e.g. `catalog.json.v2-backup.json`), never overwriting a previous backup, then atomically installs v3. The backup, like the catalog, is not a reference source. Refuse v1 and **all other versions** before decoding their entries.
- `revision` = first 16 hex chars of sha256 of the file bytes (`"empty"` when absent). Write requests MAY send `If-Match: <revision>`; mismatch → `409 conflict` with the current revision in the message.
- Writes: lock, re-read, apply, write to a temp file in the same dir, fsync, rename. Output is pretty JSON (2-space indent), object keys sorted, trailing newline; `planned` ordered by `created_at`. A patch that changes nothing (every field already equal, for every path) does not write: `updated_at` and `revision` stay the same, so repeated clicks never cause `409`s for other clients.
- `assets` and `docs` are keyed by repo-relative file path. An unstamped media file is `unreviewed`; creating an entry to set notes, fields, provenance, suggestion or cleanup never stamps it. `AssetMeta` stores category and its source, tags, review note, cleanup, provenance, custom `fields`, suggestion and timestamp. `DocMeta` stores category and maturity with their respective sources, note, suggestion and timestamp. Only `human` and `agent` are stored sources; `rule` is computed, not written.
- A document's optional catalog `replaced_by` stores its newer document's last known path. PATCH with an indexed document path to set it, or `null` to clear it. Cycles are rejected. The relation is undoable, survives text edits, and follows either document on a unique move in the same catalog write. In document summaries and details, a found destination appears as `replaced_by: {path,title}`; an unresolved destination appears instead as `pending_replaced_by: "<last known path>"`. The destination detail lists the present older documents in `replaces`. To list adoptable documents, select `maturity == "settled"` with neither replacement field present.
- **Content fingerprints:** records keep their path keys and add `sha256` (content the record describes, refreshed on every write of the record; existing records without one are back-filled once when hashes are available, in one write), `AssetMeta.status_sha256` (content when the status was set) and `Suggestion.sha256` (content of the work order, checked against the live file on submission and review). Hashes reuse the hygiene hashing; until a file's hash is known it counts as unchanged for display.
  - **Moves:** after each scan, a record whose path is gone moves to the one new file **without a record** whose sha256 equals the record's `sha256` (exactly one candidate; otherwise nothing happens and the record stays as missing). Asset and doc records, set member paths, set cover and role-override keys move together in one catalog write by the server (not an undo step). `ScanStatus.carried` reports how many records moved; the UI says 「已延續 N 件搬移檔案的原紀錄」 once.
  - An original path still held in a trash batch is not a move. Its catalog record, set membership, explicit cover and role stay at the original path even if a new file has identical bytes. Restoring the original makes it visible in its set again.
  - **Changed content, same path:** an `approved` asset whose content differs from `status_sha256` has effective status `in_review` and `content_changed: true`; the stored status stays for traceability and the next status write refreshes `status_sha256`. A suggestion whose `sha256` differs from the current content is void everywhere: served as `null`, never accepted, the file returns to `pending`, and the next submission overwrites it. Document maturity is **not** revoked by edits (documents change constantly); only their void suggestions are.
- `sets` maps generated ids (`set-` + 8 lowercase hex digits) to `AssetSet`. Each set has at least two distinct repo-relative media paths in display order; a path belongs to at most one set. `cover` (when set) and role override keys must be members. Missing members stay in the catalog: `SetDetail.missing` lists them, `items` omits them. `size` includes them. A missing explicit cover falls back to an available member; a set with no indexed members is still listed under `/api/sets`, but has no gallery card.
- **Folder proposals:** a writable server checks unowned, non-noise media at each completed index, after carrying moved records forward, and on later catalog revisions (sampled every two seconds, including external catalogs). Both structural clues are required in the **same** media leaf: `主體資料夾` and `資料夾內多為未命名或工具預設檔`. At least two free members and a strict majority with identity-less names matching the active `[sets].tool_default_words` policy (none by default) are required. Named collections, numbered slices alone, shared words and visual similarity do not qualify. Only free members of that folder are included, never namesakes elsewhere. These `proposed` sets use its basename, `by: "rule:subject-folder"`, `confidence: null`, and the members' common effective, known asset category, otherwise `null`. No file suggestions are accepted. All new sets for a pass are committed together, with carry-over on scans, outside the user undo stack. Read-only servers never write them.
- **Remembering rejected groupings:** DELETE (or a PATCH removing enough members to dissolve the set) records the dissolved membership. `POST /api/sets/candidates/dismiss` records or removes the same key without touching any set. Catalog v3's optional `dismissed_folder_sets` is a sorted array of lowercase SHA-256 digests, omitted when empty; each hashes the lexicographically sorted UTF-8 member paths, each followed by a zero byte. The same membership stays dismissed after rescans, restarts, reordering, metadata edits or replacing image bytes at the same paths. A different membership can be proposed again. This memory does not prevent manual grouping.
- `set_roles` in `GET /api/meta` lists effective `{id,label}` choices in cover-priority order. Without policy the only roles are image, video, audio and model (cover ranks 0, 10, 20 and 30). Packs may declare `[[sets.roles]]` with `id`, `label`, `words` and integer `cover_rank` (lower first). Images match whole filename words, then the nearest informative directory; declaration order breaks ties within a component. Overrides survive disabled or removed packs: undeclared stored ids resolve to the media kind without rewriting the catalog. New overrides must use declared ids. An available explicit cover wins; otherwise raster members precede other media, followed by role rank and member order.
- `[sets]` accepts `generic_words`, `tool_default_words`, and `numbered_prefixes` for grouping. `[covers]` accepts three ordered penalty tiers (`primary`, `secondary`, `tertiary`), each with stem `tokens`, basename `phrases`, and directory `dirs`. All word lists default to empty. Zone covers, category covers and category previews use the same effective naming policy.
- **Stacking gallery cards:** send the revision from drag start as `If-Match`. Two files create a confirmed set, target first, with the target's effective category. Its title is the common immediate folder's basename if it qualifies as a subject folder; otherwise it is the target filename without its final extension. A file and a set, in either direction, append the file to the set. For two sets the larger catalog membership wins (missing files count); on a tie the drop target wins. The winner keeps its identity, state, category, explicit cover and notes; the donor is removed and its members (including missing paths) and role overrides are appended in their original order. Explicitly dragged files move out of former sets as in manual creation; sets left with fewer than two dissolve. Self-drops and already-owned additions are rejected without writing. Successful stacking is one catalog write and one undo step; read-only and stale requests cannot change membership.
- Manual creation starts **confirmed**. Creating a set or adding members by PATCH moves those members out of other sets. A former cover or override is removed with its member; sets left with fewer than two members dissolve. DELETE dissolves only the grouping, never its files, file metadata or pending file suggestions. Creating a confirmed set or confirming it clears **all** its members' pending file suggestions in the same write. Confirmation optionally replaces the set category (`null` clears it). Explicit file categories are never overwritten.
- A planned item is `fulfilled` when a file exists at `target_path`; its card links to that file. Producing the file does not move the planned entry automatically.
- Packs and project config can declare `[planning]`. `enabled` defaults to `false`. The display strings are `label` (default `規劃項目`), `used_in_hint_label`, `used_in_hint_placeholder`, `prompt_brief_label` and `prompt_brief_placeholder`. Project values override pack values per field; unspecified fields keep neutral defaults. `GET /api/meta` returns the effective settings as `planning`. The gallery exposes the list, creation and the `planned` filter if enabled or if the catalog already has planned entries. The setting changes display only: stored fields and the catalog API are unchanged.
- `[[review.fields]]` configures the drawer. Each entry has `id`, `label`, `type` (`bool` or `text`), `protects` (default false) and `protect_label` (defaults to `label`). `Meta.review_fields` describes the active fields; `AssetMeta.fields` and `AssetItem.fields` hold values by id. `AssetMetaPatch.fields` changes only its supplied keys; values must match the configured type, `null` deletes the key. Unmentioned values survive a patch; provenance still replaces as a whole.
- A human patch of `category` or `maturity` sets that field's source to `human`; `null` clears the stored value. Keep a pending suggestion only if it still proposes a difference. Accept copies its non-null category/maturity, setting the corresponding sources to `agent`, copies proposed asset tags, and clears the suggestion; it never erases an unproposed value. Dismiss only clears `suggestion`. A `needs_vision` flag, reason, confidence, submitter label and timestamp belong to the pending suggestion, not to an effective category.
- Accept/dismiss deduplicate paths and use at most **one catalog write** per request, with the same `If-Match`, no-op and read-only rules as patches. Accept skips absent paths, missing suggestions and categories no longer in the tree; dismissal can discard even a stale category. See HTTP API for result shapes.

## Cleanup

Two steps: the catalog's `cleanup: "to_clean"` marks the **basket**; applying moves basket files into the repo's **trash**, from which they can be restored or purged. Product rules: DECISIONS.md「清理與保護」.

- **Protection** (`ProtectReason`), evaluated on the current index: `used` (at least one hard ref, see References), `approved` (catalog status), `protected_zone` (role `canonical`, `production` or `code`), or `field:<id>` (an active `protects = true` review field is `true` or nonempty text; show its `protect_label`). `PATCH /api/catalog/asset` setting `cleanup: "to_clean"` on a protected file returns `422 protected` listing reasons unless the patch carries `allow_protected: true`; the bulk endpoint rejects it per path as `RejectedAsset` (zone, role, reasons, evidence) unless the same flag is set. The flag is a write option, never stored. A basket file that is protected shows `risk: "protected"`.
- **Evidence** (`RefEvidence`, on every `CleanupCandidate` and `RejectedAsset`): up to five hard refs and five soft refs (`from`, `line`, `kind`, `source`; non-ephemeral soft refs first) over the file and its sidecars, with `hard_total`, `soft_total` and the file's `via_dir` count.
- **Risk** of a non-protected basket file is `review` when any holds: it has a soft or `via_dir` inbound ref; it has duplicates and every one of them is also in the basket (applying would remove all copies, tracked or not); it is not tracked by git and has no duplicate outside the basket (purge is irreversible). Otherwise `safe` — e.g. a tracked file with no duplicates and no refs. `duplicates` still lists every peer, in the basket or not. `notes` explain the risk in user words, and always say whether git history keeps a copy.
- **Sidecars**: `[cleanup] sidecars = ["{path}.meta"]` declares templates (`[]` by default). Substitute the primary file's repo-relative path for `{path}`; existing sidecars move, restore and purge with it under the same path guard. A sidecar that has a hard ref or lies in a `canonical`/`production`/`code` zone protects its whole group (reasons reported on the primary path).
- **Apply** (`POST /api/cleanup/apply`): rescan first; for each item require: exists, sha256 equals the confirmed value, still in the basket, and every current protection reason listed in the item's `acknowledge_reasons` with the current hard-ref count (file plus sidecars) not above `acknowledge_hard_refs` — else `skipped` with the reason. Both fields default to empty/`0`, so an unacknowledged protected item is skipped as before. A moved item records its live reasons as `TrashItem.acknowledged_reasons`. Write `<batch-id>/manifest.json` (`TrashBatch`) before the first move, then move survivors with `rename` into `<repo>/.repograph/trash/<batch-id>/files/<original path>`; if any move fails, move the batch's already-moved files back and return `500` — files that cannot go back stay listed in the rewritten manifest (a stranded sidecar becomes its own restorable item) and an emptied batch directory is removed. Then rescan. Catalog entries stay untouched, so a restored file comes back still in the basket.
- **Trash** lives inside the repo on the same filesystem, so moves are atomic and instant. `.repograph/trash/.gitignore` contains `*`; the scan always excludes `.repograph/trash/`. Nothing else under the repo is written.
- **Restore** (`POST /api/trash/restore`): move files (and sidecars) back; skip `occupied` when the original path exists again, `missing_in_trash` when gone; rescan. `GET /api/trash` skips a batch directory whose manifest cannot be read (diagnostic on stderr) instead of failing the listing.
- **Purge** (`POST /api/trash/purge`): requires `confirm == batch_id`; deletes the batch directory permanently.
- **Log**: every apply/restore/purge appends `{"ts","action","batch_id","paths","bytes"}` to `cleanup-log.jsonl` beside the catalog file; an apply that moved acknowledged protected items adds `acknowledged_reasons: [{"path","reasons"}]`.
- Read-only mode refuses every cleanup and trash write (`403 read_only`); plan and trash listing stay readable.

## HTTP API

Base `http://127.0.0.1:<port>`; JSON responses use `Content-Type: application/json`; query `path` values are repo-relative. The canonical route table is `crates/repograph-server/src/lib.rs` (project routes) plus `crates/repograph-server/src/workspace.rs` (`/api/projects*`), paired with JSON DTOs in [`api.ts`](api.ts) and verified against `web/src/api/fetch.ts` by `crates/repograph-server/tests/api_routes.rs`. Non-`/api` paths serve the embedded SPA `index.html`.

Key HTTP invariants beyond the type signatures:
- `GET /api/meta` never waits for the initial scan; includes `version`, `build_commit`, `build_dirty`, and `build_date` (`null` when Git info is unavailable).
- `GET /api/file` sets `Content-Type` from content magic bytes for media (extension fallback), supports HTTP `Range` and `ETag`; `GET /api/text` returns `415` for binary files.
- `GET /api/structure?path=` is read-only and accepts indexed UTF-8 `.toml`, `.json`, `.yaml` and `.yml` files (unsupported extension: `400`; binary: `415`). A normal response contains `root` and `truncated`; on invalid or unreadable structure it contains `root: null` and a user-facing `error` so the UI can fall back to raw text. Files above 512 KiB are not parsed (`input`); a successful summary shows at most 2,048 nodes and 24 levels below the root (`nodes` and `depth`), with original array and object counts. String values link first to an indexed path relative to the file, then to one relative to the root, unless a matching rule sets a `base`. Only declared fields expand globs (up to 32 links per value and 100,000 index probes per response, `links`). Paths never escape the project. YAML uses the pure-Rust `serde-saphyr` deserializer with separate limits for alias replay, anchor expansion, events and scalar bytes (`parser`), without file inclusion; streams with multiple non-null documents are shown as arrays.
- `GET /api/preview` returns `400` for page 0, `404` when unindexed or no enabled previewer matches, `502` on plugin failure; `/api/preview/frame` sends immutable cache headers and `404` for `table_grid`.
- `GET /api/docs/page` paginates 50/page (1-based) ordered by current settled → other settled → remaining, newest first (path tiebreak); `GET /api/docs/suggestions` returns all paths in that exact unclassified proposal group (never files with an effective category or unit).
- `POST /api/plans/{id}/apply` and `POST /api/tx/{id}/undo` return `409` if any target changed after preview/apply and `403` in read-only mode; `POST /api/undo` returns `409` when nothing is left to undo or modified externally.
- `GET /api/git/*` returns `501 git_unavailable` unless the served root is exactly `git rev-parse --show-toplevel`.
- Project switching (absent with `--single-project`, which the desktop app passes; `/api/meta` reports `switchable` and a per-project `project_session`): `GET /api/projects` lists the shared recent list from `$XDG_CONFIG_HOME/repograph/desktop-state.json` (`ProjectList`, each entry with an `issue` when its folder, config or known catalog is unreachable). `POST /api/projects/switch {id}`, `POST /api/projects/open {root}` (absolute folder; an existing entry for that root is reused, otherwise the repo's `.repograph/catalog.json` if present, else `$XDG_DATA_HOME/repograph/<slug>/catalog.json`) and `POST /api/projects/read-only {read_only}` load the target, wait for its first scan and catalog read, then swap and return `ProjectOpened` (`hash` = the entry's last route); any failure returns `409 unavailable`/`409 open_failed` and keeps the current project, a concurrent switch returns `409 conflict`. Only `recent` and `last_project_id` are rewritten (atomic rename, other fields kept). `DELETE /api/projects/{id}` refuses the open project (`409`); `POST /api/projects/{id}/restore` puts a removed entry back at its index. `GET /api/projects/browse?path=` lists non-hidden subfolders (max 500) of an absolute folder, defaulting to the open project's parent. Write requests carrying `X-Repograph-Project` from an older `project_session` get `409 project_switched`; the web client sends it on every write and reloads when the served session changes.
`/api/assets` query (all optional; comma lists on `kind`, `zone`, `status`, `category`, `ref`, `cleanup`):

- `kind` (MediaKind), `zone`, `status` (EffectiveStatus; `planned` matches nothing — use `/api/catalog/planned`).
- `category=building` matches `building` and `building/…`, never `buildings`. `category=_none` matches a **null effective category**, not an unknown id. `suggested=1` independently requires a pending suggestion; suggestions do not change category matching.
- `suggestion=building/tower` selects proposed categories in that subtree; `suggestion=_none` selects null proposals (e.g. 需看圖). Without collapse it tests file suggestions only. In collapse mode it tests **only the set's own proposed category** or an ungrouped file's suggestion. `TaxNode.suggested` links to `sets=collapse&suggestion=<id>`.
- `sets=collapse`: apply all member filters, then return a set once if **any** member matches. With a filter active, the representative is the explicit cover only when it matches, otherwise the highest-ranked matching member; `set.previews` and `set.kinds` also contain only matching members. `set.size` remains the total catalog membership, including missing files; `set.matching_size` and `set.matching_members` give the matching indexed count and paths in catalog member order. Both matching fields are omitted without a filter or without collapse. `include_noise=0` is a filter; sorting, pagination, layout and position lookups are not. Without filters, the existing resolved cover, previews and kinds are unchanged. Sort by the representative, then paginate; `total` counts each matching set once and each matching ungrouped file once. `suggested=1` includes only proposed sets and ungrouped files with suggestions; confirmed sets and their members never appear in the collapsed queue. Omit `sets` to keep per-file rows, filters and totals; each row still carries its own `set` reference or `null`.
- `tag=equipment,pickable`: exact tag ids; a file must carry **every** listed tag (AND). Combines with every other filter (e.g. `category=props&tag=pickable`).
- `ref` (`referenced` = used, `orphan` = not used, `duplicate`), `cleanup` (`to_clean` / `to_archive` / `any`), `include_noise` (HTTP default `1`; the gallery initially requests `0`).
- `q` (case-insensitive substring over path, category, tags, review_note, and set title in collapsed mode), `sort` (`path` / `size` / `mtime` / `inbound`, prefix `-` for desc; default `path`), `offset` (default 0), `limit` (default 120, max 500).
- `orphan_class` (`silent` = no reference, `indirect` = only directory or ephemeral references) filters members before choosing a collapsed set's representative and before pagination.
- `layout=1` includes `layout`, a compact list of height/width ratios in thousandths (`0` for unknown), and `layout_width`, the native pixel widths (`0` for unknown), both in the full result's sorted order. Use them once to size a virtual wall before loading the remaining pages by `offset`.
- `path_at` or `set_at` returns the matching zero-based `position`, if present, without changing the page; `set_at` takes precedence. In collapsed mode `set_at` also returns `next_set` when a later set exists. `limit=0` returns metadata without items.

### Thumbnails

- `w` ∈ {160, 320, 640, 1024}, snapped up. Raster images decode with the `image` crate using the format detected from content, never the extension, resize preserving aspect ratio, and encode WebP (lossless when the source has alpha) or JPEG q82 when opaque. Images smaller than `w` are re-encoded at original size. A file that cannot be decoded, or exceeds 20,000 px on either axis or a 512 MiB decode budget, returns `415` (as `/api/text` does for binary files), never `500`.
- SVG and AVIF: served as-is (browsers render both; no native codec dependency in the binary). Models, audio: `404`. Video: poster frame via `ffmpeg` when it is on `PATH` (killed after 10 s, output capped at 16 MiB → `415`), else `404`; the UI falls back to a typed placeholder.
- Cache: `<cache_dir>/thumbs/<first 2 hex>/<sha256(path|size|mtime|w)>.<ext>`; `cache_dir` = `$XDG_CACHE_HOME/repograph/<repo-name>-<8 hex of sha256(repo_root)>` (default `~/.cache/…`). Generation runs on a bounded blocking pool (CPU count); concurrent requests for the same key share one job. Response `Cache-Control: private, max-age=31536000, immutable`. The `v` query parameter is an opaque browser-cache version the server ignores: the UI must pass a value that changes whenever the file does — its `mtime`, or its content `sha256` where that is what it has (e.g. `CleanupCandidate`).

### Visual matches

After each scan, a single background decoder indexes raster images. Models and videos participate only when a thumbnail already exists for the current source; no renderer is started. Unsupported, undecodable and blank pictures are skipped. Fingerprints are cached beside `thumbs/` in `<cache_dir>/fingerprints-v1.json` by repo-relative path, mtime and size. Gallery reads do not wait for this work.

The fingerprint crops transparent padding or a uniform corner matte and compares luminance gradients on the subject and its center (two 64-bit dHashes). `distance` is the larger Hamming distance, from 0 to 64. `/api/set/similar` prioritizes ungrouped, non-noise siblings inside any qualified subject folder of the set (`source: "same_folder"`, ordered by path and available even while fingerprints index), followed by ungrouped, non-noise visual matches within **8** of a member (`source: "visual"`, ordered by distance then path); `match` is the related member path (first in member order on a tie). `limit` defaults to 24 and is capped at 500. `ready: false` means the current scan's visual result is partial, not that the set has no matches. A resized, repadded emblem measured 1; the closest unrelated picture to the original measured 13.

`sets candidates` uses a stricter **3** and requires detail at the center. A visual group must be small (at most **8**) and mutually close; ubiquitous templates, chains of near matches, and pictures bridging two structural groups are not merged. Structural groups can already be larger; the visual clue never grows those.

`GET /api/sets/candidates` runs the same grouping on the current index and catalog, excluding noise, members of existing sets, and previously rejected memberships. `ready: false` with no items means the fingerprint scan is still running; retry before treating the result as empty. `POST /api/sets?unowned=1` creates a confirmed set in one undoable catalog write but returns `409` if a member is already grouped or the membership was rejected. Send the review's revision as `If-Match` when creating or posting `{ "key": "…", "dismissed": true }` to `/api/sets/candidates/dismiss`. To undo a dismissal, post the same key with `dismissed: false`; this removes just that key, even after intervening catalog edits. Repeating either state leaves the revision unchanged. Read-only mode blocks both creation and dismissal changes.

### Errors

`ApiError` with: `400 bad_request`, `400 bad_path`, `404 not_found`, `403 read_only`, `409 conflict`, `409 unavailable`, `409 open_failed`, `409 project_switched`, `422 protected`, `422 tool_missing`, `422 invalid_source`, `413 quota_exceeded`, `503 scanning`, `501 git_unavailable`, `500 internal`.

### Security

- Bind `127.0.0.1` only (flag `--host` exists but warns on non-loopback).
- Every `path`: reject absolute paths, backslashes, NUL, and `..` segments that leave the root (`400 bad_path`); resolve under the root, canonicalise, and reject if the canonical path is outside the canonical root (symlink escape → `400 bad_path`). Excluded paths (`scan.exclude`) and `.git/` are `404`.
- Raw responses (`/api/file`, `/api/git/blob`, SVG thumbs) send `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`, so repo HTML/SVG can never run script in the app origin.
- Requests whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` get `403` (DNS rebinding). Write methods additionally require `Content-Type: application/json` and, when an `Origin` header is present, that it matches the host (CSRF).
- `--read-only`: all mutation methods, including plugin installation, rollback, removal, project enablement and saving model settings, return `403 read_only`. Rescan and the built-in image connection test are not mutations; both remain available.
- Git runs as `git -C <root> …` with fixed argument vectors (`--` before paths, revs validated as `WORKTREE`, 4–40 hex chars, or `HEAD`), `GIT_OPTIONAL_LOCKS=0`, and never with a shell. Git endpoints are enabled only when `git rev-parse --show-toplevel` canonicalises to the served root, so a served subdirectory of a larger checkout never reads paths outside it.

## CLI

Authoritative subcommands and flags are defined in `crates/repograph/src/cli.rs`. Global flags: `--config <file>`, `--catalog <file>`; `[PATH]` defaults to `.`; `--json` prints the matching [`api.ts`](api.ts) type. Classification work orders are CLI-only (except model re-homing via an enabled local judge plugin); `cleanup apply` requires `--yes` (exits `2` on dry run); `classify submit` and `sets propose` exit `0` if ≥ 1 written, `2` if none.
- `pending` excludes files with a pending suggestion. Assets lack an **effective** category (no accepted file category, no inherited set category and no matching rule), i.e. exactly the 「未分類」 files without a suggestion; docs lack an accepted category **or** maturity (a doc rule stays a clue). By default both scopes cover exactly the coverage population (assets: every non-noise media file in any zone role; docs: every indexed doc), so the gallery's 未分類 count, `classify status` and an unfiltered `pending` agree; `--roles` narrows explicitly. Sort by path before offset/limit; `remaining` is the matching count after this page.
- The batch gives the scoped taxonomy in parent-before-child order (`id`, `label`, `note`), tags and plain guide text. Without a usable project guide, it includes the [generic classification guide](../crates/repograph-core/guides/classification.md). If this scope has no tree, it includes the generic guide before any project instructions: draft the tree for human review first. A project with both a tree and guide keeps its guide unchanged. Each item gives path, kind, ext, zone/role, size, dimensions, unit, rule category, ≤ 8 sibling names and ≤ 5 inbound source lines (`from`, one-based `line`, `text` trimmed to ≤ 300 characters, `match` = `exact` or `via_dir`). Direct references from indexed Markdown documents come first; `repograph refs` gives the full reference list. Only indexed Markdown has an `excerpt` (title, headings and first ~1,500 characters); binary content is not parsed.
- Return each work order's `path` **and its original `sha256`** with the judgment. Do not hash the path again to prepare a submission. `submit` compares each claim to the current file. If they differ, it does not touch that record and lists the path in `requeued`: claim a fresh work order and re-read the content; never attach the new hash to the old answer. A missing hash is an invalid submission, not permission to use the current version.
- `submit` validates each item: indexed path with a classification scope; any non-null category exists in that scope's tree; tags belong to the vocabulary if declared; maturity is a doc value; nonblank reason and finite confidence in `[0,1]`. The suggestion's `reason` should cite the document path, line and evidence behind the judgment. Docs have no stored tags, so nonempty tag proposals apply to assets only. Materialise omitted category/maturity as `null`, tags as `[]` (no tag proposal), `needs_vision` as false, `by` from `--by`, `at` from the clock. In one catalog write replace only valid files' pending suggestions; never apply classifications on submission. Return `{ revision, written, requeued: [path], rejected: [{ path, error }] }`, also when none were written.
- `modules [--repo PATH] [--scope ID] [--docs] [--check] [--json]` prints nodes (files), edges with counts, cycles and violations (`ModuleGraph`); `--check` exits `1` when any boundary rule is broken. `impact <target> [--repo PATH] [--include-noise] [--json]` prints `Impact`. `drift [--repo PATH] [--doc PATH] [--json]` runs the drift job once and prints `DriftReport`. Like `refs`, they read only valid extractor caches.

`repograph tree` output rules (target: ≤ 500 lines on a repo of ~8k files):

- Header line: repo name, total size, file count. One block per zone in config order with `role · agent_policy`, size, file count and description.
- Zones with role `ephemeral` or policy `ignore_by_default`, and noise dirs, print one summary line (`… hidden: 1.7 GB · 2,699 files`) unless `--include-noise`.
- Inside a directory: subdirectories first; a directory whose files are mostly media collapses to one line with counts by extension and size (`ui-kit/  143 files · 96 MB · 120 png, 23 jpg`); docs and code files list by name up to 12 per directory, then `… +N more (ext counts)`.
- `--depth` defaults to 3 below each zone root.

