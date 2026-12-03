export const PATCH_PAGE_SIZE = 96;
type LineKind = 'meta' | 'hunk' | 'context' | 'add' | 'remove';
interface Cursor { offset: number; old: number; next: number; oldLeft: number; newLeft: number }
interface PatchIndex { checkpoints: Cursor[]; total: number; additions: number; deletions: number }
export interface PatchLine { text: string; kind: LineKind; before: number | null; after: number | null }

function advance(line: string, c: Cursor): LineKind {
  if (line.startsWith('@@')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      c.old = Number(h[1]); c.oldLeft = Number(h[2] ?? 1);
      c.next = Number(h[3]); c.newLeft = Number(h[4] ?? 1);
      return 'hunk';
    }
  }
  // Only hunk content consumes line numbers. In particular, +++/--- can be either
  // filename headers or actual changed lines, and a missing-newline marker consumes neither side.
  switch (line[0]) {
    case ' ': if (c.oldLeft && c.newLeft) { c.old++; c.next++; c.oldLeft--; c.newLeft--; return 'context'; } break;
    case '+': if (c.newLeft) { c.next++; c.newLeft--; return 'add'; } break;
    case '-': if (c.oldLeft) { c.old++; c.oldLeft--; return 'remove'; } break;
    case '\\': return 'meta';
  }
  c.oldLeft = c.newLeft = 0;
  return 'meta';
}

function walkPage(patch: string, cursor: Cursor, visit: (kind: LineKind, line: string, c: Cursor) => void) {
  let n = 0;
  while (n < PATCH_PAGE_SIZE && cursor.offset < patch.length) {
    const lf = patch.indexOf('\n', cursor.offset);
    const end = lf < 0 ? patch.length : lf;
    const line = patch.slice(cursor.offset, lf >= 0 && patch[end - 1] === '\r' ? end - 1 : end);
    cursor.offset = lf < 0 ? end : lf + 1;
    visit(advance(line, cursor), line, cursor);
    n++;
  }
  return n;
}

// For a 1 MiB patch, retain one cursor per page rather than a DOM row or a parsed object per line.
export function indexPatch(patch: string): PatchIndex {
  const c: Cursor = { offset: 0, old: 0, next: 0, oldLeft: 0, newLeft: 0 };
  const index: PatchIndex = { checkpoints: [], total: 0, additions: 0, deletions: 0 };
  const count = (kind: LineKind) => { if (kind === 'add') index.additions++; else if (kind === 'remove') index.deletions++; };
  while (c.offset < patch.length) {
    index.checkpoints.push({ ...c });
    index.total += walkPage(patch, c, count);
  }
  return index;
}

export function patchPage(patch: string, index: PatchIndex, page: number): PatchLine[] {
  const start = index.checkpoints[page - 1];
  const lines: PatchLine[] = [];
  if (start) walkPage(patch, { ...start }, (kind, text, c) => lines.push({ kind, text,
    before: kind === 'remove' || kind === 'context' ? c.old - 1 : null,
    after: kind === 'add' || kind === 'context' ? c.next - 1 : null }));
  return lines;
}
