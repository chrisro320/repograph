# Agent Rules

## Boundaries
- Keep host code domain-, project-, and vendor-agnostic; put domain conventions in `packs/`, `extensions/`, or `presets/`.
- Keep model providers, prompts, skills, and credentials in plugins; never call external models or echo keys from the host.
- Keep `extensions/code-symbols` in its separate Rust workspace; never auto-install or auto-enable it.
- Read Git history via the Git CLI only; never add `libgit2` or Git write operations.
- Reuse `web/src/shared/MarkdownPreview.tsx` for Markdown in Docs, Tree, Inbox, and Assistant.

## Safety
- Before launching a dev Electron build, isolate `--user-data-dir` and platform config (`XDG_CONFIG_HOME` on Linux) before single-instance lock acquisition.
- Let the user publish desktop release drafts unless they explicitly delegate publication for that release.

## Workflow
- Verify motion, transitions, flicker, and jumps only by source analysis or moving video reviewed with `media-viewer`; never judge or cite static screenshots or frame numbers.
- Define visual fixes in the user's visible terms and fix the shared root cause; do not substitute fades, shorter delays, or invented timings.
- Before packaging or GUI-checking after rebuilding `web/dist`, verify the running server serves the new bundle hash.
- Keep prior screen content until new data and main media are ready; clip animated children and measure real box widths to prevent blank flashes or jumps.

## Conventions
- Require self-explanatory UI in every UI-agent brief; never add explanatory copy, defensive disclaimers, or tutorial filler unless the user asks.
- Prefer single-step actions and undo to edit modes or multi-confirm dialogs.
- Commit inline edits on a blank-area click without requiring Enter; keep Escape for cancel and do not start a selection from that click.
- Discard files in one step straight to the restorable trash with undo; never reintroduce staging baskets, per-item ticking, protection gates, or confirmations before discarding.
- Never expose cost, spending, or budget-cap UI; keep judgment a one-click action.
- Keep the warm-paper/deep-stone field-guide aesthetic; use restrained flat fallback artwork, not cartoons, dimensional illustrations, neon glow, or admin tables.
- Avoid duplicate navigation entries.
- Share the same in-place expansion, member preview, multi-select, drag-out, and dismissal behavior across gallery folder and asset-set cards and the review strip; dragging out leaves a set or lifts a folder member to the parent category.
- Preserve native scrolling; never use DOM pooling, Canvas bypass, or `::-webkit-scrollbar`; use the shared pane-edge rail for desktop.
- Render floating menus and popovers in the top layer with `popover` to avoid pointer offsets inside transformed dialogs.
