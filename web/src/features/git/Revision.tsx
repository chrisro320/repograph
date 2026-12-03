import { useMemo } from 'react';
import { ArrowLeft, GitCommitHorizontal, List } from 'lucide-react';
import type { CommitDetail } from '@contract';
import { useRead } from '../../api/hooks';
import { Button, Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { fullDate, number } from '../../shared/format';
import { BinaryDiff } from './BinaryDiff';
import { changeLabel, version, worktreeGroups } from './changes';
import type { ChangedFile } from './changes';
import { FileList } from './FileList';
import { Delta, Pending } from './GitState';
import { gitHref, WORKTREE } from './gitRoutes';
import type { GitLocation } from './gitRoutes';
import { TextDiff } from './TextDiff';

function CommitNotes({ commit, skip }: { commit: CommitDetail; skip: number }) {
  return <><PanelHeading kicker="提交詳情">{commit.subject || '（沒有提交標題）'}</PanelHeading>
    <p className="git-commit-id"><GitCommitHorizontal size={17} aria-hidden="true" /><code title={commit.sha}>{commit.short}</code></p>
    <p className="git-notes">{commit.author} · <time dateTime={commit.date}>{fullDate.format(new Date(commit.date))} UTC</time></p>
    <div className="git-totals"><span>{number.format(commit.files_changed)} 個變更檔案
      {commit.files.length < commit.files_changed && `（清單列出 ${number.format(commit.files.length)} 個）`}</span><Delta added={commit.insertions} deleted={commit.deletions} /></div>
    <details className="git-details"><summary>提交紀錄</summary><code className="git-full-sha">{commit.sha}</code>
      {commit.body && <p>{commit.body}</p>}<div>上層提交：{commit.parents.length ? commit.parents.map(parent =>
        <a key={parent} href={gitHref({ rev: parent, skip })} title={parent}><code>{version(parent)}</code></a>) : '無（首次提交）'}</div></details>
  </>;
}

function Comparison({ route, path, file }: { route: GitLocation; path: string; file?: ChangedFile }) {
  const { resource, retry } = useRead('gitDiff', [path, route.rev!]);
  const diff = resource.state === 'ready' ? resource.data : null;
  return <><PageHeading index="05" name="檔案比較" title={!diff ? '檔案差異' : diff.binary ? diff.kind === 'image' ? '圖片比對' : '二進位比對' : '文字差異'} />
    <div className="git-comparison-file"><code data-git="path">{path}</code>{file && <span className={`git-status status-${file.status}`}>{changeLabel[file.status]}</span>}</div>
    {file?.old_path && <p className="git-old-path">原路徑 <code>{file.old_path}</code></p>}
    {!file && <p className="git-notes">這個路徑不在目前的變更清單中。</p>}
    {resource.state === 'ready' ? resource.data.binary ? <BinaryDiff diff={resource.data} route={route} /> : <TextDiff diff={resource.data} route={route} />
      : <Pending resource={resource} retry={retry} label="讀取檔案差異…" missing="找不到這個版本的檔案差異。請從變更清單選擇其他檔案，或重新讀取。" />}
  </>;
}

export function Revision({ route }: { route: GitLocation }) {
  const working = route.rev === WORKTREE;
  const info = useRead('gitCommit', !working && route.rev ? [route.rev] : null);
  const status = useRead('gitStatus', working ? [] : null);
  const { resource, retry } = working ? status : info;
  const data = resource.state === 'ready' ? resource.data : null;
  const groups = useMemo(() => data ? 'changes' in data ? worktreeGroups(data.changes) : [{ label: '變更檔案', files: data.files }] : [], [data]);
  const files = data && ('changes' in data ? data.changes : data.files);
  const selected = route.path ?? files?.[0]?.path ?? null;
  const file = files?.find(f => f.path === selected);
  const commit = data && 'sha' in data ? data : null;
  return <><section className="work-main git-view" id="git-start"><nav className="git-back" aria-label="版本導覽"><a href={gitHref({ skip: route.skip })}>
    <ArrowLeft size={15} aria-hidden="true" />提交時間軸</a><span>/</span><code title={route.rev!}>{working ? '工作區' : commit?.short ?? version(route.rev!)}</code>
    {!!files?.length && <Button className="git-mobile-index" onClick={() => {
      const nav = document.getElementById('git-files'); nav?.scrollIntoView({ block: 'start' }); nav?.focus({ preventScroll: true });
    }}><List size={15} aria-hidden="true" />變更清單</Button>}</nav>
    {resource.state !== 'ready' ? <><PageHeading index="05" name="版本比對" title={working ? '工作區' : '提交詳情'} />
      <Pending resource={resource} retry={retry} label={working ? '讀取工作區變更…' : '讀取提交紀錄…'}
        missing="找不到這筆提交。請確認版本雜湊，或回到提交時間軸重新選擇。" /></>
      : selected ? <Comparison key={`${route.rev}:${selected}`} path={selected} route={route} file={file} />
      : <><PageHeading index="05" name="版本比對" title={working ? '工作區' : '提交詳情'} /><Empty title={working ? '工作區乾淨' : '沒有可列出的檔案'}>
        {working ? '沒有已暫存、未暫存或未追蹤的變更。' : '這次提交沒有提供可供比對的檔案。'}</Empty></>}
    </section><Panel label="版本與變更檔案" className="git-view git-panel git-revision-panel">
      {commit ? <CommitNotes key={commit.sha} commit={commit} skip={route.skip} /> : <><PanelHeading kicker="版本詳情">{working ? '工作區變更' : '選取的提交'}</PanelHeading>
        {working ? <p className="git-notes">依是否含暫存變更分組。比對的是 HEAD 與目前的檔案內容。</p> : <code className="git-full-sha">{route.rev}</code>}</>}
      {files?.length ? <FileList groups={groups} route={route} selected={selected} /> : <p className="git-list-note">{resource.state === 'loading' ? '正在讀取檔案清單…' :
        resource.state === 'error' ? '無法取得這個版本的檔案清單。' : '沒有變更檔案。'}</p>}
    </Panel></>;
}
