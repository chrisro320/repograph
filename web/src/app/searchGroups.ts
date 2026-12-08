import { Braces, FileSearch, FolderTree } from 'lucide-react';
import type { SearchResults } from '@contract';
import { href } from '../routes';

export function searchGroups(result: SearchResults | null) {
  if (!result) return [];
  return [
    { label: '檔案', action: '開啟', icon: FolderTree, hits: result.files.map(({ path, hidden }) => ({
      name: path.split('/').at(-1)!, detail: hidden ? `平常隱藏 · ${path}` : path, to: href('tree', { path }),
    })) },
    { label: '宣告', action: '前往宣告', icon: Braces, hits: result.symbols.map(({ name, path, kind, scope, origin, line }) => ({
      name, detail: [kind, scope, origin.plugin_id, line ? `${path}:${line}` : path].filter(Boolean).join(' · '), to: href('tree', { path, line }),
    })) },
    { label: '內容', action: '前往該行', icon: FileSearch, hits: result.text.map(({ path, line, column, snippet, ranges, excerpt }) => ({
      name: `${path}:${line}:${column}${excerpt ? ` · ${excerpt} 擷取文字` : ''}`, detail: snippet, ranges, to: href('tree', { path, line, excerpt }),
    })) },
  ];
}
