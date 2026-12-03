# Repograph V1 contract

Shared by the Rust backend (`crates/`, Cargo workspace) and the web UI (`web/`). JSON shapes live in [`api.ts`](api.ts); this file holds endpoints, semantics and rules. Product choices: [`../DECISIONS.md`](../DECISIONS.md).

## Layout

| Path | Owner | Contents |
|---|---|---|
| `Cargo.toml` (workspace), `crates/*` | backend | see Module boundaries |
| `web/` | UI | React + Vite + TypeScript app; `web/dist/` is the build output embedded into the binary |
| `contract/` | main | this file and `api.ts` (UI imports types via the `@contract` alias) |
| `presets/` | main | external configs, e.g. `presets/rogue-rpg.toml` |

- The binary embeds `web/dist/` (rust-embed, `allow_missing`); without a UI build it serves a plain page saying the UI is not built.
- Dev: backend on `127.0.0.1:7878`; `cd web && npm run dev` serves on 5173 and proxies `/api` to 7878. `VITE_MOCK=1` makes the UI use local fixtures instead.

## Module boundaries

Low coupling is a product requirement: each part must be changeable without touching the others. Boundaries are enforced by the compiler (crates) and by lint (web), not by convention.

Rust workspace — dependencies point down only:

| Crate | Owns | May depend on | Must not depend on |
|---|---|---|---|
| `crates/repograph` (bin) | CLI parsing and command output, `serve` startup | core, server | — |
| `crates/repograph-server` | Axum router, one module per endpoint group (meta, tree, files, thumbs, assets, catalog, docs, hygiene, git), security layer (host check, path guard, CSP, read-only), embedded UI | core | clap |
| `crates/repograph-core` | engine, one module per concern: `config` (load, infer, zones), `scan` (walk, kinds, git file state), `refs` (`extract/` one file per RefKind, `resolve`, `index`), `hygiene` (hotspots, duplicates, usage/orphans, broken, naming, job), `catalog` (store, ops), `git` (runner, parsers), `thumbs` (cache, encode, single-flight), `api` (serde DTOs mirroring `api.ts`) | std + data crates | axum, tokio runtime setup, clap, anything HTTP |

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
- `npm run lint` enforces these rules for every import form Vite accepts — static, `import type`, re-exports, dynamic `import()`, `import.meta.glob`, CSS `@import` — after resolving aliases, with allow/deny fixtures that keep the gate from silently weakening; it runs with `typecheck`.

## Scan model

- Walk the repo once at startup (parallel), in the background; the server listens immediately. `.gitignore` is NOT honoured — ignored trees such as `.tasks/` must be visible; every file gets `git: tracked | untracked | ignored` from `git ls-files`.
- `scan.exclude`: names or repo-relative prefixes skipped entirely (default `.git`, `node_modules`, `target`, `__pycache__`, `.venv`).
- Noise: dirs named in `scan.noise_dirs` (default `dist`, `build`, `.godot`, `.import`, `.next`, `.cache`, `.turbo`, `coverage`) and files matching `scan.noise_files` globs (default `*.import`, `*.uid`, `*.pyc`, `*.md5`, `.DS_Store`) plus anything in an `ephemeral` or `ignore_by_default` zone have `noise: true`. Noise stays in every count and hygiene list; only tree views hide it by default.
- Data endpoints wait for the initial scan (up to 30 s, then `503 scanning`). `/api/meta` never waits. `POST /api/rescan` re-walks the repo and restarts hygiene; allowed in read-only mode because it writes nothing to the repo.
- Hygiene (hashing, orphans, naming) runs after the scan as a background job with `Progress`; endpoints return partial data with `state != "ready"` instead of blocking.

## Kinds

| Kind | Extensions |
|---|---|
| image | png jpg jpeg webp gif bmp tga svg avif |
| model | glb gltf fbx obj blend |
| video | mp4 webm mov m4v |
| audio | wav mp3 ogg flac m4a |
| doc | md markdown |
| code | ts tsx js jsx mjs cjs mts gd rs py cs html css scss sh |
| data | json toml yaml yml csv tscn tres cfg txt po |
| other | everything else |

Media = image, model, video, audio.

## Zones

- A zone owns repo-relative path prefixes (`"docs/art"` owns `docs/art` and everything below; `"DECISIONS.md"` owns one file). The longest matching prefix wins, so nested zones carve out of parents. Files matching no zone get zone `null` and are summarised under id `_unzoned`.
- Without a config file, zones are inferred: each top-level directory becomes a zone (`inferred: true`). Role by name: `docs`/`doc` → canonical + read_first; `archive*`/`old` → archive + ignore_by_default; `.tasks`/`tmp`/`temp`/`.cache`/`dist`/`build`/`out` → ephemeral + ignore_by_default; `tools`/`scripts`/`bin` → tool + read_on_demand; `src`/`app`/`lib`/`packages`/a dir containing `package.json`, `Cargo.toml` or `project.godot` → code + write_here; dirs where media is the majority of files → production + read_on_demand; anything else → experiment + read_on_demand. Root-level files form zone `root` (canonical, read_first).

## `repograph.toml`

Looked up at `<repo>/repograph.toml`; `--config <file>` overrides (source `external`). All tables optional.

```toml
[project]
name = "My game"                 # default: repo dir name
description = ""
key_docs = ["DECISIONS.md", "docs/art/art-bible.md"]

[scan]
exclude = [".git", "node_modules"]          # replaces the default list when present
noise_dirs = ["dist", ".godot"]             # replaces the default list when present
noise_files = ["*.import", "*.uid"]         # replaces the default list when present

[zones.docs]                                # table order = display order
label = "設計文件"
paths = ["docs"]
role = "canonical"                           # ZoneRole
agent_policy = "read_first"                  # AgentPolicy
description = "權威規格與決策"
naming_rule = '^([a-z0-9][a-z0-9._-]*|README\.md)$'   # optional regex on file names directly owned by the zone

[assets]
categories = ["concept", "ui", "icon", "character", "building", "monster", "vfx", "environment", "model_3d", "video", "audio"]
category_rules = [ { prefix = "docs/art/ui-kit", category = "ui" } ]   # longest prefix wins; catalog value overrides

[references]
extensions = ["md", "ts", "tsx", "js", "mjs", "html", "css", "json", "toml", "gd", "tscn", "tres"]

[docs]                                       # DocGroup by prefix, longest prefix wins; default "other"
canonical = ["DECISIONS.md", "docs/gdd"]
spec = ["docs/levels"]
proposal = ["docs/proposals"]
archive = ["docs/archive"]
```

Inferred doc groups when `[docs]` is absent: `key_docs` and root-level `*.md` → canonical; path segment `archive` → archive; `proposal(s)`/`brief(s)`/`rfc` → proposal; `spec(s)`/`gdd`/`design` → spec; else other. Unknown keys are ignored with a warning on stderr; invalid regex or enum values fail startup with the file and key named.

## References

Scanned in files whose extension is in `references.extensions` (size ≤ 2 MiB, UTF-8 lossy). Repograph's own metadata is never a reference source — everything under `.repograph/`, plus the active catalog file and its sibling `cleanup-log.jsonl` wherever `--catalog` puts them — otherwise marking a file would itself protect it. Those files still count as scanned files and are noise. Extraction per `RefKind`:

- `md_link` / `md_image`: inline links and images, plus reference-style definitions; skipped inside fenced code blocks.
- `html_attr`: `src`, `href`, `poster`, `data-src` attribute values in html/md/tsx/jsx.
- `css_url`: `url(...)` in css and `<style>` blocks.
- `import`: `import … from`, `import(…)`, `require(…)`, `export … from` specifiers starting with `./` or `../`. Vite query suffixes (`?worker`, `?url`, `?raw`, …) are stripped. Specifiers that do not exist as written resolve by appending (never replacing) `.ts .tsx .js .jsx .mjs .json` — `./terrain.worker` → `terrain.worker.ts` — then `/index.*`.
- `godot_res`: `res://…` resolved against the nearest ancestor directory of the source file containing `project.godot`; when there is none and the repo has exactly one `project.godot`, against that one; otherwise unresolved and not broken. `res://` with an empty path, only dots, or an ellipsis is skipped.
- `mention`: path-like tokens in backticks, quotes or plain text — no whitespace, contains `/` or ends with a known extension, not a URL, and not made only of `/` and `.` (e.g. `/`, `./`, `/./`, `..`). Allowed characters: letters and digits of any script, `- _ . ~ / @ +`, and the pattern characters below; a token with anything else (`[ ] \ $1 = ; :` …) is not a mention. Kept only when it resolves; an unresolved mention is `broken` only if it ends with `/` or a known extension AND its first segment is an existing top-level entry or `.`/`..`. Pattern tokens (containing `<`, `>`, `{`, `}`, `*`, `${…}` or a printf specifier like `%s`/`%d`, e.g. `art-lab/equipment-v1/keyed/<id>.png`) resolve as a mention of their longest static directory prefix (`art-lab/equipment-v1/keyed/`), keeping `raw` as written.
- Mention and `res://` tokens lose trailing punctuation before resolving: `. , ; : ! ? ) ] ' "` and CJK `。，、；：！？）」』`.

Resolution: strip `#anchor` and `?query`; URL-decode; `scheme:` URLs (http, https, mailto, data) → `external`. Paths starting with `/` (web-root absolute): when the source file sits under a directory containing `package.json` (nearest ancestor), try `<pkg>/public/<path>` then `<pkg>/<path>` (Vite/CRA public-dir convention, e.g. `prototype/src/ui/growthWeb.ts` → `'/ui/growth/vein-awake.png'` = `prototype/public/ui/growth/vein-awake.png`), then the repo root; otherwise resolve against the repo root. Links, html attrs, css urls and imports resolve against the source file's directory only. Mentions try the source file's directory, then each ancestor directory up to the root, nearest first (`art-lab/buildings-v1/tools/run_sheets.py` mentioning `tools/run_sheets.py` → `art-lab/buildings-v1/tools/run_sheets.py`). Normalise `.`/`..`; anything escaping the root is `missing` and `broken`. A target that exists as a directory gets `target_type: "dir"`. Targets inside `scan.exclude` paths (e.g. `prototype/node_modules/three/…`) are `external` when they exist on disk and never broken. Pure `#anchor` links target the source file itself (`target = from`). Template strings with `${…}` are pattern tokens (static directory prefix, as for mentions). Anchor validity is not checked in V1.

Inbound lookup for path P (`RefHit.match`): `exact` when target == P; `via_dir` when target is an ancestor dir of P other than the repo root (a ref to the root never makes everything "referenced"); `inside` when P is a dir and target is below P. A dir query returns all three kinds, so a whole folder can be checked before it moves.

Usage (drives orphans, `Health.orphan_assets` and `ref=referenced|orphan`): a media file is **used** when it has at least one `exact` inbound ref whose source file is non-ephemeral — not a noise dir/file and not in a zone with role `ephemeral`. Folder pointers (`via_dir`) and refs from ephemeral sources (task notes, `dist/` bundles) stay visible in every refs list and in `AssetItem.inbound`, but do not make a file used: a mention of `prototype/` in a task note must not hide 3,000 unused files. `Orphan.via_dir` / `Orphan.ephemeral_refs` let the UI separate "完全無引用" from "只被資料夾或過程檔提到".

Noise for hygiene headlines: a broken ref whose source is a noise path or sits in an `ephemeral` / `ignore_by_default` zone has `source_noise: true`; an orphan that is itself such a file has `noise: true`. Both stay in `Hygiene` lists (the UI hides them by default with a toggle), but `Health.broken_refs` and `Health.orphan_assets` count only non-noise entries, so third-party addons, task notes and build output never inflate the overview.

Format mismatches: during hygiene every media file's first bytes are checked against its extension (png, jpg/jpeg, webp, gif, glb, mp4/m4v/mov, wav, ogg); a contradiction becomes a `FormatMismatch` (e.g. a JPEG named `.png`). Engines and build tools pick importers by extension, so these files break pipelines silently. `noise` follows the orphan rule; `Health.format_mismatches` counts non-noise entries.

## Catalog

- Default `<repo>/.repograph/catalog.json`; `--catalog <file>` overrides. A missing file reads as empty and is created on first write (parent dirs created).
- `revision` = first 16 hex chars of sha256 of the file bytes (`"empty"` when absent). Write requests MAY send `If-Match: <revision>`; mismatch → `409 conflict` with the current revision in the message.
- Writes: lock, re-read, apply, write to a temp file in the same dir, fsync, rename. Output is pretty JSON (2-space indent), object keys sorted, trailing newline; `planned` ordered by `created_at`. A patch that changes nothing (every field already equal, for every path) does not write: `updated_at` and `revision` stay the same, so repeated clicks never cause `409`s for other clients.
- Effective status of a media file: its `assets[path].status`, else `"unreviewed"`. A patch changes status only when it sets `status`; an entry created by any other patch (notes, provenance, cleanup mark) starts as `"unreviewed"`. Category: catalog value, else `category_rules`, else `null`.
- A planned item is `fulfilled` when a file exists at `target_path`; its card links to that file. Producing the file does not move the planned entry automatically.

## Cleanup

Two steps: the catalog's `cleanup: "to_clean"` marks the **basket**; applying moves basket files into the repo's **trash**, from which they can be restored or purged. Product rules: DECISIONS.md「清理與保護」.

- **Protection** (`ProtectReason`), evaluated on the current index: `used` (API.md §Usage), `approved` (catalog status), `steam_disclosed` (`provenance.steam_ai_disclose`), `protected_zone` (zone role `canonical`, `production` or `code`). A protected file can never enter the basket: `PATCH /api/catalog/asset` setting `cleanup: "to_clean"` returns `422 protected` listing the reasons; the bulk endpoint rejects it per path. A file that becomes protected while in the basket shows `risk: "protected"` and is skipped on apply.
- **Risk** of a non-protected basket file is `review` when any holds: it has a `via_dir` or ephemeral-source inbound ref; it has duplicates and every one of them is also in the basket (applying would remove all copies, tracked or not); it is not tracked by git and has no duplicate outside the basket (purge is irreversible). Otherwise `safe` — e.g. a tracked file with no duplicates and no refs. `duplicates` still lists every peer, in the basket or not. `notes` explain the risk in user words, and always say whether git history keeps a copy.
- **Sidecars**: `<path>.import` and `<path>.uid` move, restore and purge with their file. A sidecar that is itself `used` or lies in a `canonical`/`production`/`code` zone protects its whole group (reasons reported on the primary path).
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
| GET | `/api/meta` | `Meta` | never waits |
| POST | `/api/rescan` | `Meta` | |
| GET | `/api/overview` | `Overview` | |
| GET | `/api/tree?path=&include_noise=0` | `TreeResponse` | one level |
| GET | `/api/file?path=` | raw bytes | `Content-Type` from content magic bytes for media (extension only as fallback), HTTP Range, `ETag` |
| GET | `/api/thumb?path=&w=320` | image | see Thumbnails |
| GET | `/api/text?path=` | `TextFile` | `415` for binary files |
| GET | `/api/refs?path=` | `RefsResponse` | file or dir |
| GET | `/api/assets?…` | `AssetPage` | see filters |
| GET | `/api/asset?path=` | `AssetDetail` | |
| GET | `/api/catalog/planned` | `PlannedList` | |
| POST | `/api/catalog/planned` | `WriteResult<PlannedItem>` | body `PlannedInput`, `201` |
| PATCH | `/api/catalog/planned/:id` | `WriteResult<PlannedItem>` | body `PlannedPatch` |
| DELETE | `/api/catalog/planned/:id` | `{ "revision": string }` | |
| PATCH | `/api/catalog/asset?path=` | `WriteResult<AssetMeta>` | body `AssetMetaPatch`; creates the entry (status `unreviewed` unless the patch sets one) |
| PATCH | `/api/catalog/assets` | `WriteResult<BulkAssetResult>` | body `BulkAssetPatch`; one catalog write for many paths |
| GET | `/api/cleanup/plan` | `CleanupPlan` | |
| POST | `/api/cleanup/apply` | `CleanupApplyResult` | body `CleanupApplyInput` |
| GET | `/api/trash` | `TrashList` | |
| POST | `/api/trash/restore` | `RestoreResult` | body `RestoreInput` |
| POST | `/api/trash/purge` | `{ "purged": string }` | body `PurgeInput` |
| GET | `/api/docs` | `DocList` | |
| GET | `/api/doc?path=` | `DocDetail` | |
| GET | `/api/hygiene` | `Hygiene` | |
| GET | `/api/git/summary` | `GitSummary` | `501 git_unavailable` when not a git repo, or when the served root is not exactly the git worktree root |
| GET | `/api/git/status` | `GitStatus` | |
| GET | `/api/git/log?limit=50&skip=0&path=` | `GitLog` | limit ≤ 200; `path` limits to a file or dir |
| GET | `/api/git/commit?sha=` | `CommitDetail` | |
| GET | `/api/git/diff?path=&rev=WORKTREE` | `FileDiff` | `rev` = `WORKTREE` (vs HEAD) or a sha (vs first parent) |
| GET | `/api/git/blob?rev=&path=` | raw bytes | `git show rev:path`; same headers as `/api/file` |
| GET | anything else | embedded UI | unknown non-`/api` paths serve `index.html` |

`/api/assets` query (all optional, comma lists allowed): `kind` (MediaKind), `zone`, `status` (EffectiveStatus; `planned` matches nothing here — planned items come from `/api/catalog/planned`), `category`, `ref` (`referenced` = used, `orphan` = not used, per §Usage; `duplicate`), `cleanup` (`to_clean` | `to_archive` | `any`), `include_noise` (default `1` for assets), `q` (case-insensitive substring over path, category, tags, review_note), `sort` (`path` | `size` | `mtime` | `inbound`, prefix `-` for desc; default `path`), `offset` (default 0), `limit` (default 120, max 500).

### Thumbnails

- `w` ∈ {160, 320, 640, 1024}, snapped up. Raster images decode with the `image` crate using the format detected from file content, never the extension (rogue-rpg has 46 JPEGs named `.png`), resize preserving aspect ratio, and encode WebP (lossless when the source has alpha) or JPEG q82 when opaque. Images smaller than `w` are re-encoded at original size. A file that cannot be decoded, or exceeds 20,000 px on either axis or a 512 MiB decode budget, returns `415` (as `/api/text` does for binary files), never `500`.
- SVG and AVIF: served as-is (browsers render both; no native codec dependency in the binary). Models, audio: `404`. Video: poster frame via `ffmpeg` when it is on `PATH` (killed after 10 s, output capped at 16 MiB → `415`), else `404`; the UI falls back to a typed placeholder.
- Cache: `<cache_dir>/thumbs/<first 2 hex>/<sha256(path|size|mtime|w)>.<ext>`; `cache_dir` = `$XDG_CACHE_HOME/repograph/<repo-name>-<8 hex of sha256(repo_root)>` (default `~/.cache/…`). Generation runs on a bounded blocking pool (CPU count); concurrent requests for the same key share one job. Response `Cache-Control: private, max-age=31536000, immutable`. The `v` query parameter is an opaque browser-cache version the server ignores: the UI must pass a value that changes whenever the file does — its `mtime`, or its content `sha256` where that is what it has (e.g. `CleanupCandidate`).

### Errors

`ApiError` with: `400 bad_request`, `400 bad_path`, `404 not_found`, `403 read_only`, `409 conflict`, `422 protected`, `503 scanning`, `501 git_unavailable`, `500 internal`.

### Security

- Bind `127.0.0.1` only (flag `--host` exists but warns on non-loopback).
- Every `path`: reject absolute paths, backslashes, NUL, and `..` segments that leave the root (`400 bad_path`); resolve under the root, canonicalise, and reject if the canonical path is outside the canonical root (symlink escape → `400 bad_path`). Excluded paths (`scan.exclude`) and `.git/` are `404`.
- Raw responses (`/api/file`, `/api/git/blob`, SVG thumbs) send `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`, so repo HTML/SVG can never run script in the app origin.
- Requests whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` get `403` (DNS rebinding). Write methods additionally require `Content-Type: application/json` and, when an `Origin` header is present, that it matches the host (CSRF).
- `--read-only`: every POST/PATCH/DELETE except `/api/rescan` → `403 read_only`; the catalog file is never opened for writing. Outside read-only mode the only writes inside the repo are the catalog at its configured path and the cleanup moves into/out of `.repograph/trash/` (§Cleanup); thumbnails and caches live in `cache_dir`.
- Git runs as `git -C <root> …` with fixed argument vectors (`--` before paths, revs validated as `WORKTREE`, 4–40 hex chars, or `HEAD`), `GIT_OPTIONAL_LOCKS=0`, and never with a shell. Git endpoints are enabled only when `git rev-parse --show-toplevel` canonicalises to the served root, so a served subdirectory of a larger checkout never reads paths outside it.

## CLI

Global flags on every command: `--config <file>`, `--catalog <file>`. `[PATH]` defaults to the current directory. `--json` prints the matching `api.ts` type; human output is plain text without color when stdout is not a TTY.

| Command | Behaviour |
|---|---|
| `repograph serve [PATH] [--port 7878] [--host 127.0.0.1] [--read-only] [--no-open]` | Starts the server (next free port if taken), prints the URL, opens the browser unless `--no-open`. |
| `repograph tree [PATH] [--zone ID] [--depth N] [--include-noise] [--json]` | Low-noise outline for agents (below). `--json`: `CliTree`. |
| `repograph refs TARGET [--repo PATH] [--json]` | Inbound and outbound refs for a file or dir (`RefsResponse`). Human output groups inbound by match kind, `from:line  raw`. Exit 1 when TARGET does not exist and has no inbound refs. |
| `repograph hygiene [PATH] [--json] [--top N]` | Waits for hashing; prints hotspots, duplicate groups, orphans, broken refs, naming. `--json`: `Hygiene`. |
| `repograph catalog list [PATH] [--status S] [--json]` | Planned items and catalogued assets. `--json`: `CatalogListing`. |
| `repograph catalog add [PATH] --title T --target P [--category C] [--priority high\|normal\|low] [--prompt TEXT] [--used-in TEXT]` | Adds a planned item; prints its id. |
| `repograph catalog set-status [PATH] <asset-path\|planned-id> <status> [--note TEXT]` | Updates status (and review note). |
| `repograph init [PATH] [--print]` | Writes the inferred config to `<PATH>/repograph.toml` (refuses to overwrite), or prints it with `--print`. |
| `repograph cleanup plan [PATH] [--json]` | Prints the basket with risk, reasons and notes (`CleanupPlan`). |
| `repograph cleanup apply [PATH] [--reason TEXT] [--yes]` | Without `--yes` prints what would move and exits 2 (dry run); with it, applies the current plan's non-protected items (`CleanupApplyResult`). |
| `repograph trash list [PATH] [--json]` / `trash restore [PATH] <batch-id> [paths…]` / `trash purge [PATH] <batch-id> --confirm <batch-id>` | Trash management with the same rules as HTTP. |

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
