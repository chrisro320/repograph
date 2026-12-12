import { t } from '../../i18n';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { useHeld, useRead } from '../../api/hooks';
import { switchIn } from '../../design/motion';
import { Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { maturityLabels } from '../../shared/documentMaturity';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { SourceLink } from '../../shared/SourceLink';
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
    if (previous) switchIn(body.current);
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
    title: t.assets.inbox.documentSuggestions,
    shortcuts: [
      ...round ? [{ keys: ['↑', '↓'], label: t.assets.inbox.previousOrNextDocument }] : [],
      ...doc?.suggestion && !complete ? [{ keys: ['Enter'], label: t.assets.inbox.acceptSuggestion }, { keys: ['X'], label: t.assets.inbox.ignoreSuggestion }] : [],
      ...round && onUndo ? [{ keys: [shortcutLabel('Z')], label: t.assets.inbox.undoLastAction }] : [],
      { keys: ['Esc'], label: t.assets.inbox.closeDocumentSuggestions },
    ],
  }, sectionLevel.panel, head);
  const documentHref = useCallback((target: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(target) ? href('docs', { path: target, heading }) : href('tree', { path: target, heading }), []);
  return <Panel className="inbox-doc" label={t.assets.inbox.documentSuggestions}>
    <div className="inbox-doc-layout" onKeyDown={keys}>
      <div className="inbox-doc-head" ref={head} tabIndex={-1}>
        {round && <SourceLink />}
        <PanelHeading kicker={t.assets.inbox.inboxDocumentSuggestions} onClose={onClose}>{doc ? docTitle(doc) : path.split('/').at(-1)}</PanelHeading>
        <code className="panel-path" data-file-path={displayedPath || undefined} data-copy-path={displayedPath ? undefined : shownPath}>{shownPath}</code>
      </div>
      {round && progress && <div className="inbox-doc-progress"><span>{t.assets.inbox.progress(shownPosition ?? 1, progress.total, round.remaining)}</span>
        <Button className="quiet" aria-label={t.assets.inbox.previousDocument} disabled={disabled || !round.previous} onClick={() => step(-1)}><ChevronLeft size={16} /></Button>
        <Button className="quiet" aria-label={t.assets.inbox.nextDocument} disabled={disabled || !round.next} onClick={() => step(1)}><ChevronRight size={16} /></Button>
      </div>}
    {held.state === 'error' ? <Failure error={held.error} retry={retry} /> : !doc ? <Skeleton variant="article" label={t.assets.inbox.loadingDocument} /> : <>
      {doc.suggestion ? <section className="inbox-doc-suggestion" aria-label={t.assets.shared.suggestionsToReview}>
        <dl className="review-comparison"><div><dt>{t.assets.inbox.current}</dt><dd>{categoryPath(categories, doc.category)} · {doc.maturity ? maturityLabels[doc.maturity] : t.assets.inbox.maturityNotMarked}</dd></div>
          <div><dt>{t.assets.inbox.suggestion}</dt><dd>{proposal(doc.suggestion, categories)}</dd></div></dl>
        {doc.suggestion.reason && <p>{doc.suggestion.reason}</p>}
      </section> : <p className="inbox-doc-settled">{t.assets.inbox.thisDocumentHasNoSuggestionsToReview}</p>}
      <div className="inbox-doc-body" ref={body} tabIndex={0} aria-label={t.assets.inbox.documentContent}>{/\S/.test(doc.markdown) ? <MarkdownPreview key={doc.path} path={doc.path} text={doc.markdown} linkHref={documentHref} />
        : <Empty title={t.assets.inbox.thisDocumentHasNoContent} />}</div>
      <footer className="inbox-doc-actions">
        {complete && progress ? <><strong role="status"><Check size={16} />{t.assets.inbox.thisRoundIsComplete}</strong>
          {progress.nextLabel ? <Button className="primary" disabled={progress.starting || disabled} onClick={progress.startNext}>{progress.nextLabel}<ArrowRight size={16} /></Button>
            : <Button onClick={onClose}>{t.assets.inbox.backToInbox}</Button>}</> : doc.suggestion && <>
          <Button className="primary" disabled={disabled || transitioning} aria-keyshortcuts="Enter" onClick={() => onDecide('accept')}><Check size={14} />{t.assets.inbox.acceptSuggestion} <kbd>Enter</kbd></Button>
          <Button className="quiet" disabled={disabled || transitioning} aria-keyshortcuts="X" onClick={() => onDecide('dismiss')}>{t.common.ignore} <kbd>X</kbd></Button>
        </>}
        <a href={href('docs', { path: shownPath })}>{t.assets.inbox.openInDocuments}<ArrowUpRight size={14} aria-hidden="true" /></a>
      </footer>
      <div className="inbox-receipt">{receipt}</div>
    </>}
    </div>
  </Panel>;
}
