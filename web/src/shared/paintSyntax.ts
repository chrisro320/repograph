import { syntaxColors } from './syntaxColors';

const stride = 3;
const batchSize = 512;
const batchMs = 3;
const overscan = 16;

export function paintSyntax(code: HTMLElement, runs: Uint32Array, source: string) {
  if (!runs.length || typeof Highlight === 'undefined' || !CSS.highlights) return;
  const highlights = syntaxColors.map(color => {
    const name = `rg-code-${color}`;
    const existing = CSS.highlights.get(name);
    if (existing) return existing;
    const next = new Highlight();
    CSS.highlights.set(name, next);
    return next;
  });
  const walker = code.ownerDocument.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; from: number; to: number }[] = [];
  let offset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const to = offset + (node as Text).length;
    if (to > offset) nodes.push({ node, from: offset, to });
    offset = to;
  }
  const count = runs.length / stride;
  function firstRun(from: number) {
    let start = 0;
    let end = count;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (runs[middle * stride + 1] <= from) start = middle + 1;
      else end = middle;
    }
    return start;
  }
  const ranges: (readonly [Highlight, StaticRange])[] = [];
  let timer = 0;
  let cursor = 0;
  let limit = 0;
  const paint = () => {
    const deadline = performance.now() + batchMs;
    const end = Math.min(limit, cursor + batchSize);
    while (cursor < end && performance.now() < deadline) {
      const index = cursor++ * stride;
      const from = runs[index];
      const to = runs[index + 1];
      const highlight = highlights[runs[index + 2]];
      const start = nodes.find(part => from < part.to);
      const finish = nodes.find(part => to <= part.to);
      if (start && finish) {
        const range = new StaticRange({ startContainer: start.node, startOffset: from - start.from, endContainer: finish.node, endOffset: to - finish.from });
        highlight.add(range);
        ranges.push([highlight, range]);
      }
    }
    if (cursor < limit) timer = window.setTimeout(paint, 16);
  };
  const clear = () => {
    window.clearTimeout(timer);
    for (const [highlight, range] of ranges) highlight.delete(range);
    ranges.length = 0;
  };
  if (count <= batchSize) {
    limit = count;
    paint();
    return clear;
  }
  const pre = code.closest('pre')!;
  const lines = [0];
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) lines.push(at + 1);
  let frame = 0;
  let topLine = -1;
  let bottomLine = -1;
  let active = true;
  const update = () => {
    frame = 0;
    if (!active) return;
    const clip = pre.getBoundingClientRect();
    const top = Math.max(0, clip.top);
    const end = Math.min(window.innerHeight, clip.bottom);
    if (top >= end) {
      clear();
      topLine = bottomLine = -1;
      return;
    }
    const origin = code.getBoundingClientRect().top;
    const height = parseFloat(getComputedStyle(pre).lineHeight);
    const first = Math.max(0, Math.floor((top - origin) / height));
    const last = Math.min(lines.length, Math.ceil((end - origin) / height));
    if ((topLine === 0 || first >= topLine + overscan / 2) &&
      (bottomLine === lines.length || last <= bottomLine - overscan / 2)) return;
    clear();
    topLine = Math.max(0, first - overscan);
    bottomLine = Math.min(lines.length, last + overscan);
    cursor = firstRun(lines[topLine] ?? 0);
    const bottom = lines[bottomLine] ?? source.length;
    limit = firstRun(bottom);
    if (limit < count && runs[limit * stride] < bottom) limit++;
    paint();
  };
  const queue = () => { if (active && !frame) frame = window.requestAnimationFrame(update); };
  const observer = new IntersectionObserver(([entry]) => {
    active = entry.isIntersecting;
    if (active) queue();
    else {
      clear();
      topLine = bottomLine = -1;
    }
  });
  observer.observe(pre);
  window.addEventListener('scroll', queue, { capture: true, passive: true });
  window.addEventListener('resize', queue);
  update();
  return () => {
    clear();
    observer.disconnect();
    window.cancelAnimationFrame(frame);
    window.removeEventListener('scroll', queue, true);
    window.removeEventListener('resize', queue);
  };
}
