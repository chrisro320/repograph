import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
    try {
      if (action === 'accept') {
        const { item } = await api.acceptSuggestions([path], revision);
        if (item.skipped[0]) setError(skipped[item.skipped[0].reason]);
        return item.accepted.includes(path);
      } else if (action === 'replace') {
        await api.moveAssets({ category, paths: [path], sets: [] }, revision);
        return true;
      } else {
        const { item } = await api.dismissSuggestions([path], revision);
        if (item.skipped[0]) setError(skipped[item.skipped[0].reason]);
        return !item.skipped.length;
      }
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    }
    finally { busy.current = false; setWriting(false); }
  }
  async function createAndMove(label: string, parent: string | null): Promise<string | null> {
    if (!revision || busy.current) return null;
    busy.current = true;
    setWriting(true);
    setError('');
    try {
      const { item } = await api.createAssetCategory({ parent, label, paths: [path] }, revision);
      return item.id;
    } catch (reason) {
      setError(errorMessage(reason));
      return null;
    }
    finally { busy.current = false; setWriting(false); }
  }
  return { write, createAndMove, error, writing };
}

interface Props {
  asset: AssetDetail; category: string | null; stored: boolean; nodes: TaxNode[]; maxLeaf: number | null;
  compact: boolean; acceptKey?: boolean; disabled: boolean; dirty: boolean; writing: boolean; error: string; actionRail?: HTMLDivElement | null;
  taxonomyEditable?: boolean; openMoveSignal?: number;
  accept: () => void; dismiss: () => void; change: (category: string | null) => void;
  createAndMove?: (label: string, parent: string | null) => void;
  openSet: (id: string) => void;
}

export function ReviewClassification({ asset, category, stored, nodes, maxLeaf, compact, acceptKey = compact, disabled, dirty, writing, error, actionRail, taxonomyEditable, openMoveSignal, accept, dismiss, change, createAndMove, openSet }: Props) {
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const { suggestion, category_source: source, set } = asset;
  const level = suggestion && (suggestion.confidence >= 0.8 ? '高' : suggestion.confidence >= 0.5 ? '中' : '低');
  const locked = disabled || (dirty && !!suggestion);
  const actions = <div className="suggestion-actions">
    {suggestion && <Button className="primary" disabled={locked} aria-keyshortcuts={acceptKey ? 'Enter' : undefined}
      onClick={accept}>接受建議{acceptKey && <> <kbd>Enter</kbd></>}</Button>}
    <TreePicker label="移到類別" placeholder="移到類別…" shortcut="M" nodes={nodes} maxLeaf={maxLeaf} value={null} disabled={locked}
      clearable={stored} clearLabel={set?.state === 'confirmed' ? '沿用組類別或規則' : '交由規則判定'} openSignal={openMoveSignal}
      onChange={change} onCreate={taxonomyEditable ? createAndMove : undefined} />
    {suggestion && <Button className="quiet" disabled={locked} aria-keyshortcuts={acceptKey ? 'X' : undefined}
      onClick={dismiss}>忽略{acceptKey && <> <kbd>X</kbd></>}</Button>}
  </div>;
  return <section className="review-classification" aria-label="類別">
    {suggestion ? <dl className="review-comparison">
      <div><dt>目前類別</dt><dd>{asset.category_unknown && category === asset.category ? '已移除的類別' : categoryPath(categories, category)}</dd></div>
      <div><dt>建議類別</dt><dd>{suggestion.category ? categoryPath(categories, suggestion.category) : '保持原類別'}</dd></div>
    </dl> : (!compact || !set || source !== 'set' || asset.category_unknown) && <p><strong>{compact && set ? '本檔類別' : '類別'}</strong> · {categoryPath(categories, category)}
      {source && !compact && <small> · {categorySources[source]}</small>}
      {asset.category_unknown && category === asset.category && <small> · 已不在目前的類別樹</small>}</p>}
    {set && <p className="review-membership">{!compact && '屬於組：'}<button className="review-set-link" type="button" onClick={() => openSet(set.id)}>
      {compact ? '開啟素材組檔案頁' : `${set.title}（${roleLabels[set.role]}）`}</button></p>}
    {suggestion && <div className="review-suggestion">
      {suggestion.needs_vision && <header><span className="review-vision">需看圖</span></header>}
      {suggestion.reason && <p>{suggestion.reason}</p>}
      {!compact && <>
        <div className="suggestion-byline"><span>{suggestion.by}</span><span title={`信心值 ${suggestion.confidence}（${percent.format(suggestion.confidence)}）`}>信心：{level}</span></div>
        {suggestion.tags.length > 0 && <p>建議標籤：{suggestion.tags.join('、')}</p>}
      </>}
    </div>}
    {actionRail ? createPortal(actions, actionRail) : actions}
    {writing && <small role="status">正在更新圖錄…</small>}
    {dirty && suggestion && !compact && <small>先儲存或撤回表單修改，再處理建議。</small>}
    {error && <p className="review-warning" role="alert">{error}</p>}
  </section>;
}
