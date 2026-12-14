<img src="desktop/icons/icon.png" width="72" height="72" align="right" alt="">

# Repograph

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

Repograph is a local console for understanding and tidying a repository. It scans a project folder — code, images, 3D models, audio, documents — and shows what is there, how files reference each other, which documents are current, and what can be cleaned up safely.

Your files stay untouched unless you act, and what you do can be undone.

![Repograph project overview](docs/images/overview-en.webp)

## Who it is for

Projects that have grown past what a file tree can explain: a game with thousands of art assets and design notes, a design system, a monorepo with years of documents, a research repo full of experiments. Repograph works with any folder, with or without Git, and needs no changes to the repository itself.

## What you can do

- **Overview** — the project's make-up at a glance: file composition, a health pulse, what needs your attention, recent changes.
- **Gallery** — browse subfolders first, then asset sets and individual files at the current level. Optionally include all subcategories. Send unsorted assets to an AI model in one click: confident results are applied as a single undoable step, uncertain ones wait in the Inbox for you.
- **Documents** — the shelf prioritizes current documents. Older versions can stay pinned with archive and replacement indicators. Expand wide tables and diagrams, follow links and return to your reading position.
- **Structure** — the real folder tree with each zone's purpose, and a module map that shows dependency layers. Declared boundaries can be checked in CI.
- **Health Radar** — review broken links, duplicates and outdated documents first. Fix every wrong file extension, point moved links to their new paths, or remove links to deleted files in one step, then undo the whole step if needed. When no direct reference is found, inspect scan coverage, folder references and working-file mentions. Drill into disk usage one folder at a time.
- **Inbox** — suggestions waiting for a decision, one at a time; one decision finishes an item.
- **Cleanup** — collect candidates in a basket, see what still references each file, and move them to Repograph's trash. Referenced and protected files are held back unless you explicitly allow them; trash can be restored.
- **Git Changes** — browse branches and merges, search commits and compare text or images side by side. Hover for a local summary without calling an AI model.
- **Project units** — work units defined by rule packs (for example task folders), each with its documents, assets and status.
- **Assistant** — ask questions about the project. Answers cite the files and lines they rely on. Proposed edits arrive as diffs you review; the assistant cannot write on its own.

The sidebar adapts to the project: an asset-heavy repository opens on the gallery, a code-heavy one on the structure.

## How it treats your project

- **Read-first.** Scanning never modifies files. Organizing data is kept in a catalog — either `.repograph/catalog.json` inside the project (plain JSON, reviewable in Git) or in your user data folder.
- **Undo everywhere.** Categorizing, moving, cleanup and assistant edits can all be undone; only emptying Repograph's trash is permanent.
- **Local.** Repograph runs on your machine and serves its interface on `127.0.0.1`. AI features are optional and use the model provider you configure.
- **Extensible.** Rule packs teach Repograph about a kind of project (file kinds, reference rules, units, categories). Extensions add judges, previewers, panels and checks.

## Download

Get the latest build from [GitHub Releases](https://github.com/chrisro320/repograph/releases/latest).

| System | File |
|---|---|
| Windows 10 or 11, 64-bit | `Repograph-<version>-windows-x64-setup.exe` |
| macOS on Apple Silicon (M1 or later) | `Repograph-<version>-macos-arm64.dmg` |
| Debian, Ubuntu and derivatives, x64 | `repograph_<version>_amd64.deb` |
| Other Linux distributions, x64 | `Repograph-<version>-linux-x86_64.AppImage` |
| Command line only | `repograph-<version>-linux-x64.tar.gz`, `-windows-x64.zip` or `-macos-arm64.tar.gz` |

### First launch

Builds are not code-signed yet, so Windows and macOS warn the first time you open them.

**Windows.** Run the installer. When SmartScreen shows “Windows protected your PC”, click **More info**, then **Run anyway**.

**macOS.** Open the `.dmg` and drag Repograph to Applications. The first time you open it, macOS says it cannot verify the app; click **Done**. Open **System Settings → Privacy & Security**, scroll to Security, click **Open Anyway** next to Repograph and confirm. If macOS instead says the app is damaged, run this in Terminal and open it again:

```sh
xattr -dr com.apple.quarantine /Applications/Repograph.app
```

**Linux (.deb).** Install with `sudo apt install ./repograph_<version>_amd64.deb`, then start Repograph from the app menu.

**Linux (AppImage).** Make the file executable with `chmod +x Repograph-*.AppImage` and run it. If it does not start, install FUSE 2 (`libfuse2`). Extensions need `bubblewrap`; the `.deb` installs it for you.

**Command line.** Unpack the archive and run `repograph serve /path/to/project` (Windows: `repograph.exe serve C:\path\to\project`). The interface opens in your browser. If macOS blocks the downloaded binary, run `xattr -d com.apple.quarantine repograph` in the unpacked folder.

## Platforms

| | Linux | Windows | macOS |
|---|---|---|---|
| Desktop app and command line | Yes | Yes | Yes |
| Bundled AI classifier, assistant and code symbols | Yes, in a `bubblewrap` sandbox | Yes, without a sandbox | Yes, without a sandbox |
| Extensions installed from a folder | Yes, in a `bubblewrap` sandbox | No | No |

On Windows and macOS the bundled extensions run as ordinary programs with your user's permissions and connect directly to the model providers you configure. Extensions from other authors need the Linux sandbox, so Repograph refuses to run them on other systems.

The desktop app brings its own Node.js for the AI classifier and assistant. With the command-line build, install Node.js 22 or later. The assistant also needs the [Pi coding agent](https://www.npmjs.com/package/@mariozechner/pi-coding-agent) (`pi` command); without it, the assistant says Pi is missing.

## Language

Repograph starts in your system language when it is English, Simplified Chinese or Traditional Chinese, and in English otherwise. Change it under **Settings → Appearance → Language**; AI classification notes and assistant replies follow the same language. The command line follows `--lang`, then `REPOGRAPH_LANG`, then the system language.

## Settings and data

| | Linux | macOS | Windows |
|---|---|---|---|
| Settings | `~/.config/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| Catalogs for projects without `.repograph/` | `~/.local/share/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| Thumbnails and caches | `~/.cache/repograph` | `~/Library/Caches/repograph` | `%LOCALAPPDATA%\repograph` |

On Linux the `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` variables are honored.

## Status

Repograph is in early, active development. Changes are listed with each [release](https://github.com/chrisro320/repograph/releases).

## Build from source

Requirements: Rust (stable), Node.js 22.12 or later with npm, and Git. On Windows, run the commands in PowerShell 7 or Git Bash.

```sh
git clone https://github.com/chrisro320/repograph.git
cd repograph
cd web && npm ci && npm run build && cd ..
cargo build --release --locked -p repograph
./target/release/repograph serve /path/to/your/project
```

On Windows, start `target\release\repograph.exe` instead. `serve` opens the interface in your browser at `http://127.0.0.1:7878`. Add `--read-only` to browse without making any changes, or `--port` to pick another port.

Desktop app for the system you are on (Windows installer, macOS `.dmg`, or Linux `.deb` and AppImage), written to `desktop/dist/`:

```sh
node desktop/scripts/stage.mjs
cd desktop && npm ci && npx electron-builder --publish never
```

See [desktop/README.md](desktop/README.md) for desktop options.

## Try the demo project

[examples/demo-project](examples/demo-project) is a small fictional project — a coastal survey team's atlas with images, a 3D model, audio, video, documents and work items — for trying Repograph without opening your own files. From a clone of this repository, after building:

```sh
./target/release/repograph serve examples/demo-project --read-only
```

In the desktop app, open the `examples/demo-project` folder instead. Drop `--read-only` to try organizing and cleanup as well; `git restore examples/demo-project && git clean -fdx examples/demo-project` puts the folder back.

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
