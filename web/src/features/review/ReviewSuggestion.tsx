import { useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AssetDetail, SecondOpinion, TaxNode } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Check } from 'lucide-react';
import { Button } from '../../design/ui';
import { roleLabels } from '../../shared/assetSets';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const skipped = { no_suggestion: '此檔案已無待確認建議。', not_found: '找不到此檔案。', unknown_category: '建議類別已不在目前的類別樹，可忽略或改成其他類別。' };
const categorySources = { rule: '依規則判定', agent: '已接受建議', human: '人工設定', set: '沿用組類別' };

export type SuggestionDecision = 'accept' | 'dismiss' | { category: string };
const confidenceLevel = (value: number) => value >= 0.8 ? '高' : value >= 0.5 ? '中' : '低';

function modelName(value: string) {
  return value.replace(/^[\w.-]+\//, '').replace(/[:-]/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase())
    .replace(/\bGpt\b/g, 'GPT').replace(/\bOpenrouter\b/g, 'OpenRouter');
}

export function pendingDisagreement({ suggestion, meta }: AssetDetail) {
  const other = meta?.second_opinion;
  return suggestion && other && suggestion.at === other.suggestion_at && suggestion.sha256 === other.sha256 &&
    suggestion.category !== other.category ? other : null;
}

export function useReviewSuggestion(path: string, revision: string | undefined) {
  const [error, setError] = useState('');
  const [writing, setWriting] = useState(false);
  const busy = useRef(false);
  async function write(action: SuggestionDecision) {
    if (!revision || busy.current) return false;
    busy.current = true;
    setWriting(true);
    setError('');
    try {
      if (action === 'accept') {
        const { item } = await api.acceptSuggestions([path], revision);
        if (item.skipped[0]) setError(skipped[item.skipped[0].reason]);
        return item.accepted.includes(path);
      } else if (typeof action === 'object') {
        const { item } = await api.moveAssets({ paths: [path], sets: [], category: action.category }, revision);
        return item.moved > 0;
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
  return { write, error, writing };
}

interface Props {
  disagreement: SecondOpinion | null;
  asset: AssetDetail; nodes: TaxNode[];
  compact: boolean; acceptKey?: boolean; disabled: boolean; dirty: boolean; writing: boolean; error: string; actionRail?: HTMLDivElement | null;
  accept: () => void; dismiss: () => void; choose: (category: string) => void;
  createCategory?: (label: string, parent: string | null) => Promise<string>; maxLeaf: number | null;
  openSet: (id: string) => void;
}

export function ReviewClassification({ asset, nodes, disagreement, compact, acceptKey = compact, disabled, dirty, writing, error, actionRail,
  accept, dismiss, choose, createCategory, maxLeaf, openSet }: Props) {
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const { suggestion, category, category_source: source, set } = asset;
  const level = suggestion && confidenceLevel(suggestion.confidence);
  const locked = disabled || (dirty && !!suggestion);
  const actions = suggestion && (disagreement ? <div className="suggestion-actions">
    <TreePicker label="改選類別" placeholder="改選其他類別…" triggerClassName="button review-opinion-picker"
      nodes={nodes} maxLeaf={maxLeaf} value={null} clearable={false} disabled={locked}
      onChange={category => { if (category === suggestion.category) accept(); else if (category !== null) choose(category); }}
      onCreate={createCategory} />
    <Button className="quiet" disabled={locked} aria-keyshortcuts={acceptKey ? 'X' : undefined}
      onClick={dismiss}>忽略{acceptKey && <> <kbd>X</kbd></>}</Button>
  </div> : <div className="suggestion-actions">
    <Button className="primary" disabled={locked} aria-keyshortcuts={acceptKey ? 'Enter' : undefined}
      onClick={accept}>接受建議{acceptKey && <> <kbd>Enter</kbd></>}</Button>
    <Button className="quiet" disabled={locked} aria-keyshortcuts={acceptKey ? 'X' : undefined}
      onClick={dismiss}>忽略{acceptKey && <> <kbd>X</kbd></>}</Button>
  </div>);
  return <section className="review-classification" aria-label="類別">
    {suggestion && disagreement ? <div className="review-disagreement" role="group" aria-label="兩個模型意見不同">
      <div className="review-disagreement-heading"><strong>兩個模型意見不同</strong>
        <span>目前：{asset.category_unknown ? '已移除的類別' : categoryPath(categories, category)}</span></div>
      <div className="review-opinions">
        <Opinion label="原建議" model={modelName(suggestion.by)} reason={suggestion.reason} confidence={suggestion.confidence}
          category={suggestion.category} categories={categories} disabled={locked} onChoose={accept} />
        <Opinion label="獨立複核" model={modelName(disagreement.model || disagreement.provider)} reason={disagreement.reason}
          confidence={disagreement.confidence} category={disagreement.category} categories={categories} disabled={locked}
          onChoose={() => choose(disagreement.category)} />
      </div>
    </div> : suggestion ? <dl className="review-comparison">
      <div><dt>目前類別</dt><dd>{asset.category_unknown ? '已移除的類別' : categoryPath(categories, category)}</dd></div>
      <div><dt>建議類別</dt><dd>{suggestion.category ? categoryPath(categories, suggestion.category) : '保持原類別'}</dd></div>
    </dl> : (!compact || !set || source !== 'set' || asset.category_unknown) && <p><strong>{compact && set ? '本檔類別' : '類別'}</strong> · {categoryPath(categories, category)}
      {source && !compact && <small> · {categorySources[source]}</small>}
      {asset.category_unknown && <small> · 已不在目前的類別樹</small>}</p>}
    {set && <p className="review-membership">{!compact && '屬於組：'}<button className="review-set-link" type="button" onClick={() => openSet(set.id)}>
      {compact ? '開啟素材組檔案頁' : `${set.title}（${roleLabels[set.role]}）`}</button></p>}
    {suggestion && !disagreement && <div className="review-suggestion">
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

function Opinion({ label, model, reason, confidence, category, categories, disabled, onChoose }: {
  label: string; model: string; reason: string | null; confidence: number; category: string | null;
  categories: CategoryIndex; disabled: boolean; onChoose: () => void;
}) {
  const id = useId();
  const path = category ? categories.has(category) ? categoryPath(categories, category) : '已移除的類別' : '保持原類別';
  return <button className="review-opinion" type="button" disabled={disabled || !!category && !categories.has(category)}
    onClick={onChoose} aria-label={`採用${label}：${path}`} aria-describedby={`${id}-reason ${id}-model ${id}-level`}>
    <span className="review-opinion-label">{label}</span>
    <strong className="review-opinion-path" title={path}>{path}</strong>
    <span id={`${id}-reason`} className="review-opinion-reason" title={reason || undefined}>{reason || '未留下理由。'}</span>
    <span id={`${id}-model`} className="review-opinion-model" title={model}>{model}</span>
    <span id={`${id}-level`} className="review-opinion-level">信心：{confidenceLevel(confidence)}</span>
    <span className="review-opinion-pick"><Check size={14} aria-hidden="true" />採用這個類別</span>
  </button>;
}
