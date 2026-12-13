import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, List, PanelRightClose, PanelRightOpen, RefreshCw, Sparkles, Square } from 'lucide-react';
import type { CommitDetail, FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { useHeld, useRead } from '../../api/hooks';
import { useAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import type { Resource } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel } from '../../design/ui';
import { fullDate, number, t } from '../../i18n';
import { imageState, prepareImage, watchImage } from '../../shared/imagePreparation';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { basketable, BasketAction, useBasketNotices } from '../../shared/BasketAction';
import type { BasketChange } from '../../shared/BasketAction';
import type { ManageNotice } from '../../shared/manageNotice';
import { Failure } from '../../shared/ui';
import { BinaryDiff } from './BinaryDiff';
import { changeLabel, filename, revisionFiles, selectedRevisionPath, sideUrl, version, worktreeGroups } from './changes';
import type { ChangedFile } from './changes';
import { FileList } from './FileList';
import { Delta, FileTotal, Pending } from './GitState';
import { gitHref, WORKTREE } from './gitRoutes';
import type { GitLocation, HistoryLocation } from './gitRoutes';
import { explain, stopExplaining, useNoteRun } from './commitNotes';
import { TextDiff } from './TextDiff';

const raw = { fileUrl, blobUrl };

function useDiffImagesPending(resource: Resource<FileDiff>) {
  const image = resource.state === 'ready' && resource.data.binary && resource.data.kind === 'image' ? resource.data : null;
  const before = image ? sideUrl(image.before, raw) : null;
  const after = image ? sideUrl(image.after, raw) : null;
  const subscribe = useCallback((notify: () => void) => {
    const offBefore = before ? watchImage(before, notify) : undefined;
    const offAfter = after ? watchImage(after, notify) : undefined;
    return () => { offBefore?.(); offAfter?.(); };
  }, [before, after]);
  const pending = useSyncExternalStore(subscribe, () => !!(before && imageState(before) === 'pending' || after && imageState(after) === 'pending'));
  useEffect(() => {
    if (!pending) return;
    if (before && imageState(before) === 'pending') void prepareImage(before);
    if (after && imageState(after) === 'pending') void prepareImage(after);
  }, [before, after, pending]);
  return pending;
}

function offsetWithin(node: HTMLElement, ancestor: HTMLElement) {
  let top = 0;
  for (let at: HTMLElement | null = node; at && at !== ancestor; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
  return top;
}

function useSummaryAlignment(stage: RefObject<HTMLDivElement | null>, pending: boolean) {
  const waiting = useRef(pending);
  waiting.current = pending;
  const observer = useRef<ResizeObserver | null>(null);
  const align = useCallback(() => {
    const element = stage.current, main = element?.querySelector<HTMLElement>('.git-revision-main');
    if (!element || !main) return;
    const anchor = main.querySelector<HTMLElement>('[data-summary-anchor]');
    if (!anchor && waiting.current) return;
    element.style.setProperty('--git-summary-offset', `${anchor ? Math.max(0, offsetWithin(anchor, main)) : 0}px`);
    const card = element.querySelector<HTMLElement>('.git-commit-summary[data-expanded="true"]');
    const body = card?.querySelector<HTMLElement>('.git-summary-body');
    if (card) observer.current?.observe(card);
    if (anchor && card && body) {
      const floor = Math.ceil(card.scrollHeight + card.offsetHeight - card.clientHeight - body.offsetHeight + (parseFloat(getComputedStyle(body).minBlockSize) || 0));
      element.style.setProperty('--git-summary-floor', `${floor}px`);
      element.style.setProperty('--git-summary-block', `${Math.max(anchor.offsetHeight, floor)}px`);
    } else {
      element.style.removeProperty('--git-summary-floor');
      element.style.removeProperty('--git-summary-block');
    }
    element.dataset.summaryAligned = '';
  }, [stage]);
  useLayoutEffect(align);
  useEffect(() => {
    const main = stage.current?.querySelector('.git-revision-main');
    if (!main) return;
    const watcher = new ResizeObserver(align);
    observer.current = watcher;
    watcher.observe(main);
    align();
    return () => { watcher.disconnect(); observer.current = null; };
  }, [stage, align]);
}

function inline(line: string) {
  return line.split(/(`[^`\n]+`)/).map((part, i) => i % 2 ? <code key={i}>{part.slice(1, -1)}</code> : part);
}

function CommitText({ text }: { text: string }) {
  return <div className="git-commit-body">{text.split(/\r?\n(?:[ \t]*\r?\n)+/).map((paragraph, i) =>
    <p key={i}>{paragraph.split(/\r?\n/).map((line, j) => {
      const list = /^([ \t]*(?:[-*+•]|\d+[.)]))[ \t]+(.+)$/.exec(line);
      return list ? <span className="git-commit-list-line" key={j}><span>{list[1]}</span>{' '}<span>{inline(list[2])}</span></span>
        : <span key={j}>{inline(line)}</span>;
    })}</p>)}</div>;
}

function NoteBody({ sha }: { sha: string }) {
  const { assistants, plugin } = useAssistant();
  const assistant = assistants.find(item => item.plugin === plugin) ?? assistants[0];
  const { resource, retry } = useRead('gitNote', [sha]);
  const run = useNoteRun(sha);
  const saved = resource.state === 'ready' ? resource.data : null;
  if (!run && resource.state === 'loading') return <section className="git-summary-body" aria-label={t.git.versionDescription} />;
  if (!run && resource.state === 'error') return <section className="git-summary-body" aria-label={t.git.versionDescription}>
    <Failure error={resource.error} retry={retry} />
  </section>;
  const start = () => { if (assistant) void explain(sha, assistant); };
  if (!run && !saved && !assistant) return <section className="git-summary-body" aria-label={t.git.versionDescription} />;
  if (!run && !saved) return <section className="git-summary-body" aria-label={t.git.versionDescription}>
    <AssistantAction className="git-ai-start" onClick={start}>{t.git.addAiSummary}</AssistantAction>
  </section>;
  const running = !!run?.running;
  const failed = !running && run?.error ? run.error : '';
  const text = run && (running || !saved) && !failed ? run.text : saved?.text ?? '';
  return <section className="git-summary-body" aria-label={t.git.aiSummary} aria-busy={running}>
    <header className="git-ai-head"><span><Sparkles size={14} aria-hidden="true" />{t.git.aiSummary}</span>
      {running ? <Button className="quiet" onClick={() => stopExplaining(sha)}><Square size={14} aria-hidden="true" />{t.git.stop}</Button>
        : !failed && assistant && <button type="button" className="icon-button" aria-label={t.git.regenerateAiSummary} title={t.git.regenerate} onClick={start}><RefreshCw size={14} aria-hidden="true" /></button>}
    </header>
    {failed && <div className="git-ai-error" role="alert"><p>{failed}</p>{assistant && <Button onClick={start}>{t.git.tryAgain}</Button>}</div>}
    {running && !run?.text && <p className="git-ai-status" role="status">{run?.status || t.git.readingChanges}</p>}
    {text && <CommitText text={text} />}
  </section>;
}

function CommitSummary({ commit, history, motionRef }: { commit: CommitDetail; history: HistoryLocation; motionRef: RefObject<HTMLElement | null> }) {
  const [expanded, setExpanded] = useState(true);
  const details = useId();
  const toggle = expanded ? t.git.collapseSummary : t.git.expandSummary;
  const body = commit.body.trimEnd();
  return <aside ref={motionRef} className="git-commit-summary" aria-label={t.git.versionSummary} data-expanded={expanded}>
    <header><span className="kicker">{t.git.versionSummary}</span>
      <button type="button" className="icon-button" aria-controls={details} aria-expanded={expanded} aria-label={toggle} title={toggle} onClick={() => setExpanded(!expanded)}>
        {expanded ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
      </button>
    </header>
    <div id={details} hidden={!expanded} className="git-commit-details">
      <h2>{commit.subject || t.git.noVersionSubject}</h2>
      <div className="git-commit-meta">
        <code className="git-commit-id" title={commit.sha} data-commit-id={commit.sha} tabIndex={0}>{commit.short}</code>
        <span>{commit.author} · <time dateTime={commit.date}>{fullDate.format(new Date(commit.date))}</time></span>
      </div>
      <div className="git-totals"><FileTotal total={commit.files_changed} listed={commit.files.length} /><Delta added={commit.insertions} deleted={commit.deletions} /></div>
      {body ? <section className="git-summary-body" aria-label={t.git.versionDescription}><CommitText text={body} /></section> : <NoteBody sha={commit.sha} />}
      <footer>
        <div><span>{t.git.comparisonBase}</span>{commit.parents.length ? commit.parents.map(parent =>
          <a key={parent} href={gitHref({ ...history, rev: parent })} title={parent} data-commit-id={parent}><code>{version(parent)}</code></a>) : t.git.firstCommit}</div>
        <code className="git-full-sha" data-commit-id={commit.sha}>{commit.sha}</code>
      </footer>
    </div>
  </aside>;
}

function Comparison({ route, path, file, resource, retry, onBasketNotice }: { route: GitLocation; path: string; file?: ChangedFile;
  resource: Resource<FileDiff>; retry: () => void; onBasketNotice: (notice: ManageNotice, change?: BasketChange) => void }) {
  const diff = resource.state === 'ready' ? resource.data : null;
  const current = route.rev === WORKTREE && file?.status !== 'deleted' && diff?.after?.rev === WORKTREE && diff.after.path === path;
  return <><PageHeading name={!diff ? t.git.fileCompare : diff.binary ? diff.kind === 'image' ? t.git.imageCompare : t.git.fileVersion : t.git.textDiff} title={filename(path)} />
    <div className="git-comparison-file"><code data-git="path" data-file-path={current ? path : undefined} data-copy-path={current ? undefined : path} tabIndex={0}>{path}</code>{file && <span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span>}
      {route.rev === WORKTREE && file?.status === 'untracked' && basketable(file.kind) && <BasketAction path={path} onNotice={onBasketNotice} />}</div>
    {file?.old_path && <p className="git-old-path">{t.git.oldPath}{' '}<code data-copy-path={file.old_path} tabIndex={0}>{file.old_path}</code></p>}
    {!file && <p className="git-notes">{t.git.pathNotChanged}</p>}
    {resource.state === 'ready' ? resource.data.binary ? <BinaryDiff diff={resource.data} allowCurrent={file?.status !== 'deleted'} /> : <TextDiff diff={resource.data} route={route} />
      : <Pending resource={resource} retry={retry} label={t.git.loadingFileDiff} missing={t.git.missingFileDiff} />}
  </>;
}

export function Revision({ route: requestedRoute }: { route: GitLocation }) {
  const requestedWorktree = requestedRoute.rev === WORKTREE;
  const info = useRead('gitCommit', !requestedWorktree && requestedRoute.rev ? [requestedRoute.rev] : null);
  const status = useRead('gitStatus', requestedWorktree ? [] : null);
  const { resource: requestedResource, retry } = requestedWorktree ? status : info;
  const requestedData = requestedResource.state === 'ready' ? requestedResource.data : null;
  const requestedFiles = useMemo(() => revisionFiles(requestedData, requestedRoute.imagesOnly), [requestedData, requestedRoute.imagesOnly]);
  const requestedPath = selectedRevisionPath(requestedRoute.path, requestedFiles, requestedRoute.imagesOnly);
  const { resource: diffResource, retry: retryDiff } = useRead('gitDiff', requestedData && requestedPath && requestedRoute.rev ? [requestedPath, requestedRoute.rev] : null);
  const imagesPending = useDiffImagesPending(diffResource);
  const requestedComparison: Resource<FileDiff> = imagesPending ? { state: 'loading' } : diffResource;
  const request = { route: requestedRoute, resource: requestedResource, data: requestedData,
    files: requestedFiles, selected: requestedPath, comparison: requestedComparison };
  const active = requestedResource.state === 'ready' && requestedPath ? requestedComparison : requestedResource;
  const held = useHeld(active.state === 'ready' ? { state: 'ready', data: request } : active);
  const { route, resource, data, files, selected, comparison } = held.state === 'ready' ? held.data : request;
  const working = route.rev === WORKTREE;
  const allFiles = revisionFiles(data);
  const groups = useMemo(() => {
    if (!files || !data) return [];
    return 'changes' in data ? worktreeGroups(data.changes, route.imagesOnly) : [{ label: t.git.changedFiles, files }];
  }, [data, files, route.imagesOnly]);
  const page = useRef<HTMLElement>(null);
  const position = files?.findIndex(f => f.path === selected) ?? -1;
  const file = position >= 0 ? files?.[position] : undefined;
  const toFile = (path: string) => gitHref({ ...route, path, part: 1, filePage: 0 });
  const imageCount = useMemo(() => allFiles?.reduce((count, f) => count + Number(f.kind === 'image'), 0) ?? 0, [allFiles]);
  const worktreeTotals = useMemo(() => data && 'changes' in data ? data.changes.reduce((totals, { status }) => ({
    added: totals.added + Number(status === 'added' || status === 'untracked'), deleted: totals.deleted + Number(status === 'deleted'),
  }), { added: 0, deleted: 0 }) : null, [data]);
  const commit = data && 'sha' in data ? data : null;
  const diff = comparison.state === 'ready' ? comparison.data : null;
  const content = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useSummaryAlignment(stage, resource.state === 'loading' || (!!selected && comparison.state === 'loading'));
  const notes = useRef<HTMLElement>(null);
  const shownRevision = data ? route.rev : undefined;
  const shownComparison = diff ? `${route.rev}:${diff.path}` : data && !selected ? `${route.rev}:` : undefined;
  useLayoutEffect(() => { page.current?.scrollIntoView({ block: 'start' }); }, [shownRevision]);
  useSwitchMotion(notes, shownRevision);
  useSwitchMotion(content, shownComparison);
  const basket = useBasketNotices();
  const history = { skip: route.skip, scope: route.scope, q: route.q };
  return <><section ref={page} className="work-main git-view" id="git-start"><nav className="git-back" aria-label={t.git.versionNavigation}><a href={gitHref(history)}>
    <ArrowLeft size={16} aria-hidden="true" />{t.git.allVersions}</a><span>/</span><span>{working ? t.git.uncommitted : t.git.committedVersions}</span>
    {!!files?.length && <Button className="quiet git-mobile-index" onClick={() => {
      const nav = document.getElementById('git-files'); nav?.scrollIntoView({ block: 'start' }); nav?.focus({ preventScroll: true });
    }}><List size={16} aria-hidden="true" />{t.git.changeList}</Button>}</nav>
    <div className="git-revision-stage" ref={stage}>
    {commit && <CommitSummary key={commit.sha} commit={commit} history={history} motionRef={notes} />}
    <div className="git-revision-main">
    {file && files && <nav className="git-file-steps" aria-label={t.git.compareFilesInOrder}>
      {files[position - 1] ? <a href={toFile(files[position - 1].path)}><ChevronLeft size={16} aria-hidden="true" />{t.git.previousFile}</a> : <span aria-disabled="true"><ChevronLeft size={16} aria-hidden="true" />{t.git.previousFile}</span>}
      <span>{t.git.filePosition(position + 1, files.length)}</span>
      {files[position + 1] ? <a href={toFile(files[position + 1].path)}>{t.git.nextFile}<ChevronRight size={16} aria-hidden="true" /></a> : <span aria-disabled="true">{t.git.nextFile}<ChevronRight size={16} aria-hidden="true" /></span>}
    </nav>}
    <div className="git-revision-comparison" ref={shownComparison ? content : undefined}>{resource.state !== 'ready' ? <><PageHeading name={t.git.versionComparison} title={working ? t.git.uncommittedChanges : t.git.committedVersions} />
      <Pending resource={resource} retry={retry} label={t.git.loadingFileChanges}
        missing={t.git.versionMissing} /></>
      : selected ? <Comparison key={`${route.rev}:${selected}`} path={selected} route={route} file={file} resource={comparison} retry={retryDiff} onBasketNotice={basket.report} />
      : <><PageHeading name={t.git.versionComparison} title={working ? t.git.uncommittedChanges : t.git.committedVersions} /><Empty title={route.imagesOnly ? t.git.noImageChanges : working ? t.git.noUncommittedChanges : t.git.noFilesToList}>
        {route.imagesOnly && <a className="arrow-link" href={gitHref({ ...route, imagesOnly: false })}>{t.git.viewAllFiles}</a>}</Empty></>}</div>
    </div>
    </div>
    </section><Panel label={t.git.changedFiles} className={`git-view git-panel git-revision-panel${working ? ' git-working-index' : ''}`}>
      <header className="git-revision-index"><h2>{t.git.changedFiles}</h2>
        {worktreeTotals && allFiles && <div className="git-totals"><span>{t.git.fileCount(allFiles.length)}</span>
          <span>{t.git.fileChanges(worktreeTotals.added, worktreeTotals.deleted)}</span>
        </div>}
      </header>
      {allFiles && allFiles.length > 0 && <SlidingSelection as="nav" className="git-file-filters" aria-label={t.git.filterChangedFiles}>
        <a className="select-row" href={gitHref({ ...route, path: selected, imagesOnly: false, filePage: 0 })} aria-current={!route.imagesOnly || undefined}>{t.git.allFiles}{' '}<b>{number.format(allFiles.length)}</b></a>
        <a className="select-row" href={gitHref({ ...route, path: file?.kind === 'image' ? selected : null, imagesOnly: true, part: 1, filePage: 0 })} aria-current={route.imagesOnly || undefined}>{t.git.imagesOnly}{' '}<b data-empty={imageCount === 0 ? '' : undefined}>{number.format(imageCount)}</b></a>
      </SlidingSelection>}
      {data ? <FileList groups={groups} route={route} selected={selected} currentPath={working && file?.status !== 'deleted' && diff?.after?.rev === WORKTREE ? diff.after.path : null} /> : <p className="git-list-note">{resource.state === 'loading' ? t.git.loadingFileList :
        t.git.fileListUnavailable}</p>}
    </Panel>{basket.bar}</>;
}
