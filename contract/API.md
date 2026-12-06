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

A pack accepts the project schema **except** `[project]` and `use`. Its `[pack]` table has `name`, `label`, `description`, `detect` (list of file markers). Markers are alternatives: a basename matches anywhere, a marker containing `/` is a repo-relative path. Only `init` uses them; it prints suggestions as comments, including the **commented** `# use = [...]` line. Opening a repo or generating a config never activates a detected pack. `Meta.packs` lists only enabled packs (`name`, `label`, `description`).

**Built-in pack examples (opt-in only):** [Godot references and sidecars](../packs/godot.toml), [web public directories](../packs/web-public.toml), [Steam disclosure field](../packs/steam-ai.toml), [OMP work units](../packs/omp-tasks.toml). The same mechanisms are available in a project file without a pack.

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

### Model re-homing

`repograph serve --judge "<program> [args…]"` names an external command (split on whitespace, never run through a shell). Repograph binds to no model provider; the command does. `POST /api/judge/rehome` writes a work order `RehomeOrder` JSON to `<cache_dir>/judge/<timestamp>.json` and spawns `<program> [args…] --server <base-url> --job <file>`:

```json
{ "target": { "id": "solo", "label": "單體", "note": "…" }, "note": "…",
  "items": [{ "path": "art/x.png", "sha256": "b1ff9c8ea3a780bad09b346c423d2d0e46815926879b18e841d928376a946640", "current": { "id": "props/static", "label": "非互動道具" } }] }
```

Items are non-noise raster media in no set whose effective category is in a `sources` subtree (`_none` = null), sorted by path. `current` is `null` for uncategorized items. The optional request note is a work-order hint, not a change to `target.note`. The command submits each suggestion with the item's original `sha256` through `POST /api/classify/submit`. A path in `requeued` was not written: leave it for a fresh judgment and continue with other items. Progress lines `{"done":N,"total":M,"suggested":K}` count only written suggestions; the server keeps the last line in `JudgeJob`. Exit 0 → `done`, otherwise `error` with the last stderr line. The job's process is killed when the server stops.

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
- **Content fingerprints:** records keep their path keys and add `sha256` (content the record describes, refreshed on every write of the record; existing records without one are back-filled once when hashes are available, in one write), `AssetMeta.status_sha256` (content when the status was set) and `Suggestion.sha256` (content of the work order, checked against the live file on submission and review). Hashes reuse the hygiene hashing; until a file's hash is known it counts as unchanged for display.
  - **Moves:** after each scan, a record whose path is gone moves to the one new file **without a record** whose sha256 equals the record's `sha256` (exactly one candidate; otherwise nothing happens and the record stays as missing). Asset and doc records, set member paths, set cover and role-override keys move together in one catalog write by the server (not an undo step). `ScanStatus.carried` reports how many records moved; the UI says 「已延續 N 件搬移檔案的原紀錄」 once.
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

## Scene preview

Product rules: DECISIONS.md「場景試換」. The trunk knows no engine: every engine word, file name and extension comes from a registered previewer's `describe`. Types: `Preview*` in `api.ts`.

**Registration.** `~/.config/repograph/tools.toml` gains `[previewers.<id>]` with absolute `path` and optional `timeout_ms` (default 15000, 100–120000, bounds `describe` only); id rules as `[tools.*]`. `/api/tools` keeps listing judge tools only. Enabling is personal: `$XDG_CONFIG_HOME/repograph/previewers.json` (default `~/.config/…`), `{ "version": 1, "enabled": { "<canonical repo root>": ["<id>"] } }`, written atomically, allowed in read-only mode, never inside the repo.

**Previewer protocol.** UTF-8 JSON; working dir `/`; stderr appended to `<cache_dir>/preview/<id>.log`; the process runs in its own process group (the trunk sets it, plus `PR_SET_PDEATHSIG=SIGTERM`) and everything it starts stays in that group, so killing the group cleans up.

- `<path> describe` → `PreviewerDescription` on stdout, exit 0 within `timeout_ms`, no side effects. `requirements` are checked live (`ok`, and `fix` in user words when not ok). `width`/`height` are the frame size in px. `keep` lists root-relative directories that belong to the engine's cache: created by the engine inside the workspace, never synced from the original after the first copy.
- `<path> scenes <root> <target>` (`root` absolute, `target` root-relative) → `{"scenes":["<root-relative>", …]}` on stdout, exit 0 within `timeout_ms`, read-only, no side effects. Lists the scenes whose rendering depends on `target`, directly or through other project files, best match first; `[]` when none is found.
- `<path> session` → long-running; one JSON object per line on stdin (trunk → previewer) and stdout (previewer → trunk); unknown fields are ignored on both sides.
  - in `{"op":"open","workspace":"<abs>","scene":"<workspace-relative>","frames":"<abs empty dir>"}`, first and once.
  - in `{"op":"show","trial":n,"changed":["<workspace-relative>"]}`: the trunk has already written trial `n`'s content into the workspace; `changed` lists files rewritten since the previous show (`[]` for trial 0, the original). The previewer brings the engine to that content (re-import only what needs it, reload or relaunch the scene) and abandons every older trial.
  - in `{"op":"close"}` or stdin EOF or SIGTERM: stop everything it started and exit within 5 s.
  - out `{"trial":n,"state":"importing"}` / `"loading"` while working; `{"trial":n,"state":"ready"}` only once `frames/<n>/still.jpg` holds a frame rendered from trial `n`'s content (never an earlier trial's); after `ready` it keeps replacing `frames/<n>/live.jpg` (temp + rename) at ≤ 10 fps until the next `show` or `close`; `{"trial":n,"state":"failed","message":"…"}` in user words (import error, scene error, timeout); `{"state":"fatal","message":"…"}` ends the session.
  - The previewer may write inside the workspace (for example a capture script it injects); the next sync restores those files from the original.

**Workspace.** `<cache_dir>/preview/<id>/<8 hex of sha256(root path relative to repo)>/`, where the preview root is the nearest ancestor directory of the scene holding `root_marker`. The first open copies the root (regular files; symlinks only when their target resolves inside the root; skip `.git` and `.repograph`); later opens sync: copy files whose size or mtime differ, delete files gone from the original, never touch `keep` directories. One session per server; opening another closes the current one.

**Lookup.** Starting point is the file to replace. Its previewer is the first enabled previewer (registered, `describe` ok, every requirement ok) whose `target_extensions` contain the file's extension and whose `root_marker` sits in an ancestor directory; none → `503 unavailable` with the reason in user words, a file outside any such project → `400 bad_request` 「這個檔案不在可預覽的專案裡」.

- `GET /api/preview/scenes?path=` → `PreviewScenes`: `using` = the previewer's `scenes` answer mapped to repo paths, keeping only existing files with a `scene_extensions` extension. Answers are cached per path until the next scan finishes, so panels can ask on every selection.
- `GET /api/preview/candidates?target=` → `PreviewCandidateList`, at most 24 indexed regular files of the same extension (case-insensitive), excluding the target and anything under `.repograph/`, deduplicated in this order: file stem contains the target's stem or the reverse (case-insensitive), then visually close pictures (the `/api/set/similar` visual rule), then the target's folder; within each group nearest first by folder distance (steps up from the target's folder to the common ancestor plus steps down to the file's folder), then by path. With `q` (may be empty) it returns instead every such file whose repo path contains `q` (case-insensitive), sorted the same way, at most 100.

**Session.**

- `POST /api/preview/session` `{ previewer, scene }`: `503 unavailable` (message says why and how to fix) unless the previewer is registered, enabled for this repo, `describe` succeeds and every requirement is ok; `400 bad_request` when the scene extension is not in `scene_extensions` or no ancestor holds `root_marker`. Syncs the workspace, starts the previewer, sends `open` and `show` trial 0, and returns without waiting for `ready`.
- `POST /api/preview/trial` `{ candidate, target }` (repo paths): `target` a regular file inside the preview root and `candidate` a regular file anywhere in the repo (both after resolving symlinks), extensions equal (case-insensitive) and in `target_extensions`, candidate ≠ target, else `400 bad_request` in user words (「只能換成 .png 檔」). The first trial fixes `target`; another target → `409 conflict` 「這次比較的目標是 X，要換目標請先重新開始」. The trunk reads the candidate once, keeps the bytes as the session snapshot for its key (`A`, `B`, … by first drop; the same content reuses its key), writes them over the workspace target (temp + rename) and sends `show` with a new trial number.
- `POST /api/preview/select` `{ key }`, key `"original"` or a candidate key: writes that snapshot (or the original bytes) over the workspace target and starts a new trial. Returning to B is a new trial; B is applicable only after it reaches `ready`.
- `GET /api/preview/session?after=<version>`: long poll; returns as soon as `version` > `after`, else after 15 s; `null` when no session. Events for any trial other than `current.trial` are dropped. `shown` is the latest trial that reached `ready`; its frames stay displayable while a newer trial loads or fails.
- `DELETE /api/preview/session`: sends `close`, kills the group after 5 s, restores the workspace target to the original bytes and deletes the session directory (snapshots, frames); the workspace and the engine cache stay. The same happens when no session request arrives for 30 s, when the server exits, and when the previewer dies (`fatal` is set first so the UI can say so).
- `GET /api/preview/frame?trial=&kind=still|live` → JPEG, `Cache-Control: no-store`, `404` until written. `original.still_trial` is the latest trial with key `"original"` that reached `ready` while current (trial 0 on a normal start; selecting 「原版」 later refreshes it); each candidate's `still_trial` is its latest ready trial. Those stills stay available for comparison until the session closes. The trunk does not block early drops.
- `applicable` = not read-only, `current.state == "ready"`, `current.key != "original"`, and the current trial has not been applied yet.

**Apply and undo.**

- `POST /api/preview/apply` `{ trial }`: `409 conflict` unless `trial == current.trial` and `applicable`. Read the real target; if its sha256 differs from `original.sha256` → `409 conflict` 「目標已更新，請以新版重新試換」, nothing written. Otherwise create `<repo>/.repograph/swaps/<swap-id>/` with `original` (the bytes) and `manifest.json` (`PreviewSwap`, `state: "pending"`), fsync; write the candidate snapshot to a temp file beside the target and `rename` it over the target, fsync the directory; set the manifest to `applied`; append `{"ts","action":"apply","swap_id","target","from_sha","to_sha"}` to `swap-log.jsonl` beside the catalog; rescan. A failed backup writes nothing to the target (`500 internal`). A rescan failure after a successful write still returns `200` with `refreshed: false` and `refresh_error`.
- `POST /api/preview/undo` `{ swap_id }`: `409 conflict` 「目標在套用後又被修改，保留現有內容」 unless the swap is `applied` and the target's sha256 equals `to_sha`. Writes `original` back the same way, sets `restored`, logs `"undo"`, rescans.
- `GET /api/preview/swaps?target=` → `PreviewSwapList`, newest first, at most 20. Listing reconciles `pending` manifests against the disk: target sha equals `to_sha` → `applied`; equals `from_sha` → `aborted`; else `unknown`. `undoable` = `applied`, target sha equals `to_sha`, not read-only.
- `.repograph/swaps/.gitignore` contains `*`; the scan excludes `.repograph/swaps/` like the trash. Read-only mode allows sessions, trials, selection and the enable switch, and refuses apply and undo (`403 read_only`).

**Status.** `GET /api/preview` → `PreviewStatus`; `PUT /api/preview/enabled` `{ previewer, enabled }` → `PreviewStatus`.

## HTTP API

Base `http://127.0.0.1:<port>`; JSON responses use `Content-Type: application/json`. Query `path` values are repo-relative.

| Method | Path | Returns | Notes |
|---|---|---|---|
| GET | `/api/meta` | `Meta` | never waits |
| POST | `/api/rescan` | `Meta` | |
| GET | `/api/overview` | `Overview` | includes per-zone `cover` preview and `ephemeral_hotspots` |
| GET | `/api/tree?path=&include_noise=0` | `TreeResponse` | one level |
| GET | `/api/file?path=` | raw bytes | `Content-Type` from content magic bytes for media (extension only as fallback), HTTP Range, `ETag` |
| GET | `/api/thumb?path=&w=320` | image | see Thumbnails |
| GET | `/api/text?path=` | `TextFile` | `415` for binary files |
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
| POST | `/api/judge/rehome` | `JudgeJob` | `RehomeInput`, `202`; `501` without `--judge`, `409` while running |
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
| GET | `/api/trash` | `TrashList` | |
| POST | `/api/trash/restore` | `RestoreResult` | body `RestoreInput` |
| POST | `/api/trash/purge` | `{ "purged": string }` | body `PurgeInput` |
| GET | `/api/docs` | `DocList` | Full cross-feature document index; the document browser uses the shelves and page endpoints below. |
| GET | `/api/docs/shelves` | `DocShelves` | Counts by maturity, configured shelf names, latest title per root, and up to five recent titles. Unit documents occupy their unit shelf; proposals do not change membership. |
| GET | `/api/docs/page?scope=&id=&maturity=&page=` | `DocPage` | 50 documents per page, newest first (path breaks ties), plus the filtered total and catalog revision. Page starts at 1. Scope is `all` (default), `uncategorized`, or `category` / `removed` / `unit` / `suggested` with its exact id. Category shelves list directly assigned documents only. Optional maturity includes `none` for unset. |
| GET | `/api/docs/suggestions?id=&maturity=` | `DocSuggestionPaths` | All paths in that exact unclassified proposal group and its revision, for a single revision-checked bulk decision; never includes documents with an effective category or a unit. |
| GET | `/api/doc?path=` | `DocDetail` | |
| GET | `/api/units` | `UnitList` | configured types and groups; no types → `types: []` |
| GET | `/api/unit?type=&id=` | `UnitDetail` | unit type id and repo-relative directory path |
| POST | `/api/unit/move` | `WriteResult<{ id: string }>` | body `UnitMoveInput`, required `If-Match`; see Units |
| GET | `/api/hygiene` | `Hygiene` | |
| GET | `/api/git/summary` | `GitSummary` | `501 git_unavailable` when not a git repo, or when the served root is not exactly the git worktree root |
| GET | `/api/git/status` | `GitStatus` | |
| GET | `/api/git/log?limit=50&skip=0&path=` | `GitLog` | limit ≤ 200; `path` limits to a file or dir |
| GET | `/api/git/commit?sha=` | `CommitDetail` | |
| GET | `/api/git/diff?path=&rev=WORKTREE` | `FileDiff` | `rev` = `WORKTREE` (vs HEAD) or a sha (vs first parent) |
| GET | `/api/git/blob?rev=&path=` | raw bytes | `git show rev:path`; same headers as `/api/file` |
| GET | `/api/preview` | `PreviewStatus` | see Scene preview |
| PUT | `/api/preview/enabled` | `PreviewStatus` | `PreviewEnableInput`; personal setting, allowed in read-only |
| POST | `/api/preview/session` | `PreviewSession` | `PreviewOpenInput` |
| GET | `/api/preview/session?after=` | `PreviewSession \| null` | long poll ≤ 15 s |
| DELETE | `/api/preview/session` | `{ "closed": boolean }` | |
| POST | `/api/preview/trial` | `PreviewSession` | `PreviewTrialInput` |
| POST | `/api/preview/select` | `PreviewSession` | `PreviewSelectInput` |
| GET | `/api/preview/frame?trial=&kind=` | JPEG | `kind` = `still` or `live` |
| POST | `/api/preview/apply` | `PreviewWriteResult` | `PreviewApplyInput`; `403 read_only` |
| POST | `/api/preview/undo` | `PreviewWriteResult` | `PreviewUndoInput`; `403 read_only` |
| GET | `/api/preview/swaps?target=` | `PreviewSwapList` | |
| GET | `/api/preview/scenes?path=` | `PreviewScenes` | see Scene preview, Lookup |
| GET | `/api/preview/candidates?target=&q=` | `PreviewCandidateList` | `q` optional |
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
- `layout=1` includes `layout`, a compact list of height/width ratios in thousandths (`0` for unknown) in the full result's sorted order. Use it once to size a virtual wall before loading the remaining pages by `offset`.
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

`ApiError` with: `400 bad_request`, `400 bad_path`, `404 not_found`, `403 read_only`, `409 conflict`, `422 protected`, `503 scanning`, `503 unavailable`, `501 git_unavailable`, `500 internal`.

### Security

- Bind `127.0.0.1` only (flag `--host` exists but warns on non-loopback).
- Every `path`: reject absolute paths, backslashes, NUL, and `..` segments that leave the root (`400 bad_path`); resolve under the root, canonicalise, and reject if the canonical path is outside the canonical root (symlink escape → `400 bad_path`). Excluded paths (`scan.exclude`) and `.git/` are `404`.
- Raw responses (`/api/file`, `/api/git/blob`, SVG thumbs) send `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`, so repo HTML/SVG can never run script in the app origin.
- Requests whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` get `403` (DNS rebinding). Write methods additionally require `Content-Type: application/json` and, when an `Origin` header is present, that it matches the host (CSRF).
- `--read-only`: every POST/PATCH/DELETE except `/api/rescan` and the preview session, trial, select and enable routes → `403 read_only`; the catalog file is never opened for writing. Outside read-only mode the only writes inside the repo are the catalog at its configured path, the project config file when the asset tree is edited (§Taxonomy editing), the cleanup moves into/out of `.repograph/trash/` (§Cleanup), configured unit moves (§Units), and preview apply/undo with its backups under `.repograph/swaps/` (§Scene preview); thumbnails, caches, preview workspaces and judge work orders live in `cache_dir`.
- Git runs as `git -C <root> …` with fixed argument vectors (`--` before paths, revs validated as `WORKTREE`, 4–40 hex chars, or `HEAD`), `GIT_OPTIONAL_LOCKS=0`, and never with a shell. Git endpoints are enabled only when `git rev-parse --show-toplevel` canonicalises to the served root, so a served subdirectory of a larger checkout never reads paths outside it.

## CLI

Global flags on every command: `--config <file>`, `--catalog <file>`. `[PATH]` defaults to the current directory. `--json` prints the matching `api.ts` type; human output is plain text without color when stdout is not a TTY.

| Command | Behaviour |
|---|---|
| `repograph serve [PATH] [--port 7878] [--host 127.0.0.1] [--read-only] [--no-open] [--judge COMMAND]` | Starts the server (next free port if taken), prints the URL, opens the browser unless `--no-open`. `--judge` enables model re-homing. |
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
| `repograph classify accept [PATH] (--all \| PATHS…) [--scope assets\|docs] [--min-confidence F]` | Human-run bulk accept: same per-path rules and one catalog transaction as HTTP, restricted to named/all paths and optional scope/confidence floor. |
| `repograph classify status [PATH] --json` | `ClassifyStatus`: `assets` and `docs` coverage as in `Taxonomy.counts`, plus `oversized: string[]` (distinct oversized leaf ids across both scopes; empty when disabled). No write. |
| `repograph sets candidates [PATH] [--include-noise] --json` | `SetCandidateBatch`: asset taxonomy, guide and clusters of ungrouped media with structural or visual clues. Defaults to the same non-noise population as `/api/assets?include_noise=0`; `--include-noise` includes hidden media before grouping. This filter does not restrict `sets propose`. Reads/warm-fills the fingerprint cache; never changes the catalog or repository. |
| `repograph sets propose [PATH] --by LABEL < proposals.json` | `SetProposalSubmission` → `SetProposalResult`: one transaction for valid proposals; errors indexed by input position. Exit 0 if any valid, 2 if none. Missing/non-media paths, invalid categories/roles/confidence and confirmed members are rejected; a later valid proposal can take members from earlier proposals. |
| `repograph sets list [PATH] --json` | `SetList`, ordered by title. |
| `repograph sets confirm ID [--category C] [--repo PATH]` | Same as HTTP: confirm the set and clear its members' pending suggestions in one write. |
| `repograph sets dissolve ID [--repo PATH]` | Removes the set, not its files or their individual classifications. |

Classification work orders are CLI-only, except model re-homing, which `serve --judge` delegates to a user-supplied command. Repograph never binds to a model provider.

- `pending` excludes files with a pending suggestion. Assets lack an **effective** category (no accepted file category, no inherited set category and no matching rule), i.e. exactly the 「未分類」 files without a suggestion; docs lack an accepted category **or** maturity (a doc rule stays a clue). By default both scopes cover exactly the coverage population (assets: every non-noise media file in any zone role; docs: every indexed doc), so the gallery's 未分類 count, `classify status` and an unfiltered `pending` agree; `--roles` narrows explicitly. Sort by path before offset/limit; `remaining` is the matching count after this page.
- The batch gives the scoped taxonomy in parent-before-child order (`id`, `label`, `note`), tags and plain guide text (`""` if unavailable). Each item gives path, kind, ext, zone/role, size, dimensions, unit, rule category, ≤ 8 sibling names and ≤ 5 inbound source lines (`from`, `line`, `text` trimmed to ≤ 300 characters). The doc `excerpt` contains title, headings and the first ~1,500 characters; media have `null`.
- Return each work order's `path` **and its original `sha256`** with the judgment. Do not hash the path again to prepare a submission. `submit` compares each claim to the current file. If they differ, it does not touch that record and lists the path in `requeued`: claim a fresh work order and re-read the content; never attach the new hash to the old answer. A missing hash is an invalid submission, not permission to use the current version.
- `submit` validates each item: indexed media/doc path; any non-null category exists in that file's tree; tags belong to the vocabulary if declared; maturity is a doc value; nonblank reason and finite confidence in `[0,1]`. Docs have no stored tags, so nonempty tag proposals apply to assets only. Materialise omitted category/maturity as `null`, tags as `[]` (no tag proposal), `needs_vision` as false, `by` from `--by`, `at` from the clock. In one catalog write replace only valid files' pending suggestions; never apply classifications on submission. Return `{ revision, written, requeued: [path], rejected: [{ path, error }] }`, also when none were written.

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

**Try in game.** The gallery picture side panel (prominent, under the picture), the central review workbench and the 專案結構 file detail pane offer 「在遊戲裡試看」 only for a file the game actually uses: an enabled previewer handles its extension and `/api/preview/scenes?path=` returns a non-empty `using`. The lookup is part of loading the panel (the previous panel stays until it is ready), so the button never pops in later; with no scene, an error or no previewer, nothing shows. Clicking opens a full-screen layer over the app on `using[0]` (✕, `Esc` and 「不換了」 delete the session and return to the same page and scroll).

- Header: 「在遊戲裡試換：<scene name>」 (scene file name without extension); when `using` holds more than one scene, a 「換場景」 menu over `using` reopens the session on the chosen scene and keeps the candidate list.
- Game view: aspect ratio from `width`/`height`, reserved at first paint, as large as the space allows; frames are decoded and drawn on a canvas, so once a frame was shown the view never goes blank. Before the original's still exists it says 「正在打開遊戲畫面…（第一次會久一點）」 and candidates are disabled. While a candidate is loading the previous frame stays with the label 「正在換上 B…」; when ready the label reads 「現在看到：B <file name>」. 「按住看原本的樣子」 (pointer, touch, `Space`/`Enter`) shows the original still while held.
- Right column: 「要換的東西」 card (thumbnail or file icon, name, 「遊戲現在用的這個」, and when the latest swap for this target is `undoable`: 「之前換成了 <candidate>」 with 「還原」); 「點一下，換上去看看」 grid from `/api/preview/candidates?target=`, cards labelled by session key once tried (non-picture cards use their still once they have one); clicking posts `trial`, or `select` for a tried card. A failed card dims and says 「遊戲讀不了這個檔」, the previewer's message shows under the grid, and clicking it retries. The last cell 「＋ 加別的檔案」 opens a search picker over `/api/preview/candidates?target=&q=`; choosing a file adds and tries it.
- Bottom bar: 「換上去之後，隨時可以一鍵還原」; 「就用 B」 enabled only when `applicable` for the shown candidate (read-only adds 「唯讀模式不能換上去」); after apply 「已換上 B，專案裡的檔案已更新」 with 「還原」 and 「完成」; after undo 「已還原成原本的」. Conflicts and server errors appear in the bar in the server's words. No engineering words (就緒, 載入中, trial, session, 目標) appear anywhere.
- Settings page section 「場景預覽外掛」: each registered previewer with its requirements (ok or the `fix` text) and an enable switch for this project; with none registered, how to register one (`[previewers.名稱]`, `path = "外掛執行檔的絕對路徑"`) without naming any engine.
