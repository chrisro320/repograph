import { fullDate, number, t } from '../../i18n';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { TaxNode } from '@contract';
import { Archive, Check, ChevronDown, FilePenLine, ListChecks, RotateCcw } from 'lucide-react';
import { api, thumbUrl, UserFacingError } from '../../api';
import { errorMessage, useMeta, useRead, useReview } from '../../api/hooks';
import { Button, Panel, PanelHeading, Skeleton, Tag } from '../../design/ui';
import { switchIn, useSwitchMotion } from '../../design/motion';
import { focusInOverlay, focusOrigin, returnFocus } from '../../design/outsideDismiss';
import { parseHash } from '../../routes';
import { changedContentLabel, statuses } from '../../shared/format';
import { prepareImage } from '../../shared/imagePreparation';
import { InlineName } from '../../shared/InlineName';
import { RefSection } from '../../shared/RefSection';
import { SourceContext } from '../../shared/SourceLink';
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
import { AccessNote } from '../../shared/AccessNote';
import { requireProjectConfig } from '../../shared/projectConfig';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { actions, hasReviewDetails } from './catalog';
import type { Snapshot, StampAction } from './catalog';
import { ObjectActions } from '../../shared/ObjectActions';
import { ReviewFeedback } from './ReviewFeedback';
import { ReviewFields } from './ReviewFields';
import { ReviewMedia } from './ReviewMedia';
import { ReviewWorkbench } from './ReviewWorkbench';
import { usePreviewFrame } from './previewFrame';
import { pendingDisagreement, removedCategoryName, ReviewClassification, useReviewSuggestion, writeSuggestion } from './ReviewSuggestion';
import type { SuggestionDecision } from './ReviewSuggestion';
import { useReviewEditor } from './useReviewEditor';
import './review.css';

interface ReviewKeys {
  step: (direction: -1 | 1, queue?: boolean) => void; accept: () => void; dismiss: () => void;
  close: (action?: () => void) => void; beforeWrite: (proceed?: () => void) => Promise<boolean>;
}
interface EditorGate { dirty: boolean; pending: boolean; saveFailed: boolean }
interface DossierNavigation extends EventTarget { traverseTo: (key: string) => unknown }
interface DossierNavigateEvent extends Event { destination: { url: string; key: string }; navigationType: string; hashChange: boolean }
const stampIcons = { approved: Check, rejected: RotateCcw, archived: Archive, in_review: ListChecks, draft: FilePenLine };
const stampActions = Object.keys(actions) as StampAction[];
const tabs = ['review', 'refs'] as const;
const emptyTaxonomy: TaxNode[] = [];
function ReviewMore({ automatic, reveal, children }: { automatic: boolean; reveal: boolean; children: ReactNode }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = reveal || (choice ?? automatic);
  return <details className="review-more" open={open} onToggle={event => {
    if (event.currentTarget.open !== open) setChoice(event.currentTarget.open);
  }}>
    <summary>{t.review.moreReviewDetails} <ChevronDown size={16} aria-hidden="true" /></summary>
    {children}
  </details>;
}

export function ReviewDrawer(props: FileReviewProps) {
  const { path, expanded, quickLook } = props;
  const { resource, retry } = useReview(path || null);
  const snapshot = resource.state === 'ready' ? resource.data : null;
  const frame = usePreviewFrame(expanded, snapshot);
  const previousSnapshot = useRef<Snapshot | null>(null);
  if (snapshot) previousSnapshot.current = snapshot;
  const [renamed, setRenamed] = useState<{ from: string; to: string; revision?: string } | null>(null);
  useLayoutEffect(() => {
    const follow = (event: Event) => {
      const change = (event as CustomEvent<{ from: string; to: string; revision?: string }>).detail;
      if (change && (change.from === path || change.from === previousSnapshot.current?.asset.path || change.from === frame?.snapshot.asset.path)) setRenamed(change);
    };
    window.addEventListener('repograph:asset-renamed', follow);
    return () => window.removeEventListener('repograph:asset-renamed', follow);
  }, [path, frame]);
  const baseObserved = (expanded && path ? frame?.snapshot ?? snapshot : snapshot) ??
    (renamed && (path === renamed.from || path === renamed.to) && previousSnapshot.current?.asset.path === renamed.from ? previousSnapshot.current : null);
  const observed = useMemo(() => baseObserved && renamed && baseObserved.asset.path === renamed.from
    ? { ...baseObserved, revision: renamed.revision ?? baseObserved.revision,
      asset: { ...baseObserved.asset, path: renamed.to, name: renamed.to.split('/').at(-1)! } } : baseObserved, [baseObserved, renamed]);
  const displayedPath = observed?.asset.path;
  const shownPath = displayedPath ?? path;
  const fallback = resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="detail" label={t.review.loadingAsset} />;
  useEffect(() => {
    if (expanded && observed?.asset.kind === 'image') void prepareImage(thumbUrl(observed.asset.path, 640, observed.asset.mtime));
  }, [expanded, observed?.asset.kind, observed?.asset.path, observed?.asset.mtime]);
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [actionRail, setActionRail] = useState<HTMLDivElement | null>(null);
  const [opinionRail, setOpinionRail] = useState<HTMLDivElement | null>(null);
  const [gate, setGate] = useState<EditorGate>({ dirty: false, pending: false, saveFailed: false });
  const keys = useRef<ReviewKeys | null>(null);
  const body = useRef<HTMLDivElement>(null);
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
    if (!previous || previous.path === displayedPath || renamed?.from === previous.path && renamed.to === displayedPath) return;
    if (body.current) switchIn(body.current);
  }, [displayedPath, position, renamed]);
  const transitioning = !!path && expanded && (!frame || frame.snapshot !== snapshot || shownPath !== path);
  const content = <ReviewDrawerContent key={shownPath} {...props} onExpand={openWithOrigin} navigation={navigation} path={shownPath} observed={observed} fallback={fallback}
    rail={rail} actionRail={actionRail} opinionRail={opinionRail} keys={keys} setGate={setGate} transitioning={transitioning}
    transitionError={frame && resource.state === 'error' ? errorMessage(resource.error) : ''} retryTransition={retry} />;
  return <>{expanded && <ReviewWorkbench path={shownPath} asset={path ? observed?.asset : undefined} revision={observed?.revision ?? null} original={frame?.original?.image} originalSize={frame?.original?.fullSize}
      quickLook={quickLook} setPanel={props.setPanel} setId={props.setId} showSet={props.showSet} memberUrl={props.memberUrl}
      fallback={fallback} transitioning={transitioning} pending={gate.pending} dirty={gate.dirty} saveFailed={gate.saveFailed}
      onClose={after => {
        const close = quickLook ? props.onClose : () => props.onExpand(false);
        const leave = () => { close(); after?.(); };
        if (keys.current) keys.current.close(leave); else leave();
      }}
      beforeWrite={async proceed => {
        if (keys.current) return keys.current.beforeWrite(proceed);
        proceed?.();
        return true;
      }}
      step={(direction, queue) => keys.current?.step(direction, queue)} accept={() => keys.current?.accept()} inspector={setRail}
      dismiss={() => keys.current?.dismiss()} actionRail={setActionRail} opinionRail={setOpinionRail} onOpenSet={props.onOpenSet} onDetach={props.onDetach}
      navigation={navigation} onManageAction={props.onManageAction} writable={props.writable}
      notice={props.notice} undoing={props.undoing} onUndo={props.onUndo} />}
    {props.setPage || quickLook ? content : <Panel className="asset-review" label={t.review.assetReview}><div ref={body}>{content}</div></Panel>}</>;
}

function ReviewDrawerContent({ path, writable, expanded, setPage, quickLook, onExpand, navigation, onClose, onOpenSet, onDetach, onSaved, moveShortcutBlocked, onManageAction, undoing,
  observed, fallback, rail, actionRail, opinionRail, keys, setGate, transitioning, transitionError, retryTransition }: FileReviewProps & {
    observed: Snapshot | null; fallback: ReactNode; rail: HTMLDivElement | null; actionRail: HTMLDivElement | null;
    opinionRail: HTMLDivElement | null;
    keys: RefObject<ReviewKeys | null>; setGate: (gate: EditorGate) => void;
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
  const editor = useReviewEditor(path, observed, onSaved);
  const { copy } = editor;
  const suggestion = useReviewSuggestion();
  const previewBusy = useRef(false);
  const [stepping, setStepping] = useState(false);
  const [stepError, setStepError] = useState('');
  const [acting, setActing] = useState(false);
  const inbox = navigation.inbox;
  const reviewQueue = inbox?.kind === 'review';
  const setQueue = inbox?.kind === 'set' && !!asset?.set;
  const routeAtRender = window.location.hash;
  const pending = editor.pending || suggestion.writing || stepping || acting;
  const drawerLocked = pending || undoing || !copy;
  const locked = drawerLocked || transitioning;
  const taxonomyReady = taxonomy.state === 'ready';
  const canAccept = !!asset?.suggestion && !locked && taxonomyReady;
  const savedTab = useContext(SourceContext)?.place?.tab;
  const [tab, setTab] = useState<(typeof tabs)[number]>(savedTab === 'refs' ? 'refs' : 'review');
  const tabContent = useRef<HTMLDivElement>(null);
  useSwitchMotion(tabContent, tab);
  const [blockedAction, setBlockedAction] = useState<(() => void) | true | null>(null);
  const savingBefore = useRef(false);
  const advancing = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const origin = focusOrigin(document.activeElement);
    if (!document.querySelector('dialog[open]') && !focusInOverlay()) heading.current?.focus({ preventScroll: true });
    return () => {
      if (!document.querySelector('dialog[open]') && !focusInOverlay()) returnFocus(origin);
    };
  }, [path]);
  useEffect(() => {
    if (!expanded && !editor.pending && !suggestion.writing && !undoing && !document.querySelector('dialog[open]') && !focusInOverlay() &&
        (document.activeElement === document.body || !document.activeElement?.closest('.asset-review'))) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [expanded, editor.pending, suggestion.writing, undoing]);
  const blockedRoute = useRef<string | null>(null);
  function continueAction(proceed: () => void) {
    advancing.current = true;
    try { proceed(); } finally { advancing.current = false; }
  }
  async function beforeWrite(proceed?: () => void) {
    if (editor.pending || suggestion.writing || previewBusy.current || savingBefore.current || undoing) return false;
    const route = window.location.hash;
    blockedRoute.current = null;
    setBlockedAction(null);
    if (!editor.copy) {
      if (proceed) continueAction(proceed);
      return true;
    }
    savingBefore.current = true;
    try {
      const saved = await editor.save('fields');
      if (window.location.hash !== route) return false;
      if (saved) {
        if (proceed) continueAction(proceed);
        return true;
      }
      blockedRoute.current = route;
      setBlockedAction(() => proceed ?? true);
      setTab('review');
      return false;
    } finally { savingBefore.current = false; }
  }
  useEffect(() => {
    const clear = () => { blockedRoute.current = null; setBlockedAction(null); };
    window.addEventListener('hashchange', clear);
    return () => window.removeEventListener('hashchange', clear);
  }, []);
  useEffect(() => {
    if (!blockedAction || editor.notice?.kind !== 'reviewed' || editor.dirty || editor.conflict) return;
    const action = blockedAction;
    const sameRoute = blockedRoute.current === window.location.hash;
    blockedRoute.current = null;
    setBlockedAction(null);
    if (sameRoute && action !== true) continueAction(action);
  }, [blockedAction, editor.notice?.kind, editor.dirty, editor.conflict]);
  function requestLeave(action = onClose) {
    if (!acting) void beforeWrite(action);
  }
  function discardAndContinue() {
    if (!blockedAction || editor.pending) return;
    editor.discard();
    const sameRoute = blockedRoute.current === window.location.hash;
    blockedRoute.current = null;
    setBlockedAction(null);
    if (sameRoute && blockedAction !== true) continueAction(blockedAction);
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
    if (previewBusy.current || transitioning || undoing) return;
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
        go?.();
      } finally { advancing.current = false; }
    } catch (error) {
      setStepError(errorMessage(error));
    } finally {
      previewBusy.current = false;
      setStepping(false);
    }
  }
  function rebuildCategory(category: string) {
    if (!canAccept || !asset) return;
    const parent = category.slice(0, category.lastIndexOf('/'));
    const label = removedCategoryName(category);
    const notice = { message: t.review.createdAndAdded(label, asset.name), undoable: true };
    void beforeWrite(() => {
      void suggestion.write(async () => {
        await requireProjectConfig(meta, t.review.addCategory);
        const { revision } = await api.planned();
        await api.createAssetCategory({ label, parent: indexCategories(categories).has(parent) ? parent : null, paths: [path] }, revision);
      }).then(ok => {
        if (!ok) return;
        if (inbox?.kind === 'suggestion') inbox.settle({ id: path, kind: 'suggestion', title: asset.name }, async () => notice, notice);
        else {
          onManageAction(notice);
          if (!setQueue && (expanded || navigation.suggestionQueue)) void previewStep(1);
        }
      });
    });
  }
  function decideSuggestion(action: SuggestionDecision) {
    if (!canAccept || !asset || !copy) return;
    if (action === 'accept' && asset.suggestion?.category && !indexCategories(categories).has(asset.suggestion.category)) {
      rebuildCategory(asset.suggestion.category);
      return;
    }
    const token = copy.revision, name = asset.name;
    const message = typeof action === 'object'
      ? t.review.movedToCategory(name, categoryPath(indexCategories(categories), action.category))
      : t.review.suggestionDecided(name, action === 'accept');
    void beforeWrite(() => {
      if (inbox?.kind === 'suggestion' && writable) {
        const notice = { message, undoable: true };
        inbox.settle({ id: path, kind: 'suggestion', title: name }, async () => {
          await writeSuggestion(path, action, token);
          return notice;
        }, notice);
      } else if (writable && !setQueue && (expanded || navigation.suggestionQueue)) {
        void previewStep(1, false, () => {
          void writeSuggestion(path, action, token).then(() => onManageAction({ message, undoable: true }),
            reason => onManageAction({ message: t.review.actionFailed(name, errorMessage(reason)), undoable: false, tone: 'error' }));
        });
      } else {
        void suggestion.write(() => writeSuggestion(path, action, token)).then(ok => { if (ok) onManageAction({ message, undoable: true }); });
      }
    });
  }
  function stamp(action: StampAction) {
    if (locked) return;
    void beforeWrite(() => {
      if (writable && reviewQueue && inbox && action !== 'in_review' && copy && asset) {
        const token = copy.revision, name = asset.name;
        const notice = { message: t.review.actionCompleted(actions[action], name), undoable: true };
        inbox.settle({ id: path, kind: 'review', title: name }, async () => {
          await api.patchAsset(path, { status: action }, token);
          return notice;
        }, notice);
      } else void editor.save(action);
    });
  }
  function accept() { if (!reviewQueue) { if (!disagreement) decideSuggestion('accept'); } else if (status === 'in_review') stamp('approved'); }
  function dismiss() { if (!reviewQueue) decideSuggestion('dismiss'); else if (status === 'in_review') stamp('rejected'); }
  useLayoutEffect(() => {
    setGate({ dirty: editor.dirty, pending, saveFailed: !!blockedAction });
  }, [editor.dirty, pending, blockedAction, setGate]);
  useLayoutEffect(() => {
    keys.current = {
      step: (direction, queue) => { void beforeWrite(() => void previewStep(direction, queue)); },
      accept, dismiss, close: requestLeave, beforeWrite,
    };
    return () => { keys.current = null; };
  });
  const guardEdits = editor.dirty;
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
      if (advancing.current || !move.hashChange || !move.cancelable) return;
      const hash = new URL(move.destination.url).hash;
      if (!leavingFile(hash)) return;
      event.preventDefault();
      keys.current?.close(() => {
        if (move.navigationType === 'traverse') navigation?.traverseTo(move.destination.key);
        else if (move.navigationType === 'replace') window.location.replace(hash);
        else window.location.hash = hash;
      });
    };
    const protectLink = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
      if (!anchor || !leavingFile(anchor.hash) || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || anchor.target === '_blank') return;
      event.preventDefault(); event.stopPropagation();
      keys.current?.close(() => { window.location.hash = anchor.hash; });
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
  }, [guardEdits, path, routeAtRender, quickLook, setPage, keys]);
  const changed = asset?.content_changed === true;
  const status = changed ? 'in_review' : copy?.status ?? asset?.status;
  useCommandSection(setPage || expanded ? null : {
    title: t.review.filePage,
    shortcuts: [
      ...reviewQueue ? status === 'in_review' ? [{ keys: ['Enter'], label: t.review.approve }, { keys: ['X'], label: t.review.sendBack }] : []
        : navigation.suggestionQueue && asset?.suggestion ? [...disagreement ? [] : [{ keys: ['Enter'], label: t.review.acceptClassificationSuggestion }], { keys: ['X'], label: t.review.ignoreClassificationSuggestion }] : [],
      { keys: ['Esc'], label: t.review.closeFilePage },
    ],
  }, sectionLevel.panel, heading);
  const stamped = editor.stamp && editor.stamp.action === status ? editor.stamp : null;
  const saveFields = () => {
    if (blockedAction) void beforeWrite(blockedAction === true ? undefined : blockedAction);
    else void editor.save('fields');
  };
  const feedback = <ReviewFeedback editor={editor} reviewFields={reviewFields}
    discard={blockedAction ? discardAndContinue : undefined} continues={typeof blockedAction === 'function'}
    retry={blockedAction ? saveFields : undefined} />;
  async function createCategory(label: string, parent: string | null) {
    if (!(await beforeWrite())) throw new UserFacingError(t.review.reviewDetailsWereNotSaved);
    await requireProjectConfig(meta, t.review.addCategory);
    const { revision } = await api.planned();
    const { item } = await api.createAssetCategory({ label, parent }, revision);
    onManageAction({ message: t.review.categoryCreated(label), undoable: true, affectsItem: false,
      rehomeTarget: { id: item.id, label, sources: [parent ?? UNCATEGORIZED] } });
    return item.id;
  }
  const classification = (compact: boolean) => asset && copy && <ReviewClassification asset={asset}
    openSet={id => requestLeave(() => onOpenSet(id))}
    nodes={categories} disagreement={disagreement} maxLeaf={maxLeaf}
    compact={compact} acceptKey={!setQueue && !reviewQueue && (compact || navigation.suggestionQueue)}
    actionRail={compact && !setQueue && !reviewQueue ? actionRail : null}
    disabled={compact ? locked : drawerLocked} taxonomyReady={taxonomyReady} writing={suggestion.writing} error={suggestion.error}
    accept={() => decideSuggestion('accept')} dismiss={() => decideSuggestion('dismiss')} choose={category => decideSuggestion({ category })} rebuild={rebuildCategory}
    createCategory={createCategory} />;
  const showDecisions = reviewQueue && status === 'in_review';
  const reviewDecisions = (inWorkbench: boolean) => showDecisions && <div className="suggestion-actions review-queue-actions">
    <Button className="primary" disabled={inWorkbench ? locked : drawerLocked} onClick={() => stamp('approved')} aria-keyshortcuts="Enter"><Check size={16} />{t.review.approve} <kbd>Enter</kbd></Button>
    <Button className="quiet" disabled={inWorkbench ? locked : drawerLocked} onClick={() => stamp('rejected')} aria-keyshortcuts="X">{t.review.sendBack} <kbd>X</kbd></Button>
  </div>;
  const reviewDetails = (inWorkbench: boolean) => copy && <ReviewMore automatic={hasReviewDetails(copy.status, copy.base)}
    reveal={!!blockedAction || !!editor.conflict || editor.notice?.kind === 'failed' || editor.notice?.kind === 'readonly'}>
    <div className="review-sheet" data-review="sheet">
      {agreement && <p className="review-agreement">{t.review.modelAgreement(categoryPath(indexCategories(categories), agreement.category),
        agreement.judged_at ? <time key="time" dateTime={agreement.judged_at}>{fullDate.format(new Date(agreement.judged_at))}</time> : null)}</p>}
      <section className="review-states" aria-label={t.review.reviewStatus}>
        <div className="review-section-head"><h3>{t.review.reviewStatus}</h3>
          <Tag className={status === 'approved' ? 'tag-good' : status === 'rejected' ? 'tag-alert' : 'tag-warm'}>{changed ? changedContentLabel : statuses[copy.status]}</Tag>
        </div>
        <SlidingSelection look="chip" className="review-status-actions" role="group" aria-label={t.review.changeReviewStatus}>
          {stampActions.filter(action => !showDecisions || (action !== 'approved' && action !== 'rejected')).map(action => {
            const Icon = stampIcons[action];
            return <Button data-review={action} data-tone={action} key={action} className={`review-action action-${action}`} disabled={inWorkbench ? locked : drawerLocked}
              aria-pressed={status === action} onClick={() => stamp(action)}><Icon size={14} aria-hidden="true" />{actions[action]}</Button>;
          })}
        </SlidingSelection>
      </section>
      {copy.base.cleanup !== 'to_clean' && <label className="review-check"><input type="checkbox" checked={copy.draft.cleanup === 'to_archive'} disabled={editor.locked || (inWorkbench ? locked : drawerLocked)}
        onChange={event => editor.edit({ ...copy.draft, cleanup: event.target.checked ? 'to_archive' : null }, copy.tagInput, true)} />{t.review.markForArchiving}</label>}
      <ReviewFields fields={copy.draft} tagInput={copy.tagInput} reviewFields={reviewFields}
        disabled={editor.locked || (inWorkbench ? locked : drawerLocked)} edit={editor.edit} save={editor.flush} />
      {feedback}
    </div>
  </ReviewMore>;
  const showClassification = !inbox?.round || !reviewQueue;
  const compareAtTop = !!opinionRail && !!disagreement && !setQueue && showClassification;
  const comparison = compareAtTop && createPortal(classification(true), opinionRail);
  const inspector = rail && createPortal(<>
    {showClassification && !compareAtTop && classification(true)}
    {asset && <AssetTags item={asset} />}
    <AccessNote meta={meta} data-review="read-only" />
    {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
    {reviewDetails(true)}
    {asset && <details className="review-more"><summary>{t.review.usedIn} <span>{number.format(asset.inbound)}</span><ChevronDown size={16} aria-hidden="true" /></summary>
      <div className="panel-section" data-review="refs"><RefSection direction="inbound" refs={asset.refs} /></div>
    </details>}
    {asset && expanded && <PluginPanels path={path} mount="review_drawer" />}
    {actionRail && showDecisions && createPortal(reviewDecisions(true), actionRail)}
    {(transitionError || stepError) && <p className="review-step-error" role="alert">{t.review.nearbyLoadFailed(transitionError || stepError)}
      <Button onClick={() => { if (transitionError) retryTransition(); else { setStepError(''); navigation.retry(); } }}>{t.review.reload}</Button></p>}
  </>, rail);
  if (setPage || quickLook) return <>{comparison}{inspector}</>;
  return <div onKeyDown={handleKeys}>
    <div ref={heading} tabIndex={-1}><PanelHeading kicker={t.review.collectionFilesAssets} onClose={() => requestLeave()}>{asset
      ? <InlineName target={{ kind: 'asset', path: asset.path }} name={asset.name} revision={copy?.revision ?? observed?.revision ?? null}
          writable={writable && !drawerLocked && !expanded && !asset.linked} beforeWrite={beforeWrite} onNotice={onManageAction} onBusy={setActing} />
      : path.split('/').at(-1)}</PanelHeading></div>
    <code className="panel-path">{path}</code>
    {reviewDecisions(false)}
    {stepError && <p className="review-step-error" role="alert">{t.review.nearbyLoadFailed(stepError)}</p>}
    {!expanded && <AccessNote meta={meta} data-review="read-only" />}
    {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
    {asset ? <ReviewMedia asset={asset} stamp={stamped} expanded={expanded}
      open={() => { if (!editor.pending && !suggestion.writing) onExpand(true); }} /> : fallback}
    {asset && <ObjectActions target={{ kind: 'asset', item: asset }} revision={copy?.revision ?? null} writable={writable}
      blocked={drawerLocked ? t.review.waitForTheCurrentOperationTo : undefined} shortcuts={!moveShortcutBlocked && !expanded} beforeWrite={beforeWrite}
      onNotice={onManageAction} onBusy={setActing} onOpenSet={id => requestLeave(() => onOpenSet(id))} onReview={() => onExpand(true)}
      beforeChange={async (kind, dissolves) => kind === 'discard'
        ? (await navigation.find(1).catch(() => null)) ?? onClose
        : kind === 'remove' ? afterMemberRemoval(navigation, dissolves, onDetach, onClose)
        : kind === 'move' && inbox?.kind === 'suggestion' ? inbox.afterDecision() : null}
      detach={(kind, _dissolves, write) => {
        if (kind !== 'move' || inbox?.kind !== 'suggestion') return false;
        inbox.settle({ id: path, kind: 'suggestion', title: asset.name }, write);
        return true;
      }} />}
    {asset && <AssetTags item={asset} />}
    {classification(false)}{comparison}{inspector}
    {copy && <>
      <SlidingSelection look="underline" className="panel-tabs" role="tablist" aria-label={t.review.assetView}>
        {tabs.map(id => <button type="button" role="tab" data-review={`tab-${id}`} key={id} className={tab === id ? 'active' : ''} aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{id === 'review' ? t.review.reviewDetails : <>{t.review.usedIn}<span>{asset ? number.format(asset.inbound) : '—'}</span></>}</button>)}
      </SlidingSelection>
      <div ref={tabContent} role="tabpanel" data-source-tab={tab}>
        {tab === 'review' ? reviewDetails(false) : asset && <div className="panel-section" data-review="refs">
          <RefSection direction="inbound" refs={asset.refs} />
        </div>}
      </div>
    </>}
    {asset && !expanded && <PluginPanels path={path} mount="review_drawer" />}
  </div>;
}
