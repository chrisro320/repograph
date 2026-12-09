export interface AssistantSpot { right: number; bottom: number }
export interface AssistantPlacement { left: number; top: number; side: 'left' | 'right' | 'above' | 'below'; originX: number; originY: number }

const bubbleSize = 48;
const margin = 12;
const gap = 12;

export function placeAssistant(spot: AssistantSpot, viewport: { width: number; height: number }, panel: { width: number; height: number }): AssistantPlacement {
  const bubbleLeft = viewport.width - spot.right - bubbleSize;
  const bubbleTop = viewport.height - spot.bottom - bubbleSize;
  const available = {
    left: bubbleLeft - gap - margin,
    right: viewport.width - bubbleLeft - bubbleSize - gap - margin,
    above: bubbleTop - gap - margin,
    below: viewport.height - bubbleTop - bubbleSize - gap - margin,
  };
  const clamp = (value: number, extent: number, size: number) => Math.max(margin, Math.min(value, Math.max(margin, extent - size - margin)));
  let side: AssistantPlacement['side'];
  if (available.left >= panel.width || available.right >= panel.width) side = available.left >= available.right ? 'left' : 'right';
  else if (available.above >= panel.height || available.below >= panel.height) side = available.above >= available.below ? 'above' : 'below';
  else side = available.left >= available.right ? 'left' : 'right';
  const left = clamp(side === 'left' ? bubbleLeft - gap - panel.width : side === 'right' ? bubbleLeft + bubbleSize + gap : bubbleLeft + bubbleSize - panel.width, viewport.width, panel.width);
  const top = clamp(side === 'above' ? bubbleTop - gap - panel.height : side === 'below' ? bubbleTop + bubbleSize + gap : bubbleTop + bubbleSize - panel.height, viewport.height, panel.height);
  const originX = Math.max(0, Math.min(panel.width, bubbleLeft + bubbleSize / 2 - left));
  const originY = Math.max(0, Math.min(panel.height, bubbleTop + bubbleSize / 2 - top));
  return { left, top, side, originX, originY };
}
