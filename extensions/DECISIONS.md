# Decisions

| Key | Choice | Why |
|---|---|---|
| packs.library | Compile zero packs into the binary; load priority is config-side `packs/` > `.repograph/packs` > `<data>/repograph/packs` > bundled `packs/`; machine choices (`pack-choices.json`) override project `use` without editing the target repo. | Shareable packs with local user control |
| extensions.extractor | Feed `extractor@1` refs, symbols, and facets into the shared index keyed by plugin id and revision; disable or update withdraws prior rows; drop edges duplicating built-in rows. | Single dependency graph across built-in and plugins |
| extensions.code_symbols | Keep `code-symbols` in a separate Rust workspace excluded from root; emit tree-sitter symbols and project-internal imports only (never std/third-party); failures skip the file, never the batch; never auto-install or auto-enable. | Optional parsers without breaking scans |
| extensions.assistant | Optional warm `assistant@1` with zero trunk provider, model, prompt, or skill logic; read-only chat ends only with staged proposals plus preimage SHA (never direct writes); cap at 2 live sessions per project and auto-reopen on crash or reclaim. | Lean durable chat without host lock-in |
