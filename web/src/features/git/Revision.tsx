import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, List, PanelRightClose, PanelRightOpen, RefreshCw, Sparkles, Square } from 'lucide-react';
import type { CommitDetail, FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { useHeld, useRead } from '../../api/hooks';
import { useAssistant } from '../../shared/assistantStore';
import type { Resource } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel } from '../../design/ui';
import { fullDate, number } from '../../shared/format';
import { imageState, prepareImage, watchImage } from '../../shared/imagePreparation';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { basketable, BasketAction, useBasketNotices } from '../../shared/BasketAction';
import type { BasketChange } from '../../shared/BasketAction';
import type { ManageNotice } from '../../shared/manageNotice';
import { BinaryDiff } from './BinaryDiff';
import { changeLabel, filename, revisionFiles, selectedRevisionPath, sideUrl, version, worktreeGroups } from './changes';
import type { ChangedFile } from './changes';
import { FileList } from './FileList';
import { Delta, Pending } from './GitState';
import { gitHref, WORKTREE } from './gitRoutes';
import type { GitLocation } from './gitRoutes';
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
  const { resource } = useRead('gitNote', assistant ? [sha] : null);
  const run = useNoteRun(sha);
  const saved = resource.state === 'ready' ? resource.data : null;
  if (!assistant || (!run && resource.state === 'loading')) return <section className="git-summary-body" aria-label="版本說明" />;
  const start = () => { void explain(sha, assistant); };
  if (!run && !saved) return <section className="git-summary-body" aria-label="版本說明">
    <Button className="git-ai-start" onClick={start}><Sparkles size={16} aria-hidden="true" />用 AI 補上摘要</Button>
  </section>;
  const running = !!run?.running;
  const failed = !running && run?.error ? run.error : '';
  const text = run && (running || !saved) && !failed ? run.text : saved?.text ?? '';
  return <section className="git-summary-body" aria-label="AI 摘要" aria-busy={running}>
    <header className="git-ai-head"><span><Sparkles size={14} aria-hidden="true" />AI 摘要</span>
      {running ? <Button className="quiet" onClick={() => stopExplaining(sha)}><Square size={14} aria-hidden="true" />停止</Button>
        : !failed && <button type="button" className="icon-button" aria-label="重新產生 AI 摘要" title="重新產生" onClick={start}><RefreshCw size={14} aria-hidden="true" /></button>}
    </header>
    {failed && <div className="git-ai-error" role="alert"><p>{failed}</p><Button onClick={start}>再試一次</Button></div>}
    {running && !run?.text && <p className="git-ai-status" role="status">{run?.status || '正在閱讀這個版本的變更…'}</p>}
    {text && <CommitText text={text} />}
  </section>;
}

function CommitSummary({ commit, skip, motionRef }: { commit: CommitDetail; skip: number; motionRef: RefObject<HTMLElement | null> }) {
  const [expanded, setExpanded] = useState(true);
  const details = useId();
  const toggle = expanded ? '收合版本摘要' : '展開版本摘要';
  const body = commit.body.trimEnd();
  return <aside ref={motionRef} className="git-commit-summary" aria-label="版本摘要" data-expanded={expanded}>
    <header><span className="kicker">版本摘要</span>
      <button type="button" className="icon-button" aria-controls={details} aria-expanded={expanded} aria-label={toggle} title={toggle} onClick={() => setExpanded(!expanded)}>
        {expanded ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
      </button>
    </header>
    <div id={details} hidden={!expanded} className="git-commit-details">
      <h2>{commit.subject || '（沒有版本標題）'}</h2>
      <div className="git-commit-meta">
        <code className="git-commit-id" title={commit.sha}>{commit.short}</code>
        <span>{commit.author} · <time dateTime={commit.date}>{fullDate.format(new Date(commit.date))}</time></span>
      </div>
      <div className="git-totals"><span>{number.format(commit.files_changed)} 個變更檔案
        {commit.files.length < commit.files_changed && `（列出 ${number.format(commit.files.length)} 個）`}</span><Delta added={commit.insertions} deleted={commit.deletions} /></div>
      {body ? <section className="git-summary-body" aria-label="版本說明"><CommitText text={body} /></section> : <NoteBody sha={commit.sha} />}
      <footer>
        <div><span>比較基準</span>{commit.parents.length ? commit.parents.map(parent =>
          <a key={parent} href={gitHref({ rev: parent, skip })} title={parent}><code>{version(parent)}</code></a>) : '無（首次提交）'}</div>
        <code className="git-full-sha">{commit.sha}</code>
      </footer>
    </div>
  </aside>;
}

function Comparison({ route, path, file, resource, retry, onBasketNotice }: { route: GitLocation; path: string; file?: ChangedFile;
  resource: Resource<FileDiff>; retry: () => void; onBasketNotice: (notice: ManageNotice, change?: BasketChange) => void }) {
  const diff = resource.state === 'ready' ? resource.data : null;
  return <><PageHeading name={!diff ? '檔案比較' : diff.binary ? diff.kind === 'image' ? '圖片比對' : '檔案版本' : '文字差異'} title={filename(path)} />
    <div className="git-comparison-file"><code data-git="path">{path}</code>{file && <span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span>}
      {route.rev === WORKTREE && file?.status === 'untracked' && basketable(file.kind) && <BasketAction path={path} onNotice={onBasketNotice} />}</div>
    {file?.old_path && <p className="git-old-path">原路徑 <code>{file.old_path}</code></p>}
    {!file && <p className="git-notes">這個路徑不在目前的變更清單中。</p>}
    {resource.state === 'ready' ? resource.data.binary ? <BinaryDiff diff={resource.data} /> : <TextDiff diff={resource.data} route={route} />
      : <Pending resource={resource} retry={retry} label="讀取檔案差異…" missing="找不到這個版本的檔案差異。" />}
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
    return 'changes' in data ? worktreeGroups(data.changes, route.imagesOnly) : [{ label: '變更檔案', files }];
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
  useSwitchMotion(content, shownComparison, position >= 0 ? position : undefined);
  const basket = useBasketNotices();
  return <><section ref={page} className="work-main git-view" id="git-start"><nav className="git-back" aria-label="版本導覽"><a href={gitHref({ skip: route.skip })}>
    <ArrowLeft size={16} aria-hidden="true" />所有版本</a><span>/</span><span>{working ? '尚未提交' : '已提交的版本'}</span>
    {!!files?.length && <Button className="quiet git-mobile-index" onClick={() => {
      const nav = document.getElementById('git-files'); nav?.scrollIntoView({ block: 'start' }); nav?.focus({ preventScroll: true });
    }}><List size={16} aria-hidden="true" />變更清單</Button>}</nav>
    <div className="git-revision-stage" ref={stage}>
    {commit && <CommitSummary key={commit.sha} commit={commit} skip={route.skip} motionRef={notes} />}
    <div className="git-revision-main">
    {file && files && <nav className="git-file-steps" aria-label="依序比對檔案">
      {files[position - 1] ? <a href={toFile(files[position - 1].path)}><ChevronLeft size={16} aria-hidden="true" />上一個檔案</a> : <span aria-disabled="true"><ChevronLeft size={16} aria-hidden="true" />上一個檔案</span>}
      <span>第 {number.format(position + 1)} / {number.format(files.length)} 檔</span>
      {files[position + 1] ? <a href={toFile(files[position + 1].path)}>下一個檔案<ChevronRight size={16} aria-hidden="true" /></a> : <span aria-disabled="true">下一個檔案<ChevronRight size={16} aria-hidden="true" /></span>}
    </nav>}
    <div className="git-revision-comparison" ref={shownComparison ? content : undefined}>{resource.state !== 'ready' ? <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} />
      <Pending resource={resource} retry={retry} label="讀取檔案變更…"
        missing="找不到這個版本。" /></>
      : selected ? <Comparison key={`${route.rev}:${selected}`} path={selected} route={route} file={file} resource={comparison} retry={retryDiff} onBasketNotice={basket.report} />
      : <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} /><Empty title={route.imagesOnly ? '這個版本沒有圖片變更' : working ? '沒有尚未提交的變更' : '沒有可列出的檔案'}>
        {route.imagesOnly && <a className="arrow-link" href={gitHref({ ...route, imagesOnly: false })}>查看所有檔案</a>}</Empty></>}</div>
    </div>
    </div>
    </section><Panel label="變更檔案" className={`git-view git-panel git-revision-panel${working ? ' git-working-index' : ''}`}>
      <header className="git-revision-index"><h2>變更檔案</h2>
        {worktreeTotals && allFiles && <div className="git-totals"><span>{number.format(allFiles.length)} 個檔案</span>
          <span>新增 {number.format(worktreeTotals.added)} · 刪除 {number.format(worktreeTotals.deleted)}</span>
        </div>}
      </header>
      {allFiles && allFiles.length > 0 && <SlidingSelection as="nav" className="git-file-filters" aria-label="篩選變更檔案">
        <a className="select-row" href={gitHref({ ...route, path: selected, imagesOnly: false, filePage: 0 })} aria-current={!route.imagesOnly || undefined}>全部檔案 <b>{number.format(allFiles.length)}</b></a>
        <a className="select-row" href={gitHref({ ...route, path: file?.kind === 'image' ? selected : null, imagesOnly: true, part: 1, filePage: 0 })} aria-current={route.imagesOnly || undefined}>只看圖片 <b data-empty={imageCount === 0 ? '' : undefined}>{number.format(imageCount)}</b></a>
      </SlidingSelection>}
      {data ? <FileList groups={groups} route={route} selected={selected} /> : <p className="git-list-note">{resource.state === 'loading' ? '正在讀取檔案清單…' :
        '無法取得這個版本的檔案清單。'}</p>}
    </Panel>{basket.bar}</>;
}
