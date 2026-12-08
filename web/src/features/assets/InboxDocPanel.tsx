import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { useHeld, useRead } from '../../api/hooks';
import { switchIn } from '../../design/motion';
import { Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { maturityLabels } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { number } from '../../shared/format';
import type { ReviewQueue } from '../../shared/reviewNavigation';
import { shortcutLabel, usesFieldKey } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { docTitle, proposal } from './inboxItems';
import type { Decision } from './inboxItems';

export function InboxDocPanel({ path, position, categories, disabled, onDecide, onClose, receipt, round, onUndo }: {
  path: string; position: number | null; categories: CategoryIndex; disabled: boolean; onDecide: (action: Decision) => void; onClose: () => void; receipt: ReactNode;
  round?: ReviewQueue; onUndo?: () => void;
}) {
  const { resource, retry } = useRead('doc', [path]);
  const held = useHeld(resource.state === 'ready' ? { state: 'ready', data: { doc: resource.data, position } } : resource);
  const displayed = held.state === 'ready' ? held.data : null;
  const doc = displayed?.doc;
  const displayedPath = doc?.path;
  const shownPath = displayedPath ?? path;
  const shownPosition = displayed ? displayed.position : position;
  const transitioning = shownPath !== path;
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef<{ path: string; position: number | null }>(null);
  const stepMotion = useRef(0);
  useLayoutEffect(() => {
    if (!displayedPath || !body.current) return;
    const previous = shown.current;
    shown.current = { path: displayedPath, position: shownPosition };
    if (previous?.path === displayedPath) return;
    body.current.scrollTop = 0;
    if (previous) switchIn(body.current, shownPosition !== null && previous.position !== null
      ? Math.sign(shownPosition - previous.position) : stepMotion.current);
    stepMotion.current = 0;
  }, [displayedPath, shownPosition]);
  const progress = round?.round;
  const complete = !!round && round.remaining === 0;
  useEffect(() => {
    head.current?.focus({ preventScroll: true });
  }, [shownPath]);
  useEffect(() => {
    if (!disabled && document.activeElement === document.body) head.current?.focus({ preventScroll: true });
  }, [disabled]);
  function step(direction: -1 | 1) {
    void round?.find(direction).then(go => {
      if (!go) return;
      const origin = window.location.hash;
      go();
      if (window.location.hash !== origin) stepMotion.current = direction;
    });
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || usesFieldKey(event)) return;
    if (round && onUndo && !disabled && !event.repeat && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault(); onUndo(); return;
    }
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('.inbox-doc-actions')) event.preventDefault();
    if (event.defaultPrevented || event.repeat ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (!disabled && round && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && event.target instanceof Element && !event.target.closest('.inbox-doc-body')) {
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      event.preventDefault();
      if (direction < 0 ? round.previous : round.next) step(direction);
      return;
    }
    if (disabled || transitioning || complete || !doc?.suggestion) return;
    if (event.key.toLowerCase() === 'x') { event.preventDefault(); onDecide('dismiss'); }
    if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('a, button, summary'))) {
      event.preventDefault(); onDecide('accept');
    }
  }
  useCommandSection({
    title: '文件建議',
    shortcuts: [
      ...round ? [{ keys: ['↑', '↓'], label: '上一份或下一份文件' }] : [],
      ...doc?.suggestion && !complete ? [{ keys: ['Enter'], label: '接受建議' }, { keys: ['X'], label: '忽略建議' }] : [],
      ...round && onUndo ? [{ keys: [shortcutLabel('Z')], label: '復原上一步' }] : [],
      { keys: ['Esc'], label: '關閉文件建議' },
    ],
  }, sectionLevel.panel, head);
  const documentHref = useCallback((target: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(target) ? href('docs', { path: target, heading }) : href('tree', { path: target, heading }), []);
  return <Panel className="inbox-doc" label="文件建議">
    <div className="inbox-doc-layout" onKeyDown={keys}>
      <div className="inbox-doc-head" ref={head} tabIndex={-1}>
        <PanelHeading kicker="待處理收件匣 / 文件建議" onClose={onClose}>{doc ? docTitle(doc) : path.split('/').at(-1)}</PanelHeading>
        <code className="panel-path">{shownPath}</code>
      </div>
      {round && progress && <div className="inbox-doc-progress"><span>第 {number.format(shownPosition ?? 1)}／{number.format(progress.total)} · 剩 {number.format(round.remaining)} 筆</span>
        <Button className="quiet" aria-label="上一份文件" disabled={disabled || !round.previous} onClick={() => step(-1)}><ChevronLeft size={16} /></Button>
        <Button className="quiet" aria-label="下一份文件" disabled={disabled || !round.next} onClick={() => step(1)}><ChevronRight size={16} /></Button>
      </div>}
    {held.state === 'error' ? <Failure error={held.error} retry={retry} /> : !doc ? <Skeleton variant="article" label="讀取文件…" /> : <>
      {doc.suggestion ? <section className="inbox-doc-suggestion" aria-label="待確認建議">
        <dl className="review-comparison"><div><dt>目前</dt><dd>{categoryPath(categories, doc.category)} · {doc.maturity ? maturityLabels[doc.maturity] : '未標記成熟度'}</dd></div>
          <div><dt>建議</dt><dd>{proposal(doc.suggestion, categories)}</dd></div></dl>
        {doc.suggestion.reason && <p>{doc.suggestion.reason}</p>}
      </section> : <p className="inbox-doc-settled">這份文件已沒有待確認建議。</p>}
      <div className="inbox-doc-body" ref={body} tabIndex={0} aria-label="文件內文">{/\S/.test(doc.markdown) ? <MarkdownPreview key={doc.path} path={doc.path} text={doc.markdown} linkHref={documentHref} />
        : <Empty title="這份文件沒有內文" />}</div>
      <footer className="inbox-doc-actions">
        {complete && progress ? <><strong role="status"><Check size={16} />這一輪審完了</strong>
          {progress.nextLabel ? <Button className="primary" disabled={progress.starting || disabled} onClick={progress.startNext}>{progress.nextLabel}<ArrowRight size={16} /></Button>
            : <Button onClick={onClose}>返回收件匣</Button>}</> : doc.suggestion && <>
          <Button className="primary" disabled={disabled || transitioning} aria-keyshortcuts="Enter" onClick={() => onDecide('accept')}><Check size={14} />接受建議 <kbd>Enter</kbd></Button>
          <Button className="quiet" disabled={disabled || transitioning} aria-keyshortcuts="X" onClick={() => onDecide('dismiss')}>忽略 <kbd>X</kbd></Button>
        </>}
        <a href={href('docs', { path: shownPath })}>在文件閱覽開啟<ArrowUpRight size={14} aria-hidden="true" /></a>
      </footer>
      <div className="inbox-receipt">{receipt}</div>
    </>}
    </div>
  </Panel>;
}
