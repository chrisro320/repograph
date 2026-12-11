# Code declarations and references (`code-symbols`)

This optional `extractor@1` extension adds declarations to RepoGraph's shared index. For example, `struct Wing` and its `power` field each have a symbol; the `scope` of `power` is `Wing`, and `line` is the line containing the field name, starting at 1. Use `GET /api/extracts?path=…` to inspect the source extension, version, and results.

To see how changes to a file affect the project, use Structure → Module map to view references between modules, or inspect a file's impact. The extension reads the project's own aliases, packages, and workspace configuration; standard libraries and third-party packages are not treated as broken links.

## Build and install

Run from the RepoGraph repository root on Linux (requires Rust/Cargo and C and C++ compilers):

```sh
sh extensions/code-symbols/build.sh
```

After building from source, select **`target/extension-packages/code-symbols/`** in Settings → Install extension. In the `.deb` desktop app, find Code declarations and references under Bundled extensions and select Install. New installations are disabled by default; review the read-only project permission, then enable the extension for the projects that need it. Disabling it removes its index results.

Parsers are bundled with the binary. Cargo needs to fetch the locked dependencies for the initial source build; installation and execution do not download grammars, require language servers or project toolchains, or execute project code. The extension does not request network, external program, or staging write permissions.

## Scope and limits

- Rust, TypeScript/TSX, JavaScript/JSX, Python, Go, C, C++, C#, Java, Kotlin, GDScript, GDShader, Luau, and Swift are supported. HTML `id` attributes, XML IDs and named resources, and CSS selectors, custom properties, and animations are also recognized. See `plugin.toml` for the full extension list; `.h` uses the C++ grammar.
- File references are also recognized for Rust, TypeScript/JavaScript, Python, Go, C/C++, Java/Kotlin, and GDScript. Go targets are package directories. This is not a compiler: it does not perform type inference, cross-file symbol resolution, or call analysis. `scope` is the nearest container name, not the fully qualified name.
- Per-file limits are 2 MiB of UTF-8 source, 2 seconds of parsing, and 246 KiB of serialized output. An unreadable file, non-regular file, link, incomplete syntax, timeout, or oversized result causes the whole file to be skipped rather than publishing a partial outline. Failure of one file does not affect others in the batch.
- Each batch respects the host's 4 MiB response limit. Caches distinguish extension revision, configuration files, source paths, and content fingerprints; changes to aliases, workspaces, or other declared configuration trigger re-extraction on the next scan. Packages that cannot be confirmed as belonging to the project and references resolvable only through generated header search directories are excluded from the module map.
- An `extends` reference to a custom file name such as `base.json` is still read, but changing only that file does not automatically refresh the reference index.

## Verification

After building, run from the repository root:

```sh
python3 extensions/code-symbols/tests/protocol.py
python3 extensions/code-symbols/tests/server.py target/release/repograph
python3 extensions/code-symbols/tests/benchmark.py /path/to/repo
```

The second command needs a local `repograph` and bubblewrap. It creates a temporary project and home directory, then installs, enables, and queries the index on an ephemeral port. The third needs Linux, Python 3.11+, ripgrep, and bubblewrap. It enumerates non-ignored supported files in an isolated XDG environment and launches read-only, networkless sandboxes in batches of 16 files. Timing includes SHA-256, process startup, protocol handshake, parsing, and reading results, but excludes enumeration and server cache writes. Memory is the peak PSS of the sandbox process tree, sampled every 5 ms.
