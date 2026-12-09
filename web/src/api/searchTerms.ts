import type { SearchQuery } from '@contract';

const eastAsian = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}]/u;

export function searchTerms(query: string) {
  const terms = new Set<string>();
  const add = (term: string) => { if (terms.size < 12) terms.add(term.toLowerCase()); };
  for (const word of query.matchAll(/[\p{L}\p{N}]+/gu)) {
    const chars = [...word[0]];
    for (let start = 0; start < chars.length && terms.size < 12;) {
      const cjk = eastAsian.test(chars[start]);
      let end = start + 1;
      while (end < chars.length && eastAsian.test(chars[end]) === cjk) end++;
      const length = end - start;
      if (cjk) {
        for (let at = start; at + 1 < end && terms.size < 12; at++) add(chars[at] + chars[at + 1]);
        if (length >= 3 && length <= 4) add(chars.slice(start, end).join(''));
      } else if (length >= 2) add(chars.slice(start, end).join(''));
      start = end;
    }
    if (terms.size === 12) break;
  }
  return [...terms];
}

export function partialSearchQuery(query: string, hasLiteralHits: boolean): SearchQuery | null {
  if (hasLiteralHits || searchTerms(query).length < 2) return null;
  return { q: query, match: 'terms', limit: 6 };
}
