# Decisions

| Key | Choice | Why |
|---|---|---|
| gallery.folders | Subcategory folder cards (with subtree totals, hover preview, and drop-to-categorize) sit above and outside asset indices; browsing defaults to direct level with opt-in descendants, while search and legacy filters stay recursive; collapsed sets sort before single assets in both asc and desc before pagination. | Coherent browsing vs searching and stable paging |
| docs.rendering | Share one Markdown parser and typography across Docs, Tree, Inbox, and Assistant: CJK-friendly emphasis, attribute-free `<br>` only (never raw HTML), strict Mermaid without HTML labels and both themes prerendered; overflowing tables and diagrams share the reading left axis and expand in a `寬讀` dialog. | Safe readable rendering across all four surfaces |
| hygiene.triage | Prioritize actionable triage over vanity KPI charts: hide unconfigured zero-rule tabs, quiet passing checks, use disjoint drillable folder breakdowns, keep noise opt-in; Overview and CLI stay managed-only. | Actionable hygiene without dashboard slop |
| sets.membership | Views and models belong to at most one set (manual >=1, proposed >=2); never auto-group across directories by default name or date alone; skip and dissolve save membership digests so dismissed groups do not re-ask. | Safe set assembly without repeat prompts |
| overlays.floating | Floating menus and popovers render in the top layer (`popover`) so transformed `<dialog>` elements never offset pointer coordinates; blank outside click closes only the top overlay without stealing focus or flying media behind covered targets. | Accurate placement and stacking |
| filters.saved | Store saved gallery and document filters in personal desktop settings or browser `localStorage` per normalized repo root so they work in read-only mode and never dirty the target repo. | Personal views without repo writes |
