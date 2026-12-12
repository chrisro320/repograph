# Repograph desktop

The desktop app wraps the Repograph interface in its own window and manages recent projects. Download it from [GitHub Releases](https://github.com/chrisro320/repograph/releases/latest); first-launch steps for each system are in the [main README](../README.md#first-launch).

## Starting

Open Repograph from the Start menu (Windows), Applications (macOS) or the app menu (Linux). On Linux you can also run:

```sh
repograph-desktop [project folder] [--config file] [--catalog file] [--read-only] [--judge extension-id]
```

Repograph reopens the last project and page. Click the project name at the top left to switch between recent projects, remove one from the list (undoable), toggle read-only, or add a local project folder. `Ctrl+Shift+O` (`⇧⌘O` on macOS) or `--launcher` opens the full project launcher, where you can also pick a settings file and a catalog.

Opening the launcher or switching projects keeps your current work: **Back** or Esc returns to it, and Repograph switches only after the new project's index, catalog and pages have loaded. When a newly added folder has no `.repograph/catalog.json`, its catalog is kept in Repograph's data folder instead of inside the project.

`--judge` picks which classifier extension enabled in the project to use; without it Repograph chooses one. It accepts only an extension id, never a command.

**Settings → Appearance → Motion** follows the system by default. Choose **On** to keep effects such as the file stack opening even when desktop animations are disabled, or **Off** to keep previews without motion.

## Files

| | Linux | macOS | Windows |
|---|---|---|---|
| Recent projects and window preferences (`desktop-state.json`) | `~/.config/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |
| Catalogs for projects without `.repograph/` | `~/.local/share/repograph` | `~/Library/Application Support/repograph` | `%APPDATA%\repograph` |

The browser version (`repograph serve`) shares the same recent-project list.

## Extensions

**Settings → Extensions → Install extension…** lists the bundled extensions with their purpose and permissions; click **Install**. When a project recommends an extension that has a bundled version, its details offer **Install bundled version**. Installing only copies files; turn the extension on for a project and confirm its permissions when you need it.

On Linux, **Choose folder…** installs an extension from another author, and every extension runs inside the `bubblewrap` sandbox. Windows and macOS run only the bundled extensions, without a sandbox; see [Platforms](../README.md#platforms).

## Building

From the repository root, with Node.js 22.12 or later, npm and a Rust toolchain:

```sh
node desktop/scripts/stage.mjs
cd desktop && npm ci && npx electron-builder --publish never
```

This builds the packages for the system you are on into `desktop/dist/`. On Linux, `./desktop/build-deb.sh` builds only the `.deb`.

Before shipping a Linux package, run `node desktop/check-delivery.mjs desktop/dist/<package>.deb` and wait until every check passes. It unpacks the package without installing it, opens a temporary project with the packaged binary, and checks the version, the extension list and the Documents page. `node desktop/check-delivery.mjs --binary target/release/repograph` runs the same checks against a local build, but does not replace checking the real package.

For Linux AppImage iterations, quit any running Repograph window and launch the new `.AppImage` directly. It has a separate desktop identity from the `.deb` and shares the same preferences and recent projects. With `playwright-core` installed in `desktop/`, run `node desktop/scripts/smoke.mjs desktop/dist/Repograph-$(node scripts/version.mjs)-linux-x86_64.AppImage target/appimage-smoke` from the repository root. This also checks the mounted icons and runs a sandboxed classification estimate in a temporary profile without starting a batch.

## Development

To measure a test instance, start it with a separate `XDG_CONFIG_HOME` and `REPOGRAPH_DESKTOP_DEVTOOLS=1`. Chromium then serves DevTools on a random local port, printed to stderr. Anyone who connects can control that instance; normal use does not need this variable.
