import type { SearchQuery, SearchResults, TreeNode } from '@contract';
import { texts } from '../../../mock/snapshot/documents';
import { RequestError } from '../client';
import { searchTerms } from '../searchTerms';
import { fileGeneration, nodes, sourceOf } from './files';
import { waitForScan } from './jobs';

let indexed = -1;
let keys: { node: TreeNode; path: string; name: string; hidden: boolean }[] = [];
function paths() {
  if (indexed !== fileGeneration) {
    keys = Array.from(nodes.values()).filter(node => node.type === 'file').map(node => ({ node,
      path: node.path.toLowerCase(), name: node.name.toLowerCase(), hidden: node.noise || node.git === 'ignored',
    }));
    indexed = fileGeneration;
  }
  return keys;
}

function fuzzy(text: string, query: string) {
  let from = 0, score = 0;
  for (const letter of query) {
    const at = text.indexOf(letter, from);
    if (at < 0) return null;
    score += Number(at === from) * 12 + Number(!at || !/[\p{L}\p{N}]/u.test(text[at - 1])) * 8 - Math.min(8, at - from);
    from = at + letter.length;
  }
  return score + Number(text.includes(query)) * 40 + Number(text === query) * 80;
}

export async function search({ q, kind, limit = 10, include_noise, match = 'literal' }: SearchQuery, signal?: AbortSignal): Promise<SearchResults> {
  await waitForScan(signal);
  const result: SearchResults = { match, files: [], symbols: [], text: [], partial: false };
  const query = q.trim();
  if (Array.from(query).length > 128) throw new RequestError(400, 'bad_request', '搜尋字串最多 128 字元。');
  if (match !== 'literal' && match !== 'terms') throw new RequestError(400, 'bad_request', '未知的搜尋比對方式。');
  if (kind && kind !== 'files' && kind !== 'symbols' && kind !== 'text') throw new RequestError(400, 'bad_request', '未知的搜尋類型。');
  if (!query || limit <= 0) return result;
  limit = Math.min(limit, 50);
  if (match === 'terms') return termMatches(searchTerms(query), kind, limit, !!include_noise, result);
  if (!kind || kind === 'files') {
    const key = query.toLowerCase();
    result.files = paths().flatMap(({ node, name, path, hidden }) => {
      const basename = fuzzy(name, key);
      const score = basename ?? fuzzy(path, key);
      return score === null ? [] : [{ path: node.path, hidden, basename: basename !== null, score }];
    }).sort((a, b) => Number(a.hidden) - Number(b.hidden) || Number(b.basename) - Number(a.basename) || b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
      .slice(0, limit).map(({ path, hidden }) => ({ path, hidden }));
  }
  if (!kind || kind === 'text') {
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    for (const { node, hidden } of paths()) {
      if ((!include_noise && hidden) || node.size > 512 * 1024) continue;
      const text = searchableText(node.path);
      if (!text) continue;
      for (const [index, line] of text.content.split(/\r?\n/).entries()) {
        const first = line.matchAll(pattern).next().value;
        if (!first) continue;
        if (result.text.length === limit) { result.partial = true; return result; }
        const before = Array.from(line.slice(0, first.index)).slice(-32).join('');
        const after = Array.from(line.slice(first.index + first[0].length)).slice(0, 72).join('');
        const snippet = before + first[0] + after;
        result.text.push({ path: node.path, line: index + 1, column: first.index + 1, snippet, excerpt: null,
          ranges: Array.from(snippet.matchAll(pattern), m => [m.index, m.index + m[0].length]),
        });
      }
    }
  }
  return result;
}

function searchableText(path: string) {
  const source = sourceOf(path);
  const text = source && texts[source];
  if (!text || text.truncated || /^(?:\uFEFF)?[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/m.test(text.content)) return null;
  return text;
}

function termMatches(terms: string[], kind: SearchQuery['kind'], limit: number, includeNoise: boolean, result: SearchResults) {
  if (!terms.length) return result;
  const deadline = performance.now() + 200;
  const patterns = terms.map(term => new RegExp(term, 'iu'));
  const overlaps = terms.map(term => new RegExp(`(?=(${term}))`, 'giu'));
  const sort = <T>(rows: { value: T; found: number[] }[], tie: (a: T, b: T) => number = () => 0) => {
    const counts = terms.map(() => 0);
    for (const row of rows) for (const i of row.found) counts[i]++;
    return rows.map(row => ({ value: row.value, score: row.found.reduce((sum, i) => sum + Math.floor(2 ** 48 / counts[i]), 0) }))
      .sort((a, b) => b.score - a.score || tie(a.value, b.value)).map(row => row.value);
  };
  const find = (text: string) => {
    const found: number[] = [];
    patterns.forEach((pattern, i) => { if (pattern.test(text)) found.push(i); });
    return found;
  };
  const byPath = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  if (!kind || kind === 'files') {
    const rows = [];
    for (const { node, hidden } of paths()) {
      if (performance.now() >= deadline) { result.partial = true; break; }
      const found = find(node.path);
      if (found.length) rows.push({ value: { path: node.path, hidden, basename: found.some(i => patterns[i].test(node.name)) }, found });
    }
    result.files = sort(rows, (a, b) => Number(b.basename) - Number(a.basename) || a.path.length - b.path.length || byPath(a.path, b.path))
      .sort((a, b) => Number(a.hidden) - Number(b.hidden)).slice(0, limit).map(({ path, hidden }) => ({ path, hidden }));
  }
  if (!kind || kind === 'text') {
    const rows = [];
    const names = [...paths()].sort((a, b) => byPath(a.node.path, b.node.path));
    scan: for (const { node, hidden } of names) {
      if (performance.now() >= deadline) { result.partial = true; break; }
      if ((!includeNoise && hidden) || node.size > 512 * 1024) continue;
      const text = searchableText(node.path);
      if (!text) continue;
      for (const [index, body] of text.content.split(/\\r?\\n/).entries()) {
        if (performance.now() >= deadline) { result.partial = true; break scan; }
        const found = find(body);
        if (found.length) rows.push({ value: { path: node.path, line: index + 1, body, found }, found });
      }
    }
    result.partial ||= rows.length > limit;
    result.text = sort(rows).slice(0, limit).map(({ path, line, body, found }) => {
      let start = body.length, end = 0;
      for (const i of found) {
        const match = patterns[i].exec(body)!;
        const after = match.index + match[0].length;
        if (match.index < start || (match.index === start && after > end)) { start = match.index; end = after; }
      }
      const before = [...body.slice(0, start)].slice(-32).join('');
      const after = [...body.slice(end)].slice(0, 72).join('');
      const snippet = before + body.slice(start, end) + after;
      const sections = found.flatMap(i => Array.from(snippet.matchAll(overlaps[i]), m => [m.index, m.index + m[1].length] as [number, number]));
      const ranges: typeof sections = [];
      for (const section of sections.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
        const last = ranges.at(-1);
        if (last && section[0] < last[1]) last[1] = Math.max(last[1], section[1]);
        else ranges.push(section);
      }
      return { path, line, column: start + 1, snippet, ranges, excerpt: null };
    });
  }
  return result;
}
