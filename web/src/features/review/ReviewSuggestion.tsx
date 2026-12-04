import { useMemo, useRef, useState } from 'react';
import type { AssetDetail, TaxNode } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import { roleLabels } from '../../shared/assetSets';
import { TreePicker } from '../../shared/TreePicker';
import { categoryPath, indexCategories } from '../../shared/taxonomy';

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const skipped = { no_suggestion: '此檔案已無待確認建議。', not_found: '找不到此檔案。', unknown_category: '建議類別已不在目前的類別樹，可忽略或改成其他類別。' };
const categorySources = { rule: '依規則判定', agent: '已接受建議', human: '人工設定', set: '沿用組類別' };

export function useReviewSuggestion(path: string, revision: string | undefined) {
  const [error, setError] = useState('');
  const [writing, setWriting] = useState(false);
  const busy = useRef(false);
  async function write(action: 'accept' | 'dismiss' | 'replace', category: string | null = null) {
    if (!revision || busy.current) return false;
    busy.current = true;
    setWriting(true);
    setError('');
    let patched = false;
    try {
      if (action === 'accept') {
        const { item } = await api.acceptSuggestions([path], revision);
        if (item.skipped[0]) setError(skipped[item.skipped[0].reason]);
        return item.accepted.includes(path);
      } else {
        let token = revision;
        if (action === 'replace') {
          const result = await api.patchAsset(path, { category }, revision);
          if (!result.item.suggestion) return true;
          token = result.revision;
          patched = true;
        }
        const { item } = await api.dismissSuggestions([path], token);
        if (item.skipped[0] && !patched) setError(skipped[item.skipped[0].reason]);
        return !item.skipped.length || patched;
      }
    } catch (reason) {
      setError(`${patched ? '已儲存手動類別，尚未忽略原建議。' : ''}${errorMessage(reason)}`);
      return false;
    }
    finally { busy.current = false; setWriting(false); }
  }
  return { write, error, writing };
}

interface Props {
  asset: AssetDetail; category: string | null; stored: boolean; nodes: TaxNode[]; maxLeaf: number | null;
  compact: boolean; disabled: boolean; dirty: boolean; writing: boolean; error: string;
  accept: () => void; dismiss: () => void; change: (category: string | null) => void;
  openSet: (id: string) => void;
}

export function ReviewClassification({ asset, category, stored, nodes, maxLeaf, compact, disabled, dirty, writing, error, accept, dismiss, change, openSet }: Props) {
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const { suggestion, category_source: source, set } = asset;
  const level = suggestion && (suggestion.confidence >= 0.8 ? '高' : suggestion.confidence >= 0.5 ? '中' : '低');
  const locked = disabled || (dirty && !!suggestion);
  return <section className="review-classification" aria-label="類別">
    <p><strong>類別</strong> · {categoryPath(categories, category)}
      {source && (!compact || source === 'set') && <small> · {categorySources[source]}</small>}
      {asset.category_unknown && category === asset.category && <small> · 已不在目前的類別樹</small>}</p>
    {set && <p className="review-membership">屬於組：<button className="review-set-link" type="button" onClick={() => openSet(set.id)}>{set.title}（{roleLabels[set.role]}）</button></p>}
    {suggestion && <div className="review-suggestion">
      <header><strong>{suggestion.category ? `建議：${categoryPath(categories, suggestion.category)}` : '待確認建議（未建議變更類別）'}</strong>
        {suggestion.needs_vision && <span className="review-vision">需看圖</span>}</header>
      {suggestion.reason && <p title={compact ? suggestion.reason : undefined}>{suggestion.reason}</p>}
      {!compact && <>
        <div className="suggestion-byline"><span>{suggestion.by}</span><span title={`信心值 ${suggestion.confidence}（${percent.format(suggestion.confidence)}）`}>信心：{level}</span></div>
        {suggestion.tags.length > 0 && <p>建議標籤：{suggestion.tags.join('、')}</p>}
      </>}
    </div>}
    <div className="suggestion-actions">
      {suggestion && <Button className="primary" disabled={locked} aria-keyshortcuts={compact ? 'Enter' : undefined}
        onClick={accept}>接受建議{compact && <kbd>Enter</kbd>}</Button>}
      <TreePicker label="改類別" placeholder="改…" nodes={nodes} maxLeaf={maxLeaf} value={null} disabled={locked}
        clearable={stored} clearLabel={set?.state === 'confirmed' ? '沿用組類別或規則' : '交由規則判定'} onChange={change} />
      {suggestion && !compact && <Button disabled={locked} onClick={dismiss}>忽略建議</Button>}
    </div>
    {writing && <small role="status">正在更新圖錄…</small>}
    {dirty && suggestion && !compact && <small>先儲存或撤回表單修改，再處理建議。</small>}
    {error && <p className="review-warning" role="alert">{error}</p>}
  </section>;
}
