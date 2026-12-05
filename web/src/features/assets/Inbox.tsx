import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentType } from 'react';
import { BookOpen, Check, ChevronLeft, ChevronRight, Inbox as InboxIcon } from 'lucide-react';
import type { AssetMeta, Meta, TaxNode } from '@contract';
import { api, loadRead } from '../../api';
import type { AssetQuery } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Empty, Loading, PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { useInboxCounts, reviewQuery } from '../../shared/inboxCounts';
import type { ManageNotice } from '../../shared/manageNotice';
import type { FileReviewProps, ReviewNavigation } from '../../shared/reviewNavigation';
import { categoryMatches, categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { assetRow, decide, decisions, docRow, queues } from './inboxItems';
import type { Decision, InboxRow, Queue } from './inboxItems';
import { InboxDocPanel } from './InboxDocPanel';
import { prepareFileDetail, prepareSetDetail } from './galleryPreparation';
import { useListMotion, usePresence } from './inboxMotion';
import { SetDrawer } from './SetDrawer';
import { SetThumb } from '../../shared/SetThumb';
import { applySuggestionBatch, splitSuggestionBatch } from './suggestionBatch';
import './gallery.css';
import './inbox.css';

const pageSize = 12;
const noNodes: TaxNode[] = [];
function scopedNodes(nodes: TaxNode[]): TaxNode[] {
  return nodes.flatMap(node => node.suggested ? [node, ...scopedNodes(node.children)] : []);
}
type Changes = Record<string, string | null>;
function opened(row: InboxRow): Changes {
  return row.kind === 'set' ? { set: row.id, path: null, preview: null } : { path: row.id, set: null, preview: null };
}
const splitQuery = '(min-width: 1180px)';
function watchSplit(change: () => void) {
  const query = window.matchMedia(splitQuery);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
const splitLayout = () => window.matchMedia(splitQuery).matches;
function prepareRow(row: InboxRow, queue: Queue, members: boolean, repoRoot: string, signal: AbortSignal): Promise<unknown> {
  if (queue === 'docs') return loadRead('doc', [row.id]).catch(() => undefined);
  return row.kind === 'set' ? prepareSetDetail(row.id, members, repoRoot, signal) : prepareFileDetail(row.id, repoRoot, signal);
}

export default function Inbox({ params, meta, review: ReviewDrawer }: { params: URLSearchParams; meta: Meta; review: ComponentType<FileReviewProps> }) {
  const { counts, taxonomy, review } = useInboxCounts();
  const requested = params.get('queue');
  const queue: Queue = requested === 'assets' || requested === 'docs' || requested === 'review' ? requested
    : counts && !counts.assets ? counts.docs ? 'docs' : counts.review ? 'review' : 'assets' : 'assets';
  const category = queue === 'review' ? '' : params.get('category') ?? '';
  const page = Math.max(0, Number.parseInt(params.get('page') ?? '0') || 0);
  const url = (to: Queue, scope = '', index = 0) => href('inbox', { queue: to, category: scope, page: index || null });
  const snapshot = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const tree = snapshot ? (queue === 'docs' ? snapshot.docs : snapshot.assets) : noNodes;
  const categories = useMemo(() => indexCategories(tree), [tree]);
  const scopes = useMemo(() => scopedNodes(tree), [tree]);
  const suggestions: AssetQuery = { suggested: true, sets: 'collapse', include_noise: false, suggestion: category || undefined };
  const assets = useRead('assets', queue === 'docs' ? null : [{ ...(queue === 'review' ? reviewQuery : suggestions), limit: pageSize, offset: page * pageSize }]);
  const proposed = useRead('sets', queue === 'assets' ? [{ state: 'proposed' }] : null);
  const sets = useMemo(() => new Map(proposed.resource.state === 'ready' ? proposed.resource.data.items.map(set => [set.id, set]) : []), [proposed.resource.state === 'ready' && proposed.resource.data]);
  const docs = useRead('docs', queue === 'docs' ? [] : null);
  const pendingDocs = docs.resource.state === 'ready' ? docs.resource.data.docs.filter(doc => doc.suggestion && (!category || categoryMatches(doc.suggestion.category, category))) : [];
  const count = queue === 'docs' ? pendingDocs.length : assets.resource.state === 'ready' ? assets.resource.data.total : 0;
  const ready = counts && (queue === 'docs' ? docs.resource.state === 'ready' : assets.resource.state === 'ready' && (queue === 'review' || proposed.resource.state === 'ready'));
  const last = Math.max(0, Math.ceil(count / pageSize) - 1);
  useEffect(() => {
    if (ready && page > last) window.location.replace(url(queue, category, last));
  }, [ready, page, last, queue, category]);
  const rows = (queue === 'docs' ? pendingDocs.slice(page * pageSize, (page + 1) * pageSize).map(doc => docRow(doc, categories))
    : assets.resource.state === 'ready' ? assets.resource.data.items.map(asset => assetRow(asset, queue, categories, sets)) : []).filter((row): row is InboxRow => row !== null);
  const catalog = useRead('planned', []);
  const revision = catalog.resource.state === 'ready' ? catalog.resource.data.revision : null;
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const undoingRef = useRef(false);
  const [undoing, setUndoing] = useState(false);
  const writable = meta.catalog_writable && !meta.read_only;
  const disabled = !writable || !revision || busy;

  const openSet = params.get('set') ?? '';
  const openPath = params.get('path') ?? '';
  const expanded = !!openPath && params.get('preview') === '1';
  const inSet = !!openSet && !!openPath;
  const openId = openSet || openPath;
  const current = rows.findIndex(row => row.id === openId);
  const members = useRead('set', inSet ? [openSet] : null);
  const sequence = members.resource.state === 'ready' ? members.resource.data.items : [];
  const memberIndex = inSet ? sequence.findIndex(item => item.path === openPath) : -1;

  function itemUrl(changes: Changes) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    return href('inbox', next);
  }
  function navigate(changes: Changes, replace = false, snapshot = window.location.hash) {
    if (snapshot !== window.location.hash) return;
    const next = itemUrl(changes);
    if (next === snapshot) return;
    if (replace) window.location.replace(next); else window.location.hash = next;
  }
  function neighbour(direction: -1 | 1) {
    const row = current >= 0 ? rows[current + direction] : undefined;
    const snapshot = window.location.hash;
    return row ? () => navigate(opened(row), false, snapshot) : null;
  }
  function close() {
    navigate(inSet ? { path: null, preview: null } : { set: null, path: null, preview: null });
  }

  async function run(operation: (token: string) => Promise<ManageNotice>) {
    if (disabled || busyRef.current || !revision) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      setNotice(await operation(revision));
      return true;
    } catch (reason) {
      setNotice({ message: errorMessage(reason), undoable: false, tone: 'error' });
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  }
  function process(row: Pick<InboxRow, 'kind' | 'id' | 'title'>, action: Decision) {
    return run(async token => {
      await decide(api, row, action, token);
      return { message: `已${decisions[row.kind][action === 'accept' ? 0 : 1]}：${row.title}`, undoable: true };
    });
  }
  async function processOpen(action: Decision, title: string) {
    const next = neighbour(1);
    if (await process({ kind: 'suggestion', id: openPath, title }, action)) (next ?? close)();
  }
  function batch(action: Decision) {
    if (!category || !count || queue === 'review') return;
    void run(async token => {
      const verb = action === 'accept' ? '接受' : '忽略';
      if (queue === 'docs') {
        const result = await (action === 'accept' ? api.acceptSuggestions : api.dismissSuggestions)(pendingDocs.map(doc => doc.path), token);
        const n = 'accepted' in result.item ? result.item.accepted.length : result.item.dismissed.length;
        return { message: `已${verb} ${n} 份文件建議${result.item.skipped.length ? `，跳過 ${result.item.skipped.length} 份` : ''}。`, undoable: n > 0 };
      }
      const all = await api.collectAssetSuggestions(suggestions, new AbortController().signal);
      if (all.revision !== token) throw new Error('收件匣已更新，請重新核對範圍。');
      const result = await applySuggestionBatch(api, splitSuggestionBatch(all.items, true), action, token);
      const n = result.receipt.groups + result.receipt.files;
      const skipped = result.receipt.skipped.length;
      return { message: `已${verb} ${n} 筆建議${skipped ? `，跳過 ${skipped} 筆` : ''}。${result.error ? `未全部完成：${errorMessage(result.error)}` : ''}`, undoable: n > 0 };
    });
  }
  async function undo() {
    if (!writable || undoingRef.current) return;
    undoingRef.current = true;
    setUndoing(true);
    try {
      await api.undo();
      setNotice({ message: '已復原上一步', undoable: false, durationMs: 4000 });
    } catch (reason) {
      setNotice({ message: errorMessage(reason), undoable: false, tone: 'error', durationMs: 5000 });
    } finally { undoingRef.current = false; setUndoing(false); }
  }
  function saved(_path: string, result: AssetMeta, _revision: string, stamped: boolean) {
    setNotice({ message: stamped ? '已更新素材審閱狀態' : '已儲存審閱資料', undoable: true });
    if (queue === 'review' && stamped && result.status !== 'in_review') neighbour(1)?.();
  }

  const navigation: ReviewNavigation = inSet ? {
    previous: memberIndex > 0, next: memberIndex >= 0 && memberIndex + 1 < sequence.length, neighbours: [], inSet: true, suggestionQueue: false,
    find: async direction => {
      const item = sequence[memberIndex + direction];
      const snapshot = window.location.hash;
      return item ? () => navigate({ path: item.path }, expanded, snapshot) : null;
    },
    findNextSet: async () => neighbour(1),
    choose: (path, id) => navigate({ path, set: id ?? openSet }, true),
    retry: members.retry,
  } : {
    previous: current > 0, next: current >= 0 && current + 1 < rows.length, neighbours: [], inSet: false, suggestionQueue: queue === 'assets',
    find: async direction => neighbour(direction),
    findNextSet: async () => neighbour(1),
    choose: (path, id) => navigate({ path, set: id ?? null, preview: '1' }, true),
    retry: () => { assets.retry(); proposed.retry(); },
  };
  const drawer = queue === 'docs' ? openPath && <InboxDocPanel key={openPath} path={openPath} categories={categories} disabled={disabled}
      onDecide={(action, title) => void processOpen(action, title)} onClose={close} />
    : openPath ? <ReviewDrawer path={openPath} writable={writable} expanded={expanded} setPage={false} onClose={close}
      onExpand={open => navigate({ preview: open ? '1' : null }, true)} onOpenSet={id => navigate({ set: id, path: null, preview: null })}
      onSaved={saved} navigation={navigation} moveShortcutBlocked={false} onManageAction={setNotice}
      notice={notice} undoing={undoing} onUndo={() => void undo()} />
    : openSet && <SetDrawer key={openSet} id={openSet} writable={writable} taxonomyEditable={meta.taxonomy_editable}
      openPreview={path => navigate({ path, preview: '1' })} moveShortcutBlocked={false} onManageAction={setNotice}
      nodes={tree} categories={categories} taxonomyReady={!!snapshot} maxLeaf={snapshot?.max_leaf ?? null} reviewFields={meta.review_fields}
      onClose={close} memberUrl={path => itemUrl({ set: openSet, path, preview: null })} findNext={async () => neighbour(1)} />;

  const failed = [taxonomy, review, catalog, ...(queue === 'docs' ? [docs] : queue === 'assets' ? [assets, proposed] : [assets])].find(r => r.resource.state === 'error');
  const split = useSyncExternalStore(watchSplit, splitLayout);
  const scope = `${queue}|${category}|${page}`;
  const shown = usePresence(ready ? rows : null, row => `${row.kind}:${row.id}`, scope);
  const listRef = useRef<HTMLUListElement>(null);
  const highlight = useListMotion(listRef, scope, openSet ? `set:${openSet}` : openPath ? `${queue === 'review' ? 'review' : 'suggestion'}:${openPath}` : '');
  const detailRef = useRef<HTMLDivElement>(null);
  const previousIndex = useRef(current);
  useLayoutEffect(() => {
    if (current < 0) return;
    detailRef.current?.style.setProperty('--detail-from', current < previousIndex.current ? '-12px' : '12px');
    previousIndex.current = current;
  }, [current]);
  const rowKeys = rows.map(row => `${row.kind}:${row.id}`).join('\n');
  useEffect(() => {
    if (!ready || !rows.length) return;
    const controller = new AbortController();
    const order = rows.map((row, index) => ({ row, distance: current < 0 ? index : Math.abs(index - current) })).sort((a, b) => a.distance - b.distance);
    void (async () => {
      for (const { row, distance } of order) {
        if (controller.signal.aborted) return;
        await prepareRow(row, queue, distance <= 1, meta.repo_root, controller.signal);
      }
    })();
    return () => controller.abort();
  }, [ready, rowKeys, current, queue, meta.repo_root]);
  const selection = useRef({ scope, index: 0 });
  useEffect(() => {
    const memory = selection.current;
    if (memory.scope !== scope) Object.assign(memory, { scope, index: 0 });
    if (current >= 0) { memory.index = current; return; }
    if (!split || !ready || inSet || !rows.length) return;
    navigate(opened(rows[Math.min(memory.index, rows.length - 1)]), true);
  });
  useEffect(() => {
    document.querySelector('.inbox-rows > li[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [openId]);
  useEffect(() => {
    if (expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!direction || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], dialog')) return;
      const row = rows[current < 0 ? 0 : current + direction];
      if (!row) return;
      event.preventDefault();
      navigate(opened(row), true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return <section className="work-main inbox-page">
    <PageHeading name="待處理收件匣" title="待處理收件匣" />
    <div className="inbox-toolbar"><nav className="inbox-queues" aria-label="待辦種類">{(Object.entries(queues) as [Queue, string][]).map(([key, label]) =>
      <a key={key} href={url(key)} aria-current={key === queue ? 'page' : undefined}>{label}<span>{counts ? number.format(counts[key]) : '—'}</span></a>)}</nav>
      <div className="inbox-scope-tools">
      {queue !== 'review' && (scopes.length > 0 || category || !!counts?.[queue]) && <label className="inbox-scope">建議類別<select value={category} onChange={event => { window.location.hash = url(queue, event.target.value); }}>
        <option value="">全部類別</option>{scopes.map(node => <option key={node.id} value={node.id}>{categoryPath(categories, node.id)}（{node.suggested}）</option>)}
        {category && category !== UNCATEGORIZED && !scopes.some(node => node.id === category) && <option value={category}>{categoryPath(categories, category)}</option>}
        <option value={UNCATEGORIZED}>未提出類別變更</option></select></label>}
        {queue === 'assets' && !!snapshot?.counts.assets.none && <a href={href('assets', { category: UNCATEGORIZED })}>整理未分類素材</a>}
        {queue === 'docs' && docs.resource.state === 'ready' && docs.resource.data.docs.some(doc => !doc.category && !doc.unit) &&
          <a href={href('docs', { shelf: 'uncategorized' })}>整理未分類文件</a>}
      </div>
    </div>
    {!writable && <div className="inbox-feedback"><span>目前為唯讀，仍可開啟項目檢視。</span></div>}
    {category && count > 1 && <div className="inbox-batch"><span>{category === UNCATEGORIZED ? '未提出類別變更' : categoryPath(categories, category)} · {number.format(count)} 筆</span>
      <Button className="quiet" disabled={disabled} onClick={() => batch('dismiss')} title={queue === 'assets' ? '解散這個類別的組提案，忽略單檔建議' : undefined}>整批忽略</Button>
      <Button disabled={disabled} onClick={() => batch('accept')}>整批接受</Button></div>}
    <div className="inbox-body">
      <div className="inbox-list">
      {failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : !ready ? <Loading>讀取待辦…</Loading> : shown.length ? <div className="inbox-rows-frame">
        <span className="inbox-selection" aria-hidden="true" data-glide={highlight?.glide ? '' : undefined}
          style={highlight ? { transform: `translateY(${highlight.top}px)`, blockSize: highlight.height } : { opacity: 0 }} />
        <ul ref={listRef} className="inbox-rows" aria-label={`${queues[queue]}，以 ↑ ↓ 切換`}>{shown.map(({ item: row, key, leaving }) =>
        <li key={key} data-key={key} data-leaving={leaving ? '' : undefined} inert={leaving} aria-hidden={leaving || undefined}
          aria-current={!leaving && row.id === openId ? 'true' : undefined}>
        <a className="inbox-item" href={itemUrl(opened(row))} aria-label={`檢視 ${row.title}`}><span className="inbox-thumb">{row.media ? <SetThumb item={row.media} kind={row.media.kind} /> : <BookOpen size={24} strokeWidth={1.4} />}</span>
          <span className="inbox-copy"><strong>{row.title}</strong><span className="inbox-context">{row.context}</span>{row.reason && <small title={row.reason}>{row.reason}</small>}</span></a>
        <div className="inbox-actions"><Button className="quiet" disabled={disabled} onClick={() => void process(row, 'dismiss')}>{decisions[row.kind][1]}</Button>
          <Button disabled={disabled} onClick={() => void process(row, 'accept')}><Check size={14} />{decisions[row.kind][0]}</Button></div></li>)}</ul></div>
        : <div className="inbox-clear"><InboxIcon size={30} strokeWidth={1.3} /><Empty title={category ? '這個類別沒有待辦' : `沒有${queues[queue]}`}>{counts?.total ? '可以切換其他種類，或回到館藏繼續瀏覽。' : '待辦已清空，可以回到館藏繼續瀏覽。'}</Empty></div>}
      {last > 0 && <nav className="inbox-pages" aria-label="待辦分頁">{page > 0 && <a className="button quiet" href={url(queue, category, page - 1)}><ChevronLeft size={15} />上一頁</a>}
        <span>第 {number.format(page + 1)}／{number.format(last + 1)} 頁</span>{page < last && <a className="button quiet" href={url(queue, category, page + 1)}>下一頁<ChevronRight size={15} /></a>}</nav>}
      </div>
      {drawer && <div className="gallery-feature inbox-detail" ref={detailRef}><div className="asset-aside">{drawer}</div></div>}
    </div>
    <UndoBar notice={notice} canUndo={writable} canJudge={false} undoing={undoing} onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </section>;
}
