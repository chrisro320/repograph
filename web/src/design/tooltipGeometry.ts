type Point = { x: number; y: number };
type Size = { width: number; height: number };

export function pointerTooltip(point: Point, size: Size, viewport: Size) {
  const edge = 8, gap = 8;
  const width = Math.min(size.width, Math.max(0, viewport.width - edge * 2));
  const height = Math.min(size.height, Math.max(0, viewport.height - edge * 2));
  const clamp = (value: number, max: number) => Math.max(edge, Math.min(value, max));
  const x = clamp(point.x - width / 2, viewport.width - edge - width);
  const above = Math.max(0, Math.min(viewport.height - edge * 2, point.y - gap - edge));
  const below = Math.max(0, Math.min(viewport.height - edge * 2, viewport.height - edge - point.y - gap));
  if (height <= above) return { x, y: point.y - gap - height, maxHeight: height };
  if (height <= below) return { x, y: point.y + gap, maxHeight: height };
  const left = point.x - gap - width, right = point.x + gap;
  const y = clamp(point.y - height / 2, viewport.height - edge - height);
  if (right + width <= viewport.width - edge) return { x: right, y, maxHeight: height };
  if (left >= edge) return { x: left, y, maxHeight: height };
  const maxHeight = Math.max(above, below);
  return { x, y: above >= below ? point.y - gap - maxHeight : point.y + gap, maxHeight };
}
