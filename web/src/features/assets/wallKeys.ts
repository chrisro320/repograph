export interface WallCell { x: number; y: number; width: number; height: number }

export const wallMoves: Record<string, true> = { ArrowLeft: true, ArrowRight: true, ArrowUp: true, ArrowDown: true, Home: true, End: true, PageUp: true, PageDown: true };

const near = .5;

function overlap(a0: number, a1: number, b0: number, b1: number) {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

function best(candidates: number[], score: (index: number) => readonly number[]) {
  let chosen: number | null = null, top: readonly number[] = [];
  for (const index of candidates) {
    const value = score(index);
    let better = chosen === null;
    for (let i = 0; !better && i < value.length; i++) {
      if (value[i] !== top[i]) { better = value[i] < top[i]; break; }
    }
    if (better) { chosen = index; top = value; }
  }
  return chosen;
}

export function stepCell(cells: readonly WallCell[], from: number, key: string, page: number, usable: (index: number) => boolean): number | null {
  const current = cells[from];
  if (!current) return null;
  const indices: number[] = [];
  for (let i = 0; i < cells.length; i++) if (i !== from && usable(i)) indices.push(i);
  if (!indices.length) return null;
  const right = current.x + current.width, bottom = current.y + current.height;
  const center = current.x + current.width / 2;
  const across = (cell: WallCell) => Math.max(0, overlap(current.x, right, cell.x, cell.x + cell.width));
  const centerGap = (cell: WallCell) => Math.abs(cell.x + cell.width / 2 - center);
  if (key === 'Home') return Math.min(...indices) < from ? Math.min(...indices) : null;
  if (key === 'End') return Math.max(...indices) > from ? Math.max(...indices) : null;
  if (key === 'ArrowRight' || key === 'ArrowLeft') {
    const forward = key === 'ArrowRight';
    const beside = indices.filter(i => {
      const cell = cells[i];
      return overlap(current.y, bottom, cell.y, cell.y + cell.height) > near && (forward ? cell.x >= right - near : cell.x + cell.width <= current.x + near);
    });
    const sideways = best(beside, i => [forward ? cells[i].x - right : current.x - cells[i].x - cells[i].width, Math.abs(cells[i].y - current.y)]);
    if (sideways !== null) return sideways;
    const wrapped = indices.filter(i => forward ? cells[i].y > current.y + near : cells[i].y < current.y - near);
    return best(wrapped, i => forward ? [cells[i].x, cells[i].y] : [-cells[i].x, -cells[i].y]);
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const down = key === 'ArrowDown';
    const beyond = indices.filter(i => down ? cells[i].y >= bottom - near : cells[i].y + cells[i].height <= current.y + near);
    const distance = (cell: WallCell) => down ? cell.y - bottom : current.y - cell.y - cell.height;
    const aligned = beyond.filter(i => across(cells[i]) > near);
    return aligned.length ? best(aligned, i => [distance(cells[i]), -across(cells[i]), centerGap(cells[i])])
      : best(beyond, i => [distance(cells[i]), centerGap(cells[i])]);
  }
  if (key === 'PageDown' || key === 'PageUp') {
    const down = key === 'PageDown';
    const target = down ? current.y + page : current.y - page;
    const lane = indices.filter(i => across(cells[i]) > near && (down ? cells[i].y > current.y + near : cells[i].y < current.y - near));
    if (!lane.length) return stepCell(cells, from, down ? 'End' : 'Home', page, usable);
    return best(lane, i => {
      const cell = cells[i];
      const reach = target < cell.y ? cell.y - target : target > cell.y + cell.height ? target - cell.y - cell.height : 0;
      return [reach, down ? -cell.y : cell.y];
    });
  }
  return null;
}
