import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, FolderGit2, GitBranch, GitCommitHorizontal } from 'lucide-react';
import type { GitLog, GitSummary } from '@contract';
import { useRead } from '../../api/hooks';
import { Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { fullDate, number, shortDate } from '../../shared/format';
import { Delta, Pending, Unavailable, unavailable } from './GitState';
import { gitHref, HISTORY_LIMIT, WORKTREE } from './gitRoutes';

const clock = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });

function Timeline({ data, skip, head }: { data: GitLog; skip: number; head?: string }) {
  return <><header className="git-section-title"><h2>提交時間軸</h2>{data.commits.length > 0 &&
    <small>第 {number.format(skip + 1)}–{number.format(skip + data.commits.length)} 筆</small>}</header>
    {data.commits.length === 0 ? <Empty title={skip ? '這一頁沒有提交' : '尚未建立提交'}>
      {skip ? <a className="arrow-link" href={gitHref()}>回到最新提交</a> : '建立首次提交後，就能在這裡追溯檔案的變更。'}</Empty> :
      <ol className="git-timeline">{data.commits.map((c, i) => {
        const day = c.date.slice(0, 10), time = new Date(c.date);
        return <li key={c.sha}>
          {day !== data.commits[i - 1]?.date.slice(0, 10) && <h3 className="git-day"><time dateTime={day}>{shortDate.format(time)}</time></h3>}
          <a data-git="commit" data-sha={c.sha} href={gitHref({ rev: c.sha, skip })} className="git-entry">
            <time className="git-time" dateTime={c.date} title={`${fullDate.format(time)} UTC`}>{clock.format(time)}</time>
            <span className="git-entry-body"><strong>{c.subject || '（沒有提交標題）'}</strong><span className="git-entry-meta">
              <code>{c.short}</code>{c.sha === head && <span className="git-head-tag">HEAD</span>}<span>{c.author}</span>
              <span>{number.format(c.files_changed)} 個檔案</span><Delta added={c.insertions} deleted={c.deletions} /></span></span>
            <ChevronRight size={16} aria-hidden="true" /></a>
        </li>;
      })}</ol>}
    {(skip > 0 || data.has_more) && <nav className="git-pages" aria-label="提交分頁">
      {skip > 0 && <a data-git="newer" href={gitHref({ skip: Math.max(0, skip - HISTORY_LIMIT) })}><ArrowLeft size={15} aria-hidden="true" />較新的提交</a>}
      {data.has_more && <a data-git="older" href={gitHref({ skip: skip + HISTORY_LIMIT })}>較舊的提交<ArrowRight size={15} aria-hidden="true" /></a>}
    </nav>}
  </>;
}

function BranchInfo({ summary, skip }: { summary: GitSummary; skip: number }) {
  const { branch, upstream, ahead, behind, head } = summary;
  return <><PanelHeading kicker="儲存庫索引">分支概況</PanelHeading>
    <div className="git-branch"><GitBranch size={21} aria-hidden="true" />{branch ? <code>{branch}</code> : <strong>分離的 HEAD</strong>}</div>
    <dl className="git-facts"><div><dt>追蹤上游</dt><dd>{upstream ? <code>{upstream}</code> : '未設定上游'}</dd></div>
      {upstream && <div><dt>相對上游</dt><dd className="git-tracking"><span><ArrowUp size={13} aria-hidden="true" />領先 {number.format(ahead)}</span>
        <span><ArrowDown size={13} aria-hidden="true" />落後 {number.format(behind)}</span></dd></div>}</dl>
    <section className="git-tip"><div className="kicker">目前版本 / HEAD</div>{head ? <>
      <a className="git-tip-link" href={gitHref({ rev: head.sha, skip })}><GitCommitHorizontal size={16} aria-hidden="true" /><code title={head.sha}>{head.short}</code>
        <ArrowRight size={15} aria-hidden="true" /></a><h3>{head.subject || '（沒有提交標題）'}</h3>
      <p className="git-notes">{head.author} · <time dateTime={head.date}>{fullDate.format(new Date(head.date))} UTC</time></p>
    </> : <p className="git-notes">儲存庫尚無提交，HEAD 未指向任何版本。</p>}</section>
  </>;
}

export function History({ skip }: { skip: number }) {
  const summary = useRead('gitSummary', []);
  const log = useRead('gitLog', [{ skip, limit: HISTORY_LIMIT }]);
  const repo = summary.resource.state === 'ready' ? summary.resource.data : null;
  if (summary.resource.state === 'error' && unavailable(summary.resource.error)) return <section className="work-main git-view" id="git-start">
    <PageHeading index="05" name="版本索引" title="Git 變更" /><Unavailable retry={summary.retry} /></section>;
  return <><section className="work-main git-view" id="git-start"><PageHeading index="05" name="版本索引" title="Git 變更" />
    <a data-git="worktree" href={gitHref({ rev: WORKTREE, skip })} className="git-worktree-link"><FolderGit2 size={21} aria-hidden="true" /><strong>工作區</strong>
      <span>{repo ? repo.changed || repo.untracked ? `${number.format(repo.changed)} 個已追蹤變更 · ${number.format(repo.untracked)} 個未追蹤` : '乾淨，沒有待提交的變更' : '檢視未提交的變更'}</span>
      <ArrowRight size={16} aria-hidden="true" /></a>
    {log.resource.state === 'ready' ? <Timeline data={log.resource.data} skip={skip} head={repo?.head?.sha} />
      : <Pending resource={log.resource} retry={log.retry} label="讀取提交時間軸…" />}</section>
    <Panel label="Git 分支資訊" className="git-view git-panel">{summary.resource.state === 'ready' ? <BranchInfo summary={summary.resource.data} skip={skip} />
      : <Pending resource={summary.resource} retry={summary.retry} label="讀取分支資訊…" />}</Panel></>;
}
