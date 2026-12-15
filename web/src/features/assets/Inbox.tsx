import { t, number } from '../../i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentType, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowRight, BookOpen, Check, ChevronLeft, ChevronRight, Inbox as InboxIcon, LoaderCircle } from 'lucide-react';
import type { AssetMeta, Meta, TaxNode, Taxonomy } from '@contract';
import { api, loadRead, UserFacingError } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { switchIn, usePresenceMotion } from '../../design/motion';
import { href } from '../../routes';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { cardContext } from '../../shared/contextMenuSupport';
import { copyFiles, copySetFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { followRenamedAsset } from '../../shared/InlineName';
import { ObjectActions } from '../../shared/ObjectActions';
import type { ActionLocation, ActionTarget } from '../../shared/ObjectActions';
import { statuses } from '../../shared/format';
import { reviewQuery, useInboxCounts } from '../../shared/inboxCounts';
import type { ManageNotice } from '../../shared/manageNotice';
import type { FileReviewProps, QueueItem, ReviewNavigation, ReviewQueue } from '../../shared/reviewNavigation';
import { wrappedReviewIndex } from '../../shared/reviewNavigation';
import { categoryMatches, categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { assetRow, decide, decisions, defaultInboxQueue, docRow, inboxItemAddress, inboxListQuery, inboxPageSize as pageSize, inboxSplitQuery, proposedSetsArgs, queues, requestedInboxQueue } from './inboxItems';
import type { Decision, InboxRow, Queue } from './inboxItems';
import { InboxDocPanel } from './InboxDocPanel';
import { prepareInboxItem } from './inboxItemPreparation';
import { useListMotion, usePresence } from './inboxMotion';
import { pendingRoundEntry, roundNames, roundWindow } from './inboxRound';
import type { ReviewRound, RoundEntry, RoundKind } from './inboxRound';
import { SetDrawer } from './SetDrawer';
import { SetThumb } from '../../shared/SetThumb';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { drawerLabel, useDrawerPresentation } from './useDrawerPresentation';
import type { DrawerTarget } from './useDrawerPresentation';
import { DisputeReview } from './DisputeReview';
import { applySuggestionBatch, collectDisputes, includeSetSuggestions, splitSuggestionBatch } from './suggestionBatch';
import './gallery.css';
import './inbox.css';

const noNodes: TaxNode[] = [];
const queueTabs = Object.entries(queues) as [Queue, string][];
function scopedNodes(nodes: TaxNode[]): TaxNode[] {
  return nodes.flatMap(node => node.suggested ? [node, ...scopedNodes(node.children)] : []);
}
type Changes = Record<string, string | null>;
type Settling = 'pending' | 'done';
const itemKey = (kind: InboxRow['kind'], id: string) => `${kind}:${id}`;
export function renamedRound(round: ReviewRound | undefined, from: string, to: string) {
  if (!round || !round.entries.some(entry => entry.id === from || entry.path === from) && !round.completed.has(from)) return round;
  const entries = round.entries.map(entry => entry.id === from || entry.path === from
    ? { ...entry, id: entry.id === from ? to : entry.id, path: entry.path === from ? to : entry.path } : entry);
  const completed = new Set(round.completed);
  if (completed.delete(from)) completed.add(to);
  return { ...round, entries, completed };
}
function opened(row: InboxRow, expanded = false): Changes {
  if (expanded && row.media) return { set: row.kind === 'set' ? row.id : null, path: row.media.path, preview: '1' };
  return row.kind === 'set' ? { set: row.id, path: null, preview: null } : { path: row.id, set: null, preview: null };
}
function watchSplit(change: () => void) {
  const query = window.matchMedia(inboxSplitQuery);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
const splitLayout = () => window.matchMedia(inboxSplitQuery).matches;
function prepareRow(row: InboxRow, queue: Queue, members: boolean, expanded: boolean, repoRoot: string, signal: AbortSignal) {
  return prepareInboxItem(queue, row.kind === 'set' ? { set: row.id, expanded } : { path: row.id, expanded }, members, repoRoot, signal);
}

function prepareRoundEntry(entry: RoundEntry, queue: Queue, repoRoot: string, signal: AbortSignal) {
  return prepareInboxItem(queue, { path: entry.path, expanded: true }, true, repoRoot, signal);
}

function roundAddress(entry: RoundEntry, queue: Queue, category: string): Changes {
  return { queue, category, path: entry.path, set: entry.kind === 'set' ? entry.id : null, preview: queue === 'docs' ? null : '1', round: entry.kind };
}

const queueLabel = (queue: Queue, kind: RoundKind) => queue === 'docs' ? t.assets.inbox.reviewDocumentSuggestions : roundNames[kind];
const inboxTitle = t.assets.inbox.inbox;
const queueStatus = (count: number | null) => count === null ? inboxTitle : t.assets.inbox.pendingCount(count);

function QueueCount({ count }: { count: number | undefined }) {
  return <span data-zero-count={count === 0 || undefined}>{count === undefined ? '—' : number.format(count)}</span>;
}

interface InboxProps { params: URLSearchParams; meta: Meta; review: ComponentType<FileReviewProps> }

function DisputeTab({ selected, taxonomy }: { selected: boolean; taxonomy: Taxonomy | null }) {
  const count = taxonomy ? taxonomy.counts.assets.disputed + taxonomy.counts.docs.disputed : undefined;
  return <a className="select-row" role="tab" href={href('inbox', { queue: 'disputes' })} aria-selected={selected} tabIndex={selected ? 0 : -1}>
    {t.assets.inbox.needsYourDecision}<QueueCount count={count} />
  </a>;
}

function DisputeInbox({ meta, params }: Pick<InboxProps, 'meta' | 'params'>) {
  const { counts, taxonomy } = useInboxCounts();
  const tree = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const page = Math.max(0, Number.parseInt(params.get('page') ?? '0', 10) || 0);
  return <section className="work-main inbox-page">
    <DisputeReview key={page} meta={meta} taxonomy={tree} page={page} title={inboxTitle}
      toolbar={<div className="inbox-toolbar"><SlidingSelection className="inbox-queues" role="tablist" aria-label={t.assets.inbox.taskType}>
        {queueTabs.map(([key, label]) => <a className="select-row" role="tab" key={key} href={href('inbox', { queue: key })} aria-selected={false} tabIndex={-1}>
          {label}<QueueCount count={counts?.[key]} /></a>)}
        <DisputeTab selected taxonomy={tree} />
      </SlidingSelection></div>} />
  </section>;
}

export default function Inbox(props: InboxProps) {
  return !props.meta.read_only && props.meta.judging.classify && props.params.get('queue') === 'disputes'
    ? <DisputeInbox {...props} /> : <InboxQueue {...props} />;
}

function InboxQueue({ params, meta, review: ReviewDrawer }: InboxProps) {
  const { counts, taxonomy, review } = useInboxCounts();
  const queue = requestedInboxQueue(params) ?? defaultInboxQueue(counts);
  const { category, page, suggestions, assets: assetArgs } = inboxListQuery(params, queue);
  const url = (to: Queue, scope = '', index = 0) => href('inbox', { queue: to, category: scope, page: index || null });
  const snapshot = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const tree = snapshot ? (queue === 'docs' ? snapshot.docs : snapshot.assets) : noNodes;
  const categories = useMemo(() => indexCategories(tree), [tree]);
  const scopes = useMemo(() => scopedNodes(tree), [tree]);
  const assets = useRead('assets', assetArgs);
  const proposed = useRead('sets', queue === 'assets' ? proposedSetsArgs : null);
  const sets = useMemo(() => new Map(proposed.resource.state === 'ready' ? proposed.resource.data.items.map(set => [set.id, set]) : []), [proposed.resource.state === 'ready' && proposed.resource.data]);
  const docs = useRead('docs', queue === 'docs' ? [] : null);
  const [settling, setSettling] = useState<ReadonlyMap<string, Settling>>(() => new Map());
  const settlingRef = useRef(settling);
  const writes = useRef(new Set<Promise<void>>());
  const requestedDocs = docs.resource.state === 'ready' ? docs.resource.data.docs.filter(doc => doc.suggestion && (!category || categoryMatches(doc.suggestion.category, category))) : [];
  const pendingDocs = requestedDocs.filter(doc => !settling.has(itemKey('suggestion', doc.path)));
  const ready = counts && (queue === 'docs' ? docs.resource.state === 'ready' : assets.resource.state === 'ready' && (queue === 'review' || proposed.resource.state === 'ready'));
  const listed = (queue === 'docs' ? pendingDocs.slice(page * pageSize, (page + 1) * pageSize).map(doc => docRow(doc, categories))
    : assets.resource.state === 'ready' ? assets.resource.data.items.map(asset => assetRow(asset, queue, categories, sets)) : []).filter((row): row is InboxRow => row !== null);
  const rows = queue === 'docs' ? listed : listed.filter(row => !settling.has(itemKey(row.kind, row.id)));
  const count = queue === 'docs' ? pendingDocs.length : assets.resource.state === 'ready' ? assets.resource.data.total - (listed.length - rows.length) : 0;
  const last = Math.max(0, Math.ceil(count / pageSize) - 1);
  const presentKeys = (queue === 'docs' ? requestedDocs.map(doc => itemKey('suggestion', doc.path)) : listed.map(row => itemKey(row.kind, row.id))).join('\n');
  const pageStart = page * pageSize;
  const catalog = useRead('planned', []);
  const revision = catalog.resource.state === 'ready' ? catalog.resource.data.revision : null;
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [itemMenu, setItemMenu] = useState<{ key: string; location: ActionLocation; serial: number; revision: string | null } | null>(null);
  const menuSerial = useRef(0);
  const noticeRef = useRef<ManageNotice | null>(null);
  const bulkUndo = useRef<{ notice: ManageNotice; revision: string } | null>(null);
  const lastDecision = useRef<{ key: string; id: string; round: Pick<ReviewRound, 'scope' | 'kind'> | null; notice: ManageNotice } | null>(null);
  const latestDecision = useRef(0);
  const undoingRef = useRef(false);
  const [undoing, setUndoing] = useState(false);
  const [session, setSession] = useState<{ current: ReviewRound; previous?: ReviewRound } | null>(null);
  useLayoutEffect(() => {
    const follow = (event: Event) => {
      const change = (event as CustomEvent<{ from: string; to: string }>).detail;
      if (!change) return;
      setSession(session => {
        if (!session) return session;
        const current = renamedRound(session.current, change.from, change.to)!;
        const previous = renamedRound(session.previous, change.from, change.to);
        return current === session.current && previous === session.previous ? session : { current, previous };
      });
    };
    window.addEventListener('repograph:asset-renamed', follow);
    return () => window.removeEventListener('repograph:asset-renamed', follow);
  }, []);
  const [kindChoice, setKindChoice] = useState<RoundKind>('set');
  const writable = accessIssue(meta) === null;
  const disabled = !writable || !revision || busy;

  const split = useSyncExternalStore(watchSplit, splitLayout);
  const detailExit = usePresenceMotion<HTMLDivElement>();
  const detailContent = useRef<HTMLDivElement>(null);
  const scope = `${queue}|${category}`;
  const pageScope = `${scope}|${page}`;
  const selection = useRef({ scope: pageScope, index: 0 });
  const address = inboxItemAddress(params);
  const remembered = selection.current.scope === pageScope ? selection.current.index : 0;
  const fallback = split && ready && !address.set && !address.path ? rows[Math.min(remembered, rows.length - 1)] : undefined;
  const openSet = address.set || (fallback?.kind === 'set' ? fallback.id : '');
  const openPath = address.path || (fallback && fallback.kind !== 'set' ? fallback.id : '');
  const { expanded, inSet, preview } = address;
  const openId = openSet || openPath;
  const current = rows.findIndex(row => row.id === openId);
  const members = useRead('set', openSet && queue !== 'docs' ? [openSet] : null);
  const sequence = members.resource.state === 'ready' ? members.resource.data.items : [];

  const position = current < 0 ? null : pageStart + current + 1;
  const previous = current > 0 || page > 0;
  const next = current < 0 ? rows.length > 0 : current + 1 < rows.length || page < last;
  const route = href('inbox', params);
  useLayoutEffect(() => { setItemMenu(null); }, [route, revision]);
  const changingRoute = window.location.hash !== route;
  const roundKind = params.get('round');
  const activeRound = session?.current.scope === scope && session.current.kind === roundKind ? session.current
    : session?.previous?.scope === scope && session.previous.kind === roundKind ? session.previous : null;
  const roundPending = activeRound && pendingRoundEntry(activeRound, openId, 1, true);
  const groupCount = useMemo(() => {
    let count = 0;
    if (queue === 'assets') for (const set of sets.values()) {
      if (!category || (category === UNCATEGORIZED ? !set.category : !!set.category && categoryMatches(set.category, category))) count++;
    }
    return count;
  }, [queue, sets, category]);
  const otherKind = activeRound?.kind === 'set' && count > groupCount ? 'suggestion' :
    activeRound?.kind === 'suggestion' && groupCount > 0 ? 'set' : null;
  const laterQueue = category && !!counts?.[queue] ? queue : (['assets', 'docs', 'review'] as const)
    .find(candidate => candidate !== queue && !!counts?.[candidate]);

  const upcoming = activeRound ? [...new Set([roundPending, ...roundWindow(activeRound, openId, 4, 2)])].filter((entry): entry is RoundEntry => !!entry) : [];
  const upcomingKey = upcoming.map(entry => entry.id).join('\n');
  useEffect(() => {
    if (!upcoming.length) return;
    const controller = new AbortController();
    void (async () => {
      for (const entry of upcoming) {
        if (controller.signal.aborted) return;
        await prepareRoundEntry(entry, queue, meta.repo_root, controller.signal);
      }
    })();
    return () => controller.abort();
  }, [upcomingKey, queue, meta.repo_root]);

  useEffect(() => {
    const present = new Set(presentKeys.split('\n'));
    const confirmed = [...settlingRef.current].filter(([key, state]) => state === 'done' && !present.has(key));
    if (confirmed.length) changeSettling(map => { for (const [key] of confirmed) map.delete(key); });
  }, [presentKeys]);

  useEffect(() => {
    if (ready && page > last && !openId) window.location.replace(url(queue, category, last));
  }, [ready, page, last, queue, category, openId]);

  function itemUrl(changes: Changes) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    return href('inbox', next);
  }
  function navigate(changes: Changes, replace = false) {
    if (window.location.hash !== route) return;
    const next = itemUrl(changes);
    if (next === route) return;
    if (replace) window.location.replace(next); else window.location.hash = next;
  }
  async function startRound(target: Queue, targetCategory: string, preferred?: RoundKind) {
    await run(async token => {
      const signal = new AbortController().signal;
      const entries: RoundEntry[] = [];
      if (target === 'docs') {
        const all = await loadRead('docs', []);
        for (const doc of all.docs) {
          if (doc.suggestion && (!targetCategory || categoryMatches(doc.suggestion.category, targetCategory))) {
            entries.push({ id: doc.path, path: doc.path, kind: 'suggestion' });
          }
        }
      } else if (target === 'review') {
        const paths = await api.collectAssetPaths(reviewQuery, signal);
        for (const path of paths) entries.push({ id: path, path, kind: 'review' });
      } else {
        const all = await api.collectAssetSuggestions({ ...suggestions, suggestion: targetCategory || undefined }, signal);
        if (all.revision !== token) throw new UserFacingError(t.assets.inbox.theInboxChangedTryAgain);
        for (const item of all.items) {
          if (item.set?.state === 'proposed') entries.push({ id: item.set.id, path: item.path, kind: 'set' });
          else if (!item.set && item.suggestion) entries.push({ id: item.path, path: item.path, kind: 'suggestion' });
        }
      }
      const kind = preferred ?? entries[0]?.kind;
      const selected = entries.filter(item => item.kind === kind);
      if (!kind || !selected.length) return { message: t.assets.inbox.thereAreNoTasksLeftInThisRound, undoable: false };
      await prepareRoundEntry(selected[0], target, meta.repo_root, signal);
      if (window.location.hash !== route) return null;
      setSession({ current: { scope: `${target}|${targetCategory}`, kind, entries: selected, completed: new Set() }, previous: activeRound ?? undefined });
      navigate({ ...roundAddress(selected[0], target, targetCategory), page: target === queue && targetCategory === category ? params.get('page') : null });
      return null;
    }, false);
  }

  function updateRound(round: ReviewRound, completed: ReadonlySet<string>) {
    const updated = { ...round, completed };
    setSession(session => session?.current === round ? { ...session, current: updated }
      : session?.previous === round ? { ...session, previous: updated } : session);
  }
  function reviseRound({ scope, kind }: Pick<ReviewRound, 'scope' | 'kind'>, id: string, done: boolean) {
    const revise = (round: ReviewRound | undefined) => {
      if (!round || round.scope !== scope || round.kind !== kind || round.completed.has(id) === done) return round;
      const completed = new Set(round.completed);
      if (done) completed.add(id); else completed.delete(id);
      return { ...round, completed };
    };
    setSession(session => {
      if (!session) return session;
      const current = revise(session.current)!, previous = revise(session.previous);
      return current === session.current && previous === session.previous ? session : { current, previous };
    });
  }
  function changeSettling(change: (map: Map<string, Settling>) => void) {
    const next = new Map(settlingRef.current);
    change(next);
    settlingRef.current = next;
    setSettling(next);
  }
  function report(next: ManageNotice | null) {
    noticeRef.current = next;
    setNotice(next);
  }
  async function loadPage(index: number) {
    const offset = index * pageSize;
    if (queue === 'docs') return pendingDocs.slice(offset, offset + pageSize)
      .map(doc => docRow(doc, categories)).filter((row): row is InboxRow => !!row);
    if (!assetArgs) return [];
    const data = await loadRead('assets', [{ ...assetArgs[0], offset }]);
    return data.items.map(asset => assetRow(asset, queue, categories, sets)).filter((row): row is InboxRow =>
      !!row && !settlingRef.current.has(itemKey(row.kind, row.id)));
  }
  function visit(row: InboxRow, index: number, expand = expanded) {
    return () => navigate({ ...opened(row, expand), page: index ? String(index) : null }, true);
  }
  async function neighbour(direction: -1 | 1, wrap = false) {
    if (activeRound) {
      const row = pendingRoundEntry(activeRound, openId, direction, wrap);
      if (!row) return null;
      await prepareRoundEntry(row, queue, meta.repo_root, new AbortController().signal);
      return () => navigate(roundAddress(row, queue, category), true);
    }
    const index = current < 0 ? remembered + (direction === -1 ? -1 : 0) : current + direction;
    const row = rows[index];
    if (row) return visit(row, page);
    const total = queue === 'docs' ? pendingDocs.length : assets.resource.state === 'ready' ? assets.resource.data.total : 0;
    const pages = Math.ceil(total / pageSize);
    if (wrap && (!pages || count <= 1 && current >= 0)) return null;
    for (let jump = 1; jump <= pages; jump++) {
      const adjacentPage = page + direction * jump;
      if (!wrap && (adjacentPage < 0 || adjacentPage >= pages)) break;
      const targetPage = ((adjacentPage % pages) + pages) % pages;
      const adjacent = (targetPage === page ? rows : await loadPage(targetPage)).filter(item => item.id !== openId);
      const target = direction === 1 ? adjacent[0] : adjacent.at(-1);
      if (target) return visit(target, targetPage);
    }
    return null;
  }
  async function afterDecision() {
    if (activeRound) {
      if (roundPending) await prepareRoundEntry(roundPending, queue, meta.repo_root, new AbortController().signal);
      return () => {
        if (window.location.hash !== route) return;
        updateRound(activeRound, new Set(activeRound.completed).add(openId));
        if (roundPending) navigate(roundAddress(roundPending, queue, category), true);
      };
    }
    if (current < 0) return null;
    if (rows[current + 1]) return visit(rows[current + 1], page);
    if (page < last) {
      const adjacent = await loadPage(page + 1);
      if (adjacent[0]) return visit(adjacent[0], page + 1);
    }
    return neighbour(-1);
  }
  function close() {
    const pageParam = page > last ? last ? String(last) : null : params.get('page');
    if (activeRound) {
      navigate({ round: null, set: null, path: null, preview: null, page: pageParam });
      return;
    }
    navigate(inSet && sets.has(openSet) ? { path: null, preview: null } : { set: null, path: null, preview: null, page: pageParam });
  }

  async function run(operation: (token: string) => Promise<ManageNotice | null>, requiresWrite = true) {
    if ((requiresWrite && !writable) || !revision || busy || busyRef.current || undoingRef.current || changingRoute) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await Promise.allSettled(writes.current);
      const result = await operation((await api.planned()).revision);
      if (result) report(result);
    } catch (reason) {
      report({ message: errorMessage(reason), undoable: false, tone: 'error' });
    } finally { busyRef.current = false; setBusy(false); }
  }
  function settle(item: QueueItem, write: () => Promise<ManageNotice>, expected?: ManageNotice) {
    const key = itemKey(item.kind, item.id);
    if (!writable || undoingRef.current || settlingRef.current.has(key)) return;
    const route = window.location.hash;
    const round = activeRound && { scope: activeRound.scope, kind: activeRound.kind };
    const serial = ++latestDecision.current;
    changeSettling(map => map.set(key, 'pending'));
    if (round) reviseRound(round, item.id, true);
    if (expected) {
      lastDecision.current = { key, id: item.id, round, notice: expected };
      report(expected);
    }
    if (item.id === openId) {
      void afterDecision().then(go => {
        if (window.location.hash !== route) return;
        if (go) go(); else if (item.kind === 'set' && !round && !expanded) close();
      }, reason => report({ message: errorMessage(reason), undoable: false, tone: 'error' }));
    }
    const pending = write().then(result => {
      if (settlingRef.current.get(key) === 'pending') changeSettling(map => map.set(key, 'done'));
      if (serial !== latestDecision.current || (expected && noticeRef.current !== expected)) return;
      lastDecision.current = { key, id: item.id, round, notice: result };
      report(result);
    }, reason => {
      changeSettling(map => map.delete(key));
      if (round) reviseRound(round, item.id, false);
      report({ message: t.assets.inbox.returnedToList(item.title, errorMessage(reason)), undoable: false, tone: 'error' });
    });
    writes.current.add(pending);
    void pending.finally(() => writes.current.delete(pending));
  }
  function process(row: QueueItem, action: Decision) {
    const token = revision;
    if (!token) return;
    const notice = { message: t.assets.inbox.actionCompleted(row.kind, action, row.title), undoable: true };
    settle(row, async () => {
      await decide(api, row, action, token);
      return notice;
    }, notice);
  }
  function batch(action: Decision) {
    if (!count || queue === 'review') return;
    void run(async token => {
      if (queue === 'docs') {
        const all = await loadRead('docs', []);
        const candidates = all.docs.filter(doc => doc.suggestion && (!category || categoryMatches(doc.suggestion.category, category))
          && !settlingRef.current.has(itemKey('suggestion', doc.path)));
        const disputed = action === 'accept'
          ? new Set((await collectDisputes(api, 'docs')).items.map(item => item.path)) : new Set<string>();
        const paths = candidates.filter(doc => !disputed.has(doc.path)).map(doc => doc.path);
        let n = 0, skipped = candidates.length - paths.length, at = token;
        if (paths.length) {
          const result = await (action === 'accept' ? api.acceptSuggestions : api.dismissSuggestions)(paths, token);
          n = 'accepted' in result.item ? result.item.accepted.length : result.item.dismissed.length;
          skipped += result.item.skipped.length;
          at = result.revision;
        }
        const notice: ManageNotice = { message: t.assets.inbox.documentBatch(action, n, skipped), undoable: n > 0, affectsItem: false };
        bulkUndo.current = n ? { notice, revision: at } : null;
        return notice;
      }
      const all = await api.collectAssetSuggestions(suggestions, new AbortController().signal);
      if (all.revision !== token) throw new UserFacingError(t.assets.inbox.theInboxChangedCheckTheScopeAgain);
      const batch = splitSuggestionBatch(all.items, true, action === 'accept' ? true : undefined);
      if (batch.proposals.length) {
        const sets = await Promise.all(batch.proposals.map(({ id }) => api.set(id)));
        if (sets.some(set => set.revision !== token)) throw new UserFacingError(t.assets.inbox.theInboxChangedCheckTheScopeAgain);
        if (action === 'dismiss') includeSetSuggestions(batch, sets, category);
        else {
          const eligible = batch.proposals.filter((_, index) => {
            const set = sets[index];
            return (!set.category || categories.has(set.category)) && !set.items.some(item => item.disagreement);
          });
          batch.skipped += batch.proposals.length - eligible.length;
          batch.proposals = eligible;
        }
      }
      if (!batch.files.size && !batch.proposals.length) {
        bulkUndo.current = null;
        return { message: t.assets.inbox.suggestionBatch(action, 0, batch.skipped), undoable: false, affectsItem: false };
      }
      const result = await applySuggestionBatch(api, batch, action, token);
      const n = result.receipt.groups + result.receipt.files;
      const skipped = batch.skipped + result.receipt.skipped.length;
      const notice: ManageNotice = { message: t.assets.inbox.suggestionBatch(action, n, skipped), undoable: n > 0, affectsItem: false };
      bulkUndo.current = n ? { notice, revision: result.revision } : null;
      return notice;
    });
  }
  async function undo() {
    if (!writable || busyRef.current || undoingRef.current || changingRoute) return;
    undoingRef.current = true;
    setUndoing(true);
    try {
      const bulk = bulkUndo.current;
      const result = await api.undo(bulk && noticeRef.current === bulk.notice ? bulk.revision : undefined);
      window.dispatchEvent(new window.Event('repograph:undo'));
      if (noticeRef.current?.rename) followRenamedAsset(noticeRef.current.rename.to, noticeRef.current.rename.from, result.revision);
      bulkUndo.current = null;
      const decided = lastDecision.current;
      if (decided && noticeRef.current === decided.notice) {
        lastDecision.current = null;
        changeSettling(map => map.delete(decided.key));
        const entry = decided.round && activeRound?.scope === decided.round.scope && activeRound.kind === decided.round.kind
          ? activeRound.entries.find(item => item.id === decided.id) : undefined;
        if (decided.round) reviseRound(decided.round, decided.id, false);
        if (entry && window.location.hash === route) navigate(roundAddress(entry, queue, category), true);
      } else if (noticeRef.current?.affectsItem !== false && activeRound?.completed.size) {
        const completed = [...activeRound.completed];
        const id = completed.pop();
        const row = activeRound.entries.find(entry => entry.id === id);
        if (row && window.location.hash === route) {
          updateRound(activeRound, new Set(completed));
          navigate(roundAddress(row, queue, category), true);
        }
      }
      report({ message: t.assets.shared.lastActionUndone, undoable: false, durationMs: 4000 });
    } catch (reason) {
      report({ message: errorMessage(reason), undoable: false, tone: 'error', durationMs: 5000 });
    } finally { undoingRef.current = false; setUndoing(false); }
  }
  function saved(path: string, result: AssetMeta, _revision: string, stamped: boolean) {
    const title = path.split('/').at(-1)!;
    report({ message: stamped ? t.assets.inbox.reviewUpdated(title, statuses[result.status]) : t.assets.inbox.reviewSaved(title), undoable: true });
  }

  function stepQueue(direction: -1 | 1) {
    if (busyRef.current || undoingRef.current || changingRoute) return;
    void neighbour(direction).then(go => go?.()).catch(error => report({ message: errorMessage(error), undoable: false, tone: 'error' }));
  }
  const inbox: ReviewQueue = {
    kind: queue === 'review' ? 'review' : openSet ? 'set' : 'suggestion',
    label: activeRound ? queueLabel(queue, activeRound.kind) : queues[queue],
    position: activeRound ? activeRound.entries.findIndex(item => item.id === openId) + 1 : position,
    remaining: activeRound ? activeRound.entries.length - activeRound.completed.size : count,
    previous: activeRound ? !!pendingRoundEntry(activeRound, openId, -1, true) : count > Number(current >= 0),
    next: activeRound ? !!pendingRoundEntry(activeRound, openId, 1, true) : count > Number(current >= 0),
    find: direction => neighbour(direction, true), afterDecision, settle,
    round: activeRound ? {
      total: activeRound.entries.length,
      nextLabel: otherKind ? t.assets.inbox.nextAction(queueLabel(queue, otherKind)) :
        laterQueue ? laterQueue === queue ? t.assets.inbox.reviewOther(queues[queue]) : t.assets.inbox.reviewNext(queues[laterQueue]) : null,
      starting: busy,
      startNext: () => { if (otherKind) void startRound(queue, category, otherKind); else if (laterQueue) void startRound(laterQueue, ''); },
    } : undefined,
  };
  const requestedDrawer: DrawerTarget | null = queue === 'docs' || (!openPath && !openSet)
    ? null : { path: openPath, setId: openSet, planId: '', preview: expanded ? preview : null };
  const findInboxAsset = (path: string) => rows.find(row => row.media?.path === path)?.media
    ?? sequence.find(item => item.path === path);
  const drawerPresentation = useDrawerPresentation(requestedDrawer, meta.repo_root, findInboxAsset);
  const shownDrawer = drawerPresentation.presented;
  const drawerError = drawerPresentation.error;
  const drawerWaiting = drawerPresentation.waiting;
  const shownDrawerPath = shownDrawer?.path || '';
  const shownDrawerSet = shownDrawer?.setId || '';
  const shownPreview = shownDrawer?.preview ?? null;
  const shownExpanded = !!(shownPreview && (shownDrawerPath || shownDrawerSet));
  const shownInSet = !!shownDrawerSet && (!!shownDrawerPath || !!shownPreview);
  const setPage = shownExpanded && !shownDrawerPath && !!shownDrawerSet;
  const shownMembers = useRead('set', shownDrawerSet && queue !== 'docs' ? [shownDrawerSet] : null);
  const shownSequence = shownMembers.resource.state === 'ready' ? shownMembers.resource.data.items : [];
  const reviewPath = setPage ? shownPreview === '1' ? shownMembers.resource.state === 'ready' ? shownMembers.resource.data.cover_path : '' : shownPreview! : shownDrawerPath;
  const shownMemberIndex = shownInSet ? shownSequence.findIndex(item => item.path === reviewPath) : -1;
  const shownOpenId = shownDrawerSet || shownDrawerPath;
  const shownCurrent = rows.findIndex(row => row.id === shownOpenId);
  const shownPosition = shownCurrent < 0 ? null : pageStart + shownCurrent + 1;
  const shownCanStep = count > Number(shownCurrent >= 0);
  const reviewInbox: ReviewQueue = {
    ...inbox,
    kind: queue === 'review' ? 'review' : shownDrawerSet ? 'set' : 'suggestion',
    position: activeRound ? activeRound.entries.findIndex(item => item.id === shownOpenId) + 1 : shownPosition,
    previous: activeRound ? !!pendingRoundEntry(activeRound, shownOpenId, -1, true) : shownCanStep,
    next: activeRound ? !!pendingRoundEntry(activeRound, shownOpenId, 1, true) : shownCanStep,
  };
  const waitingNotice = usePresenceMotion<HTMLDivElement>();
  const detailScope = `${scope}|${activeRound?.kind ?? ''}`;
  const detailKind = queue === 'docs' ? null : drawerError ? 'error' : shownDrawerPath ? 'file' : shownDrawerSet ? 'set' : null;
  const detailSet = detailKind === 'set' ? shownDrawerSet : '';
  const detailOrder = reviewInbox.position || null;
  const shownDetail = useRef<{ kind: NonNullable<typeof detailKind>; set: string; scope: string; order: number | null }>(null);
  useLayoutEffect(() => {
    if (!detailKind) {
      shownDetail.current = null;
      return;
    }
    const previous = shownDetail.current;
    shownDetail.current = { kind: detailKind, set: detailSet, scope: detailScope, order: detailOrder };
    if (!previous || (previous.kind === detailKind && previous.set === detailSet) || (detailKind === 'file' && shownExpanded) || !detailContent.current) return;
    switchIn(detailContent.current.querySelector<HTMLElement>(':scope > .panel:not(.is-covered) > .panel-content') ?? detailContent.current);
  }, [detailKind, detailSet, detailOrder, detailScope, shownExpanded]);
  const adjacentFiles = rows.slice(Math.max(0, shownCurrent - 2), Math.max(0, shownCurrent + 3))
    .flatMap(row => row.kind !== 'set' && row.media && (!activeRound ||
      (!activeRound.completed.has(row.id) && activeRound.entries.some(entry => entry.id === row.id))) ? [row.media] : []);
  const hasSetNeighbour = wrappedReviewIndex(shownMemberIndex, shownSequence.length, 1) !== undefined;

  const navigation: ReviewNavigation = shownInSet ? {
    previous: hasSetNeighbour, next: hasSetNeighbour, neighbours: [], inSet: true, suggestionQueue: false, inbox: reviewInbox,
    find: async direction => {
      const index = wrappedReviewIndex(shownMemberIndex, shownSequence.length, direction);
      const item = index === undefined ? null : shownSequence[index];
      return item ? () => navigate(setPage ? { set: shownDrawerSet, path: null, preview: item.path } : { path: item.path }, true) : null;
    },
    findNextSet: async () => shownExpanded ? afterDecision() : (await afterDecision()) ?? close,
    choose: (path, id) => navigate(setPage ? { set: id ?? shownDrawerSet, path: null, preview: path } : { path, set: id ?? shownDrawerSet }, true),
    retry: shownMembers.retry,
  } : {
    previous: reviewInbox.previous, next: reviewInbox.next, neighbours: adjacentFiles, inSet: false, suggestionQueue: queue === 'assets', inbox: reviewInbox,
    find: reviewInbox.find,
    findNextSet: afterDecision,
    choose: (path, id) => navigate({ path, set: id ?? null, preview: '1' }, true),
    retry: () => { assets.retry(); proposed.retry(); },
  };
  const undoBar = <UndoBar notice={notice} canUndo={writable} canJudge={false} undoing={undoing}
    onUndo={() => void undo()} onDismiss={() => report(null)} />;
  const docPanel = openPath && queue === 'docs' ? <InboxDocPanel path={openPath} position={inbox.position} categories={categories} disabled={disabled || undoing || changingRoute}
    onDecide={action => { if (activeRound) void process({ id: openPath, kind: 'suggestion', title: openPath.split('/').at(-1) ?? openPath }, action);
      else { const row = rows[current]; if (row) void process(row, action); } }} onClose={close} receipt={undoBar}
    round={activeRound ? inbox : undefined} onUndo={notice?.undoable ? () => void undo() : undefined} /> : null;
  const hasDrawer = queue === 'docs' ? !!docPanel : !!(drawerError || shownDrawerPath || shownDrawerSet);
  const drawer = !hasDrawer ? null : queue === 'docs' ? activeRound && docPanel ? <Dialog title={t.assets.inbox.documentReview} open onClose={close}><div className="inbox-doc-round">{docPanel}</div></Dialog> : docPanel
    : drawerError ? <Panel label={t.assets.inbox.cannotLoad(drawerLabel(drawerError.target))} className="asset-review">
      <PanelHeading kicker={drawerLabel(drawerError.target)} onClose={close}>{t.assets.inbox.cannotLoad(drawerLabel(drawerError.target))}</PanelHeading>
      <Failure error={drawerError.error} retry={drawerPresentation.retry} />
    </Panel>
    : <>
      {shownDrawerSet && !shownDrawerPath && !shownExpanded && <SetDrawer id={shownDrawerSet} writable={writable} categories={categories}
        openPreview={path => navigate({ set: shownDrawerSet, path: null, preview: path }, true)} onManageAction={report}
        onClose={close} memberUrl={path => itemUrl({ set: shownDrawerSet, path, preview: null })} findNext={async () => (await afterDecision()) ?? close}
        settle={write => { const set = sets.get(shownDrawerSet); settle({ id: shownDrawerSet, kind: 'set', title: set?.title ?? shownDrawerSet }, write); }} />}
      {(shownDrawerPath || setPage) && reviewPath && <ReviewDrawer path={reviewPath} writable={writable} expanded={shownExpanded} setPage={setPage || !!activeRound} onClose={close}
        setPanel={SetDrawer} setId={shownDrawerSet || undefined} showSet={setPage}
        memberUrl={shownInSet ? (path, id) => itemUrl({ set: id, path, preview: '1' }) : undefined}
        onExpand={open => {
          if (!open && activeRound) { close(); return; }
          if (!open && (count === 0 || (inSet && !sets.has(openSet)))) { close(); return; }
          navigate(setPage ? { preview: open ? reviewPath : null } : { path: shownDrawerPath, set: shownDrawerSet || null, preview: open ? '1' : null }, true);
        }} onOpenSet={id => navigate({ set: id, path: null, preview: null })}
        onSaved={saved} navigation={navigation} moveShortcutBlocked={false} onManageAction={report}
        notice={notice} undoing={undoing} onUndo={() => void undo()} />}
    </>;
  const failed = [taxonomy, review, catalog, ...(queue === 'docs' ? [docs] : queue === 'assets' ? [assets, proposed] : [assets])].find(r => r.resource.state === 'error');
  const scrollList = useRef<HTMLDivElement>(null);
  const listReady = ready && !failed;
  const queueOrder = queueTabs.findIndex(([id]) => id === queue);
  const shownList = useRef<{ queue: number; category: string; page: number }>(null);
  const shown = usePresence(ready ? rows : null, row => `${row.kind}:${row.id}`, pageScope);
  const listRef = useRef<HTMLUListElement>(null);
  const highlight = useListMotion(listRef, pageScope, openSet ? `set:${openSet}` : openPath ? `${queue === 'review' ? 'review' : 'suggestion'}:${openPath}` : '');
  useLayoutEffect(() => {
    if (current >= 0) selection.current = { scope: pageScope, index: current };
  }, [current, pageScope]);
  const rowKeys = rows.map(row => `${row.kind}:${row.id}`).join('\n');
  useEffect(() => {
    if (!ready || !rows.length) return;
    const controller = new AbortController();
    const order = rows.map((row, index) => ({ row, offset: current < 0 ? index : index - current }))
      .sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset) || b.offset - a.offset);
    void (async () => {
      for (const { row, offset } of order) {
        if (controller.signal.aborted) return;
        await prepareRow(row, queue, Math.abs(offset) <= 1, expanded && current >= 0 && offset >= -2 && offset <= 4, meta.repo_root, controller.signal);
      }
    })();
    return () => controller.abort();
  }, [ready, rowKeys, current, queue, meta.repo_root, expanded]);
  useLayoutEffect(() => {
    const list = scrollList.current;
    const selected = listRef.current?.querySelector(':scope > li[aria-current]');
    if (!list || !selected) return;
    const view = list.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.top < view.top) list.scrollTop -= view.top - row.top;
    else if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom;
  }, [openId, pageScope]);
  useLayoutEffect(() => {
    if (!listReady || !scrollList.current) return;
    const previous = shownList.current;
    shownList.current = { queue: queueOrder, category, page };
    if (!previous) return;
    if (previous.queue !== queueOrder) switchIn(scrollList.current);
    else if (previous.category !== category) switchIn(scrollList.current);
    else if (previous.page !== page) switchIn(scrollList.current);
  }, [listReady, queueOrder, category, page]);
  useEffect(() => {
    if (expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!direction || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], dialog, [role="tree"], [role="separator"]')) return;
      if (!(direction < 0 ? previous : next)) return;
      event.preventDefault();
      stepQueue(direction);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  useCommandSection(expanded ? null : { title: t.assets.inbox.inbox2, shortcuts: [{ keys: ['↑', '↓'], label: t.assets.inbox.previousOrNextTask }] }, sectionLevel.page);

  const menuRow = itemMenu?.revision === revision ? rows.find(row => itemKey(row.kind, row.id) === itemMenu.key) : undefined;
  const menuTarget: ActionTarget | null = menuRow?.media
    ? menuRow.kind === 'set' ? menuRow.media.set?.id === menuRow.id ? { kind: 'set', set: menuRow.media.set } : null
      : { kind: 'asset', item: menuRow.media }
    : null;

  return <section className="work-main inbox-page">
    <PageHeading name={queueStatus(ready ? count : null)} title={inboxTitle}
      tools={<>
        {ready && count > 0 && queue === 'assets' && !!snapshot?.counts.assets.none && <a className="button quiet" href={href('assets', { category: UNCATEGORIZED })}>{t.assets.inbox.organizeUnsortedAssets}</a>}
        {ready && count > 0 && queue === 'docs' && docs.resource.state === 'ready' && docs.resource.data.docs.some(doc => !doc.category && !doc.unit) &&
          <a className="button quiet" href={href('docs', { shelf: 'uncategorized' })}>{t.assets.inbox.organizeUnsortedDocuments}</a>}
        {ready && count > 0 && queue !== 'review' && <>
          <Button className="quiet" disabled={disabled || undoing || changingRoute} onClick={() => batch('dismiss')}>{t.assets.inbox.ignoreAll}</Button>
          <Button className="quiet" disabled={disabled || undoing || changingRoute} onClick={() => batch('accept')}>{t.assets.inbox.acceptAll}</Button>
        </>}
        {ready && count > 0 && <Button className="primary" disabled={!revision || busy || undoing || changingRoute} onClick={() => void startRound(queue, category,
          queue === 'assets' ? groupCount >= count ? 'set' : groupCount > 0 ? kindChoice : 'suggestion' : undefined)}>
          {t.assets.inbox.startReviewingThisBatch}<ArrowRight size={16} aria-hidden="true" /></Button>}
      </>} />
    <div className="inbox-toolbar"><SlidingSelection className="inbox-queues" role="tablist" aria-label={t.assets.inbox.taskType}>{queueTabs.map(([key, label]) =>
      <a className="select-row" role="tab" key={key} href={url(key)} aria-selected={key === queue} tabIndex={key === queue ? 0 : -1}>{label}<QueueCount count={counts?.[key]} /></a>)}
      {!meta.read_only && meta.judging.classify && <DisputeTab selected={false} taxonomy={snapshot} />}
    </SlidingSelection>
      <div className="inbox-scope-tools">
      {queue !== 'review' && (scopes.length > 0 || category || !!counts?.[queue]) && <label className="inbox-scope">{t.assets.shared.suggestedCategory}<select value={category} onChange={event => { window.location.hash = url(queue, event.target.value); }}>
        <option value="">{t.assets.inbox.allCategories}</option>{scopes.map(node => <option key={node.id} value={node.id}>{t.assets.inbox.categoryCount(categoryPath(categories, node.id), node.suggested)}</option>)}
        {category && category !== UNCATEGORIZED && !scopes.some(node => node.id === category) && <option value={category}>{categoryPath(categories, category)}</option>}
        <option value={UNCATEGORIZED}>{t.assets.inbox.noCategoryChangeProposed}</option></select></label>}
        {ready && count > 0 && queue === 'assets' && groupCount > 0 && groupCount < count && <label className="inbox-scope">{t.assets.inbox.thisRound}
          <select value={kindChoice} onChange={event => setKindChoice(event.currentTarget.value === 'set' ? 'set' : 'suggestion')}>
            <option value="set">{t.assets.inbox.reviewAssetSets}</option><option value="suggestion">{t.assets.inbox.reviewCategorySuggestions}</option>
          </select></label>}
        {!(ready && count === 0) && <div className="inbox-list-controls" role="group" aria-label={t.assets.inbox.switchTasks}>
          <Button className="quiet" title={t.assets.inbox.previousItem2} aria-label={t.assets.inbox.previousItem} disabled={!previous || busy || undoing || changingRoute} onClick={() => stepQueue(-1)}><ChevronLeft size={16} aria-hidden="true" /></Button>
          <Button className="quiet" title={t.assets.inbox.nextItem2} aria-label={t.assets.inbox.nextItem} disabled={!next || busy || undoing || changingRoute} onClick={() => stepQueue(1)}><ChevronRight size={16} aria-hidden="true" /></Button>
        </div>}
      </div>
    </div>
    {detailKind !== 'file' && detailKind !== 'set' && <AccessNote meta={meta} />}
    {itemMenu && menuRow && menuTarget && <ObjectActions key={itemMenu.serial} target={menuTarget} location={itemMenu.location}
      revision={revision} writable={writable} blocked={busy || undoing || changingRoute ? t.assets.sets.waitForTheCurrentOperationToFinish : undefined}
      onBusy={next => { busyRef.current = next; setBusy(next); }} onNotice={report} onMenuDone={() => setItemMenu(null)}
      onReview={menuTarget.kind === 'asset' ? () => navigate(opened(menuRow, true)) : undefined}
      onOpenSet={id => navigate({ set: id, path: null, preview: null })} />}
    <div className="inbox-body" data-empty={ready && !shown.length && !drawer || undefined}>
      <div className="inbox-list-column">
      <div className="inbox-list" ref={scrollList}>
      {failed?.resource.state === 'error' ? <Failure error={failed.resource.error} retry={failed.retry} /> : !ready ? <Skeleton variant="rows" thumb count={6} label={t.assets.inbox.loadingTasks} /> : shown.length ? <div className="inbox-rows-frame">
        <span className="inbox-selection select-row" aria-hidden="true" data-row-selected data-glide={highlight?.glide ? '' : undefined}
          style={highlight ? { transform: `translateY(${highlight.top}px)`, blockSize: highlight.height } : { opacity: 0 }} />
        <ul ref={listRef} className="inbox-rows" aria-label={t.assets.inbox.keyboardList(queues[queue])}>{shown.map(({ item: row, key, leaving }) => {
          const disagreement = row.media?.disagreement;
          const chooseOpinion = disagreement && row.kind === 'suggestion';
          return <li key={key} className="select-row" data-row-surface="external" data-key={key} data-leaving={leaving ? '' : undefined} inert={leaving} aria-hidden={leaving || undefined}
            aria-current={!leaving && row.id === openId ? 'true' : undefined}>
            <a className="inbox-item" data-row-primary data-file-path={queue === 'docs' ? row.id : undefined}
              {...row.media && (row.kind !== 'set' || row.media.set?.id === row.id) ? (() => {
                const context = cardContext((x, y, trigger) => setItemMenu({
                  key: itemKey(row.kind, row.id), location: { x, y, trigger }, serial: ++menuSerial.current, revision,
                }));
                return { onContextMenu: context.onContextMenu, onKeyDown: (event: ReactKeyboardEvent<HTMLAnchorElement>) => {
                  context.onContextKeyDown(event);
                  if (!isFileCopyShortcut(event.nativeEvent) || !row.media) return;
                  event.preventDefault();
                  if (row.kind === 'set' && row.media.set) void copySetFiles(row.media.set.id);
                  else void copyFiles([row.media.path]);
                } };
              })() : {}}
              href={itemUrl(opened(row))} aria-label={t.assets.inbox.viewItem(row.title, !!disagreement)}>
              <span className="inbox-thumb" data-shared-media={row.media?.path} data-shared-role={row.media ? 'card' : undefined}>{row.media ? <SetThumb item={row.media} kind={row.media.kind} /> : <BookOpen size={24} strokeWidth={1.5} />}</span>
              <span className="inbox-copy"><strong>{row.title}</strong><span className="inbox-context">{row.context}</span>
                {disagreement ? <small className="inbox-disagreement">{t.assets.inbox.theTwoModelsDisagree}</small> : row.reason && <small title={row.reason}>{row.reason}</small>}</span>
            </a>
            <div className="inbox-actions"><Button className="quiet" disabled={disabled || undoing || changingRoute} onClick={() => void process(row, 'dismiss')}>{decisions[row.kind][1]}</Button>
              {chooseOpinion ? <a className="button quiet" href={itemUrl(opened(row, true))} onClick={event => {
                if (isPlainNavigationClick(event)) {
                  markSharedMediaOrigin(event.currentTarget.closest('li')?.querySelector('[data-shared-media]') ?? null, row.media?.path, 'card', event.currentTarget.hash);
                }
              }}>{t.assets.inbox.compareOpinions}</a>
                : <Button className="quiet" disabled={disabled || undoing || changingRoute} onClick={() => void process(row, 'accept')}><Check size={14} aria-hidden="true" />{decisions[row.kind][0]}</Button>}</div>
          </li>;
        })}</ul></div>
        : <InboxClear queue={queue} category={category} snapshot={snapshot} />}
      </div>
      {last > 0 && <nav className="inbox-pages" aria-label={t.assets.inbox.taskPages}>{page > 0 && <a className="button quiet" href={url(queue, category, page - 1)}><ChevronLeft size={16} />{t.common.previous}</a>}
        <span>{t.assets.inbox.page(page + 1, last + 1)}</span>{page < last && <a className="button quiet" href={url(queue, category, page + 1)}>{t.common.next}<ChevronRight size={16} /></a>}</nav>}
      {split && (queue !== 'docs' || !openPath) && <div className="inbox-receipt">{undoBar}</div>}
      </div>
      {drawer && <div className="gallery-feature inbox-detail" ref={detailExit}><div className="asset-aside" ref={detailContent}>{drawer}</div></div>}
    </div>
    {drawerWaiting && <div className="workspace-notice" role="status" ref={waitingNotice}>
      <LoaderCircle size={16} className="spinning workspace-notice-spinner" aria-hidden="true" /><span>{t.assets.inbox.preparing(drawerLabel(requestedDrawer))}</span>
    </div>}
    {!split && (queue !== 'docs' || !openPath) && undoBar}
  </section>;
}

function InboxClear({ queue, category, snapshot }: { queue: Queue; category: string; snapshot: Taxonomy | null }) {
  if (category || queue === 'review' || !snapshot) return <Empty page icon={InboxIcon} title={category ? t.assets.inbox.thisCategoryHasNoTasks : t.assets.inbox.noQueue(queues[queue])} />;
  const docs = queue === 'docs';
  const unsorted = snapshot.counts[docs ? 'docs' : 'assets'].none;
  const sortHref = docs ? href('docs', { shelf: 'uncategorized' }) : href('assets', { category: UNCATEGORIZED });
  if (!(docs ? snapshot.docs : snapshot.assets).length) return <Empty page icon={InboxIcon} title={t.assets.inbox.noClassificationByKind(docs)}
    action={<a className="arrow-link" href={docs ? sortHref : href('assets')}>{docs ? t.assets.inbox.organizeUnsortedDocuments : t.assets.inbox.goToTheAssetCollection}<ArrowRight size={14} aria-hidden="true" /></a>} />;
  return <Empty page icon={InboxIcon} title={t.assets.inbox.noQueue(queues[queue])}
    action={!!unsorted && <a className="arrow-link" href={sortHref}>{t.assets.inbox.organizeUnsorted(docs)}<ArrowRight size={14} aria-hidden="true" /></a>}>
    {unsorted ? t.assets.inbox.unsortedCount(unsorted, docs) : t.assets.inbox.allTasksAreComplete}
  </Empty>;
}
