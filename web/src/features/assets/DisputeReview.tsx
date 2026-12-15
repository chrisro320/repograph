import { loadDisputeReasons, t, percent } from '../../i18n';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Inbox } from 'lucide-react';
import type { JudgeAnswer, JudgeDispute, JudgeResolveInput, Meta, TaxNode, Taxonomy } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useCatalogRevision, useHeld, useRead } from '../../api/hooks';
import { Button, Empty, PageHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { AccessNote } from '../../shared/AccessNote';
import { JudgeThumbnail } from '../../shared/JudgeThumbnail';
import type { ManageNotice } from '../../shared/manageNotice';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { inboxPageSize } from './inboxItems';
import { collectDisputes } from './suggestionBatch';
import '../../shared/judge.css';

const noNodes: TaxNode[] = [];
const itemKey = (item: JudgeDispute) => `${item.kind}:${item.path}`;
const noCategoryReasons = await loadDisputeReasons();

function option(answer: JudgeAnswer, categories: CategoryIndex) {
  return answer.category && categories.has(answer.category) ? answer.category : null;
}

function Opinion({ answer, heading, categories }: { answer: JudgeAnswer; heading: string; categories: CategoryIndex }) {
  const hasCategory = !!answer.category;
  const reason = answer.reason.trim();
  const redundantReason = !hasCategory && (!reason || noCategoryReasons.has(reason.replace(/[。.!！]+$/, '')));
  return <section aria-label={heading} className="judge-opinion"><h3>{heading}</h3>
    <dl>
      <div><dt>{t.assets.shared.category}</dt><dd>{answer.category ? categories.has(answer.category) ? categoryPath(categories, answer.category) : t.assets.dispute.removed(answer.label ?? answer.category) : t.assets.dispute.noSuitableCategory}</dd></div>
      {hasCategory && <div><dt>{t.assets.dispute.confidence}</dt><dd>{percent.format(answer.confidence)}</dd></div>}
      {!redundantReason && <div><dt>{t.assets.dispute.reason}</dt><dd>{reason || t.assets.dispute.noReasonProvided}</dd></div>}
      <div><dt>{t.assets.dispute.model}</dt><dd>{answer.model}</dd></div>
    </dl>
  </section>;
}

export function DisputeReview({ meta, taxonomy, page, title, toolbar }: { meta: Meta; taxonomy: Taxonomy | null; page: number; title: string; toolbar?: ReactNode }) {
  const read = useRead('judgeDisputes', [{ limit: inboxPageSize, offset: page * inboxPageSize }]);
  const held = useHeld(read.resource);
  const data = held.state === 'ready' ? held.data : null;
  const items = data?.items ?? [];
  const taxonomyAssets = taxonomy?.assets ?? noNodes, taxonomyDocs = taxonomy?.docs ?? noNodes;
  const categories = useMemo(() => ({ assets: indexCategories(taxonomyAssets), docs: indexCategories(taxonomyDocs) }), [taxonomyAssets, taxonomyDocs]);
  const docs = useRead('docs', items.some(item => item.kind === 'docs') ? [] : null);
  const documentList = docs.resource.state === 'ready' ? docs.resource.data.docs : null;
  const excerpts = useMemo(() => new Map(documentList?.map(doc => [doc.path, doc.excerpt])), [documentList]);
  const revision = useCatalogRevision();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [work, setWork] = useState<'resolve' | 'undo' | null>(null);
  const [creating, setCreating] = useState<{ key: string; label: string; category?: string; empty?: boolean } | null>(null);
  const [error, setError] = useState('');
  const [undoRevision, setUndoRevision] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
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

  async function place(targets: JudgeResolveInput['items'], at: string, skipped = 0) {
    const excluded = new Set(targets.map(item => `${item.kind}:${item.path}`));
    remember(excluded);
    const result = await api.resolveDisputes({ items: targets }, at);
    setSelected(previous => new Set([...previous].filter(key => !excluded.has(key))));
    setNotice({ message: t.assets.dispute.classified(result.item.placed, skipped), undoable: true });
    setUndoRevision(result.revision);
  }

  async function resolve(targets: JudgeResolveInput['items'], skipped = 0) {
    if (!targets.length || !revision || locked) return;
    setWork('resolve'); setError('');
    try {
      await place(targets, revision, skipped);
    } catch (failure) { anchor.current = null; setError(errorMessage(failure)); }
    finally { setWork(null); }
  }

  async function createAndPlace(target: Omit<JudgeResolveInput['items'][number], 'category'>) {
    if (locked || !revision || !creating) return;
    const name = creating.label.trim();
    if (!name) {
      setCreating({ ...creating, empty: true });
      createInput.current?.focus();
      return;
    }
    setWork('resolve'); setError('');
    try {
      let { category } = creating;
      let at = revision;
      if (!category) {
        const roots = target.kind === 'assets' ? taxonomyAssets : taxonomyDocs;
        const existing = roots.find(node => node.label.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
        if (existing) {
          category = existing.id;
        } else {
          await requireProjectConfig(meta, t.assets.shared.newCategory);
          const create = target.kind === 'assets' ? api.createAssetCategory : api.createDocCategory;
          const created = await create({ label: name, parent: null }, revision);
          category = created.item.id;
          at = created.revision;
          setCreating({ ...creating, category, empty: false });
        }
      }
      await place([{ ...target, category }], at);
      setCreating(null);
    } catch (failure) {
      anchor.current = null;
      setError(errorMessage(failure));
    } finally { setWork(null); }
  }

  async function undo() {
    if (!canUndo || undoRevision === null || work) return;
    remember(new Set()); setWork('undo'); setError('');
    try {
      await api.undo(undoRevision);
      setNotice({ message: t.assets.dispute.classificationUndoneFilesReturnedToNeedsYourDecision, undoable: false });
      setUndoRevision(null);
    } catch (failure) {
      anchor.current = null;
      if (failure instanceof RequestError && failure.status === 409) setUndoRevision(null);
      setError(errorMessage(failure));
    }
    finally { setWork(null); }
  }

  const proposal = (item: JudgeDispute) => {
    const category = option(item.first, categories[item.kind]);
    return category ? [{ kind: item.kind, path: item.path, sha256: item.sha256, category }] : [];
  };
  async function acceptAll() {
    if (!revision || locked) return;
    setWork('resolve'); setError('');
    try {
      const all = await collectDisputes(api);
      const targets = all.items.flatMap(proposal);
      const skipped = all.total - targets.length;
      if (targets.length) await place(targets, revision, skipped);
      else {
        setNotice({ message: t.assets.dispute.classified(0, skipped), undoable: false });
        setUndoRevision(null);
      }
    } catch (failure) { anchor.current = null; setError(errorMessage(failure)); }
    finally { setWork(null); }
  }

  const hasSelection = chosen.length > 0;
  const batchTargets = chosen.flatMap(proposal);
  const batchSkipped = chosen.length - batchTargets.length;
  const batchLabel = hasSelection
    ? t.assets.dispute.acceptSelected(batchTargets.length)
    : t.assets.dispute.acceptAll(data?.total ?? 0);
  const batchEmptyReason = hasSelection && !batchTargets.length ? t.assets.dispute.theSelectedItemsHaveNoModelSuggestions : '';
  const pageHref = (to: number) => href('inbox', { queue: 'disputes', page: to || null });
  return <>
    <PageHeading title={title} name={data ? t.assets.inbox.pendingCount(data.total) : title} tools={!!data?.total && <div className="judge-actions">
      {hasSelection && <span className="judge-inline-note">{t.assets.dispute.selectedCount(chosen.length)}</span>}
      {batchEmptyReason && <span className="judge-inline-note">{batchEmptyReason}</span>}
      <Button className="quiet" disabled={locked || (hasSelection && !batchTargets.length)}
        onClick={() => void (hasSelection ? resolve(batchTargets, batchSkipped) : acceptAll())}>{batchLabel}</Button>
    </div>} />
    {toolbar}
    <div className="judge-review">
    <AccessNote meta={meta} />
    <div className="judge-review-status"><PendingStatus label={work === 'undo' ? t.assets.dispute.undoing : t.assets.dispute.applyingClassifications} show={pending} />
      <div className="judge-feedback" aria-live="polite">{error && <p className="judge-warning">{error}</p>}</div></div>
    <div ref={scroll} className="judge-disputes-scroll" aria-busy={work !== null}>
      {held.state === 'error' ? <Failure error={held.error} retry={read.retry} /> : !data ? <Skeleton variant="rows" thumb count={5} label={t.assets.dispute.loadingFilesThatNeedYourDecision} />
        : !items.length ? <Empty page icon={Inbox} title={data.total ? t.assets.dispute.thisPageIsComplete : t.assets.dispute.noFilesNeedYourDecision} />
        : <ul className="judge-disputes" aria-label={t.assets.dispute.filesNeedingYourDecision}>{items.map(item => {
          const key = itemKey(item);
          const index = categories[item.kind];
          const first = option(item.first, index);
          const target = { kind: item.kind, path: item.path, sha256: item.sha256 };
          return <li key={key} className="judge-dispute" data-dispute-key={key}>
            <header>
              <label className="judge-dispute-checkbox"><input type="checkbox" checked={selected.has(key)} disabled={locked} aria-label={t.assets.sets.selectNamed(item.title)} onChange={event => {
                const checked = event.currentTarget.checked;
                setSelected(previous => { const next = new Set(previous); if (checked) next.add(key); else next.delete(key); return next; });
              }} /></label>
              {item.kind === 'assets' ? <JudgeThumbnail path={item.path} /> : <span className="judge-doc-icon"><BookOpen size={24} aria-hidden="true" /></span>}
              <div className="judge-dispute-title" data-file-path={item.path}><h2>{item.title}</h2><small>{item.path}</small>
                {item.kind === 'docs' && <p>{excerpts.get(item.path) || (documentList ? t.assets.dispute.thereIsNoContentToPreview : t.assets.dispute.loadingContent)}</p>}</div>
            </header>
            <Opinion answer={item.first} heading={t.assets.dispute.modelOpinion} categories={index} />
            <div className="judge-actions">
              {first && <Button className="quiet" disabled={locked} onClick={() => void resolve([{ ...target, category: first }])}>{t.assets.dispute.acceptCategory(index.get(first)?.at(-1)?.label ?? item.first.label ?? first)}</Button>}
              {canOrganize(meta) && (creating?.key === key
                ? <form className="judge-actions judge-create" onSubmit={event => { event.preventDefault(); void createAndPlace(target); }}>
                  <input ref={createInput} type="text" aria-label={t.assets.dispute.newCategoryName} placeholder={t.assets.shared.categoryName} value={creating.label} autoFocus
                    disabled={locked || !!creating.category}
                    onChange={event => setCreating({ key, label: event.currentTarget.value, empty: false })}
                    onKeyDown={event => {
                      if (event.key !== 'Escape' || event.nativeEvent.isComposing || locked) return;
                      event.preventDefault(); setCreating(null);
                    }} />
                  <Button className="primary" type="submit" disabled={locked}>{t.assets.dispute.createAndMove}</Button>
                  <Button className="quiet" disabled={locked} onClick={() => setCreating(null)}>{t.common.cancel}</Button>
                  {creating.empty && <span className="judge-warning" role="alert">{t.assets.shared.enterAName}</span>}
                </form>
                : <Button className="quiet" disabled={locked} onClick={() => setCreating({ key, label: '' })}>{t.assets.dispute.newCategory2}</Button>)}
              {!first && !canOrganize(meta) && writable && <span className="judge-inline-note">{t.assets.dispute.cannotAddACategoryConfigurationIsNotWritable}</span>}
            </div>
          </li>;
        })}</ul>}
    </div>
    <nav className="inbox-pages" aria-label={t.assets.dispute.pagesNeedingYourDecision}>
      {page > 0 && <a className="button quiet" href={pageHref(Math.min(page - 1, last))}><ChevronLeft size={16} aria-hidden="true" />{t.common.previous}</a>}
      {data && (page > 0 || last > 0) && <span>{t.assets.inbox.page(Math.min(page, last) + 1, last + 1)}</span>}
      {page < last && <a className="button quiet" href={pageHref(page + 1)}>{t.common.next}<ChevronRight size={16} aria-hidden="true" /></a>}
    </nav>
    <UndoBar notice={notice} canUndo={canUndo} canJudge={false} undoing={work === 'undo'} onUndo={() => void undo()} onDismiss={() => { setNotice(null); setUndoRevision(null); }} />
    </div>
  </>;
}
