# Repograph contract

Shared by the Rust backend (`crates/`, Cargo workspace) and the web UI (`web/`). JSON shapes live in [`api.ts`](api.ts); this file holds endpoints, semantics and rules. Product choices: [`../DECISIONS.md`](../DECISIONS.md).

## Layout

| Path | Owner | Contents |
|---|---|---|
| `Cargo.toml` (workspace), `crates/*` | backend | see Module boundaries |
| `web/` | UI | React + TypeScript app; `web/dist/` is the build output embedded into the binary |
| `contract/` | main | this file and `api.ts` (UI imports types via the `@contract` alias) |
| `packs/` | backend | built-in, opt-in TOML packs embedded as data |
| `presets/` | main | external project configs and guides, e.g. `presets/rogue-rpg/repograph.toml` and `presets/rogue-rpg/GUIDE.md` |

- The binary embeds `web/dist/` (rust-embed, `allow_missing`); without a UI build it serves a plain page saying the UI is not built.
- Dev: backend on `127.0.0.1:7878`; `cd web && npm run dev` serves on 5173 and proxies `/api` to 7878.

## Module boundaries

Low coupling is a product requirement: each part must be changeable without touching the others. Boundaries are enforced by the compiler (crates) and by lint (web), not by convention.

Rust workspace — dependencies point down only:

| Crate | Owns | May depend on | Must not depend on |
|---|---|---|---|
| `crates/repograph` (bin) | CLI parsing and command output, `serve` startup | core, server | — |
| `crates/repograph-server` | Axum router, one module per endpoint group, security layer (host check, path guard, CSP, read-only), embedded UI | core | clap |
| `crates/repograph-core` | engine: config and inference, scan, reference extraction/resolution/index, hygiene, taxonomy and classification, units, catalog, git, thumbnails, serde DTOs mirroring `api.ts` | std + data crates | axum, tokio runtime setup, clap, anything HTTP |

- Core modules talk through `pub` functions and DTOs, not each other's internals; `refs` does not know about `hygiene`, `hygiene` consumes `refs::index` through its public API.
- One concern per file; a file growing past ~400 lines is split. Tests sit next to the module they cover; HTTP behaviour is tested in `repograph-server/tests`.

Web (`web/src/`):

| Folder | Owns | May import |
|---|---|---|
| `app/` | shell, view registry (lazy feature screens), providers, composition (e.g. review drawer into assets) | everything below |
| `routes/` | view names, typed URL builders and the hash parser — no components | `@contract` types only |
| `api/` | the only code that knows endpoints: client interface, fetch + mock implementations, observable query state and hooks, scan generation | `@contract` |
| `design/` | tokens, themes, fonts, primitives (buttons, tags, size bars, stamp, dialog) | nothing project-specific |
| `shared/` | cross-feature building blocks (file preview, media viewer, refs list, markdown) that take link/annotation policy from their caller | `api`, `design`, `routes` |
| `features/<name>/` | one folder per view or panel (overview, tree, assets, review, docs, git, hygiene), with its own components, hooks, URL-state helpers and styles | `api`, `design`, `shared`, `routes`; never another feature, never `app` |

- Dependencies point down only: nothing imports `app`; `routes` sits below features so navigation never creates an `app ↔ features` cycle. Adding a view = one feature folder + one registry line + one route name.
- `@contract` type-only imports are allowed in every layer; runtime calls to the backend live only in `api`.
- Styles: tokens in `design/`, every feature imports its own stylesheet and scopes its selectors under its root; no feature rules in a global or shared stylesheet.
- `npm run lint` enforces these rules for static imports, `import type`, re-exports, dynamic `import()`, `import.meta.glob` and CSS `@import` after resolving aliases, with allow/deny fixtures; it runs with `typecheck`.

## Scan model

- Walk the repo once at startup (parallel), in the background; the server listens immediately. `.gitignore` is NOT honoured: ignored files must be visible; every file gets `git: tracked | untracked | ignored` from `git ls-files`.
- `scan.exclude`: names or repo-relative prefixes skipped entirely (default `.git`, `node_modules`, `target`, `__pycache__`, `.venv`).
- Noise: dirs named in `scan.noise_dirs` (default `dist`, `build`, `.next`, `.cache`, `.turbo`, `coverage`), files matching `scan.noise_files` globs (default `*.pyc`, `*.md5`, `.DS_Store`), and anything in an `ephemeral` or `ignore_by_default` zone have `noise: true`. Noise stays indexed; tree and gallery hide it by default. See References for hygiene headline counts.
- Data endpoints wait only for the **first** scan (up to 30 s, then `503 scanning`). `/api/meta` never waits. `POST /api/rescan` re-walks the repo and restarts hygiene; allowed in read-only mode because it writes nothing to the repo.
- **External changes:** the server watches the repo (OS file notifications, debounced ~1 s; excluded paths, `.git/` and `.repograph/` ignored) and rescans by itself when files are added, removed, renamed or modified. A rescan builds a new index in the background while every endpoint keeps answering from the previous one, then swaps atomically and increments `ScanStatus.version`. Clients compare `version` to refetch once, in place: they never replace the current page with a full-screen loading state after the first index exists. No incremental parsing: a rescan is a full walk.
- `scan.completed_at` is the UTC timestamp of the latest successful index publication. It is `null` before the first success and does not change during a scan or on failure.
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
- Inference makes each top-level directory a zone (`inferred: true`). Role by name: `docs`/`doc` → canonical + read_first; `archive*`/`old` → archive + ignore_by_default; names in `infer.ephemeral_dirs` (default `tmp`, `temp`, `.cache`, `dist`, `build`, `out`) → ephemeral + ignore_by_default; `tools`/`scripts`/`bin` → tool + read_on_demand; `src`/`app`/`lib`/`packages` or a dir containing an `infer.code_markers` file (default `package.json`, `Cargo.toml`) → code + write_here; media-majority dirs → production + read_on_demand; everything else → experiment + read_on_demand. Root-level files form zone `root` (canonical, read_first).
- **With a config, inference still fills the gaps:** after every scan, each top-level directory that no configured zone path touches (neither the directory itself, an ancestor, nor anything below it), and the root-level files no configured zone owns, get inferred zones by the same rules (`inferred: true`; an id taken by a configured zone gets a `-` suffix). Configured zones always win, so a directory created tomorrow appears in the gallery, coverage and `classify pending` at the next scan without editing the config.
- A zone describes **where** a file lives; `canonical` means 「正式文件區」, not that the document is settled or ready to use.

## Config layering and packs

`<repo>/repograph.toml` or `--config <file>` (source `external`) configures the project. With neither, infer zones and enable **no packs**. The trunk has no project-, engine-, platform- or workflow-specific rules; customisation is TOML data, never commands or executable plugins.

1. Apply trunk defaults, the packs in top-level `use = [...]` order, then the project file. Later scalar values win.
2. For an ordinary list, start with the project list **if present** (even `[]`), otherwise the trunk default. Append contributions from each enabled pack, in order, keeping the first occurrence of each distinct entry.
3. Merge id-keyed entries (zones, nodes within each taxonomy scope, tags, unit types, reference patterns, review fields) by id: a later layer replaces the **whole entry**. Order: entries the project file declares come first, in the project's order (a project entry that replaces a pack entry takes the project's slot); entries only packs declare follow, in pack order. So a project's own zones always lead the list and pack defaults never jump ahead of them. Duplicate ids within one declaration layer/scope are errors, not overrides.
4. Resolve pack name `N` in `<config directory>/packs/N.toml`, then `<repo>/.repograph/packs/N.toml`, then embedded `packs/N.toml`; first found wins. An unknown pack fails startup with its name. Names and ids are lowercase ASCII slugs (category paths below).

A pack accepts the project schema **except** `[project]` and `use`. Its `[pack]` table has `name`, `label`, `description`, `detect` (list of file markers), and optionally `pack_version` (1 or 2, default 1), `extends` (parent pack names, loaded first; cycles are errors) and `recommended_plugins` (plugin ids). Markers are alternatives: a basename matches anywhere, a marker containing `/` is a repo-relative path, and `*`/`?` glob a basename (e.g. `*.ipynb`). Only `init` uses them; it prints suggestions as comments, including the **commented** `# use = [...]` line. Opening a repo or generating a config never activates a detected pack, and `recommended_plugins` never installs or enables anything. `Meta.packs` lists only enabled packs (`name`, `label`, `description`, `recommended_plugins`).

`pack@2` adds, all as data:
- `[kinds]`: lowercase extension (no dot) → `FileKind`; packs apply in `use` order, the project file last. Without an override, the extension decides; only files whose extension gives no answer are sniffed from an 8 KiB header (magic bytes). An explicit `other` is never overridden by sniffing.
- `[[families]]`: `id`, `label`, `pattern` (regex; the first capture group is the family key). Files sharing a key form a logical family of at least two members; P0 exposes them to the trunk only and does not change asset sets.
- `[[references.resolvers]]`, each tied to a reference pattern via `pattern`: `json_aliases` (`file`, JSON `pointer`, optional `base_pointer`, `suffixes`), `manifest_name` (`file`, `pointer` naming a package), `sidecar_key` (`sidecar`, `key`) and `file_stem` (`extension`). `[[references.patterns]].try` lists candidate targets containing `{path}`; a leading `/` is repo-relative, otherwise relative to the source file.
- `cleanup.sidecars` templates may use `{stem}` (path without its last extension) as well as `{path}`.

Private keys: a file whose header is a PEM private key, or a PEM container with a private-key section anywhere within 2 MiB (larger PEM containers count as keys), stays listed but its content is never read into excerpts, references, documents, previews, work orders, `/api/git/blob` or `/api/git/diff`.

**Built-in packs (opt-in only):** [Godot references and sidecars](../packs/godot.toml), [web public directories](../packs/web-public.toml), [Steam disclosure field](../packs/steam-ai.toml), [OMP work units](../packs/omp-tasks.toml), plus 12 `pack@2` packs for other repository types (`ai-ml-research`, `backend-api-iac`, `creative-3d-media`, `dbt-sql`, `docs-knowledge`, `embedded-kicad`, `frontend-design-system`, `gitops-k8s`, `mobile-crossplatform`, `oss-sdk-compliance`, `polyglot-monorepo`, `unity`). The same mechanisms are available in a project file without a pack.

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
- A new id segment is the lowercase ASCII slug of the label, or `cat-` + 8 hex digits for labels without an ASCII slug. Add `-2`, `-3`, … to avoid sibling collisions. Rename/note keep the id. Reparent preserves the last segment, rewriting the prefix throughout the subtree: file, planned and set categories, pending file suggestions, and asset rule targets follow. A proposed set's category is its suggestion. Delete moves references to the parent; for a top-level node categories and file suggestions become `null` and its asset rules are dropped.
- `POST /api/assets/move` is the one write behind drag-and-drop and 「移到…」: files get a `human` category and their suggestion is cleared; sets get the category, proposed sets are confirmed. `TaxCreateInput.paths/sets` does the same into the new node within the create step.
- **Undo:** before every HTTP write that changes the catalog or config (except `/api/classify/submit`), the server keeps the previous config text and catalog bytes plus the revision the write produced, last 50 steps in memory. `POST /api/undo` restores the latest step atomically (config + catalog, then reload) only if the current catalog revision and config text still equal what that write produced; otherwise `409 conflict` (nothing is changed). No redo.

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

`GET /api/plugins` 回 `PluginList`，含內建規則包的實際啟用狀態；`GET /api/plugins/{id}` 回 `PluginDetail`。列表和詳情只讀資料，不啟動外掛。`POST /api/plugins` 接受 `PluginInstallInput`（使用者選的絕對路徑），回 `201 PluginDetail`；新安裝預設全部專案關閉。`PUT /api/plugins/{id}/enabled` 接受 `PluginEnableInput`、`POST /api/plugins/{id}/rollback` 接受 `PluginRevision`，兩者皆回新詳情。`revision` 必須是人剛查看的版本，過期回 `409`；反向設定開關即可復原。停用、換版、`DELETE /api/plugins/{id}`（回 `{id}`）都會撤回正在使用的權限；其他服務執行中的外掛也會檢查授權，儲存建議前再鎖定確認。管理及模型設定寫入均受同源、JSON 與唯讀保護。

舊 `~/.config/repograph/tools.toml` 始終只讀，不必轉換。每筆 `[tools.ID]`（絕對 `path`、選填 `timeout_ms`）視為已安裝且預設啟用，能按專案停用；不能從控制台覆寫或移除這份登記。`source: "local_registration"` 的空權限清單表示原登記沒有揭露，不表示不讀資料或不收費。登記格式錯誤以 `warning` 說明，不擋住其他已安裝外掛。

判讀名單 `GET /api/tools` 只含本專案啟用的判讀外掛。`GET /api/tools/{id}`、`GET …/models`、`GET|PUT …/config`、`POST …/test` 分別呼叫 `describe`、`models`、`config get|set`、`test --image FILE`。沿用 `JudgeTool*` 型別、模型主備順序與 `expected_order`（存檔與復原都檢查）；測試只傳內建圖。程式每次呼叫只收一份 JSON，最多回 1 MiB，預設時限 15 秒，可設 `timeout_ms = 100…120000`。超時、退出失敗、回答不完整會中止該次子程序（`504` 或 `502`）；`last_result` 保留本服務最近一次的結果、時間、原因與處理方式，不傳回原始診斷或金鑰。

Linux 使用 bubblewrap，缺少隔離環境時不執行外掛。資料夾安裝的程式只能取得自己的唯讀套件、執行環境、專屬設定，以及該次功能提供的資料；僅 `config set` 可寫專屬設定。重新歸位還須有讀取用途。程式沒有主機網路；有連線用途時，透過 `HTTPS_PROXY`，只准以 `CONNECT` 連到所列網域的公開位址、443 埠，不准連本機或內網。`describe`、`config get` 不開放連線。費用說明不是扣款上限。本機舊登記則沿用原本信任的個人環境與網路（包括本機模型）；主機檔案唯讀，只有儲存設定時開放本機判讀設定目錄，登記檔仍唯讀。

**執行期（P0）。** 已安裝的外掛資料夾由監管器啟動：先送 `handshake`（`protocol_version: 1`、必要與選填能力），再依入口送 NDJSON 請求（`extract_batch`、`run_checks`、`plan_action`、`render_preview`、`inspect_target`、`stage_import`），每個請求帶 `source: {"kind":"worktree_file"}`；之後加入 Git 歷史版本來源時只新增 `kind`，線上格式不變。沙箱一律是 bubblewrap：專案唯讀掛在 `/repo`（需 `project_readonly`），每次執行一個專案外的暫存區（需 `stage_write`），外掛包唯讀，系統只提供 `/usr/bin/env`、`sh` 和已宣告且在專案外解析的 `exec` 程式；`exec` 在 PATH 上解析時略過相對路徑與專案內目錄，使用者可在本機為每個外掛、每個程式設定覆寫路徑，設了卻失效時報錯不退回 PATH。P0 支援單檔或依賴系統函式庫的程式，啟動失敗時說明修復方式，絕不在沙箱外執行。每次執行是獨立的行程群組，逾時（`timeout_ms`）、取消或主程式結束都會結束整個群組。同一外掛連續 3 次崩潰或回應異常就暫停 60 秒，成功一次歸零；狀態存在外掛庫 `runtime/<id>/breaker.json`，命令列與伺服器共用。

**缺少的程式（P1）。** 宣告的 `exec` 程式在 PATH 找不到、也沒有設覆寫路徑時，外掛照常啟動，只是沙箱裡沒有那個程式；外掛自行略過相關工作，主程式把缺少的程式名稱回報在 `missing_tools`（`repograph check` 的 JSON 與 `/api/hygiene/checks` 都有）。覆寫路徑失效仍然報錯。`PluginDetail.programs` 逐一列出外掛宣告的程式：`path` 是目前會用的執行檔（覆寫路徑或 PATH 找到的；覆寫失效時仍顯示該路徑），`custom` 表示有覆寫，`problem` 是找不到或覆寫失效時的說明與修復方式。`PUT /api/plugins/{id}/programs/{name}`（`PluginProgramInput`，專案外可執行檔的絕對路徑）設定覆寫、`DELETE` 同一路徑清除，兩者都回新詳情；覆寫存在本機、所有專案共用，移除外掛時一併刪除。桌面版的選資料夾與選程式都用系統對話框，只開放給目前可寫入的專案頁。

**健檢外掛（`check@1`，P1）。** `GET /api/hygiene/checks` 回傳 `PluginChecks`：本專案每個已啟用的 `check` 外掛各一筆 `PluginCheck`（`state`、`findings`、`error`、`missing_tools`）。結果跟著掃描版本：每次掃描後第一次讀取時才在背景執行，範圍是所有非雜訊、非 `.repograph` 的檔案（每批 128 個 `scope_paths`）；停用或換版的外掛立即撤下結果。`/api/meta` 的 `checks` 列出已啟用的健檢外掛（`plugins`，`id:revision`）、是否仍在執行（`running`）與完成次數（`finished`），網頁只在 `plugins` 不為空時讀取這個端點，並在 `finished` 或 `plugins` 改變時重新整理。

**內文擷取與內文搜尋（`extractor@1`，P1）。** 本專案每個已啟用的 `extractor` 外掛，在每次掃描後由第一次讀取 `/api/meta` 或 `/api/docs/content` 在背景啟動：範圍是副檔名在外掛 `extensions`、大小不超過 `max_file_mb` 的非雜訊、非 `.repograph` 檔案；每個檔案以內容指紋查派生快取 `<cache_dir>/derived/<外掛>/<revision>/<sha256>.json`（外掛回傳的整筆項目，沒有回傳的檔案記為 `null`），沒有快取的才送 `extract_batch`（每批 16 個、每批一個行程），每批完成就寫入快取並加入搜尋。某批失敗只略過那一批；斷路器開啟就停到下次掃描。停用或換版的外掛立即撤下它的內文。`/api/meta` 的 `extracts`（`plugins`、`running`、`finished`）同健檢，`finished` 每完成一批加一，網頁據此重新查詢。`GET /api/docs/content?q=` 回傳 `DocContent`：Markdown 文件的完整原文，加上外掛擷取的 `text_excerpt`（同一路徑以 Markdown 為準），以空白分詞、每個詞都要出現在標題、路徑或內文（ASCII 不分大小寫），依「全部詞在標題 → 其餘在路徑 → 整句出現在內文 → 詞分散在內文」排序，最多 20 筆；`snippet` 是第一個詞前後的原文（空白壓成一格，截斷處加 `…`），`source` 是擷取外掛名稱，Markdown 為 `null`。

**摘要卡（`panel@1`，P1）。** `/api/meta` 的 `panels` 列出本專案已啟用的摘要卡外掛（`id`、`revision`、`title`、`icon`、可掛載位置 `mounts`、副檔名 `extensions`，空清單代表所有檔案），網頁只在目前檔案的副檔名與位置相符時才呼叫 `GET /api/panels?path=&mount=`；沒有相符外掛時回 `{"panels":[]}`，不啟動任何外掛。每個相符外掛各回一張 `PanelCard`，同時執行、互不拖累：先以 `<cache_dir>/derived/<外掛>/<revision>/panel-<mount>-<sha256>.json` 查快取，沒有才送 `inspect_target`（`path`、`mount`）。外掛只能回 `title` 與至少一個 `blocks`，每個區塊的 `kind` 決定格式：`kv` 為 `[標籤, 純量]`、`tree` 與 `badge_list` 為文字、`file_links` 為專案相對路徑、`metric_bar` 為 `[標籤, 值, 上限]`（`0 ≤ 值 ≤ 上限`、上限大於 0）、`table` 為 `columns` 文字加上與欄數等寬的純量 `rows`；不合格整張卡視為外掛回應異常。失敗的外掛只把自己那張卡變成 `state: "error"` 與錯誤說明，其他卡照常顯示；成功結果才寫入快取。外掛停用或換版時，網頁依 `panels` 的 `id:revision` 改變重新讀取。

**逐頁預覽（`previewer@1`，P1）。** `/api/meta` 的 `previewers` 列出本專案已啟用、能用主幹支援模式（`paged_frames`、`raster_frame`、`table_grid`）預覽的外掛（`id`、`revision`、`extensions`、`modes`）；網頁只在目前檔案的副檔名相符時才呼叫 `GET /api/preview?path=&page=`（`page` 從 1 起算，預設 1）。依外掛 `id` 排序取第一個相符的外掛，模式依 `paged_frames` → `raster_frame` → `table_grid` 選第一個它宣告的，送 `render_preview`（`path`、`mode`、`page`、`width: 1024`）。圖片模式外掛回暫存區內的 `artifact_file`（PNG／JPEG／WebP、16 MiB 內）與 `width`、`height`，可另附 `page_count`；`table_grid` 只回 `columns` 與純量 `rows`、不得附圖。不合格的回覆、外掛失敗或超出頁數都是 `502`。每頁的 `PreviewPage` 與圖片以 `<cache_dir>/derived/<外掛>/<revision>/preview-<sha256>-<page>-1024.{json,img}` 快取；`frame` 為 `<revision>-<sha256>-<page>`，圖片由 `GET /api/preview/frame?path=&page=&v=<frame>` 提供，內容不變所以標記為永久快取。網頁在專案結構的檔案預覽以這個預覽取代內建預覽，可用上一頁、下一頁按鈕與方向鍵翻頁，新頁畫好之前保留舊頁。

**交易引擎。** `file_action`／`importer` 的外掛只寫暫存區並回傳 `operations`（`replace`／`create`／`delete_to_trash`，`replace` 與 `delete_to_trash` 必須附 `expected_from_sha`）；主程式把暫存路徑轉成暫存區內的相對路徑，拒絕 `..`、跑出暫存區與符號連結，再交給 `TxEngine`：取得 `.repograph/tx.lock`、逐檔核對前像、先備份原檔與配對附屬檔、寫入 `.repograph/tx/<批次>/journal.json`（`pending`），再以原子改名逐檔替換，完成後改為 `applied`。伺服器啟動與每次取得交易鎖時，會把中斷的 `pending` 批次逆序還原。復原（`repograph tx undo <批次>`）只在每個目標仍是當時寫入的內容時才進行，否則整批拒絕、保留較新的版本。唯讀模式只允許乾跑。清理籃與回收區共用同一把交易鎖，格式與行為不變。

**改檔與匯入（`file_action@1`、`importer@1`，P1）。** `/api/meta` 的 `file_actions` 列出本專案已啟用外掛的每個動作（`plugin`、`revision`、`id`、`label`、`extensions`、`multi_select`），`importers` 列出已啟用的匯入外掛（`plugin`、`revision`、`label`）；唯讀模式網頁不顯示這些按鈕。兩者都先乾跑：`POST /api/actions/plan`（`FileActionInput`）送 `plan_action`；`POST /api/imports/plan`（`ImportInput`，`source` 是外部資料夾的絕對路徑，唯讀掛在沙箱 `/source`，`dest` 是專案內的資料夾）送 `stage_import`，同名同內容的檔案略過、同名不同內容以 `replace` 取代並附前像。兩者都回 `ChangePlan`：外掛的 `summary`、略過數 `skipped`、逐檔 `PlannedFile`（`op`、前後大小、`derived_from`）；文字檔取代時 `diff` 是三行上下文的統一差異（單檔 512 KiB 內，超過 400 行截斷並標 `truncated`）。有變更時 `plan_id` 指向保留的暫存區（記憶體內最多 8 份、15 分鐘），沒有變更時為 `null`、什麼都不保留。`POST /api/plans/{id}/apply` 只提交這份暫存區，回 `AppliedChange`（`batch_id`、`label`、`files`），日誌記下 `label` 與 `created`，完成後重新掃描；預覽過期或不存在回 `404`，目標檔案在預覽後被改過回 `409`。`DELETE /api/plans/{id}` 丟棄暫存區。`GET /api/tx?path=` 回最近一次改過這個檔案、尚未復原、且檔案仍是當時內容的 `ChangeBatch`，否則 `null`；`POST /api/tx/{id}/undo` 整批復原並重新掃描，條件同命令列。外掛回報的 `tool_missing`、`invalid_source` 回 `422`，`quota_exceeded` 回 `413`。

命令列 `repograph extract|check <外掛> [路徑…]`、`repograph action <外掛> <路徑…> [--dry-run]`、`repograph preview <外掛> <路徑> [--page N] [--out 圖檔]`、`repograph import <外掛> <來源資料夾> <專案內目的資料夾> [--dry-run]`、`repograph tx undo <批次>` 都接受 `--repo`、`--config`、`--catalog`、`--read-only`、`--json`；`preview` 回 `PreviewPage` 加上 `image`（有 `--out` 且為圖片模式時寫入的路徑，否則 `null`），`import` 與 `action` 同樣回摘要、`operations` 與 `batch_id`（乾跑或沒有變更時為 `null`）。結束碼：0 成功、2 參數或格式錯誤、3 唯讀或未授權、4 前像或復原衝突、5 外掛崩潰／逾時／回應異常、6 `check` 有達到 `--severity`（預設 `error`）的診斷。

### 重新歸位

CLI 和桌面啟動參數 `--judge ID` 只從已啟用的判讀外掛中選擇，不接受路徑或命令。不指定時，依識別碼排序，在人開始工作時從 `describe.capabilities` 找出第一個支援 `rehome` 者；單純開專案不探測程式。無候選回 `501`，同時只許一份工作（`409`）。`POST /api/judge/rehome` 回 `202 JudgeJob`，`GET /api/judge` 顯示進度及錯誤。

主程式對來源子樹中未成組的點陣圖製作縮圖。一次工作啟動一次 `rehome --image FILE`；每張圖在 stdin 寫一行 `JudgeRehomeItem`，該檔只含本張縮圖。stdout 必須回一行 `JudgeRehomeReply`，收到回答才換圖；各張單獨計時，結束時關閉 stdin。不給專案根路徑、伺服器網址或清冊。`suggest` 的信心須在 0–1 且理由不可空白。工作正常結束後，主程式只將信心 ≥ 0.8、仍未成組且內容指紋未變的項目一次存成待確認建議，不直接改分類；可用 `/api/undo` 一步復原。外掛不能指定其他寫入路徑、執行 Git 或刪除原檔。

### 單張素材的獨立複核

`judge@1` 版號與 `rehome` 命令不變。獨立複核是判讀器的離線 `run`／`apply`，不是 `rehome`：不讓模型看到原建議，分開回答類別和一句理由。結果檔新增選填的 `judgement_reason` 與 `judged_at`（單筆完成時間）；舊工具未提供就留空，不以紀錄的 `reason`（失敗原因）或整批時間代替。

`GET /api/assets` 保留原有的 `suggestion`，複核只加 `disagreement` 布林值，不附第二方明細。`GET /api/asset` 的 `meta.second_opinion` 為 `SecondOpinion`，只回與當前素材指紋及原建議時間相符者。待確認時第一方在 `suggestion`；兩方同類且第二方信心達門檻時，原建議完整移到 `second_opinion.accepted_first`，不再列入待辦。沒有第二方、換圖或換建議時不傳第二方。舊服務可能不傳清單標記。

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

Noise for hygiene headlines: a broken ref whose source is a noise path or sits in an `ephemeral` / `ignore_by_default` zone has `source_noise: true`; an orphan that is itself such a file has `noise: true`. Both stay in `Hygiene` lists (the UI hides them by default with a toggle), but `Health.broken_refs` and `Health.orphan_assets` count only non-noise entries, so third-party addons, task notes and build output never inflate the overview.

Format mismatches: during hygiene every media file's first bytes are checked against its extension (png, jpg/jpeg, webp, gif, glb, mp4/m4v/mov, wav, ogg); a contradiction becomes a `FormatMismatch` (e.g. a JPEG named `.png`). Engines and build tools pick importers by extension, so these files break pipelines silently. `noise` follows the orphan rule; `Health.format_mismatches` counts non-noise entries.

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
- **Folder proposals:** a writable server checks unowned, non-noise media at each completed index, after carrying moved records forward, and on later catalog revisions (sampled every two seconds, including external catalogs). Both structural clues are required in the **same** media leaf: `主體資料夾` and `資料夾內多為未命名或工具預設檔`. At least two free members and a strict majority with identity-less tool-default names (e.g. `Layer 0`, `Pasted Image`, `Untitled`) are required. Named collections, numbered slices alone, shared words and visual similarity do not qualify. Only free members of that folder are included, never namesakes elsewhere. These `proposed` sets use its basename, `by: "rule:subject-folder"`, `confidence: null`, and the members' common effective, known asset category, otherwise `null`. No file suggestions are accepted. All new sets for a pass are committed together, with carry-over on scans, outside the user undo stack. Read-only servers never write them.
- **Dismissing a folder proposal:** DELETE (or a PATCH removing enough members to dissolve the set) records its reviewed membership in the same undoable write, including if the rule's proposal was later confirmed. Catalog v3's optional `dismissed_folder_sets` is a sorted array of lowercase SHA-256 digests, omitted when empty; each hashes the lexicographically sorted UTF-8 member paths, each followed by a zero byte. The same membership stays dismissed after rescans, restarts, reordering, metadata edits or replacing image bytes at the same paths: it was the *grouping* the user rejected. A different membership (e.g. a new image) can be proposed again if it still has folder evidence. This memory does not prevent manual grouping.
- Roles are inferred at read time: model, audio and video follow media kind; image roles use filename words then the nearest informative directory. Only overrides are stored. Default cover and up to three other preview paths prioritize raster images, then role (concept, render, screenshot, image, wireframe, reference, texture, video, audio, model), then member order. An explicitly selected available cover wins.
- **Stacking gallery cards:** send the revision from drag start as `If-Match`. Two files create a confirmed set, target first, with the target's effective category. Its title is the common immediate folder's basename if it qualifies as a subject folder; otherwise it is the target filename without its final extension. A file and a set, in either direction, append the file to the set. For two sets the larger catalog membership wins (missing files count); on a tie the drop target wins. The winner keeps its identity, state, category, explicit cover and notes; the donor is removed and its members (including missing paths) and role overrides are appended in their original order. Explicitly dragged files move out of former sets as in manual creation; sets left with fewer than two dissolve. Self-drops and already-owned additions are rejected without writing. Successful stacking is one catalog write and one undo step; read-only and stale requests cannot change membership.
- Manual creation starts **confirmed**. Creating a set or adding members by PATCH moves those members out of other sets. A former cover or override is removed with its member; sets left with fewer than two members dissolve. DELETE dissolves only the grouping, never its files, file metadata or pending file suggestions. Creating a confirmed set or confirming it clears **all** its members' pending file suggestions in the same write. Confirmation optionally replaces the set category (`null` clears it). Explicit file categories are never overwritten.
- A planned item is `fulfilled` when a file exists at `target_path`; its card links to that file. Producing the file does not move the planned entry automatically.
- `[[review.fields]]` configures the drawer. Each entry has `id`, `label`, `type` (`bool` or `text`), `protects` (default false) and `protect_label` (defaults to `label`). `Meta.review_fields` describes the active fields; `AssetMeta.fields` and `AssetItem.fields` hold values by id. `AssetMetaPatch.fields` changes only its supplied keys; values must match the configured type, `null` deletes the key. Unmentioned values survive a patch; provenance still replaces as a whole.
- A human patch of `category` or `maturity` sets that field's source to `human`; `null` clears the stored value. Keep a pending suggestion only if it still proposes a difference. Accept copies its non-null category/maturity, setting the corresponding sources to `agent`, copies proposed asset tags, and clears the suggestion; it never erases an unproposed value. Dismiss only clears `suggestion`. A `needs_vision` flag, reason, confidence, submitter label and timestamp belong to the pending suggestion, not to an effective category.
- Accept/dismiss deduplicate paths and use at most **one catalog write** per request, with the same `If-Match`, no-op and read-only rules as patches. Accept skips absent paths, missing suggestions and categories no longer in the tree; dismissal can discard even a stale category. See HTTP API for result shapes.

## Cleanup

Two steps: the catalog's `cleanup: "to_clean"` marks the **basket**; applying moves basket files into the repo's **trash**, from which they can be restored or purged. Product rules: DECISIONS.md「清理與保護」.

- **Protection** (`ProtectReason`), evaluated on the current index: `used` (see References), `approved` (catalog status), `protected_zone` (role `canonical`, `production` or `code`), or `field:<id>` (an active `protects = true` review field is `true` or nonempty text; show its `protect_label`). `PATCH /api/catalog/asset` setting `cleanup: "to_clean"` on a protected file returns `422 protected` listing reasons; the bulk endpoint rejects it per path. A basket file that becomes protected shows `risk: "protected"` and is skipped on apply.
- **Risk** of a non-protected basket file is `review` when any holds: it has a `via_dir` or ephemeral-source inbound ref; it has duplicates and every one of them is also in the basket (applying would remove all copies, tracked or not); it is not tracked by git and has no duplicate outside the basket (purge is irreversible). Otherwise `safe` — e.g. a tracked file with no duplicates and no refs. `duplicates` still lists every peer, in the basket or not. `notes` explain the risk in user words, and always say whether git history keeps a copy.
- **Sidecars**: `[cleanup] sidecars = ["{path}.meta"]` declares templates (`[]` by default). Substitute the primary file's repo-relative path for `{path}`; existing sidecars move, restore and purge with it under the same path guard. A sidecar that is itself `used` or lies in a `canonical`/`production`/`code` zone protects its whole group (reasons reported on the primary path).
- **Apply** (`POST /api/cleanup/apply`): rescan first; for each item require: exists, sha256 equals the confirmed value, still in the basket, not protected — else `skipped` with the reason. Write `<batch-id>/manifest.json` (`TrashBatch`) before the first move, then move survivors with `rename` into `<repo>/.repograph/trash/<batch-id>/files/<original path>`; if any move fails, move the batch's already-moved files back and return `500` — files that cannot go back stay listed in the rewritten manifest (a stranded sidecar becomes its own restorable item) and an emptied batch directory is removed. Then rescan. Catalog entries stay untouched, so a restored file comes back still in the basket.
- **Trash** lives inside the repo on the same filesystem, so moves are atomic and instant. `.repograph/trash/.gitignore` contains `*`; the scan always excludes `.repograph/trash/`. Nothing else under the repo is written.
- **Restore** (`POST /api/trash/restore`): move files (and sidecars) back; skip `occupied` when the original path exists again, `missing_in_trash` when gone; rescan. `GET /api/trash` skips a batch directory whose manifest cannot be read (diagnostic on stderr) instead of failing the listing.
- **Purge** (`POST /api/trash/purge`): requires `confirm == batch_id`; deletes the batch directory permanently.
- **Log**: every apply/restore/purge appends `{"ts","action","batch_id","paths","bytes"}` to `cleanup-log.jsonl` beside the catalog file.
- Read-only mode refuses every cleanup and trash write (`403 read_only`); plan and trash listing stay readable.

## HTTP API

Base `http://127.0.0.1:<port>`; JSON responses use `Content-Type: application/json`. Query `path` values are repo-relative.

| Method | Path | Returns | Notes |
|---|---|---|---|
| GET | `/api/meta` | `Meta` | Never waits. `version` is the crate version; `build_commit` (short Git commit), `build_dirty` (whether the source tree had uncommitted changes), and `build_date` (UTC, `YYYY-MM-DD`) identify the executable. Unavailable Git information is `null`. |
| POST | `/api/rescan` | `Meta` | |
| GET | `/api/overview` | `Overview` | includes per-zone `cover` preview and `ephemeral_hotspots` |
| GET | `/api/tree?path=&include_noise=0` | `TreeResponse` | one level |
| GET | `/api/file?path=` | raw bytes | `Content-Type` from content magic bytes for media (extension only as fallback), HTTP Range, `ETag` |
| GET | `/api/thumb?path=&w=320` | image | see Thumbnails |
| GET | `/api/text?path=` | `TextFile` | `415` for binary files |
| GET | `/api/panels?path=&mount=` | `PanelList` | see 摘要卡; `mount` is `file_detail` / `review_drawer` / `unit_detail` / `overview`; `404` when the path is not an indexed file |
| GET | `/api/preview?path=&page=` | `PreviewPage` | see 逐頁預覽; `400` for page 0, `404` when no enabled previewer matches or the path is not an indexed file, `502` when the plugin fails |
| GET | `/api/preview/frame?path=&page=&v=` | image | the page image of `PreviewPage.frame`; `ETag`, `Cache-Control: private, max-age=31536000, immutable`; `404` for `table_grid` pages |
| GET | `/api/refs?path=` | `RefsResponse` | file or dir |
| GET | `/api/assets?…` | `AssetPage` | see filters |
| GET | `/api/asset?path=` | `AssetDetail` | |
| GET | `/api/sets?state=&q=` | `SetList` | state `proposed` or `confirmed`; substring of title, id, category or member path; ordered by title then id |
| GET | `/api/set?id=` | `SetDetail` | includes resolved cover, items with roles, and missing paths |
| GET | `/api/set/similar?id=&limit=24` | `SetSimilar` | ungrouped, non-noise matches: qualified subject-folder siblings (`same_folder`, nullable `distance`) first, then visual matches (`visual`), with `revision` (`If-Match` token); returns available results while indexing (`ready: false`) |
| GET | `/api/sets/folder?path=` | `FolderSetPreview` | ungrouped, non-noise media in the same folder as `path`, with `revision` (`If-Match` token) and `subject_folder` preselection hint |
| POST | `/api/sets` | `WriteResult<SetDetail>` | `SetCreateInput`, `201`; new confirmed set |
| POST | `/api/sets/stack` | `WriteResult<SetStackResult>` | `SetStackInput`: `source` (dragged card) and `target` (drop card), each either `{"path":"…"}` or `{"set":"…"}`; `item` is the surviving `{id,title,size}` |
| PATCH | `/api/set?id=` | `WriteResult<SetDetail \| null>` | `SetPatch`; `item: null` if removing members dissolved the target |
| POST | `/api/set/confirm?id=` | `WriteResult<SetDetail>` | `SetConfirmInput` (`{}` keeps the category); one catalog transaction |
| DELETE | `/api/set?id=` | `{ "revision": string }` | dissolves the set |
| GET | `/api/taxonomy` | `Taxonomy` | nested asset/doc trees, tags, guide availability and coverage |
| POST | `/api/taxonomy/assets` | `WriteResult<TaxNodeRef>` | `TaxCreateInput`, `201`; see Taxonomy editing |
| PATCH | `/api/taxonomy/assets?id=` | `WriteResult<TaxNodeRef>` | `TaxPatchInput`; rename, note, new parent |
| DELETE | `/api/taxonomy/assets?id=` | `WriteResult<TaxNodeRef \| null>` | subtree contents move to the parent |
| POST | `/api/assets/move` | `WriteResult<{ moved: number }>` | `MoveInput`; files and sets in one step |
| POST | `/api/undo` | `UndoResult` | undo the latest undoable write; `409` when none or changed elsewhere |
| POST | `/api/classify/submit?by=` | `ClassifySubmitResult` | `ClassifySubmission`; same rules as the CLI; not undoable |
| POST | `/api/judge/rehome` | `JudgeJob` | `RehomeInput`, `202`; see 重新歸位 |
| GET | `/api/judge` | `JudgeJob` | current or last job; `idle` when none |
| GET | `/api/catalog/planned` | `PlannedList` | |
| POST | `/api/catalog/planned` | `WriteResult<PlannedItem>` | body `PlannedInput`, `201` |
| PATCH | `/api/catalog/planned/:id` | `WriteResult<PlannedItem>` | body `PlannedPatch` |
| DELETE | `/api/catalog/planned/:id` | `{ "revision": string }` | |
| PATCH | `/api/catalog/asset?path=` | `WriteResult<AssetMeta>` | body `AssetMetaPatch`; creates the entry (status `unreviewed` unless the patch sets one) |
| PATCH | `/api/catalog/assets` | `WriteResult<BulkAssetResult>` | body `BulkAssetPatch`; one catalog write for many paths |
| PATCH | `/api/catalog/doc?path=` | `WriteResult<DocMeta>` | body `DocMetaPatch`; catalog only |
| POST | `/api/suggestions/accept` | `WriteResult<SuggestionAcceptResult>` | body `SuggestionPaths` (`{ paths: string[] }`); accepted paths and per-path skip reasons |
| POST | `/api/suggestions/dismiss` | `WriteResult<SuggestionDismissResult>` | same input; dismissed paths and per-path skip reasons |
| GET | `/api/cleanup/plan` | `CleanupPlan` | |
| POST | `/api/cleanup/apply` | `CleanupApplyResult` | body `CleanupApplyInput` |
| POST | `/api/actions/plan` | `ChangePlan` | body `FileActionInput`; see 改檔與匯入 |
| POST | `/api/imports/plan` | `ChangePlan` | body `ImportInput`; `404` when `source` is not an existing folder |
| POST | `/api/plans/{id}/apply` | `AppliedChange` | `404` when the plan expired, `409` when a target changed after the preview, `403` read-only |
| DELETE | `/api/plans/{id}` | `{ "plan_id": string }` | discards the staged plan |
| GET | `/api/tx?path=` | `ChangeBatch \| null` | latest applied batch whose write is still the file's content |
| POST | `/api/tx/{id}/undo` | `{ "batch_id": string }` | `409` when a target changed after the batch, `403` read-only |
| GET | `/api/trash` | `TrashList` | |
| POST | `/api/trash/restore` | `RestoreResult` | body `RestoreInput` |
| POST | `/api/trash/purge` | `{ "purged": string }` | body `PurgeInput` |
| GET | `/api/docs` | `DocList` | Full cross-feature document index; the document browser uses the shelves and page endpoints below. |
| GET | `/api/docs/shelves` | `DocShelves` | Counts by maturity, configured shelf names, latest title per root, up to five recent titles, and up to three recently updated settled documents with no replacement in `current`. Unit documents occupy their unit shelf; proposals do not change membership. |
| GET | `/api/docs/content?q=` | `DocContent` | see 內文擷取與內文搜尋 |
| GET | `/api/docs/page?scope=&id=&maturity=&page=` | `DocPage` | 50 documents per page: current settled documents, other settled documents, then remaining documents. Newest first within each group (path breaks ties). Returns filtered total and catalog revision. Page starts at 1. Scope is `all` (default), `uncategorized`, or `category` / `removed` / `unit` / `suggested` with its exact id. Category shelves list directly assigned documents only. Optional maturity includes `none` for unset. |
| GET | `/api/docs/suggestions?id=&maturity=` | `DocSuggestionPaths` | All paths in that exact unclassified proposal group and its revision, for a single revision-checked bulk decision; never includes documents with an effective category or a unit. |
| GET | `/api/doc?path=` | `DocDetail` | |
| GET | `/api/units` | `UnitList` | configured types and groups; no types → `types: []` |
| GET | `/api/unit?type=&id=` | `UnitDetail` | unit type id and repo-relative directory path; `linked_docs` contains distinct indexed documents outside the unit directly referenced by its manifest |
| POST | `/api/unit/move` | `WriteResult<{ id: string }>` | body `UnitMoveInput`, required `If-Match`; see Units |
| GET | `/api/hygiene` | `Hygiene` | |
| GET | `/api/hygiene/checks` | `PluginChecks` | see 健檢外掛 |
| GET | `/api/git/summary` | `GitSummary` | `501 git_unavailable` when not a git repo, or when the served root is not exactly the git worktree root |
| GET | `/api/git/status` | `GitStatus` | |
| GET | `/api/git/log?limit=50&skip=0&path=` | `GitLog` | limit ≤ 200; `path` limits to a file or dir |
| GET | `/api/git/commit?sha=` | `CommitDetail` | |
| GET | `/api/git/diff?path=&rev=WORKTREE` | `FileDiff` | `rev` = `WORKTREE` (vs HEAD) or a sha (vs first parent) |
| GET | `/api/git/blob?rev=&path=` | raw bytes | `git show rev:path`; same headers as `/api/file` |
| GET | anything else | embedded UI | unknown non-`/api` paths serve `index.html` |

`/api/assets` query (all optional; comma lists on `kind`, `zone`, `status`, `category`, `ref`, `cleanup`):

- `kind` (MediaKind), `zone`, `status` (EffectiveStatus; `planned` matches nothing — use `/api/catalog/planned`).
- `category=building` matches `building` and `building/…`, never `buildings`. `category=_none` matches a **null effective category**, not an unknown id. `suggested=1` independently requires a pending suggestion; suggestions do not change category matching.
- `suggestion=building/tower` selects proposed categories in that subtree; `suggestion=_none` selects null proposals (e.g. 需看圖). Without collapse it tests file suggestions only. In collapse mode it tests **only the set's own proposed category** or an ungrouped file's suggestion. `TaxNode.suggested` links to `sets=collapse&suggestion=<id>`.
- `sets=collapse`: apply member filters, then return the resolved cover once if **any** member matches. The cover's fields still describe the cover (it need not match). Sort by the representative, then paginate; `total` counts each matching set once and each matching ungrouped file once. `suggested=1` includes only proposed sets and ungrouped files with suggestions; confirmed sets and their members never appear in the collapsed queue. Omit `sets` to keep per-file rows, filters and totals; each row still carries its own `set` reference or `null`.
- `tag=equipment,pickable`: exact tag ids; a file must carry **every** listed tag (AND). Combines with every other filter (e.g. `category=props&tag=pickable`).
- `ref` (`referenced` = used, `orphan` = not used, `duplicate`), `cleanup` (`to_clean` / `to_archive` / `any`), `include_noise` (HTTP default `1`; the gallery initially requests `0`).
- `q` (case-insensitive substring over path, category, tags, review_note), `sort` (`path` / `size` / `mtime` / `inbound`, prefix `-` for desc; default `path`), `offset` (default 0), `limit` (default 120, max 500).
- `orphan_class` (`silent` = no reference, `indirect` = only directory or ephemeral references) filters before pagination. In `sets=collapse` a set qualifies through its matching files, even if its cover is referenced.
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

### Errors

`ApiError` with: `400 bad_request`, `400 bad_path`, `404 not_found`, `403 read_only`, `409 conflict`, `422 protected`, `422 tool_missing`, `422 invalid_source`, `413 quota_exceeded`, `503 scanning`, `501 git_unavailable`, `500 internal`.

### Security

- Bind `127.0.0.1` only (flag `--host` exists but warns on non-loopback).
- Every `path`: reject absolute paths, backslashes, NUL, and `..` segments that leave the root (`400 bad_path`); resolve under the root, canonicalise, and reject if the canonical path is outside the canonical root (symlink escape → `400 bad_path`). Excluded paths (`scan.exclude`) and `.git/` are `404`.
- Raw responses (`/api/file`, `/api/git/blob`, SVG thumbs) send `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`, so repo HTML/SVG can never run script in the app origin.
- Requests whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` get `403` (DNS rebinding). Write methods additionally require `Content-Type: application/json` and, when an `Origin` header is present, that it matches the host (CSRF).
- `--read-only`: all mutation methods, including plugin installation, rollback, removal, project enablement and saving model settings, return `403 read_only`. Rescan and the built-in image connection test are not mutations; both remain available.
- Git runs as `git -C <root> …` with fixed argument vectors (`--` before paths, revs validated as `WORKTREE`, 4–40 hex chars, or `HEAD`), `GIT_OPTIONAL_LOCKS=0`, and never with a shell. Git endpoints are enabled only when `git rev-parse --show-toplevel` canonicalises to the served root, so a served subdirectory of a larger checkout never reads paths outside it.

## CLI

Global flags on every command: `--config <file>`, `--catalog <file>`. `[PATH]` defaults to the current directory. `--json` prints the matching `api.ts` type; human output is plain text without color when stdout is not a TTY.

| Command | Behaviour |
|---|---|
| `repograph serve [PATH] [--port 7878] [--host 127.0.0.1] [--read-only] [--no-open] [--judge PLUGIN_ID]` | Starts the server and optionally selects an already-enabled judge plugin by ID. |
| `repograph tree [PATH] [--zone ID] [--depth N] [--include-noise] [--json]` | Low-noise outline for agents (below). `--json`: `CliTree`. |
| `repograph refs TARGET [--repo PATH] [--json]` | Inbound and outbound refs for a file or dir (`RefsResponse`). Human output groups inbound by match kind, `from:line  raw`. Exit 1 when TARGET does not exist and has no inbound refs. |
| `repograph hygiene [PATH] [--json] [--top N]` | Waits for hashing; prints hotspots, duplicate groups, orphans, broken refs, naming. `--json`: `Hygiene`. |
| `repograph catalog list [PATH] [--status S] [--json]` | Planned items, catalogued assets and docs (`CatalogListing`). With a status filter, the docs map is empty. |
| `repograph catalog add [PATH] --title T --target P [--category C] [--priority high\|normal\|low] [--prompt TEXT] [--used-in TEXT]` | Adds a planned item; prints its id. |
| `repograph catalog set-status [PATH] <asset-path\|planned-id> <status> [--note TEXT]` | Updates status (and review note). |
| `repograph init [PATH] [--print]` | Writes the inferred config (refuses to overwrite), or prints it. Detected pack names are commented suggestions, not an active `use` list. |
| `repograph cleanup plan [PATH] [--json]` | Prints the basket with risk, reasons and notes (`CleanupPlan`). |
| `repograph cleanup apply [PATH] [--reason TEXT] [--yes]` | Without `--yes` prints what would move and exits 2 (dry run); with it, applies the current plan's non-protected items (`CleanupApplyResult`). |
| `repograph trash list [PATH] [--json]` / `trash restore [PATH] <batch-id> [paths…]` / `trash purge [PATH] <batch-id> --confirm <batch-id>` | Trash management with the same rules as HTTP. |
| `repograph classify pending [PATH] --scope assets\|docs [--roles ROLE,…] [--limit 40] [--offset 0] --json` | One `ClassifyBatch`: scoped flat tree, tag vocabulary, guide text, remaining count and paged file clues (including `sha256`). Without `--json`, prints each hash and path. |
| `repograph classify submit [PATH] --by LABEL < ClassifySubmission.json` | Requires the work order's `sha256` per item. Prints `ClassifySubmitResult` with written count, paths to judge again and invalid rows. Exit 0 if ≥ 1 written, 2 if none. |
| `repograph classify judge [PATH] --expected REV --threshold F` | Reads an array of `{path,suggested,sha256,suggestion_at,category,provider,model,confidence,reason?,judged_at?}`. The runner backs up the expected revision first. Rechecks the pending suggestion and live content under the catalog lock, records a distinct opinion, and accepts only matching categories at or above `F`. Same per-item result as submit. |
| `repograph classify accept [PATH] (--all \| PATHS…) [--scope assets\|docs] [--min-confidence F]` | Human-run bulk accept: same per-path rules and one catalog transaction as HTTP, restricted to named/all paths and optional scope/confidence floor. |
| `repograph classify status [PATH] --json` | `ClassifyStatus`: coverage of files in each ticket scope, plus `oversized: string[]` (distinct oversized leaf ids across both scopes; empty when disabled). No write. |
| `repograph sets candidates [PATH] [--include-noise] --json` | `SetCandidateBatch`: asset taxonomy, guide and clusters of ungrouped media with structural or visual clues. Defaults to the same non-noise population as `/api/assets?include_noise=0`; `--include-noise` includes hidden media before grouping. This filter does not restrict `sets propose`. Reads/warm-fills the fingerprint cache; never changes the catalog or repository. |
| `repograph sets propose [PATH] --by LABEL < proposals.json` | `SetProposalSubmission` → `SetProposalResult`: one transaction for valid proposals; errors indexed by input position. Exit 0 if any valid, 2 if none. Missing/non-media paths, invalid categories/roles/confidence and confirmed members are rejected; a later valid proposal can take members from earlier proposals. |
| `repograph sets list [PATH] --json` | `SetList`, ordered by title. |
| `repograph sets confirm ID [--category C] [--repo PATH]` | Same as HTTP: confirm the set and clear its members' pending suggestions in one write. |
| `repograph sets dissolve ID [--repo PATH]` | Removes the set, not its files or their individual classifications. |

Classification work orders are CLI-only, except model re-homing, which delegates judgments to an enabled local plugin. Repograph never binds to a model provider.

- `pending` excludes files with a pending suggestion. Assets lack an **effective** category (no accepted file category, no inherited set category and no matching rule), i.e. exactly the 「未分類」 files without a suggestion; docs lack an accepted category **or** maturity (a doc rule stays a clue). By default both scopes cover exactly the coverage population (assets: every non-noise media file in any zone role; docs: every indexed doc), so the gallery's 未分類 count, `classify status` and an unfiltered `pending` agree; `--roles` narrows explicitly. Sort by path before offset/limit; `remaining` is the matching count after this page.
- The batch gives the scoped taxonomy in parent-before-child order (`id`, `label`, `note`), tags and plain guide text. Without a usable project guide, it includes the [generic classification guide](../crates/repograph-core/guides/classification.md). If this scope has no tree, it includes the generic guide before any project instructions: draft the tree for human review first. A project with both a tree and guide keeps its guide unchanged. Each item gives path, kind, ext, zone/role, size, dimensions, unit, rule category, ≤ 8 sibling names and ≤ 5 inbound source lines (`from`, one-based `line`, `text` trimmed to ≤ 300 characters, `match` = `exact` or `via_dir`). Direct references from indexed Markdown documents come first; `repograph refs` gives the full reference list. Only indexed Markdown has an `excerpt` (title, headings and first ~1,500 characters); binary content is not parsed.
- Return each work order's `path` **and its original `sha256`** with the judgment. Do not hash the path again to prepare a submission. `submit` compares each claim to the current file. If they differ, it does not touch that record and lists the path in `requeued`: claim a fresh work order and re-read the content; never attach the new hash to the old answer. A missing hash is an invalid submission, not permission to use the current version.
- `submit` validates each item: indexed path with a classification scope; any non-null category exists in that scope's tree; tags belong to the vocabulary if declared; maturity is a doc value; nonblank reason and finite confidence in `[0,1]`. The suggestion's `reason` should cite the document path, line and evidence behind the judgment. Docs have no stored tags, so nonempty tag proposals apply to assets only. Materialise omitted category/maturity as `null`, tags as `[]` (no tag proposal), `needs_vision` as false, `by` from `--by`, `at` from the clock. In one catalog write replace only valid files' pending suggestions; never apply classifications on submission. Return `{ revision, written, requeued: [path], rejected: [{ path, error }] }`, also when none were written.

`repograph tree` output rules (target: ≤ 500 lines on a repo of ~8k files):

- Header line: repo name, total size, file count. One block per zone in config order with `role · agent_policy`, size, file count and description.
- Zones with role `ephemeral` or policy `ignore_by_default`, and noise dirs, print one summary line (`… hidden: 1.7 GB · 2,699 files`) unless `--include-noise`.
- Inside a directory: subdirectories first; a directory whose files are mostly media collapses to one line with counts by extension and size (`ui-kit/  143 files · 96 MB · 120 png, 23 jpg`); docs and code files list by name up to 12 per directory, then `… +N more (ext counts)`.
- `--depth` defaults to 3 below each zone root.

```ts
// `repograph tree --json`
interface CliTree { repo: string; bytes: number; files: number; zones: CliZone[] }
interface CliZone { id: string; label: string; role: ZoneRole; agent_policy: AgentPolicy; description: string;
                    paths: string[]; bytes: number; files: number; hidden: boolean; root: CliDir[] }
interface CliDir  { path: string; bytes: number; files: number; collapsed: boolean;
                    ext_counts: Record<string, number>; listed_files: string[]; more_files: number; dirs: CliDir[] }
```

## UI interaction spec

**TreePicker.** One component in `design/` or `shared/` replaces every `<datalist>`: gallery category filter, review drawer category, planned-item dialog, doc category. Trigger = selection breadcrumb (`建築 › 塔樓`) or 「所有類別」; an inline × clears in one click, as do `Backspace`/`Delete` on the focused trigger. Open → focus search; typing matches label or id live, keeps ancestors and highlights matches. Right-align each node's `count` and `+N 建議` when `suggested > 0`; show the node note in its tooltip.

- ↑/↓ move, → expands or goes to first child, ← collapses or goes to parent, `Home`/`End` move to first/last, `Enter` selects, `Esc` closes and returns focus to the trigger. Chevron toggles; row selects. A parent selection filters its subtree.
- Fixed 「所有類別」 at the top; 「未分類（N）」 and 「待確認建議（N）」 at the bottom in filter mode only. No free-text category entry; add ids in config, never in the picker.
- In both the picker and the gallery category rail, style an `oversized` node's **count** as a warning. Its tooltip says 「這一類超過 N 件，建議再細分」, with `N` = `Taxonomy.max_leaf`.

**Gallery category rail.** Left column (≈ 220 px) shows the asset tree and counts; remember expansion per session. Click a node to filter (URL `category=`); click it again or 「全部」 to clear. Above the grid, each crumb in `全部 › 建築 › 塔樓` is clickable. Below 1100 px the rail becomes the filter-bar TreePicker. When empty, the right 審閱書籤 shelf collapses to a slim header button to preserve grid width.

**Suggestions.** Cards show the effective category path as a small chip and any proposed category as a dashed 「建議：建築 › 塔樓」 chip. Drawer: reason, confidence (高／中／低 with number in tooltip), `by`, 接受／忽略／改成… (TreePicker). With pending suggestions in the current filter, toolbar 「待確認建議 N 件 · 全部接受」 opens a confirmation with counts per category **before writing**, covering the filter, not just the visible page. `needs_vision` shows 「需看圖」.

**Docs index.** Group non-unit docs by top-level doc category (expandable to children), then one section per configured unit type (its label), by unit group → unit title → its docs. Each row has a maturity badge: 討論中 amber, 定案 ok-green, 封存 muted, 未判定 hollow outline. Top maturity chips filter in one click; click again to clear. Doc header: category path, maturity with one-click setter, pending suggestion with 接受／忽略.

**Units view.** One nav entry per configured unit type, with its label; none if unconfigured. Groups (進行中 first in the work-unit example) → cards with title, status label, docs/media counts and mtime. The unit page lists docs with maturity, media as a thumbnail grid, other files, and a link to the manifest doc.

**Five lookup walkthrough (preset acceptance, not trunk defaults).** From overview, ≤ 3 clicks each, no typing: 塔樓類建築素材；可拾取的裝備道具；英雄角色圖；任務 `11-26-ch1-map-feedback-r2` 的全部檔案；仍在討論中的 GDD 文件。
