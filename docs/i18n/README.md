# Localizing Repograph

Repograph ships in English (`en`), Simplified Chinese (`zh-CN`) and Traditional Chinese (`zh-TW`). Traditional Chinese is the source language. Use [glossary.md](glossary.md) for every term.

## Web UI

Messages live in `web/src/i18n/messages/<locale>/<namespace>.ts`. `zh-TW` is the source; its shape defines the `Messages` type, so `en` and `zh-CN` must have exactly the same keys and parameter lists or type checking fails.

```ts
import { t } from '../../i18n';

<button>{t.common.cancel}</button>
<PageHeading name={t.assets.title} />
<span>{t.assets.assetCount(total)}</span>
```

- Import only from the public `i18n` index. Catalog files may import helpers from `../../locale`.
- The locale is fixed for the lifetime of the page. Choosing a language in Settings stores it and reloads, so module-level constants built from `t` are fine.
- Keys are camelCase and grouped by component or screen: `t.assets.toolbar.display`, `t.cleanup.trashView.empty`.
- Trash copy describes moving a file or whole group directly to trash in one step, with undo and restoration from trash.
- Keep zh-TW text exactly as it was when moving a string into the catalog. Copy changes are separate work.
- Messages with values are functions with named, typed parameters. Never build sentences from fragments.

| Locale | Message |
|---|---|
| zh-TW | ``assetCount: (n: number) => `${number.format(n)} 件素材` `` |
| en | `assetCount: (n: number) => count(n, 'asset', 'assets')` |
| zh-CN | ``assetCount: (n: number) => `${number.format(n)} 个素材` `` |

- Rich text (keyboard hints, links, emphasis) uses functions that take `ReactNode` parameters and return a `ReactNode[]`; catalogs stay plain `.ts` without JSX.
- Format numbers, dates and lists with `number`, `percent`, `shortDate`, `fullDate`, `relativeTime`, `conjunction` and sort user-visible labels with `collator` from the i18n index. Never pass a hard-coded locale such as `'zh-TW'` to `Intl`. Data keys (for example the `en-CA` day key used for grouping) stay unchanged.
- Do not translate data: file paths, category and set names, model output, server responses, mock fixtures in `web/src/api/mock/`.
- Logic must never compare against displayed text. Use stable ids or codes. When the server still sends Chinese text that the UI must recognise, keep the legacy comparison and list it in your report.
- Code that intentionally detects Chinese characters (for example deciding whether a search query is a question) is allowed; list it in your report so it can be added to the coverage test allowlist.

`web/tests/i18n-coverage.test.ts` fails on any Chinese character in UI source outside the zh-TW and zh-CN catalogs, on empty messages, on Chinese in English messages, on traditional characters in zh-CN and on simplified characters in zh-TW. Folders still being extracted are listed in `pending`.

## Style

- English: Title Case for page names, sentence case for everything else, plain and short, no "please", ASCII punctuation, full plural forms.
- Simplified Chinese: mainland vocabulary from the glossary (项目, 文件 = file, 文档 = document, 插件, 回收站, 设置), full-width punctuation, “” quotes.
- Error and empty-state text says what happened and what to do next. No defensive disclaimers and no tutorials for obvious controls.
