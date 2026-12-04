import { useEffect, useRef, useState } from 'react';
import type { SetDetail } from '@contract';
import { api } from '../../api';
import type { AssetQuery, AssetSuggestionPreview } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Loading } from '../../design/ui';
import { number } from '../../shared/format';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import type { OrphanClass } from './galleryQuery';
import { matchesGroup, onlyPlans } from './gallerySelection';
import type { OrphanGroups } from './gallerySelection';
import { applySuggestionBatch, splitSuggestionBatch } from './suggestionBatch';
import type { BatchReceipt, BatchTargets } from './suggestionBatch';

const skipped = { no_suggestion: '已無待確認建議', unknown_category: '建議類別不在目前的類別樹', not_found: '找不到檔案' };
type Action = 'accept' | 'dismiss';
const actions = { accept: '接受', dismiss: '忽略' };

export function GallerySuggestions({ query, groups, orphan, orphanSetIds, categories, revision, writable }: {
  query: AssetQuery; groups: OrphanGroups; orphan: OrphanClass | null; orphanSetIds: ReadonlySet<string> | null;
  categories: CategoryIndex; revision: string | null; writable: boolean;
}) {
  const { resource } = useRead('assets', onlyPlans(query) ? null : [{ ...query, suggested: true, limit: 1 }]);
  const reported = resource.state === 'ready' ? resource.data.total : 0;
  const [orphanCount, setOrphanCount] = useState<number | null>(null);
  const [orphanError, setOrphanError] = useState('');
  const [dialog, setDialog] = useState<Action | null>(null);
  const [writing, setWriting] = useState(false);
  const [preview, setPreview] = useState<{ batch: BatchTargets; revision: string } | null>(null);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<{ action: Action; receipt: BatchReceipt; error?: unknown } | null>(null);
  const load = useRef<AbortController | null>(null);

  function matchingItems(items: AssetSuggestionPreview['items']) {
    return !orphan ? items : items.filter(item => query.sets && item.set
      ? orphanSetIds?.has(item.set.id) : matchesGroup(item.path, orphan, groups));
  }

  useEffect(() => {
    if (!orphan || !groups || !reported || revision === null || (query.sets && !orphanSetIds)) return;
    const control = new AbortController();
    setOrphanCount(null);
    api.collectAssetSuggestions(query, control.signal).then(result => {
      setOrphanError('');
      setOrphanCount(matchingItems(result.items).length);
    }).catch(reason => { if (!control.signal.aborted) setOrphanError(errorMessage(reason)); });
    return () => control.abort();
  }, [orphan, groups, orphanSetIds, query, revision, reported]);
  useEffect(() => () => load.current?.abort(), []);

  async function open(action: Action) {
    load.current?.abort();
    const control = new AbortController();
    const { signal } = control;
    load.current = control;
    setDialog(action);
    setPreview(null);
    setOutcome(null);
    setError('');
    try {
      const result = await api.collectAssetSuggestions(query, signal);
      const candidates = matchingItems(result.items);
      const setIds = new Set(candidates.flatMap(({ set }) => query.sets && set?.state === 'confirmed' ? [set.id] : []));
      let matchingFiles = new Set<string>();
      const confirmedSets = new Map<string, SetDetail>();
      if (setIds.size) {
        const files = await api.collectAssetSuggestions({ ...query, sets: undefined }, signal);
        if (files.revision !== result.revision) throw new Error('圖錄已變更，請重新核對。');
        matchingFiles = new Set(files.items.filter(({ path }) => matchesGroup(path, orphan, groups)).map(({ path }) => path));
        for (const id of setIds) {
          const detail = await api.set(id, signal);
          if (detail.revision !== result.revision) throw new Error('圖錄已變更，請重新核對。');
          confirmedSets.set(id, detail);
        }
      }
      signal.throwIfAborted();
      setPreview({ revision: result.revision, batch: splitSuggestionBatch(candidates, query.sets === 'collapse', matchingFiles, confirmedSets) });
    } catch (reason) { if (!signal.aborted) setError(errorMessage(reason)); }
  }

  async function apply() {
    if (!writable || !preview || !dialog || writing) return;
    setWriting(true);
    const result = await applySuggestionBatch(api, preview.batch, dialog, preview.revision);
    setOutcome({ action: dialog, ...result });
    setDialog(null);
    setWriting(false);
  }

  const counts = new Map<string | null, number>();
  for (const { category } of preview?.batch.files.values() ?? []) counts.set(category, (counts.get(category) ?? 0) + 1);
  const proposed = preview?.batch.proposals ?? [];
  const fileCount = preview?.batch.files.size ?? 0;
  const count = orphan ? reported && (orphanCount ?? 0) : reported;
  const formattedCount = number.format(count);
  const scope = query.suggestion === UNCATEGORIZED ? '未提出類別變更' : query.suggestion ? categoryPath(categories, query.suggestion) : null;
  const scopeDescription = scope ? `「${scope}」${query.suggestion === UNCATEGORIZED ? '批次中的' : '底下'}` : '目前篩選範圍的';
  const countLabel = query.sets ? '筆' : '件';
  const close = () => { if (!writing) { load.current?.abort(); setDialog(null); } };
  return <>
    <header className="gallery-suggestion-heading">
      <div><h2>待確認建議{scope && ` · ${scope}`}</h2>
        <p aria-live="polite">{resource.state === 'error' || orphanError ? '無法讀取件數'
          : resource.state === 'loading' || (orphan && reported > 0 && orphanCount === null) ? '正在核對件數…' : `${formattedCount} ${countLabel}`}</p></div>
      {count > 0 && <div className="suggestion-actions">
        <Button className="quiet" onClick={() => void open('dismiss')} disabled={!writable}>整批忽略</Button>
        <Button className="primary" onClick={() => void open('accept')} disabled={!writable} title={!writable ? '圖錄無法寫入。' : undefined}>
          整批接受 {formattedCount} {countLabel}</Button>
      </div>}
    </header>
    {orphanError && reported > 0 && <span className="gallery-suggested-message" role="alert">無法核對待確認建議：{orphanError}</span>}
    {outcome && <div className="gallery-suggested-message" role="status">
      {outcome.receipt.groups > 0 && <>已{outcome.action === 'accept' ? '核准' : '解散'} {number.format(outcome.receipt.groups)} 組。 </>}
      {(outcome.receipt.files > 0 || outcome.receipt.skipped.length > 0) && <>已{actions[outcome.action]} {number.format(outcome.receipt.files)} 件單檔建議，跳過 {number.format(outcome.receipt.skipped.length)} 件。</>}
      {outcome.error != null && <p role="alert">批次操作未全部完成：{errorMessage(outcome.error)} 請重新核對剩餘建議。</p>}
      {!!outcome.receipt.skipped.length && <details><summary>查看跳過原因</summary><ul>{outcome.receipt.skipped.map(item =>
        <li key={item.path}><code>{item.path}</code> · {skipped[item.reason]}</li>)}</ul></details>}</div>}
    {dialog && <Dialog title={`${actions[dialog]}建議 · ${scope ?? '目前的建議佇列'}`} open onClose={close}>
      <div className="gallery-suggestion-dialog">
        {error ? <p role="alert">{error}</p> : preview ? <>
          {proposed.length + fileCount > 0 ? <>
            <p>將處理{scopeDescription}{proposed.length > 0 ? ` ${number.format(proposed.length)} 組提案` : ''}
              {proposed.length > 0 && fileCount > 0 ? '與' : ''}{fileCount > 0 ? ` ${number.format(fileCount)} 件單檔建議` : ''}（含尚未載入畫面的項目）。</p>
            {proposed.length > 0 && <p>{dialog === 'accept' ? '核准整組後，成員的例外建議仍保留。' : '忽略組提案會解散這些組，成員原有的單檔建議仍保留。'}</p>}
            <ul>{proposed.map(set => <li key={set.id}><span>{set.title}</span><strong>{dialog === 'accept' ? '核准整組' : '解散'}</strong></li>)}
              {[...counts].map(([category, n]) => <li key={category ?? ''}>
                <span>{category ? categoryPath(categories, category) : '未提出類別變更'}</span><strong>{number.format(n)} 件</strong>
              </li>)}</ul>
          </> : <p>目前沒有待確認的建議。</p>}
        </> : <Loading>核對所有符合篩選的建議…</Loading>}
        <div className="plan-actions"><Button disabled={writing} onClick={close}>取消</Button>
          {error ? <Button onClick={() => void open(dialog)}>重新核對</Button>
            : <Button className="primary gallery-suggestion-confirm" disabled={!writable || !preview || proposed.length + fileCount === 0 || writing} onClick={() => void apply()}>
              {writing ? '寫入中…' : `${actions[dialog]}建議`}</Button>}</div>
      </div>
    </Dialog>}
  </>;
}
