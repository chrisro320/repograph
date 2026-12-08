import { syntaxColors } from './syntaxColors';

export type SourcePage = { start: number; end: number; lines: number };
export type CodeChunk = SourcePage & { html: string };
export type HighlightedCode = { chunks: CodeChunk[]; sample: string; runs: Uint32Array<ArrayBuffer> };
export const linesPerPage = 64;
const escaped: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\r': '&#13;' };

export function codePages(content: string) {
  const pages: SourcePage[] = [];
  let start = 0;
  let lineStart = 0;
  let lines = 0;
  let widest = 0;
  let sample = '';
  do {
    const newline = content.indexOf('\n', lineStart);
    const end = newline < 0 ? content.length : newline;
    let width = 0;
    for (let i = lineStart; i < end; i++) {
      const c = content.charCodeAt(i);
      width += c === 9 ? 8 - width % 8 : c === 13 || c >= 0xDC00 && c <= 0xDFFF ? 0 : c >= 0x2e80 ? 2 : 1;
    }
    if (width > widest) { widest = width; sample = content.slice(lineStart, end); }
    lines++;
    if (newline < 0) {
      pages.push({ start, end, lines });
      break;
    }
    lineStart = newline + 1;
    if (lines === linesPerPage) {
      pages.push({ start, end: lineStart, lines });
      start = lineStart;
      lines = 0;
    }
  } while (lineStart <= content.length);
  return { pages, sample };
}

export function syntaxMarkup(content: string, runs: Uint32Array, start: number, end: number) {
  let left = 0;
  let right = runs.length / 3;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (runs[middle * 3 + 1] <= start) left = middle + 1;
    else right = middle;
  }
  let cursor = start;
  let html = '';
  for (let i = left * 3; i < runs.length && runs[i] < end; i += 3) {
    const from = Math.max(runs[i], cursor);
    const to = Math.min(runs[i + 1], end);
    if (cursor < from) html += content.slice(cursor, from).replace(/[&<>\r]/g, char => escaped[char]);
    html += `<span class="syntax-${syntaxColors[runs[i + 2]]}">${content.slice(from, to).replace(/[&<>\r]/g, char => escaped[char])}</span>`;
    cursor = to;
  }
  return html + content.slice(cursor, end).replace(/[&<>\r]/g, char => escaped[char]);
}

export function codeMarkup(content: string, runs: Uint32Array<ArrayBuffer>): HighlightedCode {
  const { pages, sample } = codePages(content);
  const chunks = pages.map(page => ({ ...page, html: syntaxMarkup(content, runs, page.start, page.end) }));
  return { chunks, sample, runs };
}
