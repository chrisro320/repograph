export interface AssistantSpot { right: number; bottom: number }
export interface AssistantPlacement { left: number; top: number; originX: number; originY: number }

type Size = { width: number; height: number };
type Mover = (spot: AssistantSpot) => void;

const bubbleSize = 48;
const margin = 12;
const movers = new Set<Mover>();

const clamp = (value: number, extent: number, size: number) => Math.max(margin, Math.min(value, Math.max(margin, extent - size - margin)));

export function placeAssistant(spot: AssistantSpot, viewport: Size, panel: Size): AssistantPlacement {
  const left = clamp(viewport.width - spot.right - panel.width, viewport.width, panel.width);
  const top = clamp(viewport.height - spot.bottom - panel.height, viewport.height, panel.height);
  const bubbleLeft = viewport.width - spot.right - bubbleSize;
  const bubbleTop = viewport.height - spot.bottom - bubbleSize;
  const originX = Math.max(0, Math.min(panel.width, bubbleLeft + bubbleSize / 2 - left));
  const originY = Math.max(0, Math.min(panel.height, bubbleTop + bubbleSize / 2 - top));
  return { left, top, originX, originY };
}

export function cornerSpot(placement: Pick<AssistantPlacement, 'left' | 'top'>, viewport: Size, panel: Size): AssistantSpot {
  return { right: viewport.width - placement.left - panel.width, bottom: viewport.height - placement.top - panel.height };
}

export function onAssistantMove(mover: Mover) {
  movers.add(mover);
  return () => { movers.delete(mover); };
}

export function moveAssistant(spot: AssistantSpot) {
  for (const mover of movers) mover(spot);
}
