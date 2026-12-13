# Decisions

| Key | Choice | Why |
|---|---|---|
| indexing.scans | Infer undeclared top-level zones and roles from file makeup and `infer.code_markers`, never hardcoded directory names; publish complete background scans atomically; degrade visibly on watch loss with backoff reattach and full reconcile. | No silent watch loss or name hardcoding |
| catalog.records | Store git-readable `.repograph/catalog.json` with repo-relative keys and content fingerprints; auto-migrate unique content matches without Git rename detection; same-path replacement marks approved assets `待複核` while keeping document maturity. | Trustworthy records across edits |
| scan.ignores | Honor nested `.gitignore`, `.ignore`, and default ignores; declared zones and `scan.include` beat ignores; `scan.exclude`, `.git`, and `.repograph/trash` always win; never hardcode Rust dir-name ignore lists. | Skip build noise while exposing omissions |
| structure.summary | Parse YAML with `serde-saphyr` under alias, event, and scalar budgets with no file inclusion; preserve JSON number literals via borrowed `RawValue` without workspace-wide `arbitrary_precision`. | Bounded safe parsing without losing precision |
| graph.dependencies | Share `refs/deps.rs` across modules, rules, impact, and drift: managed sources to unbroken indexed targets only, excluding informal edges, templated guesses, and plain-text document mentions. | One honest dependency graph |
| docs.drift | Separate `確定` (broken, renamed via Git chain, or removed identifier) from `可能` (subject changed >=3 commits or >=80 lines post-doc); without Git report gone targets only; `已確認` persists basis until doc or subject changes. | Evidenced, dismissible drift alerts |
