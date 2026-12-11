import { t } from '../../i18n';
import type { ModuleNode } from '@contract';
import { href } from '../../routes';

export function readModuleLocation(params: URLSearchParams) {
  return { modules: params.get('view') === 'modules', scope: params.get('scope') || undefined, docs: params.get('docs') === '1' };
}

export function moduleHref(scope: string | undefined, docs: boolean) {
  return href('tree', { view: 'modules', scope, docs: docs ? 1 : null });
}

export function moduleLabel(node: ModuleNode) {
  const folder = node.label === '.' ? t.tree.root : node.label;
  return node.kind === 'loose' ? t.tree.looseFiles(folder) : node.kind === 'rest' ? t.tree.otherFolders(folder) : node.label;
}
export const nodeWidth = 136;
export const nodeHeight = 52;
const column = 154;
const row = 126;
const padding = 60;

type Point = { x: number; y: number; layer: number; order: number };

export type ModuleGeometry = { width: number; height: number; points: ReadonlyMap<string, Point> };

export function moduleColumns(viewport: number) {
  return Math.max(1, Math.floor((viewport / .74 - padding * 2 - nodeWidth) / column) + 1);
}

export function mapGeometry(nodes: readonly Pick<ModuleNode, 'id' | 'layer' | 'order'>[], limit = Infinity, previous?: ModuleGeometry): ModuleGeometry {
  const layers = new Map<number, number>();
  for (const { layer, order } of nodes) layers.set(layer, Math.max(layers.get(layer) ?? 0, order + 1));
  const columns = Math.max(1, Math.min(limit, Math.max(0, ...layers.values())));
  const gutters = new Map<number, number>();
  let rowOffset = 0;
  for (const layer of [...layers.keys()].sort((a, b) => a - b)) {
    gutters.set(layer, rowOffset);
    rowOffset += Math.ceil(layers.get(layer)! / columns);
  }
  const width = Math.max(previous?.width ?? 0, padding * 2 + nodeWidth + (columns - 1) * column);
  const points = new Map<string, Point>(), byRow = new Map<number, Point[]>();
  const place = (id: string, point: Point) => {
    points.set(id, point);
    let peers = byRow.get(point.layer);
    if (!peers) { peers = []; byRow.set(point.layer, peers); }
    peers.push(point);
  };
  for (const { id } of nodes) {
    const position = previous?.points.get(id);
    if (position) place(id, position);
  }
  const candidates = previous ? nodes.slice().sort((a, b) => a.layer - b.layer || a.order - b.order) : nodes;
  for (const { id, layer, order } of candidates) {
    if (points.has(id)) continue;
    const yIndex = gutters.get(layer)! + Math.floor(order / columns), xIndex = order % columns;
    const count = Math.min(columns, layers.get(layer)! - (order - xIndex));
    const x = padding + (width - (2 * padding + nodeWidth + (count - 1) * column)) / 2 + xIndex * column;
    let visualRow = yIndex;
    while (byRow.get(visualRow)?.some(peer => Math.abs(peer.x - x) < nodeWidth + 8)) visualRow++;
    place(id, { x, y: padding + visualRow * row, layer: visualRow, order: xIndex });
  }
  const height = Math.max(padding * 2 + nodeHeight, ...Array.from(points.values(), point => point.y + nodeHeight + padding));
  return { width, height, points };
}

export function edgeGeometry(from: Point, to: Point, width: number) {
  const a = from.x + nodeWidth / 2, b = to.x + nodeWidth / 2;
  if (from.layer === to.layer) {
    const lower = a < b;
    const direction = lower ? 1 : -1;
    const depth = Math.min(32, 18 + Math.abs(a - b) / column * 3);
    const y = from.y + (lower ? nodeHeight : 0), bend = y + direction * depth;
    return { path: `M ${a} ${y} V ${bend - direction * 8} Q ${a} ${bend}, ${a + direction * 8} ${bend} H ${b - direction * 8} Q ${b} ${bend}, ${b} ${bend - direction * 8} V ${y}`,
      x: (a + b) / 2, y: bend };
  }
  const down = from.layer < to.layer;
  const y1 = from.y + (down ? nodeHeight : 0), y2 = to.y + (down ? 0 : nodeHeight);
  const middle = (y1 + y2) / 2;
  if (Math.abs(from.layer - to.layer) === 1) {
    return { path: 'M ' + a + ' ' + y1 + ' C ' + a + ' ' + middle + ', ' + b + ' ' + middle + ', ' + b + ' ' + y2, x: (a + b) / 2, y: middle };
  }
  const lane = a + b < width ? padding / 2 : width - padding / 2;
  const bend = down ? 26 : -26;
  return { path: 'M ' + a + ' ' + y1 + ' Q ' + a + ' ' + (y1 + bend) + ', ' + lane + ' ' + (y1 + bend) + ' L ' + lane + ' ' + (y2 - bend)
    + ' Q ' + b + ' ' + (y2 - bend) + ', ' + b + ' ' + y2, x: lane, y: middle };
}

type Badge = { x: number; y: number; width: number };

export function visibleEdgeBadges<T extends Badge>(ordered: readonly T[]) {
  const shown = new Set<T>();
  next: for (const badge of ordered) {
    for (const other of shown) {
      if (Math.abs(badge.y - other.y) < 24 && Math.abs(badge.x - other.x) < (badge.width + other.width) / 2 + 4) continue next;
    }
    shown.add(badge);
  }
  return shown;
}
