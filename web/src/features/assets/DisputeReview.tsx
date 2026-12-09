import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import type { JudgeAnswer, JudgeDispute, JudgeResolveInput, Meta, TaxNode, Taxonomy } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useCatalogRevision, useHeld, useRead } from '../../api/hooks';
import { Button, Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { JudgeThumbnail } from '../../shared/JudgeThumbnail';
import type { ManageNotice } from '../../shared/manageNotice';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { inboxPageSize } from './inboxItems';
import '../../shared/judge.css';

const noNodes: TaxNode[] = [];
const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const itemKey = (item: JudgeDispute) => `${item.kind}:${item.path}`;

function option(answer: JudgeAnswer | null, categories: CategoryIndex) {
  return answer?.category && categories.has(answer.category) ? answer.category : null;
}

function Opinion({ answer, side, categories }: { answer: JudgeAnswer | null; side: string; categories: CategoryIndex }) {
  return <section aria-label={side} className="judge-opinion"><h3>{side}</h3>
    {answer ? <dl>
      <div><dt>類別</dt><dd>{answer.category ? categories.has(answer.category) ? categoryPath(categories, answer.category) : `${answer.label ?? answer.category}（已移除）` : '沒有合適的類別'}</dd></div>
      <div><dt>把握度</dt><dd>{percent.format(answer.confidence)}</dd></div>
      <div><dt>理由</dt><dd>{answer.reason || '沒有提供理由。'}</dd></div>
      <div><dt>模型</dt><dd>{answer.model}</dd></div>
    </dl> : <p>沒有收到第二個模型的意見。</p>}
  </section>;
}

export function DisputeReview({ meta, taxonomy, page }: { meta: Meta; taxonomy: Taxonomy | null; page: number }) {
  const read = useRead('judgeDisputes', [{ limit: inboxPageSize, offset: page * inboxPageSize }]);
  const held = useHeld(read.resource);
  const data = held.state === 'ready' ? held.data : null;
  const items = data?.items ?? [];
  const taxonomyAssets = taxonomy?.assets ?? noNodes, taxonomyDocs = taxonomy?.docs ?? noNodes;
  const categories = useMemo(() => ({ assets: indexCategories(taxonomyAssets), docs: indexCategories(taxonomyDocs) }), [taxonomyAssets, taxonomyDocs]);
  const tree = { assets: taxonomyAssets, docs: taxonomyDocs };
  const docs = useRead('docs', items.some(item => item.kind === 'docs') ? [] : null);
  const documentList = docs.resource.state === 'ready' ? docs.resource.data.docs : null;
  const excerpts = useMemo(() => new Map(documentList?.map(doc => [doc.path, doc.excerpt])), [documentList]);
  const revision = useCatalogRevision();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [work, setWork] = useState<'resolve' | 'undo' | null>(null);
  const [error, setError] = useState('');
  const [undoRevision, setUndoRevision] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ key: string; top: number; data: typeof data } | null>(null);
  const pending = useDelayedPending(work !== null);
  const writable = meta.catalog_writable && !!revision;
  const canUndo = writable && undoRevision !== null && revision === undoRevision;
  const locked = !writable || work !== null || read.fetching;
  const chosen = items.filter(item => selected.has(itemKey(item)));
  const last = Math.max(0, Math.ceil((data?.total ?? 0) / inboxPageSize) - 1);

  useLayoutEffect(() => {
    if (!anchor.current || anchor.current.data === data || !data) return;
    const { key, top } = anchor.current;
    anchor.current = null;
    const container = scroll.current;
    const node = container?.querySelector<HTMLElement>(`[data-dispute-key="${CSS.escape(key)}"]`);
    if (container && node) container.scrollTop += node.getBoundingClientRect().top - top;
  }, [data]);

  function remember(excluded: ReadonlySet<string>) {
    const container = scroll.current;
    if (!container) return;
    const top = container.getBoundingClientRect().top;
    const node = [...container.querySelectorAll<HTMLElement>('[data-dispute-key]')].find(row =>
      !excluded.has(row.dataset.disputeKey!) && row.getBoundingClientRect().bottom > top);
    anchor.current = node ? { key: node.dataset.disputeKey!, top: node.getBoundingClientRect().top, data } : null;
  }

  async function resolve(targets: JudgeResolveInput['items']) {
    if (!targets.length || !revision || locked) return;
    const excluded = new Set(targets.map(item => `${item.kind}:${item.path}`));
    remember(excluded); setWork('resolve'); setError('');
    try {
      const result = await api.resolveDisputes({ items: targets }, revision);
      setSelected(previous => new Set([...previous].filter(key => !excluded.has(key))));
      setNotice({ message: `已分類 ${number.format(result.item.placed)} 個檔案。`, undoable: true });
      setUndoRevision(result.revision);
    } catch (failure) { anchor.current = null; setError(errorMessage(failure)); }
    finally { setWork(null); }
  }

  async function undo() {
    if (!canUndo || undoRevision === null || work) return;
    remember(new Set()); setWork('undo'); setError('');
    try {
      await api.undo(undoRevision);
      setNotice({ message: '已復原分類，檔案回到「需要你決定」。', undoable: false });
      setUndoRevision(null);
    } catch (failure) {
      anchor.current = null;
      if (failure instanceof RequestError && failure.status === 409) setUndoRevision(null);
      setError(errorMessage(failure));
    }
    finally { setWork(null); }
  }

  function fromSide(side: 'first' | 'second') {
    return chosen.map(item => ({ kind: item.kind, path: item.path, sha256: item.sha256, category: option(item[side], categories[item.kind]) }));
  }
  const left = fromSide('first'), right = fromSide('second');
  const pageHref = (to: number) => href('inbox', { queue: 'disputes', page: to || null });
  return <div className="judge-review">
    <div className="judge-review-tools">
      <div><strong>{data ? `${number.format(data.total)} 個需要你決定` : '需要你決定'}</strong><small>兩個意見不同、把握度不足，或只收到一份意見。</small></div>
      <div className="judge-actions">
        <span>{number.format(chosen.length)} 個已選取</span>
        <Button disabled={locked || !left.length || left.some(item => !item.category)} onClick={() => void resolve(left.flatMap(item => item.category ? [{ ...item, category: item.category }] : []))}>整批採用左邊</Button>
        <Button disabled={locked || !right.length || right.some(item => !item.category)} onClick={() => void resolve(right.flatMap(item => item.category ? [{ ...item, category: item.category }] : []))}>整批採用右邊</Button>
      </div>
    </div>
    <div className="judge-review-status"><PendingStatus label={work === 'undo' ? '正在復原…' : '正在套用分類…'} show={pending} />
      <div className="judge-feedback" aria-live="polite">{error && <p className="judge-warning">{error}</p>}</div></div>
    <div ref={scroll} className="judge-disputes-scroll" aria-busy={work !== null}>
      {held.state === 'error' ? <Failure error={held.error} retry={read.retry} /> : !data ? <Skeleton variant="rows" thumb count={5} label="讀取需要你決定的檔案…" />
        : !items.length ? <Empty title={data.total ? '這一頁已處理完畢' : '目前沒有需要你決定的檔案'} />
        : <ul className="judge-disputes" aria-label="需要你決定的檔案">{items.map(item => {
          const key = itemKey(item);
          const index = categories[item.kind];
          const first = option(item.first, index), second = option(item.second, index);
          const target = { kind: item.kind, path: item.path, sha256: item.sha256 };
          return <li key={key} className="judge-dispute" data-dispute-key={key}>
            <header>
              <label className="judge-dispute-checkbox"><input type="checkbox" checked={selected.has(key)} disabled={locked} aria-label={`選取 ${item.title}`} onChange={event => {
                const checked = event.currentTarget.checked;
                setSelected(previous => { const next = new Set(previous); if (checked) next.add(key); else next.delete(key); return next; });
              }} /></label>
              {item.kind === 'assets' ? <JudgeThumbnail path={item.path} /> : <span className="judge-doc-icon"><BookOpen size={24} aria-hidden="true" /></span>}
              <div className="judge-dispute-title"><h2>{item.title}</h2><small>{item.path}</small>
                {item.kind === 'docs' && <p>{excerpts.get(item.path) || (documentList ? '沒有可預覽的內文。' : '正在讀取內文…')}</p>}</div>
            </header>
            <div className="judge-opinions"><Opinion answer={item.first} side="左邊意見" categories={index} /><Opinion answer={item.second} side="右邊意見" categories={index} /></div>
            <div className="judge-actions">
              <Button disabled={locked || !first} onClick={() => { if (first) void resolve([{ ...target, category: first }]); }}>採用左邊</Button>
              <Button disabled={locked || !second} onClick={() => { if (second) void resolve([{ ...target, category: second }]); }}>採用右邊</Button>
              <TreePicker label={`為 ${item.title} 選其他類別`} placeholder="選其他類別…" triggerClassName="button" value={null} clearable={false}
                nodes={tree[item.kind]} maxLeaf={taxonomy?.max_leaf ?? null} disabled={locked || !tree[item.kind].length}
                onChange={category => { if (category !== null) void resolve([{ ...target, category }]); }} />
            </div>
          </li>;
        })}</ul>}
    </div>
    <nav className="inbox-pages" aria-label="需要你決定的分頁">
      {page > 0 && <a className="button quiet" href={pageHref(Math.min(page - 1, last))}><ChevronLeft size={16} aria-hidden="true" />上一頁</a>}
      {data && (page > 0 || last > 0) && <span>第 {number.format(Math.min(page, last) + 1)}／{number.format(last + 1)} 頁</span>}
      {page < last && <a className="button quiet" href={pageHref(page + 1)}>下一頁<ChevronRight size={16} aria-hidden="true" /></a>}
    </nav>
    <UndoBar notice={notice} canUndo={canUndo} canJudge={false} undoing={work === 'undo'} onUndo={() => void undo()} onDismiss={() => { setNotice(null); setUndoRevision(null); }} />
  </div>;
}
