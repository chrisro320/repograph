import type { ModuleNode } from '@contract';
import { href } from '../../routes';

export function readModuleLocation(params: URLSearchParams) {
  return { modules: params.get('view') === 'modules', scope: params.get('scope') || undefined, docs: params.get('docs') === '1' };
}

export function moduleHref(scope: string | undefined, docs: boolean) {
  return href('tree', { view: 'modules', scope, docs: docs ? 1 : null });
}

export function moduleLabel(node: ModuleNode) {
  const folder = node.label === '.' ? '根目錄' : node.label;
  return node.kind === 'loose' ? folder + '的檔案' : node.kind === 'rest' ? folder + '的其他資料夾' : node.label;
}
export const nodeWidth = 136;
export const nodeHeight = 52;
const column = 154;
const row = 126;
const padding = 60;

type Point = { x: number; y: number; layer: number; order: number };

export function mapGeometry(nodes: readonly Pick<ModuleNode, 'id' | 'layer' | 'order'>[]) {
  const layers = new Map<number, number>();
  let columns = 1;
  let maxLayer = 0;
  for (const { layer, order } of nodes) {
    const count = Math.max(layers.get(layer) ?? 0, order + 1);
    layers.set(layer, count);
    columns = Math.max(columns, count);
    maxLayer = Math.max(maxLayer, layer);
  }
  const width = padding * 2 + nodeWidth + (columns - 1) * column;
  const height = padding * 2 + nodeHeight + maxLayer * row;
  const points = new Map(nodes.map(({ id, layer, order }) => [id, {
    x: padding + (columns - layers.get(layer)!) * column / 2 + order * column,
    y: padding + layer * row, layer, order,
  }]));
  return { width, height, points };
}

export function edgeGeometry(from: Point, to: Point, width: number) {
  const a = from.x + nodeWidth / 2, b = to.x + nodeWidth / 2;
  if (from.layer === to.layer) {
    const lower = from.order < to.order;
    const depth = Math.min(62, 24 + 6 * Math.abs(from.order - to.order));
    const y = from.y + (lower ? nodeHeight : 0), bend = y + (lower ? depth : -depth);
    return { path: 'M ' + a + ' ' + y + ' C ' + a + ' ' + bend + ', ' + b + ' ' + bend + ', ' + b + ' ' + y,
      x: (a + b) / 2, y: y + (lower ? .75 : -.75) * depth };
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
