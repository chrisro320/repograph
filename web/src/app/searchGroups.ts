import { Braces, FileSearch, FolderTree } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { SearchResults, SearchRerankInput } from '@contract';
import { t } from '../i18n';
import { href } from '../routes';
import { mediaKind } from '../shared/mediaTypes';

type Candidate = SearchRerankInput['candidates'][number];
export type SearchHit = { name: string; detail: string; ranges?: [number, number][]; icon?: LucideIcon; reason?: string; action?: string; flip?: string; thumb?: { path: string; mtime?: string } }
  & ({ to: string; file?: Omit<Candidate, 'key'> } | { run: () => void });
export type SearchGroup = { label: string; action: string; icon: LucideIcon; hits: SearchHit[] };

export function isSearchQuestion(text: string) {
  return /[?？]$|什麼|什么|哪|如何|怎麼|怎么|為何|为何|是否|嗎|吗|呢|^(?:how|what|where|which|why|who|when)\b/i.test(text.trim());
}

export function rerankCandidates(groups: readonly SearchGroup[]) {
  const candidates: { input: Candidate; hit: Extract<SearchHit, { to: string }>; group: SearchGroup; index: number }[] = [];
  for (const group of groups) {
    for (const [index, hit] of group.hits.entries()) {
      if (!('to' in hit) || !hit.file) continue;
      candidates.push({ input: { key: String(candidates.length), ...hit.file }, hit, group, index });
      if (candidates.length === 30) return candidates;
    }
  }
  return candidates;
}

export function searchGroups(result: SearchResults | null, allowed?: ReadonlySet<string>) {
  if (!result) return [];
  const selectedFiles = <T extends { path: string }>(hits: T[]) => allowed ? hits.filter(hit => allowed.has(hit.path)) : hits;
  return [
    { label: t.app.search.files, action: t.common.open, icon: FolderTree, hits: selectedFiles(result.files).map(({ path, hidden }) => ({
      name: path.split('/').at(-1)!, detail: hidden ? t.app.search.hidden(path) : path, to: href('tree', { path }), file: { path, line: null },
      thumb: mediaKind(path) === 'image' ? { path } : undefined,
    })) },
    { label: t.app.search.declarations, action: t.app.search.goDeclaration, icon: Braces, hits: selectedFiles(result.symbols).map(({ name, path, kind, scope, origin, line }) => ({
      name, detail: [kind, scope, origin.plugin_id, line ? `${path}:${line}` : path].filter(Boolean).join(' · '), to: href('tree', { path, line }), file: { path, line },
    })) },
    { label: t.app.search.content, action: t.app.search.goLine, icon: FileSearch, hits: selectedFiles(result.text).map(({ path, line, column, snippet, ranges, excerpt }) => ({
      name: excerpt ? t.app.search.excerpt(`${path}:${line}:${column}`, excerpt) : `${path}:${line}:${column}`, detail: snippet, ranges, to: href('tree', { path, line, excerpt }), file: { path, line },
    })) },
  ];
}
