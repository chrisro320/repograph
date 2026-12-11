import type { UnitType, UnitSummary } from '@contract';

export const unitTypes: UnitType[] = [
  {"id":"task","label":"Field work","groups":[{"id":"active","label":"In progress","units":[]},{"id":"review","label":"Ready for review","units":[]},{"id":"paused","label":"Paused","units":[]},{"id":"archived","label":"Archived","units":[]},{"id":"other","label":"其他","units":[]}]},
] satisfies UnitType[];

export const unitSeeds: (Pick<UnitSummary, 'type' | 'id' | 'title' | 'status' | 'status_label' | 'group'> & { manifest: string; members: { path: string; mtime: string }[] })[] = [
  {"type":"task","id":"work-items/archive/palette-trial","title":"Record the first contrast trial","status":"review","status_label":"In review","group":"archived","manifest":"work-items/archive/palette-trial/TASK.md","members":[{"path":"work-items/archive/palette-trial/TASK.md","mtime":"2026-11-25T09:30:00.000Z"}]},
  {"type":"task","id":"work-items/review/signal-trial","title":"Review the drift signal clip","status":"review","status_label":"In review","group":"review","manifest":"work-items/review/signal-trial/TASK.md","members":[{"path":"work-items/review/signal-trial/TASK.md","mtime":"2026-11-25T09:30:00.000Z"},{"path":"work-items/review/signal-trial/scan-proof.png","mtime":"2026-11-25T09:30:00.000Z"}]},
  {"type":"task","id":"work-items/route-audit","title":"Audit the morning survey route","status":"active","status_label":"In progress","group":"active","manifest":"work-items/route-audit/TASK.md","members":[{"path":"work-items/route-audit/TASK.md","mtime":"2026-11-25T09:30:00.000Z"},{"path":"work-items/route-audit/review.md","mtime":"2026-11-25T09:30:00.000Z"},{"path":"work-items/route-audit/route-sketch.png","mtime":"2026-11-25T09:30:00.000Z"},{"path":"work-items/route-audit/route.json","mtime":"2026-11-25T09:30:00.000Z"}]},
] satisfies (Pick<UnitSummary, 'type' | 'id' | 'title' | 'status' | 'status_label' | 'group'> & { manifest: string; members: { path: string; mtime: string }[] })[];
