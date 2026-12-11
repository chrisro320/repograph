# Asset and document classification

This external decision-model extension independently reviews Repograph asset suggestions, asset set proposals, and candidate sets. It requires Node.js 22+ or Bun and has no external npm dependencies. See [judge.mjs](judge.mjs) and [tool.mjs](tool.mjs) for all command flags and JSONL formats.

## Security and privacy

- **Sent data:** `run`, `run-sets`, and `run-candidates` send only **thumbnails (640 px wide, encoded using the actual MIME type), relative paths, file names, and classification guidance** to the configured provider. They **do not send the original suggestion**. `apply*` and `recover.mjs` work offline, write only to the catalog through `repograph`, and do not change original assets.
- **Installation and network isolation:** Folder installations read settings and keys from the personal extension settings directory. The main app's proxy permits connections only to declared domains and sources added by the user in Settings (exact host and port, including local and LAN addresses). This requires Node 22.21+ or 24.5+ with `NODE_USE_ENV_PROXY` support. Local registrations in `~/.config/repograph/tools.toml` retain their existing settings.
- **Key security:** The extension stores its keys separately, and the UI accepts keys only for writing. Settings responses, model lists, and logs do not include keys. Legacy `key_file` still supports plain-text environment variables and a single bare key; the file is not executed.
- **Writes and backups:** `apply`, `apply-sets`, and `apply-candidates` preview without writing by default. With `--yes`, they first write a backup (`<catalog>.before-judge-*.json`), then verify the version and write under the catalog lock, retaining `judge-*-applied-*.jsonl`. Restoring a complete backup overwrites all changes made since that backup and is not equivalent to `Ctrl+Z` in the UI.

## Model fallback, retries, and caching

- The default settings file is `~/.config/repograph/decisions.json` (override with `--settings FILE`). Without settings, only the built-in free model is enabled; add paid models yourself.
- **Drafting and batch classification:** Planning checks only model lists and prices; it sends no samples. Once started, requests include thumbnails or document excerpts as appropriate, relative paths, classification guidance, and categories. These features need text-output models. Eligible free models are tried first; the second opinion avoids the first model. Paid fallback is attempted only when enough budget is confirmed; models without reliable prices cannot incur charges. The ceiling uses the highest price tier, output limit, image count, and twice the request size (bounded by the model's input capacity). During planning the app provides the largest request size for each kind; otherwise the model's input capacity is used. A paid request with an unknown outcome is charged at its per-request ceiling.
- **Question ranking:** Questions and candidate excerpts are sent only when ranking is requested. Only free text-capable models are used.
- **Model testing:** Only the saved primary model is tested. Image-capable models receive the built-in test image; text-only models receive a text question. Rehoming skips text-only models and does not send thumbnails to them.
- Model lists come directly from the source; unlisted identifiers can be added manually. Remote models without reliable pricing or context display “Price unavailable” and do not run billable work.
- Model order is saved after each change and can be undone. Legacy custom endpoints continue using their configured input types and protocol.
- **Local Ollama:** Uses native `/api/chat`, sets `num_ctx` based on estimated input (starting at 8K, capped at the model's training context), and requests JSON. Output is reduced to fit remaining context; requests that cannot fit are skipped rather than silently truncated.
- **Reasoning models:** OpenRouter models marked as supporting `reasoning` receive a low reasoning effort with reasoning hidden, plus a separate reasoning allowance (2,048 tokens for classification, 8,192 for drafting, and 1,024 for ranking), included in the cost ceiling. A returned category name or full path is converted to an ID only when it uniquely identifies a category.
- **Timeouts:** Each call has a work-specific limit: 45 seconds for classification, 110 for drafting, and 16 for ranking. Attempts for one item share an overall budget within the app's extension timeout.
- **Fallback:** Models are tried in `model_order` (or `providers` order). Fallback happens only on request failure, refusal, or invalid answer format; `unclear`, disagreement, and low confidence are valid answers. OpenRouter `401/402/403/404` disables that model for the run; `429` and `5xx` use exponential backoff of 1 / 2 / 4 / 8 seconds for up to 4 retries (`Retry-After` is capped at 60 seconds).
- **Free first:** `run-candidates` uses only free models by default (`:free` or `"free": true`). If unavailable, it records items for retry and exits with code `2` rather than silently using paid models; use `--allow-paid` to opt in.
- **Prompt caching and billing:** OpenAI Decisions places shared guidance before the cache boundary. At least **1,024 shared input tokens** are required for cache reuse. Costs use `usage.cost` when available; otherwise OpenAI cost is estimated as `usage.input_tokens × 0.10 / 1,000,000` without a cache discount.

## Common commands

Standalone `run*`, `apply*`, and `recover.mjs` commands accept `--lang en`, `--lang zh-CN`, or `--lang zh-TW`. `REPOGRAPH_LANG` sets the default; otherwise they use `zh-TW`. Plugin requests receive the locale from Repograph.

```sh
node runners/decisions/judge.mjs run --server http://127.0.0.1:7911 --out results.jsonl --guide presets/<project>/GUIDE.md
node runners/decisions/judge.mjs apply --results results.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/judge.mjs run-sets --server http://127.0.0.1:7911 --out sets-results.jsonl
node runners/decisions/judge.mjs apply-sets --results sets-results.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/judge.mjs run-candidates --server http://127.0.0.1:7911 --repo "$repo" --config "$config" --catalog "$catalog" --out candidates.jsonl
node runners/decisions/judge.mjs apply-candidates --results candidates.jsonl --repo "$repo" --config "$config" --catalog "$catalog" --threshold 0.8 [--yes]
node runners/decisions/recover.mjs --repo "$repo" --catalog "$work/catalog.json" --dry-run
node --test runners/decisions/*.test.mjs
```

## References

- [OpenRouter Decisions guide](https://openrouter.ai/docs/guides/features/decisions)
- [OpenAI Decisions guide](https://developers.openai.com/api/docs/guides/decisions) and [API reference](https://developers.openai.com/api/reference/resources/decisions/methods/create)
- [Repograph contract](../../contract/API.md)
