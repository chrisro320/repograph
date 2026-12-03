import { useMemo, useRef, useState } from 'react';
import type { Suggestion, TaxNode } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import { TreePicker } from '../../shared/TreePicker';
import { categoryPath, indexCategories } from '../../shared/taxonomy';

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const skipped = { no_suggestion: '此檔案已無待確認建議。', not_found: '找不到此檔案。', unknown_category: '建議類別已不在目前的類別樹，可忽略或改成其他類別。' };
interface Props {
  path: string; revision: string; suggestion: Suggestion; nodes: TaxNode[]; maxLeaf: number | null;
  disabled: boolean; dirty: boolean; writing: boolean; setWriting: (writing: boolean) => void;
}

export function ReviewSuggestion({ path, revision, suggestion, nodes, maxLeaf, disabled, dirty, writing, setWriting }: Props) {
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const locked = disabled || dirty || writing;
  const level = suggestion.confidence >= 0.8 ? '高' : suggestion.confidence >= 0.5 ? '中' : '低';
  async function write(action: 'accept' | 'dismiss' | 'replace', category?: string) {
    if (locked || busy.current) return;
    busy.current = true;
    setWriting(true);
    setError('');
    let patched = false;
    try {
      if (action === 'accept') {
        const { item } = await api.acceptSuggestions([path], revision);
        if (item.skipped[0]) setError(skipped[item.skipped[0].reason]);
      } else {
        let token = revision;
        if (action === 'replace') {
          const result = await api.patchAsset(path, { category }, revision);
          if (!result.item.suggestion) return;
          token = result.revision;
          patched = true;
        }
        const { item } = await api.dismissSuggestions([path], token);
        if (item.skipped[0] && !patched) setError(skipped[item.skipped[0].reason]);
      }
    } catch (reason) { setError(`${patched ? '已儲存手動類別，尚未忽略原建議。' : ''}${errorMessage(reason)}`); }
    finally { busy.current = false; setWriting(false); }
  }
  return <section className="review-suggestion" aria-label="待確認分類建議">
    <header><strong>{suggestion.category ? `建議：${categoryPath(categories, suggestion.category)}` : '待確認分類建議'}</strong>
      {suggestion.needs_vision && <span className="review-vision">需看圖</span>}</header>
    {suggestion.reason && <p>{suggestion.reason}</p>}
    <div className="suggestion-byline"><span>{suggestion.by}</span><span title={`信心值 ${suggestion.confidence}（${percent.format(suggestion.confidence)}）`}>信心：{level}</span></div>
    {suggestion.tags.length > 0 && <p>建議標籤：{suggestion.tags.join('、')}</p>}
    <div className="suggestion-actions">
      <Button className="primary" disabled={locked} onClick={() => void write('accept')}>接受</Button>
      <Button disabled={locked} onClick={() => void write('dismiss')}>忽略</Button>
      <TreePicker label="改成其他類別" placeholder="改成…" nodes={nodes} maxLeaf={maxLeaf} value={null} disabled={locked}
        onChange={category => { if (category !== null) void write('replace', category); }} />
    </div>
    {writing && <small role="status">正在更新圖錄…</small>}
    {dirty && <small>先儲存或撤回表單修改，再處理建議。</small>}
    {error && <p className="review-warning" role="alert">{error}</p>}
  </section>;
}
