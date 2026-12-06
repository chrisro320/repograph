import { useMemo } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, GitCommitHorizontal, List } from 'lucide-react';
import type { CommitDetail } from '@contract';
import { useRead } from '../../api/hooks';
import { Button, Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { fullDate, number } from '../../shared/format';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BinaryDiff } from './BinaryDiff';
import { changeLabel, filename, revisionFiles, selectedRevisionPath, version, worktreeGroups } from './changes';
import type { ChangedFile } from './changes';
import { FileList } from './FileList';
import { Delta, Pending } from './GitState';
import { gitHref, WORKTREE } from './gitRoutes';
import type { GitLocation } from './gitRoutes';
import { TextDiff } from './TextDiff';

function CommitNotes({ commit, skip }: { commit: CommitDetail; skip: number }) {
  return <><PanelHeading kicker="已提交的版本">{commit.subject || '（沒有版本標題）'}</PanelHeading>
    <p className="git-commit-id"><GitCommitHorizontal size={17} aria-hidden="true" /><code title={commit.sha}>{commit.short}</code></p>
    <p className="git-notes">{commit.author} · <time dateTime={commit.date}>{fullDate.format(new Date(commit.date))}</time></p>
    <div className="git-totals"><span>{number.format(commit.files_changed)} 個變更檔案
      {commit.files.length < commit.files_changed && `（清單列出 ${number.format(commit.files.length)} 個）`}</span><Delta added={commit.insertions} deleted={commit.deletions} /></div>
    <details className="git-details"><summary>版本詳細資料</summary><code className="git-full-sha">{commit.sha}</code>
      {commit.body && <p>{commit.body}</p>}<div>比較基準：{commit.parents.length ? commit.parents.map(parent =>
        <a key={parent} href={gitHref({ rev: parent, skip })} title={parent}><code>{version(parent)}</code></a>) : '無（首次提交）'}</div></details>
  </>;
}

function Comparison({ route, path, file }: { route: GitLocation; path: string; file?: ChangedFile }) {
  const { resource, retry } = useRead('gitDiff', [path, route.rev!]);
  const diff = resource.state === 'ready' ? resource.data : null;
  return <><PageHeading name={!diff ? '檔案比較' : diff.binary ? diff.kind === 'image' ? '圖片比對' : '檔案版本' : '文字差異'} title={filename(path)} />
    <div className="git-comparison-file"><code data-git="path">{path}</code>{file && <span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span>}</div>
    {file?.old_path && <p className="git-old-path">原路徑 <code>{file.old_path}</code></p>}
    {!file && <p className="git-notes">這個路徑不在目前的變更清單中。</p>}
    {resource.state === 'ready' ? resource.data.binary ? <BinaryDiff diff={resource.data} /> : <TextDiff diff={resource.data} route={route} />
      : <Pending resource={resource} retry={retry} label="讀取檔案差異…" missing="找不到這個版本的檔案差異。請從變更清單選擇其他檔案，或重新讀取。" />}
  </>;
}

export function Revision({ route }: { route: GitLocation }) {
  const working = route.rev === WORKTREE;
  const info = useRead('gitCommit', !working && route.rev ? [route.rev] : null);
  const status = useRead('gitStatus', working ? [] : null);
  const { resource, retry } = working ? status : info;
  const data = resource.state === 'ready' ? resource.data : null;
  const allFiles = revisionFiles(data);
  const files = useMemo(() => route.imagesOnly && allFiles ? allFiles.filter(file => file.kind === 'image') : allFiles, [allFiles, route.imagesOnly]);
  const groups = useMemo(() => {
    if (!files || !data) return [];
    return 'changes' in data ? worktreeGroups(data.changes, route.imagesOnly) : [{ label: '變更檔案', files }];
  }, [data, files, route.imagesOnly]);
  const selected = selectedRevisionPath(route.path, files, route.imagesOnly);
  const position = files?.findIndex(f => f.path === selected) ?? -1;
  const file = position >= 0 ? files?.[position] : undefined;
  const toFile = (path: string) => gitHref({ ...route, path, part: 1, filePage: 0 });
  const imageCount = useMemo(() => allFiles?.reduce((count, f) => count + Number(f.kind === 'image'), 0) ?? 0, [allFiles]);
  const commit = data && 'sha' in data ? data : null;
  return <><section className="work-main git-view" id="git-start"><nav className="git-back" aria-label="版本導覽"><a href={gitHref({ skip: route.skip })}>
    <ArrowLeft size={15} aria-hidden="true" />所有版本</a><span>/</span><span>{working ? '尚未提交' : '已提交的版本'}</span>
    {!!files?.length && <Button className="git-mobile-index" onClick={() => {
      const nav = document.getElementById('git-files'); nav?.scrollIntoView({ block: 'start' }); nav?.focus({ preventScroll: true });
    }}><List size={15} aria-hidden="true" />變更清單</Button>}</nav>
    {file && files && <nav className="git-file-steps" aria-label="依序比對檔案">
      {files[position - 1] ? <a href={toFile(files[position - 1].path)}><ChevronLeft size={15} aria-hidden="true" />上一個檔案</a> : <span aria-disabled="true"><ChevronLeft size={15} aria-hidden="true" />上一個檔案</span>}
      <span>第 {number.format(position + 1)} / {number.format(files.length)} 檔</span>
      {files[position + 1] ? <a href={toFile(files[position + 1].path)}>下一個檔案<ChevronRight size={15} aria-hidden="true" /></a> : <span aria-disabled="true">下一個檔案<ChevronRight size={15} aria-hidden="true" /></span>}
    </nav>}
    {resource.state !== 'ready' ? <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} />
      <Pending resource={resource} retry={retry} label="讀取檔案變更…"
        missing="找不到這個版本。請回到「所有版本」重新選擇。" /></>
      : selected ? <Comparison key={`${route.rev}:${selected}`} path={selected} route={route} file={file} />
      : <><PageHeading name="版本比對" title={working ? '尚未提交的變更' : '已提交的版本'} /><Empty title={route.imagesOnly ? '這個版本沒有圖片變更' : working ? '沒有尚未提交的變更' : '沒有可列出的檔案'}>
        {route.imagesOnly ? <a className="arrow-link" href={gitHref({ ...route, imagesOnly: false })}>查看所有檔案</a> : !working && '這個版本沒有可供比對的檔案。'}</Empty></>}
    </section><Panel label="版本與變更檔案" className="git-view git-panel git-revision-panel">
      {commit ? <CommitNotes key={commit.sha} commit={commit} skip={route.skip} /> : <><PanelHeading kicker="現在的專案">{working ? '尚未提交的變更' : '選取的版本'}</PanelHeading>
        {working && <p className="git-notes">比較最新提交與你現在的檔案。</p>}</>}
      {allFiles && allFiles.length > 0 && <SlidingSelection as="nav" className="git-file-filters" aria-label="篩選變更檔案">
        <a className="select-row" href={gitHref({ ...route, path: selected, imagesOnly: false, filePage: 0 })} aria-current={!route.imagesOnly || undefined}>全部檔案 <b>{number.format(allFiles.length)}</b></a>
        <a className="select-row" href={gitHref({ ...route, path: file?.kind === 'image' ? selected : null, imagesOnly: true, part: 1, filePage: 0 })} aria-current={route.imagesOnly || undefined}>只看圖片 <b>{number.format(imageCount)}</b></a>
      </SlidingSelection>}
      {files?.length ? <FileList groups={groups} route={route} selected={selected} /> : <p className="git-list-note">{resource.state === 'loading' ? '正在讀取檔案清單…' :
        resource.state === 'error' ? '無法取得這個版本的檔案清單。' : '沒有變更檔案。'}</p>}
    </Panel></>;
}
