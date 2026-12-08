import type { SearchQuery, SearchResults, TreeNode } from '@contract';
import { texts } from '../../../mock/snapshot/documents';
import { RequestError } from '../client';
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

export async function search({ q, kind, limit = 10, include_noise }: SearchQuery, signal?: AbortSignal): Promise<SearchResults> {
  await waitForScan(signal);
  const result: SearchResults = { files: [], symbols: [], text: [], partial: false };
  const query = q.trim();
  if (Array.from(query).length > 128) throw new RequestError(400, 'bad_request', '搜尋字串最多 128 字元。');
  if (!query || limit <= 0) return result;
  limit = Math.min(limit, 50);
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
      const source = sourceOf(node.path);
      const text = source && texts[source];
      if (!text || text.truncated) continue;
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
