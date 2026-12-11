# Repograph

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

Repograph is a local console for understanding and tidying a repository. It scans a project folder — code, images, 3D models, audio, documents — and shows what is there, how files reference each other, which documents are current, and what can be cleaned up safely.

Your files stay untouched unless you act, and what you do can be undone.

## Who it is for

Projects that have grown past what a file tree can explain: a game with thousands of art assets and design notes, a design system, a monorepo with years of documents, a research repo full of experiments. Repograph works with any folder, with or without Git, and needs no changes to the repository itself.

## What you can do

- **Overview** — the project's make-up at a glance: file composition, a health pulse, what needs your attention, recent changes.
- **Gallery** — browse images, models and audio by category in a dense wall. Group variants into asset sets. Send unsorted assets to an AI model in one click: confident results are applied as a single undoable step, uncertain ones wait in the Inbox for you.
- **Documents** — a shelf of the documents that are current, with drafts and superseded versions kept apart. Repograph flags documents that have drifted from the code: broken links, renamed or deleted files they still mention.
- **Structure** — the real folder tree with each zone's purpose, and a module map that shows dependency layers. Declared boundaries can be checked in CI.
- **Health Radar** — broken references, duplicate files, orphaned files nothing points to, and format problems, each with the evidence behind it.
- **Inbox** — suggestions waiting for a decision, one at a time; one decision finishes an item.
- **Cleanup** — collect candidates in a basket, see what still references each file, and move them to Repograph's trash. Referenced and protected files are held back unless you explicitly allow them; trash can be restored.
- **Git Changes** — commit history and side-by-side diffs, including images.
- **Project units** — work units defined by rule packs (for example task folders), each with its documents, assets and status.
- **Assistant** — ask questions about the project. Answers cite the files and lines they rely on. Proposed edits arrive as diffs you review; the assistant cannot write on its own.

The sidebar adapts to the project: an asset-heavy repository opens on the gallery, a code-heavy one on the structure.

## How it treats your project

- **Read-first.** Scanning never modifies files. Organizing data is kept in a catalog — either `.repograph/catalog.json` inside the project (plain JSON, reviewable in Git) or in your user data folder.
- **Undo everywhere.** Categorizing, moving, cleanup and assistant edits can all be undone; only emptying Repograph's trash is permanent.
- **Local.** Repograph runs on your machine and serves its interface on `127.0.0.1`. AI features are optional and use the model provider you configure.
- **Extensible.** Rule packs teach Repograph about a kind of project (file kinds, reference rules, units, categories). Extensions add judges, previewers, panels and checks; on Linux they run inside a `bubblewrap` sandbox.

## Status

Repograph is in early, active development.

| | Now | Next release (0.2) |
|---|---|---|
| Platforms | Linux desktop app (`.deb`), command line | Windows installer, macOS (Apple Silicon), Linux `.deb` and AppImage, command-line builds for all three |
| Interface language | Traditional Chinese | English, Simplified Chinese, Traditional Chinese |
| Downloads | Build from source | Prebuilt files on [GitHub Releases](https://github.com/chrisro320/repograph/releases) |

## Build from source

Requirements: Rust (stable), Node.js 22.12 or later with npm, and Git.

```sh
git clone https://github.com/chrisro320/repograph.git
cd repograph
(cd web && npm ci && npm run build)
cargo build --release --locked -p repograph
./target/release/repograph serve /path/to/your/project
```

`serve` opens the interface in your browser at `http://127.0.0.1:7878`. Add `--read-only` to browse without making any changes, or `--port` to pick another port.

Linux desktop app: run `./desktop/build-deb.sh` from the repository root; the package is written to `desktop/dist/`. See [desktop/README.md](desktop/README.md).

## Command line

The same index is available to scripts and coding agents. Most commands accept `--json`.

| Command | Purpose |
|---|---|
| `repograph serve [path]` | Start the interface for a project |
| `repograph context --paths <files…>` | A compact context packet for coding agents: project zones and key documents, plus each file's kind, zone, Git state and references |
| `repograph refs <file>` | What references this file |
| `repograph impact <file>` | What may be affected by changing it |
| `repograph tree [path]` | The project tree by zone |
| `repograph modules --check` | Module map; `--check` verifies declared boundaries |
| `repograph hygiene [path]` | Health findings: broken links, duplicates, orphans |
| `repograph drift` | Documents that no longer match the code |
| `repograph init [path]` | Write a starter `repograph.toml` |

Run `repograph --help` for the full list.

## Configuration

Repograph works without configuration. To describe a project more precisely, add a `repograph.toml` at its root — zones, ignore rules, categories, units — or enable a rule pack in Settings. Bundled packs live in [packs/](packs/).

## Further reading

- [DECISIONS.md](DECISIONS.md) — current product and architecture decisions
- [contract/API.md](contract/API.md) — HTTP API
- [docs/repograph-platform-architecture.md](docs/repograph-platform-architecture.md) — platform architecture (Chinese)
- [runners/](runners/) and [extensions/](extensions/) — the bundled AI runners and extensions

## Contributing

Issues and pull requests are welcome. Before sending a change, run:

```sh
(cd web && npm run typecheck && npm test)
cargo test --workspace
```

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
