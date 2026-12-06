import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { TaxNode } from '@contract';
import { Archive, Check, ChevronDown, FilePenLine, ListChecks, RotateCcw } from 'lucide-react';
import type { PreviewTarget } from '../../api';
import { errorMessage, useMeta, useRead, useReview } from '../../api/hooks';
import { Button, Dialog, Loading, Panel, PanelHeading, Tag } from '../../design/ui';
import { href, parseHash } from '../../routes';
import { changedContentLabel, statuses } from '../../shared/format';
import { RefSection } from '../../shared/RefSection';
import type { FileReviewProps } from '../../shared/reviewNavigation';
import { AssetTags } from '../../shared/SetIdentity';
import { isMoveShortcut } from '../../shared/shortcuts';
import { categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { actions, hasReviewDetails } from './catalog';
import type { Snapshot, StampAction } from './catalog';
import { ReviewBasket } from './ReviewBasket';
import { ReviewFeedback } from './ReviewFeedback';
import { ReviewFields } from './ReviewFields';
import { ReviewMedia } from './ReviewMedia';
import { ReviewWorkbench } from './ReviewWorkbench';
import { usePreviewFrame } from './previewFrame';
import { ReviewClassification, useReviewSuggestion } from './ReviewSuggestion';
import { useReviewEditor } from './useReviewEditor';
import './review.css';

interface ReviewKeys { step: (direction: -1 | 1) => void; accept: () => void }
interface EditorGate { dirty: boolean; pending: boolean }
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
    <summary>更多 <ChevronDown size={15} aria-hidden="true" /></summary>
    {children}
  </details>;
}

export function ReviewDrawer(props: FileReviewProps & { previewTarget?: PreviewTarget;
  PreviewAction?: ComponentType<{ target: PreviewTarget; image: boolean; mtime?: string; prominent?: boolean }> }) {
  const { path, expanded, previewTarget, PreviewAction, ...contentProps } = props;
  const { resource, retry } = useReview(path);
  const snapshot = resource.state === 'ready' ? resource.data : null;
  const frame = usePreviewFrame(expanded, snapshot);
  const observed = expanded ? frame?.snapshot ?? snapshot : snapshot;
  const shownPath = observed?.asset.path ?? path;
  const fallback = resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取素材…</Loading>;
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [gate, setGate] = useState<EditorGate>({ dirty: false, pending: false });
  const keys = useRef<ReviewKeys | null>(null);
  const transitioning = expanded && (!frame || frame.snapshot !== snapshot || shownPath !== path);
  const asset = observed?.asset;
  const [previousTarget, setPreviousTarget] = useState(previewTarget);
  if (shownPath === path && previousTarget !== previewTarget) setPreviousTarget(previewTarget);
  const target = shownPath === path ? previewTarget : previousTarget;
  const previewAction = asset?.kind === 'image' && target?.path === asset.path && PreviewAction
    ? <PreviewAction key={asset.path} target={target} image mtime={asset.mtime} prominent={!expanded} /> : null;
  return <><ReviewDrawerContent key={shownPath} {...contentProps} expanded={expanded} path={shownPath} observed={observed} fallback={fallback}
    rail={rail} keys={keys} setGate={setGate} transitioning={transitioning} previewAction={!expanded && previewAction}
    transitionError={frame && resource.state === 'error' ? errorMessage(resource.error) : ''} retryTransition={retry} />
    {expanded && <ReviewWorkbench asset={observed?.asset} original={frame?.original?.image} fallback={fallback} transitioning={transitioning}
      pending={gate.pending} dirty={gate.dirty} onClose={() => props.onExpand(false)}
      step={direction => keys.current?.step(direction)} accept={() => keys.current?.accept()} inspector={setRail}
      navigation={props.navigation} onManageAction={props.onManageAction} writable={props.writable}
      notice={props.notice} undoing={props.undoing} onUndo={props.onUndo}
      previewAction={previewAction} />}</>;
}

function ReviewDrawerContent({ path, writable, expanded, setPage, onExpand, navigation, onClose, onOpenSet, onSaved, moveShortcutBlocked, onManageAction, undoing,
  observed, fallback, rail, keys, setGate, transitioning, transitionError, retryTransition, previewAction }: FileReviewProps & {
    observed: Snapshot | null; fallback: ReactNode; previewAction: ReactNode; rail: HTMLDivElement | null; keys: RefObject<ReviewKeys | null>; setGate: (gate: EditorGate) => void;
    transitioning: boolean; transitionError: string; retryTransition: () => void;
  }) {
  const { meta } = useMeta();
  const { resource: taxonomy, retry: retryTaxonomy } = useRead('taxonomy', []);
  const categories = taxonomy.state === 'ready' ? taxonomy.data.assets : emptyTaxonomy;
  const maxLeaf = taxonomy.state === 'ready' ? taxonomy.data.max_leaf : null;
  const reviewFields = meta?.review_fields ?? [];
  const asset = observed?.asset;
  const editor = useReviewEditor(path, observed, writable, reviewFields, onSaved);
  const { copy } = editor;
  const suggestion = useReviewSuggestion(path, copy?.revision);
  const previewBusy = useRef(false);
  const [stepping, setStepping] = useState(false);
  const [stepError, setStepError] = useState('');
  const [moveOpenSignal, setMoveOpenSignal] = useState(0);
  const locked = editor.locked || suggestion.writing || stepping || transitioning;
  const categoryLocked = locked || taxonomy.state !== 'ready';
  const canAccept = !!asset?.suggestion && !categoryLocked && !editor.dirty;
  const taxonomyEditable = !!meta?.taxonomy_editable;
  const [tab, setTab] = useState<(typeof tabs)[number]>('review');
  const [question, setQuestion] = useState<'close' | 'busy' | null>(null);
  const closeTarget = useRef<HTMLElement | null>(null);
  const leave = useRef(onClose);
  const discarding = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const origin = document.activeElement;
    if (!document.querySelector('dialog[open]')) heading.current?.focus({ preventScroll: true });
    return () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); };
  }, [path]);
  useEffect(() => {
    if (!expanded && !editor.pending && !suggestion.writing && !undoing && document.activeElement === document.body && !document.querySelector('dialog[open]')) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [expanded, editor.pending, suggestion.writing, undoing]);
  useEffect(() => {
    if (moveShortcutBlocked || categoryLocked || (asset?.suggestion && editor.dirty)) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isMoveShortcut(event)) return;
      event.preventDefault();
      setMoveOpenSignal(count => count + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moveShortcutBlocked, categoryLocked, asset?.suggestion, editor.dirty]);
  function requestLeave(action = onClose) {
    if (editor.pending || suggestion.writing || editor.dirty) {
      closeTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      leave.current = action;
      setQuestion(editor.pending || suggestion.writing ? 'busy' : 'close');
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
    if (event.key === ' ' && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey &&
        !event.altKey && !event.shiftKey && !(event.target as HTMLElement).closest('dialog, a, button, input, select, textarea, summary, [contenteditable], audio, video')) {
      event.preventDefault(); onExpand(true);
    }
    if (event.key === 'Enter' && navigation.suggestionQueue && !expanded && !event.repeat && !event.nativeEvent.isComposing &&
        !(event.target as HTMLElement).closest('dialog, a, button, input, select, textarea, summary, [contenteditable]')) {
      event.preventDefault(); accept();
    }
  }
  async function previewStep(direction: -1 | 1, decision?: 'accept' | 'dismiss') {
    if (previewBusy.current || editor.pending || suggestion.writing || editor.dirty) return;
    previewBusy.current = true;
    setStepError('');
    const snapshot = window.location.hash;
    try {
      const mayStep = direction === -1 ? navigation.previous : navigation.next;
      if (mayStep) setStepping(true);
      const go = mayStep ? await navigation.find(direction) : null;
      setStepping(false);
      if (window.location.hash === snapshot && (!decision || await suggestion.write(decision))) go?.();
    } catch (error) {
      setStepError(errorMessage(error));
    } finally {
      previewBusy.current = false;
      setStepping(false);
    }
  }
  const accept = () => {
    if (!canAccept) return;
    if (expanded || navigation.suggestionQueue) void previewStep(1, 'accept'); else void suggestion.write('accept');
  };
  const pending = editor.pending || suggestion.writing || stepping;
  useLayoutEffect(() => { setGate({ dirty: editor.dirty, pending }); }, [editor.dirty, pending, setGate]);
  useLayoutEffect(() => {
    keys.current = { step: direction => { void previewStep(direction); }, accept };
    return () => { keys.current = null; };
  });
  const guardEdits = editor.dirty || editor.pending || suggestion.writing;
  useEffect(() => {
    if (!guardEdits) return;
    const navigation = (window as Window & { navigation?: DossierNavigation }).navigation;
    const leavingFile = (hash: string) => {
      const next = parseHash(hash);
      return next.view !== 'assets' || next.params.get('path') !== path || next.params.get('set') !== parseHash(window.location.hash).params.get('set');
    };
    const navigate = (event: Event) => {
      const move = event as DossierNavigateEvent;
      if (discarding.current || !move.hashChange || !move.cancelable) return;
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
  }, [guardEdits, path, editor.pending, suggestion.writing]);
  const changed = asset?.content_changed === true;
  const status = changed ? 'in_review' : copy?.status ?? asset?.status;
  const stamped = editor.stamp && editor.stamp.action === status ? editor.stamp : null;
  const feedback = <ReviewFeedback editor={editor} reviewFields={reviewFields} />;
  const classification = asset && copy && <ReviewClassification asset={asset}
    category={copy.base.category ?? asset.category} openSet={id => requestLeave(() => onOpenSet(id))}
    stored={copy.base.category !== null || copy.draft.category !== null} nodes={categories} maxLeaf={maxLeaf}
    compact={expanded} acceptKey={expanded || navigation.suggestionQueue} disabled={categoryLocked} dirty={editor.dirty} writing={suggestion.writing} error={suggestion.error}
    taxonomyEditable={taxonomyEditable} openMoveSignal={moveOpenSignal}
    accept={accept} dismiss={() => {
      if (categoryLocked || editor.dirty) return;
      if (navigation.suggestionQueue) void previewStep(1, 'dismiss'); else void suggestion.write('dismiss');
    }}
    change={category => {
      if (categoryLocked) return;
      const label = category ? categoryPath(indexCategories(categories), category) : '未分類';
      if (!asset.suggestion) {
        void editor.save('category', category).then(() => {
          onManageAction?.({ message: `已將「${asset.name}」移至「${label}」`, undoable: true });
        });
      } else if (!editor.dirty) {
        void suggestion.write('replace', category).then(ok => {
          if (ok) onManageAction?.({ message: `已將「${asset.name}」移至「${label}」`, undoable: true });
        });
      }
    }}
    createAndMove={label => {
      if (categoryLocked || (asset.suggestion && editor.dirty)) return;
      const priorSource = asset.category ?? UNCATEGORIZED;
      void suggestion.createAndMove(label).then(createdId => {
        if (createdId) {
          onManageAction?.({
            message: `已建立「${label}」並移入「${asset.name}」`,
            undoable: true,
            rehomeTarget: { id: createdId, label, sources: [priorSource] },
          });
        }
      });
    }} />;
  const inspector = expanded && rail && createPortal(<>
    {asset && <AssetTags item={asset} />}{classification}{feedback}
    {(transitionError || stepError) && <p className="review-step-error" role="alert">無法載入相鄰素材：{transitionError || stepError}
      <Button onClick={() => { if (transitionError) retryTransition(); else { setStepError(''); navigation.retry(); } }}>重新載入</Button></p>}
  </>, rail);
  const questionDialog = question && <Dialog title={question === 'busy' ? '操作尚在進行' : '放棄未儲存的修改？'} open onClose={keepOpen}>
    <div className="review-close-question"><p>{question === 'busy' ? '請先確認操作結果，再關閉審閱面板。' : '離開後，不會將這份草稿寫入圖錄。'}</p>
      <div><Button onClick={keepOpen}>{question === 'busy' ? '返回審閱' : '繼續編輯'}</Button>
        {question === 'close' && <Button onClick={() => { discarding.current = true; setQuestion(null); leave.current(); }}>放棄並離開</Button>}</div>
    </div>
  </Dialog>;
  if (setPage) return <>{inspector}{questionDialog}</>;
  return <Panel className="asset-review" label="素材審閱">
    <div onKeyDown={handleKeys}>
      <div ref={heading} tabIndex={-1}><PanelHeading kicker="館藏檔案 / 素材" onClose={() => requestLeave()}>{asset?.name ?? path.split('/').at(-1)}</PanelHeading></div>
      <code className="panel-path">{path}</code>
      {editor.readOnly && !expanded && <p className="review-access" role="note" data-review="read-only">圖錄無法寫入：服務為唯讀，或圖錄路徑沒有寫入權限。仍可預覽素材與查看引用。</p>}
      {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
      {asset ? <ReviewMedia asset={asset} stamp={stamped} expanded={expanded} previewAction={previewAction}
        open={() => { if (!editor.pending && !suggestion.writing) onExpand(true); }} /> : fallback}
      {asset && !expanded && <AssetTags item={asset} />}
      {!expanded && classification}{inspector}
      {copy && <>
        {!expanded && feedback}
        <div className="panel-tabs" role="group" aria-label="素材檢視方式">
          {tabs.map(id => <button type="button" data-review={`tab-${id}`} key={id} className={tab === id ? 'active' : ''} aria-pressed={tab === id}
            onClick={() => setTab(id)}>{id === 'review' ? '審閱資料' : <>使用位置<span>{asset?.refs.length ?? '—'}</span></>}</button>)}
        </div>
        {tab === 'review' ? <ReviewMore automatic={hasReviewDetails(copy.status, copy.base)}>
          <div className="review-sheet" data-review="sheet">
            <section className="review-states" aria-label="審閱狀態">
              <div className="review-section-head"><h3>審閱狀態</h3>
                <Tag className={status === 'approved' ? 'tag-good' : status === 'rejected' ? 'tag-accent' : 'tag-warm'}>{changed ? changedContentLabel : statuses[copy.status]}</Tag>
              </div>
              <div className="review-status-actions">{stampActions.map(action => {
                const Icon = stampIcons[action];
                return <Button data-review={action} key={action} className={`review-action action-${action}`} disabled={locked}
                  aria-pressed={status === action} onClick={() => void editor.save(action)}><Icon size={14} aria-hidden="true" />{actions[action]}</Button>;
              })}</div>
            </section>
            <ReviewBasket value={copy.draft.cleanup} reason={editor.basketReason} disabled={locked}
              inBasket={copy.base.cleanup === 'to_clean'} readOnly={editor.readOnly} change={cleanup => {
                if (cleanup === 'to_clean' && copy.base.cleanup !== 'to_clean') void editor.save('basket');
                else editor.edit({ ...copy.draft, cleanup }, copy.tagInput);
              }} />
            <ReviewFields fields={copy.draft} tagInput={copy.tagInput} reviewFields={reviewFields}
              disabled={locked} dirty={editor.metadataDirty} edit={editor.edit} save={() => void editor.save('fields')} />
          </div>
        </ReviewMore> : asset && <div className="panel-section" data-review="refs">
          <RefSection direction="inbound" refs={asset.refs} sourceHref={ref => href('tree', { path: ref.from, line: ref.line })} />
        </div>}
      </>}
      {questionDialog}
    </div>
  </Panel>;
}
