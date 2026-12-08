import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, GitCommitHorizontal, List } from 'lucide-react';
import type { CommitDetail, FileDiff } from '@contract';
import { blobUrl, fileUrl } from '../../api';
import { useHeld, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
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

function CommitNotes({ commit, skip }: { commit: CommitDetail; skip: number }) {
  return <><PanelHeading kicker="已提交的版本">{commit.subject || '（沒有版本標題）'}</PanelHeading>
    <p className="git-commit-id"><GitCommitHorizontal size={16} aria-hidden="true" /><code title={commit.sha}>{commit.short}</code></p>
    <p className="git-notes">{commit.author} · <time dateTime={commit.date}>{fullDate.format(new Date(commit.date))}</time></p>
    <div className="git-totals"><span>{number.format(commit.files_changed)} 個變更檔案
      {commit.files.length < commit.files_changed && `（清單列出 ${number.format(commit.files.length)} 個）`}</span><Delta added={commit.insertions} deleted={commit.deletions} /></div>
    <details className="git-details"><summary>版本詳細資料</summary><code className="git-full-sha">{commit.sha}</code>
      {commit.body && <p>{commit.body}</p>}<div>比較基準：{commit.parents.length ? commit.parents.map(parent =>
        <a key={parent} href={gitHref({ rev: parent, skip })} title={parent}><code>{version(parent)}</code></a>) : '無（首次提交）'}</div></details>
  </>;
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
      : <Pending resource={resource} retry={retry} label="讀取檔案差異…" missing="找不到這個版本的檔案差異。請從變更清單選擇其他檔案，或重新讀取。" />}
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
  const commit = data && 'sha' in data ? data : null;
  const diff = comparison.state === 'ready' ? comparison.data : null;
  const content = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const shownRevision = data ? route.rev : undefined;
  const shownComparison = diff ? `${route.rev}:${diff.path}` : data && !selected ? `${route.rev}:` : undefined;
  useLayoutEffect(() => { page.current?.scrollIntoView({ block: 'start' }); }, [shownRevision]);
  useSwitchMotion(notes, shownRevision);
  useSwitchMotion(content, shownComparison, position >= 0 ? position : undefined);
  const basket = useBasketNotices();
  return <><section ref={page} className="work-main git-view" id="git-start"><nav className="git-back" aria-label="版本導覽"><a href={gitHref({ skip: route.skip })}>
    <ArrowLeft size={16} aria-hidden="true" />所有版本</a><span>/</span><span>{working ? '尚未提交' : '已提交的版本'}</span>
    {!!files?.length && <Button className="git-mobile-index" onClick={() => {
      const nav = document.getElementById('git-files'); nav?.scrollIntoView({ block: 'start' }); nav?.focus({ preventScroll: true });
    }}><List size={16} aria-hidden="true" />變更清單</Button>}</nav>
    {file && files && <nav className="git-file-steps" aria-label="依序比對檔案">
      {files[position - 1] ? <a href={toFile(files[position - 1].path)}><ChevronLeft size={16} aria-hidden="true" />上一個檔案</a> : <span aria-disabled="true"><ChevronLeft size={16} aria-hidden="true" />上一個檔案</span>}
      <span>第 {number.format(position + 1)} / {number.format(files.length)} 檔</span>
      {files[position + 1] ? <a href={toFile(files[position + 1].path)}>下一個檔案<ChevronRight size={16} aria-hidden="true" /></a> : <span aria-disabled="true">下一個檔案<ChevronRight size={16} aria-hidden="true" /></span>}
    </nav>}
    <div ref={shownComparison ? content : undefined}>{resource.state !== 'ready' ? <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} />
      <Pending resource={resource} retry={retry} label="讀取檔案變更…"
        missing="找不到這個版本。請回到「所有版本」重新選擇。" /></>
      : selected ? <Comparison key={`${route.rev}:${selected}`} path={selected} route={route} file={file} resource={comparison} retry={retryDiff} onBasketNotice={basket.report} />
      : <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} /><Empty title={route.imagesOnly ? '這個版本沒有圖片變更' : working ? '沒有尚未提交的變更' : '沒有可列出的檔案'}>
        {route.imagesOnly ? <a className="arrow-link" href={gitHref({ ...route, imagesOnly: false })}>查看所有檔案</a> : !working && '這個版本沒有可供比對的檔案。'}</Empty></>}</div>
    </section><Panel label="版本與變更檔案" className="git-view git-panel git-revision-panel">
      <div ref={data ? notes : undefined}>{commit ? <CommitNotes key={commit.sha} commit={commit} skip={route.skip} /> : <><PanelHeading kicker="現在的專案">{working ? '尚未提交的變更' : '選取的版本'}</PanelHeading>
        {working && <p className="git-notes">比較最新提交與你現在的檔案。</p>}</>}</div>
      {allFiles && allFiles.length > 0 && <SlidingSelection as="nav" className="git-file-filters" aria-label="篩選變更檔案">
        <a className="select-row" href={gitHref({ ...route, path: selected, imagesOnly: false, filePage: 0 })} aria-current={!route.imagesOnly || undefined}>全部檔案 <b>{number.format(allFiles.length)}</b></a>
        <a className="select-row" href={gitHref({ ...route, path: file?.kind === 'image' ? selected : null, imagesOnly: true, part: 1, filePage: 0 })} aria-current={route.imagesOnly || undefined}>只看圖片 <b>{number.format(imageCount)}</b></a>
      </SlidingSelection>}
      {data ? <FileList groups={groups} route={route} selected={selected} /> : <p className="git-list-note">{resource.state === 'loading' ? '正在讀取檔案清單…' :
        '無法取得這個版本的檔案清單。'}</p>}
    </Panel>{basket.bar}</>;
}
