import { useCallback, useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { Button, Empty, Loading, Panel, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { maturityLabels } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { isTypingTarget } from '../../shared/shortcuts';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { docTitle, proposal } from './inboxItems';
import type { Decision } from './inboxItems';

export function InboxDocPanel({ path, categories, disabled, onDecide, onClose, receipt }: {
  path: string; categories: CategoryIndex; disabled: boolean; onDecide: (action: Decision) => void; onClose: () => void; receipt: ReactNode;
}) {
  const { resource, retry } = useRead('doc', [path]);
  const doc = resource.state === 'ready' ? resource.data : null;
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, [path]);
  useEffect(() => {
    if (!disabled && document.activeElement === document.body) head.current?.focus({ preventScroll: true });
  }, [disabled]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('.inbox-doc-actions')) event.preventDefault();
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || isTypingTarget(event.target) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (disabled || !doc?.suggestion) return;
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
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !doc ? <Loading>讀取文件…</Loading> : <>
      {doc.suggestion ? <section className="inbox-doc-suggestion" aria-label="待確認建議">
        <dl className="review-comparison"><div><dt>目前</dt><dd>{categoryPath(categories, doc.category)} · {doc.maturity ? maturityLabels[doc.maturity] : '未標記成熟度'}</dd></div>
          <div><dt>建議</dt><dd>{proposal(doc.suggestion, categories)}</dd></div></dl>
        {doc.suggestion.reason && <p>{doc.suggestion.reason}</p>}
      </section> : <p className="inbox-doc-settled">這份文件已沒有待確認建議。</p>}
      <div className="inbox-doc-body" tabIndex={0} aria-label="文件內文">{/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} />
        : <Empty title="這份文件沒有內文" />}</div>
      <footer className="inbox-doc-actions">
        {doc.suggestion && <>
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
