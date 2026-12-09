import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { TaxNode } from '@contract';
import { Archive, Check, ChevronDown, FilePenLine, ListChecks, RotateCcw } from 'lucide-react';
import { api, thumbUrl } from '../../api';
import { errorMessage, useMeta, useRead, useReview } from '../../api/hooks';
import { Button, Dialog, Panel, PanelHeading, Skeleton, Tag } from '../../design/ui';
import { switchIn, useSwitchMotion } from '../../design/motion';
import { focusInOverlay } from '../../design/outsideDismiss';
import { href, parseHash } from '../../routes';
import { changedContentLabel, fullDate, statuses } from '../../shared/format';
import { prepareImage } from '../../shared/imagePreparation';
import { RefSection } from '../../shared/RefSection';
import { PluginPanels } from '../../shared/PluginPanels';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { afterMemberRemoval, galleryReviewAddress } from '../../shared/reviewNavigation';
import { AssetTags } from '../../shared/SetIdentity';
import { usesFieldKey } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { useVisit } from '../../shared/recentVisits';
import { categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { Failure } from '../../shared/ui';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { actions, hasReviewDetails } from './catalog';
import type { Snapshot, StampAction } from './catalog';
import { ObjectActions } from '../../shared/ObjectActions';
import { ReviewFeedback } from './ReviewFeedback';
import { ReviewFields } from './ReviewFields';
import { ReviewMedia } from './ReviewMedia';
import { ReviewWorkbench } from './ReviewWorkbench';
import { usePreviewFrame } from './previewFrame';
import { pendingDisagreement, ReviewClassification, useReviewSuggestion, writeSuggestion } from './ReviewSuggestion';
import type { SuggestionDecision } from './ReviewSuggestion';
import { useReviewEditor } from './useReviewEditor';
import './review.css';

interface ReviewKeys { step: (direction: -1 | 1, queue?: boolean) => void; accept: () => void; dismiss: () => void; close: (action?: () => void) => void }
interface EditorGate { dirty: boolean; pending: boolean }
interface ReviewStep { from: string; to: string; direction: -1 | 1 }
interface DossierNavigation extends EventTarget { traverseTo: (key: string) => unknown }
interface DossierNavigateEvent extends Event { destination: { url: string; key: string }; navigationType: string; hashChange: boolean }
const stampIcons = { approved: Check, rejected: RotateCcw, archived: Archive, in_review: ListChecks, draft: FilePenLine };
const stampActions = Object.keys(actions) as StampAction[];
const tabs = ['review', 'refs'] as const;
const emptyTaxonomy: TaxNode[] = [];
function ReviewMore({ automatic, children }: { automatic: boolean; children: ReactNode }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? automatic;
  return <details className="review-more" open={open} onToggle={event => {
    if (event.currentTarget.open !== open) setChoice(event.currentTarget.open);
  }}>
    <summary>更多審閱資料 <ChevronDown size={16} aria-hidden="true" /></summary>
    {children}
  </details>;
}

export function ReviewDrawer(props: FileReviewProps) {
  const { path, expanded, quickLook } = props;
  const { resource, retry } = useReview(path || null);
  const snapshot = resource.state === 'ready' ? resource.data : null;
  const frame = usePreviewFrame(expanded, snapshot);
  const observed = expanded && path ? frame?.snapshot ?? snapshot : snapshot;
  const displayedPath = observed?.asset.path;
  const shownPath = displayedPath ?? path;
  const fallback = resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="detail" label="讀取素材…" />;
  useEffect(() => {
    if (expanded && observed?.asset.kind === 'image') void prepareImage(thumbUrl(observed.asset.path, 640, observed.asset.mtime));
  }, [expanded, observed?.asset.kind, observed?.asset.path, observed?.asset.mtime]);
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [actionRail, setActionRail] = useState<HTMLDivElement | null>(null);
  const [opinionRail, setOpinionRail] = useState<HTMLDivElement | null>(null);
  const [gate, setGate] = useState<EditorGate>({ dirty: false, pending: false });
  const keys = useRef<ReviewKeys | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const motionStep = useRef<ReviewStep | null>(null);
  const previousAsset = useRef<{ path: string; position: number | null } | null>(null);
  const lastNavigation = useRef(props.navigation);
  const openWithOrigin = (open: boolean) => {
    if (open) markSharedMediaOrigin(body.current?.querySelector('[data-shared-media]') ?? null, shownPath, 'drawer');
    props.onExpand(open);
  };
  useLayoutEffect(() => { if (shownPath === path) lastNavigation.current = props.navigation; }, [props.navigation, shownPath, path]);
  const navigation = shownPath === path ? props.navigation : lastNavigation.current;
  const position = navigation.inbox?.position ?? null;
  useLayoutEffect(() => {
    const content = body.current?.parentElement;
    if (content) content.scrollTop = 0;
    const panel = content?.parentElement;
    if (panel) panel.scrollTop = 0;
  }, [shownPath]);
  useLayoutEffect(() => {
    if (!displayedPath) return;
    const previous = previousAsset.current;
    if (previous?.path === displayedPath && previous.position === position) return;
    previousAsset.current = { path: displayedPath, position };
    if (!previous || previous.path === displayedPath) return;
    const step = motionStep.current;
    motionStep.current = null;
    const direction = previous.position !== null && position !== null && previous.position !== position
      ? Math.sign(position - previous.position) : step?.from === previous.path && step.to === displayedPath ? step.direction : 0;
    if (body.current) switchIn(body.current, direction);
  }, [displayedPath, position]);
  const transitioning = !!path && expanded && (!frame || frame.snapshot !== snapshot || shownPath !== path);
  const content = <ReviewDrawerContent key={shownPath} {...props} onExpand={openWithOrigin} navigation={navigation} path={shownPath} observed={observed} fallback={fallback}
    rail={rail} actionRail={actionRail} opinionRail={opinionRail} keys={keys} setGate={setGate} transitioning={transitioning} motionStep={motionStep}
    transitionError={frame && resource.state === 'error' ? errorMessage(resource.error) : ''} retryTransition={retry} />;
  return <>{expanded && <ReviewWorkbench path={shownPath} asset={path ? frame?.snapshot.asset : undefined} revision={frame?.snapshot.revision ?? null} original={frame?.original?.image} originalSize={frame?.original?.fullSize}
      quickLook={quickLook} setPanel={props.setPanel} setId={props.setId} showSet={props.showSet} memberUrl={props.memberUrl}
      fallback={fallback} transitioning={transitioning} pending={gate.pending} dirty={gate.dirty}
      onClose={() => keys.current?.close(quickLook ? props.onClose : () => props.onExpand(false))}
      step={(direction, queue) => keys.current?.step(direction, queue)} accept={() => keys.current?.accept()} inspector={setRail}
      dismiss={() => keys.current?.dismiss()} actionRail={setActionRail} opinionRail={setOpinionRail} onOpenSet={props.onOpenSet} onDetach={props.onDetach}
      navigation={navigation} onManageAction={props.onManageAction} writable={props.writable}
      notice={props.notice} undoing={props.undoing} onUndo={props.onUndo} />}
    {props.setPage || quickLook ? content : <Panel className="asset-review" label="素材審閱"><div ref={body}>{content}</div></Panel>}</>;
}

function ReviewDrawerContent({ path, writable, expanded, setPage, quickLook, onExpand, navigation, onClose, onOpenSet, onDetach, onSaved, moveShortcutBlocked, onManageAction, undoing,
  observed, fallback, rail, actionRail, opinionRail, keys, setGate, transitioning, transitionError, retryTransition, motionStep }: FileReviewProps & {
    observed: Snapshot | null; fallback: ReactNode; rail: HTMLDivElement | null; actionRail: HTMLDivElement | null;
    opinionRail: HTMLDivElement | null;
    keys: RefObject<ReviewKeys | null>; setGate: (gate: EditorGate) => void;
    motionStep: RefObject<ReviewStep | null>;
    transitioning: boolean; transitionError: string; retryTransition: () => void;
  }) {
  const { meta } = useMeta();
  const { resource: taxonomy, retry: retryTaxonomy } = useRead('taxonomy', []);
  const categories = taxonomy.state === 'ready' ? taxonomy.data.assets : emptyTaxonomy;
  const maxLeaf = taxonomy.state === 'ready' ? taxonomy.data.max_leaf : null;
  const reviewFields = meta?.review_fields ?? [];
  const asset = observed?.asset;
  useVisit(asset?.path === path ? { kind: 'asset', id: path, title: asset.name, thumb: asset.kind === 'image' ? asset.path : undefined, mtime: asset.mtime } : null);
  const disagreement = asset ? pendingDisagreement(asset) : null;
  const agreement = !asset?.suggestion && asset?.meta?.second_opinion?.accepted_first ? asset.meta.second_opinion : null;
  const editor = useReviewEditor(path, observed, writable, onSaved);
  const { copy } = editor;
  const suggestion = useReviewSuggestion(path, copy?.revision);
  const previewBusy = useRef(false);
  const [stepping, setStepping] = useState(false);
  const [stepError, setStepError] = useState('');
  const [acting, setActing] = useState(false);
  const inbox = navigation.inbox;
  const reviewQueue = inbox?.kind === 'review';
  const setQueue = inbox?.kind === 'set' && !!asset?.set;
  const routeAtRender = window.location.hash;
  const drawerLocked = editor.locked || suggestion.writing || stepping || undoing || acting;
  const locked = drawerLocked || transitioning;
  const categoryLocked = locked || taxonomy.state !== 'ready';
  const canAccept = !!asset?.suggestion && !categoryLocked && !editor.dirty;
  const [tab, setTab] = useState<(typeof tabs)[number]>('review');
  const tabContent = useRef<HTMLDivElement>(null);
  useSwitchMotion(tabContent, tab, tabs.indexOf(tab));
  const [question, setQuestion] = useState<'close' | 'busy' | null>(null);
  const closeTarget = useRef<HTMLElement | null>(null);
  const leave = useRef(onClose);
  const discarding = useRef(false);
  const advancing = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const origin = document.activeElement;
    if (!document.querySelector('dialog[open]') && !focusInOverlay()) heading.current?.focus({ preventScroll: true });
    return () => {
      if (origin instanceof HTMLElement && origin.isConnected && !document.querySelector('dialog[open]') && !focusInOverlay()) origin.focus({ preventScroll: true });
    };
  }, [path]);
  useEffect(() => {
    if (!expanded && !editor.pending && !suggestion.writing && !undoing && !document.querySelector('dialog[open]') && !focusInOverlay() &&
        (document.activeElement === document.body || !document.activeElement?.closest('.asset-review'))) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [expanded, editor.pending, suggestion.writing, undoing]);
  function requestLeave(action = onClose) {
    if (acting || editor.pending || suggestion.writing || editor.dirty) {
      closeTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      leave.current = action;
      setQuestion(acting || editor.pending || suggestion.writing ? 'busy' : 'close');
    } else action();
  }
  function keepOpen() {
    setQuestion(null);
    requestAnimationFrame(() => closeTarget.current?.focus({ preventScroll: true }));
  }
  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !(event.target as HTMLElement).closest('dialog')) {
      event.preventDefault();
      requestLeave();
    }
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && (event.target as HTMLElement).closest('.suggestion-actions, .review-opinion')) event.preventDefault();
    if (!expanded && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey &&
        !event.shiftKey && !usesFieldKey(event) && !(event.target as HTMLElement).closest('dialog')) {
      if (event.key === 'Enter' && (!disagreement || reviewQueue) && (navigation.suggestionQueue || reviewQueue) &&
          !(event.target as HTMLElement).closest('a, button, summary')) { event.preventDefault(); accept(); }
      if (event.key.toLowerCase() === 'x' && (navigation.suggestionQueue || reviewQueue)) { event.preventDefault(); dismiss(); }
    }
  }
  async function previewStep(direction: -1 | 1, queue = false, commit?: () => void) {
    if (previewBusy.current || transitioning || undoing || editor.pending || suggestion.writing || editor.dirty) return;
    previewBusy.current = true;
    setStepping(true);
    setStepError('');
    try {
      const movement = queue && inbox ? inbox : navigation;
      const mayStep = direction === -1 ? movement.previous : movement.next;
      const go = mayStep ? await movement.find(direction) : null;
      if (window.location.hash !== routeAtRender) return;
      commit?.();
      advancing.current = true;
      try {
        if (go) {
          go();
          const next = parseHash(window.location.hash).params;
          const to = next.get('quick') || next.get('path') || next.get('preview');
          if (to && to !== path) motionStep.current = { from: path, to, direction };
        }
      } finally { advancing.current = false; }
    } catch (error) {
      setStepError(errorMessage(error));
    } finally {
      previewBusy.current = false;
      setStepping(false);
    }
  }
  function decideSuggestion(action: SuggestionDecision) {
    if (!canAccept || !asset || !copy) return;
    const token = copy.revision, name = asset.name;
    const message = typeof action === 'object'
      ? `已將「${name}」歸到「${categoryPath(indexCategories(categories), action.category)}」`
      : `已${action === 'accept' ? '接受' : '忽略'}「${name}」的建議`;
    if (inbox?.kind === 'suggestion') {
      const notice = { message, undoable: true };
      inbox.settle({ id: path, kind: 'suggestion', title: name }, async () => {
        await writeSuggestion(path, action, token);
        return notice;
      }, notice);
      return;
    }
    if (!setQueue && (expanded || navigation.suggestionQueue)) {
      void previewStep(1, false, () => {
        void writeSuggestion(path, action, token).then(() => onManageAction({ message, undoable: true }),
          reason => onManageAction({ message: `「${name}」未完成：${errorMessage(reason)}`, undoable: false, tone: 'error' }));
      });
      return;
    }
    void suggestion.write(action).then(ok => { if (ok) onManageAction({ message, undoable: true }); });
  }
  function stamp(action: StampAction) {
    if (locked) return;
    if (reviewQueue && inbox && action !== 'in_review' && !editor.dirty && copy && asset) {
      const token = copy.revision, name = asset.name;
      const notice = { message: `已${actions[action]}：${name}`, undoable: true };
      inbox.settle({ id: path, kind: 'review', title: name }, async () => {
        await api.patchAsset(path, { status: action }, token);
        return notice;
      }, notice);
    } else void editor.save(action);
  }
  function accept() { if (!reviewQueue) { if (!disagreement) decideSuggestion('accept'); } else if (status === 'in_review') stamp('approved'); }
  function dismiss() { if (!reviewQueue) decideSuggestion('dismiss'); else if (status === 'in_review') stamp('rejected'); }
  const pending = editor.pending || suggestion.writing || stepping || acting;
  useLayoutEffect(() => { setGate({ dirty: editor.dirty, pending }); }, [editor.dirty, pending, setGate]);
  useLayoutEffect(() => {
    keys.current = { step: (direction, queue) => { void previewStep(direction, queue); }, accept, dismiss, close: requestLeave };
    return () => { keys.current = null; };
  });
  const guardEdits = editor.dirty || editor.pending || suggestion.writing;
  useEffect(() => {
    if (!guardEdits) return;
    const navigation = (window as Window & { navigation?: DossierNavigation }).navigation;
    const leavingFile = (hash: string) => {
      const next = parseHash(hash);
      const current = parseHash(routeAtRender);
      if (next.view !== current.view) return true;
      if (quickLook) {
        const from = galleryReviewAddress(current.params), to = galleryReviewAddress(next.params);
        return from.path !== to.path || from.setId !== to.setId;
      }
      const nextPath = next.params.get('path') || (setPage ? next.params.get('preview') : null);
      return nextPath !== path || next.params.get('set') !== current.params.get('set');
    };
    const navigate = (event: Event) => {
      const move = event as DossierNavigateEvent;
      if (advancing.current || discarding.current || !move.hashChange || !move.cancelable) return;
      const hash = new URL(move.destination.url).hash;
      if (!leavingFile(hash)) return;
      event.preventDefault();
      requestLeave(() => {
        if (move.navigationType === 'traverse') navigation?.traverseTo(move.destination.key);
        else if (move.navigationType === 'replace') window.location.replace(hash);
        else window.location.hash = hash;
      });
    };
    const protectLink = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
      if (!anchor || !leavingFile(anchor.hash) || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || anchor.target === '_blank') return;
      event.preventDefault(); event.stopPropagation();
      requestLeave(() => { window.location.hash = anchor.hash; });
    };
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    if (navigation) navigation.addEventListener('navigate', navigate);
    else document.addEventListener('click', protectLink, true);
    window.addEventListener('beforeunload', unload);
    return () => {
      navigation?.removeEventListener('navigate', navigate);
      document.removeEventListener('click', protectLink, true);
      window.removeEventListener('beforeunload', unload);
    };
  }, [guardEdits, path, editor.pending, suggestion.writing, routeAtRender, quickLook, setPage]);
  const changed = asset?.content_changed === true;
  const status = changed ? 'in_review' : copy?.status ?? asset?.status;
  useCommandSection(setPage || expanded ? null : {
    title: '檔案頁',
    shortcuts: [
      ...reviewQueue ? status === 'in_review' ? [{ keys: ['Enter'], label: '通過' }, { keys: ['X'], label: '退修' }] : []
        : navigation.suggestionQueue && asset?.suggestion ? [...disagreement ? [] : [{ keys: ['Enter'], label: '接受分類建議' }], { keys: ['X'], label: '忽略分類建議' }] : [],
      { keys: ['Esc'], label: '關閉檔案頁' },
    ],
  }, sectionLevel.panel, heading);
  const stamped = editor.stamp && editor.stamp.action === status ? editor.stamp : null;
  const feedback = <ReviewFeedback editor={editor} reviewFields={reviewFields} />;
  const classification = (compact: boolean) => asset && copy && <ReviewClassification asset={asset}
    openSet={id => requestLeave(() => onOpenSet(id))}
    nodes={categories} disagreement={disagreement} maxLeaf={maxLeaf}
    compact={compact} acceptKey={!setQueue && !reviewQueue && (compact || navigation.suggestionQueue)}
    actionRail={compact && !setQueue && !reviewQueue ? actionRail : null}
    disabled={compact ? categoryLocked : drawerLocked || taxonomy.state !== 'ready'} dirty={editor.dirty} writing={suggestion.writing} error={suggestion.error}
    accept={() => decideSuggestion('accept')} dismiss={() => decideSuggestion('dismiss')} choose={category => decideSuggestion({ category })}
    createCategory={canOrganize(meta) ? async (label, parent) => {
      await requireProjectConfig(meta, '新增分類');
      const { item } = await api.createAssetCategory({ label, parent }, copy.revision);
      onManageAction({ message: `已建立類別「${label}」`, undoable: true, affectsItem: false,
        rehomeTarget: { id: item.id, label, sources: [parent ?? UNCATEGORIZED] } });
      return item.id;
    } : undefined} />;
  const showDecisions = reviewQueue && status === 'in_review';
  const reviewDecisions = (inWorkbench: boolean) => showDecisions && <div className="suggestion-actions review-queue-actions">
    <Button className="primary" disabled={inWorkbench ? locked : drawerLocked} onClick={() => stamp('approved')} aria-keyshortcuts="Enter"><Check size={16} />通過 <kbd>Enter</kbd></Button>
    <Button className="quiet" disabled={inWorkbench ? locked : drawerLocked} onClick={() => stamp('rejected')} aria-keyshortcuts="X">退修 <kbd>X</kbd></Button>
  </div>;
  const reviewDetails = (inWorkbench: boolean) => copy && <ReviewMore automatic={hasReviewDetails(copy.status, copy.base)}>
    <div className="review-sheet" data-review="sheet">
      {agreement && <p className="review-agreement">兩個模型都選了「{categoryPath(indexCategories(categories), agreement.category)}」
        {agreement.judged_at ? <> · <time dateTime={agreement.judged_at}>{fullDate.format(new Date(agreement.judged_at))}</time></> : null}。</p>}
      <section className="review-states" aria-label="審閱狀態">
        <div className="review-section-head"><h3>審閱狀態</h3>
          <Tag className={status === 'approved' ? 'tag-good' : status === 'rejected' ? 'tag-accent' : 'tag-warm'}>{changed ? changedContentLabel : statuses[copy.status]}</Tag>
        </div>
        <SlidingSelection look="chip" className="review-status-actions" role="group" aria-label="變更審閱狀態">
          {stampActions.filter(action => !showDecisions || (action !== 'approved' && action !== 'rejected')).map(action => {
            const Icon = stampIcons[action];
            return <Button data-review={action} data-tone={action} key={action} className={`review-action action-${action}`} disabled={inWorkbench ? locked : drawerLocked}
              aria-pressed={status === action} onClick={() => stamp(action)}><Icon size={14} aria-hidden="true" />{actions[action]}</Button>;
          })}
        </SlidingSelection>
      </section>
      {copy.base.cleanup !== 'to_clean' && <label className="review-check"><input type="checkbox" checked={copy.draft.cleanup === 'to_archive'} disabled={inWorkbench ? locked : drawerLocked}
        onChange={event => editor.edit({ ...copy.draft, cleanup: event.target.checked ? 'to_archive' : null }, copy.tagInput)} />標記為待封存</label>}
      <ReviewFields fields={copy.draft} tagInput={copy.tagInput} reviewFields={reviewFields}
        disabled={inWorkbench ? locked : drawerLocked} dirty={editor.dirty} edit={editor.edit} save={() => void editor.save('fields')} />
    </div>
  </ReviewMore>;
  const showClassification = !inbox?.round || !reviewQueue;
  const compareAtTop = !!opinionRail && !!disagreement && !setQueue && showClassification;
  const comparison = compareAtTop && createPortal(classification(true), opinionRail);
  const inspector = rail && createPortal(<>
    {showClassification && !compareAtTop && classification(true)}
    {asset && <AssetTags item={asset} />}
    {editor.readOnly && <p className="review-access" role="note">{meta?.read_only ? '唯讀模式' : '圖錄無法寫入'}</p>}
    {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
    {feedback}
    {reviewDetails(true)}
    {asset && <details className="review-more"><summary>使用位置 <span>{asset.refs.length}</span><ChevronDown size={16} aria-hidden="true" /></summary>
      <div className="panel-section" data-review="refs"><RefSection direction="inbound" refs={asset.refs} sourceHref={ref => href('tree', { path: ref.from, line: ref.line })} /></div>
    </details>}
    {asset && expanded && <PluginPanels path={path} mount="review_drawer" />}
    {actionRail && showDecisions && createPortal(reviewDecisions(true), actionRail)}
    {(transitionError || stepError) && <p className="review-step-error" role="alert">無法載入相鄰素材：{transitionError || stepError}
      <Button onClick={() => { if (transitionError) retryTransition(); else { setStepError(''); navigation.retry(); } }}>重新載入</Button></p>}
  </>, rail);
  const questionDialog = question && <Dialog title={question === 'busy' ? '操作尚在進行' : '放棄未儲存的修改？'} open onClose={keepOpen}>
    <div className="review-close-question"><p>{question === 'busy' ? '請先確認操作結果，再關閉審閱面板。' : '有未儲存的修改，確定離開？'}</p>
      <div><Button onClick={keepOpen}>{question === 'busy' ? '返回審閱' : '繼續編輯'}</Button>
        {question === 'close' && <Button onClick={() => { discarding.current = true; setQuestion(null); leave.current(); }}>放棄並離開</Button>}</div>
    </div>
  </Dialog>;
  if (setPage || quickLook) return <>{comparison}{inspector}{questionDialog}</>;
  return <div onKeyDown={handleKeys}>
    <div ref={heading} tabIndex={-1}><PanelHeading kicker="館藏檔案 / 素材" onClose={() => requestLeave()}>{asset?.name ?? path.split('/').at(-1)}</PanelHeading></div>
    <code className="panel-path">{path}</code>
    {reviewDecisions(false)}
    {stepError && <p className="review-step-error" role="alert">無法載入相鄰素材：{stepError}</p>}
    {editor.readOnly && <p className="review-access" role="note" data-review="read-only">{meta?.read_only ? '唯讀模式' : '圖錄無法寫入。'}</p>}
    {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
    {asset ? <ReviewMedia asset={asset} stamp={stamped} expanded={expanded}
      open={() => { if (!editor.pending && !suggestion.writing) onExpand(true); }} /> : fallback}
    {asset && <ObjectActions target={{ kind: 'asset', item: asset }} revision={copy?.revision ?? null} writable={writable}
      blocked={editor.dirty ? '請先儲存審閱資料。' : drawerLocked ? '請等目前的操作完成。' : undefined} shortcuts={!moveShortcutBlocked && !expanded}
      onNotice={onManageAction} onBusy={setActing} onOpenSet={id => requestLeave(() => onOpenSet(id))} onReview={() => onExpand(true)}
      beforeChange={async (kind, dissolves) => kind === 'remove' ? afterMemberRemoval(navigation, dissolves, onDetach, onClose)
        : kind === 'move' && inbox?.kind === 'suggestion' ? inbox.afterDecision() : null}
      detach={(kind, _dissolves, write) => {
        if (kind !== 'move' || inbox?.kind !== 'suggestion') return false;
        inbox.settle({ id: path, kind: 'suggestion', title: asset.name }, write);
        return true;
      }} />}
    {asset && <AssetTags item={asset} />}
    {classification(false)}{comparison}{inspector}
    {copy && <>
      {feedback}
      <SlidingSelection look="underline" className="panel-tabs" role="tablist" aria-label="素材檢視方式">
        {tabs.map(id => <button type="button" role="tab" data-review={`tab-${id}`} key={id} className={tab === id ? 'active' : ''} aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{id === 'review' ? '審閱資料' : <>使用位置<span>{asset?.refs.length ?? '—'}</span></>}</button>)}
      </SlidingSelection>
      <div ref={tabContent} role="tabpanel">
        {tab === 'review' ? reviewDetails(false) : asset && <div className="panel-section" data-review="refs">
          <RefSection direction="inbound" refs={asset.refs} sourceHref={ref => href('tree', { path: ref.from, line: ref.line })} />
        </div>}
      </div>
    </>}
    {asset && !expanded && <PluginPanels path={path} mount="review_drawer" />}
    {questionDialog}
  </div>;
}
