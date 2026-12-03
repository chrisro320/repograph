import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { AssetMeta, TaxNode } from '@contract';
import { Archive, Check, FilePenLine, ListChecks, RotateCcw } from 'lucide-react';
import { useMeta, useRead, useReview } from '../../api/hooks';
import { Button, Dialog, Loading, Panel, PanelHeading, Tag } from '../../design/ui';
import { href } from '../../routes';
import { statuses } from '../../shared/format';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { RefSection } from '../../shared/RefSection';
import { Failure } from '../../shared/ui';
import { actions } from './catalog';
import type { StampAction } from './catalog';
import { ReviewBasket } from './ReviewBasket';
import { ReviewFeedback } from './ReviewFeedback';
import { ReviewFields } from './ReviewFields';
import { ReviewMedia } from './ReviewMedia';
import { ReviewSuggestion } from './ReviewSuggestion';
import { useReviewEditor } from './useReviewEditor';
import './review.css';

interface ReviewDrawerProps {
  path: string;
  writable: boolean;
  onClose: () => void;
  onSaved: (path: string, meta: AssetMeta, revision: string, stamped: boolean) => void;
}

const stampIcons = { approved: Check, rejected: RotateCcw, archived: Archive, in_review: ListChecks, draft: FilePenLine };
const stampActions = Object.keys(actions) as StampAction[];
const tabs = ['review', 'refs'] as const;
const emptyTaxonomy: TaxNode[] = [];
const categorySources = { rule: '依規則判定', agent: 'Agent 建議已接受', human: '人工設定' };

export function ReviewDrawer({ path, writable, onClose, onSaved }: ReviewDrawerProps) {
  const { resource, retry } = useReview(path);
  const { meta } = useMeta();
  const { resource: taxonomy, retry: retryTaxonomy } = useRead('taxonomy', []);
  const categories = taxonomy.state === 'ready' ? taxonomy.data.assets : emptyTaxonomy;
  const maxLeaf = taxonomy.state === 'ready' ? taxonomy.data.max_leaf : null;
  const reviewFields = meta?.review_fields ?? [];
  const observed = resource.state === 'ready' ? resource.data : null;
  const asset = observed?.asset;
  const editor = useReviewEditor(path, observed, writable, reviewFields, onSaved);
  const { copy } = editor;
  const [suggestionWriting, setSuggestionWriting] = useState(false);
  const locked = editor.locked || suggestionWriting;
  const [tab, setTab] = useState<(typeof tabs)[number]>('review');
  const [question, setQuestion] = useState<'close' | 'busy' | null>(null);
  const closeTarget = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const origin = document.activeElement;
    heading.current?.focus();
    return () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); };
  }, [path]);
  function requestClose() {
    if (editor.pending || suggestionWriting || editor.dirty) {
      closeTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuestion(editor.pending || suggestionWriting ? 'busy' : 'close');
    } else onClose();
  }
  function keepOpen() {
    setQuestion(null);
    requestAnimationFrame(() => closeTarget.current?.focus({ preventScroll: true }));
  }
  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && !(event.target as HTMLElement).closest('dialog')) {
      event.preventDefault();
      requestClose();
    }
  }
  const status = copy?.status ?? asset?.status;
  const stamped = editor.stamp && editor.stamp.action === status ? editor.stamp : null;
  return <Panel className="asset-review" label="素材審閱">
    <div onKeyDown={handleKeys}>
      <div ref={heading} tabIndex={-1}><PanelHeading kicker="工作台 / 素材審閱" onClose={requestClose}>{asset?.name ?? path.split('/').at(-1)}</PanelHeading></div>
      <code className="panel-path">{path}</code>
      {asset && <p className="review-classification">類別 · {categoryPath(indexCategories(categories), asset.category)}
        {asset.category_source && <span> · {categorySources[asset.category_source]}</span>}
        {asset.category_unknown && <span role="note"> · 已不在目前的類別樹</span>}</p>}
      {editor.readOnly && <p className="review-access" role="note" data-review="read-only">圖錄無法寫入：服務為唯讀，或圖錄路徑沒有寫入權限。仍可預覽素材與查看引用。</p>}
      {resource.state === 'loading' && <Loading>讀取素材…</Loading>}
      {resource.state === 'error' && <Failure error={resource.error} retry={retry} />}
      {taxonomy.state === 'error' && <Failure error={taxonomy.error} retry={retryTaxonomy} />}
      {copy && <>
        {asset && <ReviewMedia asset={asset} stamp={stamped} />}
        {asset?.suggestion && <ReviewSuggestion path={path} revision={copy.revision} suggestion={asset.suggestion} nodes={categories} maxLeaf={maxLeaf}
          disabled={editor.locked} dirty={editor.dirty} writing={suggestionWriting} setWriting={setSuggestionWriting} />}
        {/* Cleanup sits above the tabs: it is reachable while checking 使用位置, not only from the review form. */}
        <ReviewBasket reason={editor.basketReason} disabled={locked} inBasket={copy.base.cleanup === 'to_clean'} readOnly={editor.readOnly} add={() => void editor.save('basket')} />
        <div className="panel-tabs" role="group" aria-label="素材檢視方式">
          {tabs.map(id => <button type="button" data-review={`tab-${id}`} key={id} className={tab === id ? 'active' : ''} aria-pressed={tab === id}
            onClick={() => setTab(id)}>{id === 'review' ? '審閱資料' : <>使用位置<span>{asset?.refs.length ?? '—'}</span></>}</button>)}
        </div>
        <ReviewFeedback editor={editor} reviewFields={reviewFields} />
        {tab === 'review' ? <div className="review-sheet" data-review="sheet">
          <section className="review-states" aria-label="審閱狀態">
            <div className="review-section-head"><h3>審閱狀態</h3>
              <Tag className={status === 'approved' ? 'tag-good' : status === 'rejected' ? 'tag-accent' : 'tag-warm'}>{statuses[copy.status]}</Tag>
            </div>
            <div className="review-status-actions">{stampActions.map(action => {
              const Icon = stampIcons[action];
              return <Button data-review={action} key={action} className={`review-action action-${action}`} disabled={locked}
                aria-pressed={copy.status === action} onClick={() => void editor.save(action)}><Icon size={14} aria-hidden="true" />{actions[action]}</Button>;
            })}</div>
          </section>
          <ReviewFields fields={copy.draft} tagInput={copy.tagInput} inferredCategory={asset?.category_source === 'rule' ? asset.category : null}
            storedCategory={copy.base.category}
            categories={categories} maxLeaf={maxLeaf} reviewFields={reviewFields} inBasket={copy.base.cleanup === 'to_clean'}
            disabled={locked} dirty={editor.dirty} edit={editor.edit} save={() => void editor.save('fields')} />
        </div> : asset && <div className="panel-section" data-review="refs">
          <RefSection direction="inbound" refs={asset.refs} sourceHref={ref => href('tree', { path: ref.from, line: ref.line })} />
        </div>}
      </>}
      {question && <Dialog title={question === 'busy' ? '操作尚在進行' : '放棄未儲存的修改？'} open onClose={keepOpen}>
        <div className="review-close-question"><p>{question === 'busy' ? '請先確認操作結果，再關閉審閱面板。' : '關閉後，不會將這份草稿寫入圖錄。'}</p>
          <div><Button onClick={keepOpen}>{question === 'busy' ? '返回審閱' : '繼續編輯'}</Button>
            {question === 'close' && <Button onClick={onClose}>放棄並關閉</Button>}</div>
        </div>
      </Dialog>}
    </div>
  </Panel>;
}
