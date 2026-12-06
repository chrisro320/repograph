import { useCallback, useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { Button, Empty, Loading, Panel, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { maturityLabels } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { number } from '../../shared/format';
import type { ReviewQueue } from '../../shared/reviewNavigation';
import { isTypingTarget } from '../../shared/shortcuts';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { docTitle, proposal } from './inboxItems';
import type { Decision } from './inboxItems';

export function InboxDocPanel({ path, categories, disabled, onDecide, onClose, receipt, round, onUndo }: {
  path: string; categories: CategoryIndex; disabled: boolean; onDecide: (action: Decision) => void; onClose: () => void; receipt: ReactNode;
  round?: ReviewQueue; onUndo?: () => void;
}) {
  const { resource, retry } = useRead('doc', [path]);
  const doc = resource.state === 'ready' ? resource.data : null;
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const progress = round?.round;
  const complete = !!round && round.remaining === 0;
  useEffect(() => {
    head.current?.focus({ preventScroll: true });
    if (body.current) body.current.scrollTop = 0;
  }, [path]);
  useEffect(() => {
    if (!disabled && document.activeElement === document.body) head.current?.focus({ preventScroll: true });
  }, [disabled]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (round && onUndo && !disabled && !event.repeat && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault(); onUndo(); return;
    }
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('.inbox-doc-actions')) event.preventDefault();
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || isTypingTarget(event.target) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (!disabled && round && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && event.target instanceof Element && !event.target.closest('.inbox-doc-body')) {
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      event.preventDefault();
      if (direction < 0 ? round.previous : round.next) void round.find(direction).then(go => go?.());
      return;
    }
    if (disabled || complete || !doc?.suggestion) return;
    if (event.key.toLowerCase() === 'x') { event.preventDefault(); onDecide('dismiss'); }
    if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('a, button, summary'))) {
      event.preventDefault(); onDecide('accept');
    }
  }
  const documentHref = useCallback((target: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(target) ? href('docs', { path: target, heading }) : href('tree', { path: target, heading }), []);
  return <Panel className="inbox-doc" label="文件建議">
    <div className="inbox-doc-layout" onKeyDown={keys}>
      <div className="inbox-doc-head" ref={head} tabIndex={-1}>
        <PanelHeading kicker="待處理收件匣 / 文件建議" onClose={onClose}>{doc ? docTitle(doc) : path.split('/').at(-1)}</PanelHeading>
        <code className="panel-path">{path}</code>
      </div>
      {round && progress && <div className="inbox-doc-progress"><span>第 {number.format(round.position ?? 1)}／{number.format(progress.total)} · 剩 {number.format(round.remaining)} 筆</span>
        <Button className="quiet" aria-label="上一份文件" disabled={disabled || !round.previous} onClick={() => void round.find(-1).then(go => go?.())}><ChevronLeft size={15} /></Button>
        <Button className="quiet" aria-label="下一份文件" disabled={disabled || !round.next} onClick={() => void round.find(1).then(go => go?.())}><ChevronRight size={15} /></Button>
      </div>}
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !doc ? <Loading>讀取文件…</Loading> : <>
      {doc.suggestion ? <section className="inbox-doc-suggestion" aria-label="待確認建議">
        <dl className="review-comparison"><div><dt>目前</dt><dd>{categoryPath(categories, doc.category)} · {doc.maturity ? maturityLabels[doc.maturity] : '未標記成熟度'}</dd></div>
          <div><dt>建議</dt><dd>{proposal(doc.suggestion, categories)}</dd></div></dl>
        {doc.suggestion.reason && <p>{doc.suggestion.reason}</p>}
      </section> : <p className="inbox-doc-settled">這份文件已沒有待確認建議。</p>}
      <div className="inbox-doc-body" ref={body} tabIndex={0} aria-label="文件內文">{/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} />
        : <Empty title="這份文件沒有內文" />}</div>
      <footer className="inbox-doc-actions">
        {complete && progress ? <><strong role="status"><Check size={15} />這一輪審完了</strong>
          {progress.nextLabel ? <Button className="primary" disabled={progress.starting || disabled} onClick={progress.startNext}>{progress.nextLabel}<ArrowRight size={15} /></Button>
            : <Button onClick={onClose}>返回收件匣</Button>}</> : doc.suggestion && <>
          <Button className="primary" disabled={disabled} aria-keyshortcuts="Enter" onClick={() => onDecide('accept')}><Check size={14} />接受建議 <kbd>Enter</kbd></Button>
          <Button className="quiet" disabled={disabled} aria-keyshortcuts="X" onClick={() => onDecide('dismiss')}>忽略 <kbd>X</kbd></Button>
        </>}
        <a href={href('docs', { path })}>在文件閱覽開啟<ArrowUpRight size={13} aria-hidden="true" /></a>
      </footer>
      <div className="inbox-receipt">{receipt}</div>
    </>}
    </div>
  </Panel>;
}
