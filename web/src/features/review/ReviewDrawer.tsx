import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { AssetMeta, TaxNode } from '@contract';
import { Archive, Check, ChevronDown, FilePenLine, ListChecks, RotateCcw } from 'lucide-react';
import { errorMessage, useMeta, useRead, useReview } from '../../api/hooks';
import { Button, Dialog, Loading, Panel, PanelHeading, Tag } from '../../design/ui';
import { href } from '../../routes';
import { changedContentLabel, statuses } from '../../shared/format';
import { RefSection } from '../../shared/RefSection';
import type { ManageNotice } from '../../shared/manageNotice';
import { isMoveShortcut } from '../../shared/shortcuts';
import { categoryPath, indexCategories, UNCATEGORIZED } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { actions, hasReviewDetails } from './catalog';
import type { Snapshot, StampAction } from './catalog';
import { ReviewBasket } from './ReviewBasket';
import { ReviewFeedback } from './ReviewFeedback';
import { ReviewFields } from './ReviewFields';
import { ReviewMedia } from './ReviewMedia';
import { usePreviewFrame } from './previewFrame';
import { ReviewClassification, useReviewSuggestion } from './ReviewSuggestion';
import { useReviewEditor } from './useReviewEditor';
import './review.css';

interface ReviewDrawerProps {
  path: string;
  writable: boolean;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  navigation: { previous: boolean; next: boolean; find: (direction: -1 | 1) => Promise<(() => void) | null>; retry: () => void };
  onClose: () => void;
  onOpenSet: (id: string) => void;
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void;
  moveShortcutBlocked?: boolean;
  onManageAction?: (notice: ManageNotice) => void;
}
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

export function ReviewDrawer(props: ReviewDrawerProps) {
  const { path, expanded } = props;
  const { resource, retry } = useReview(path);
  const snapshot = resource.state === 'ready' ? resource.data : null;
  const frame = usePreviewFrame(expanded, snapshot);
  const observed = expanded ? frame?.snapshot ?? null : snapshot;
  const shownPath = observed?.asset.path ?? path;
  const fallback = resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取素材…</Loading>;
  return <ReviewDrawerContent key={shownPath} {...props} path={shownPath} observed={observed} fallback={fallback}
    original={frame?.original?.image} transitioning={!!frame && observed !== snapshot}
    transitionError={frame && resource.state === 'error' ? errorMessage(resource.error) : ''} retryTransition={retry} />;
}

function ReviewDrawerContent({ path, writable, expanded, onExpand, navigation, onClose, onOpenSet, onSaved, moveShortcutBlocked, onManageAction,
  observed, fallback, original, transitioning, transitionError, retryTransition }: ReviewDrawerProps & {
    observed: Snapshot | null; fallback: ReactNode; original?: HTMLImageElement | null;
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
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const origin = document.activeElement;
    if (!heading.current?.closest('.asset-review')?.querySelector('dialog[open]')) heading.current?.focus();
    return () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); };
  }, [path]);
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
  }
  async function previewStep(direction: -1 | 1, accept = false) {
    if (previewBusy.current || editor.pending || suggestion.writing || editor.dirty) return;
    previewBusy.current = true;
    setStepError('');
    const snapshot = window.location.hash;
    try {
      // In a suggestion-filtered gallery a successful write removes this item and invalidates page offsets.
      // Resolve the next matching path before writing, then navigate only after the server accepts.
      const mayStep = direction === -1 ? navigation.previous : navigation.next;
      if (mayStep) setStepping(true);
      const go = mayStep ? await navigation.find(direction) : null;
      setStepping(false);
      if (window.location.hash === snapshot && (!accept || await suggestion.write('accept'))) go?.();
    } catch (error) {
      setStepError(errorMessage(error));
    } finally {
      previewBusy.current = false;
      setStepping(false);
    }
  }
  const accept = () => {
    if (!canAccept) return;
    if (expanded) void previewStep(1, true); else void suggestion.write('accept');
  };
  const changed = asset?.content_changed === true;
  const status = changed ? 'in_review' : copy?.status ?? asset?.status;
  const stamped = editor.stamp && editor.stamp.action === status ? editor.stamp : null;
  const feedback = <ReviewFeedback editor={editor} reviewFields={reviewFields} />;
  const classification = asset && copy && <ReviewClassification asset={asset}
    category={copy.base.category ?? asset.category} openSet={id => requestLeave(() => onOpenSet(id))}
    stored={copy.base.category !== null || copy.draft.category !== null} nodes={categories} maxLeaf={maxLeaf}
    compact={expanded} disabled={categoryLocked} dirty={editor.dirty} writing={suggestion.writing} error={suggestion.error}
    taxonomyEditable={taxonomyEditable} openMoveSignal={moveOpenSignal}
    accept={accept} dismiss={() => { if (!categoryLocked && !editor.dirty) void suggestion.write('dismiss'); }}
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
  return <Panel className="asset-review" label="素材審閱">
    <div onKeyDown={handleKeys}>
      <div ref={heading} tabIndex={-1}><PanelHeading kicker="工作台 / 素材審閱" onClose={() => requestLeave()}>{asset?.name ?? path.split('/').at(-1)}</PanelHeading></div>
      <code className="panel-path">{path}</code>
      {editor.readOnly && !expanded && <p className="review-access" role="note" data-review="read-only">圖錄無法寫入：服務為唯讀，或圖錄路徑沒有寫入權限。仍可預覽素材與查看引用。</p>}
      {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
      {asset || expanded ? <ReviewMedia path={path} asset={asset} stamp={stamped} expanded={expanded} onExpand={open => {
        if (!open && (editor.pending || suggestion.writing)) return;
        if (!open) setStepError('');
        onExpand(open);
      }} fallback={fallback} original={original} previous={navigation.previous} next={navigation.next}
        navigationLocked={editor.pending || suggestion.writing || stepping || editor.dirty}
        step={direction => void previewStep(direction)} accept={canAccept ? accept : undefined}
        classification={expanded && classification} feedback={expanded && feedback}
        readOnly={editor.readOnly} dirty={editor.dirty} stepping={stepping || transitioning}
        stepError={transitionError || stepError} retryStep={() => {
          if (transitionError) return retryTransition();
          setStepError('');
          navigation.retry();
        }} /> : fallback}
      {!expanded && classification}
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
      {question && <Dialog title={question === 'busy' ? '操作尚在進行' : '放棄未儲存的修改？'} open onClose={keepOpen}>
        <div className="review-close-question"><p>{question === 'busy' ? '請先確認操作結果，再關閉審閱面板。' : '關閉後，不會將這份草稿寫入圖錄。'}</p>
          <div><Button onClick={keepOpen}>{question === 'busy' ? '返回審閱' : '繼續編輯'}</Button>
            {question === 'close' && <Button onClick={() => leave.current()}>放棄並關閉</Button>}</div>
        </div>
      </Dialog>}
    </div>
  </Panel>;
}
