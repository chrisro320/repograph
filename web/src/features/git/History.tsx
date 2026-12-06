import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, FolderGit2, GitBranch, GitCommitHorizontal } from 'lucide-react';
import type { GitLog, GitSummary } from '@contract';
import { useHeld, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { dayKey, fullDate, number, shortDate } from '../../shared/format';
import { parseHash } from '../../routes';
import { Delta, Pending, Unavailable, unavailable } from './GitState';
import { gitHref, HISTORY_LIMIT, readGitLocation, WORKTREE } from './gitRoutes';

export interface HistoryReturn { skip: number; target: string; top: number }

export function historyReturn(target: EventTarget): HistoryReturn | null {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[data-git="commit"], a[data-git="worktree"], a[data-git="tip"]') : null;
  if (!link) return null;
  const sha = link.dataset.sha;
  return { skip: readGitLocation(parseHash(link.getAttribute('href')!).params).skip, top: window.scrollY,
    target: `a[data-git="${link.dataset.git}"]${sha ? `[data-sha="${CSS.escape(sha)}"]` : ''}` };
}

const clock = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function Timeline({ data, skip, head }: { data: GitLog; skip: number; head?: string }) {
  return <><header className="git-section-title"><h2>已提交的版本</h2>{data.commits.length > 0 &&
    <small>第 {number.format(skip + 1)}–{number.format(skip + data.commits.length)} 筆</small>}</header>
    {data.commits.length === 0 ? <Empty title={skip ? '這一頁沒有提交' : '尚未建立提交'}>
      {skip ? <a className="arrow-link" href={gitHref()}>回到最新提交</a> : '建立首次提交後，就能在這裡追溯檔案的變更。'}</Empty> :
      <ol className="git-timeline">{data.commits.map((c, i) => {
        const day = dayKey(c.date), time = new Date(c.date);
        return <li key={c.sha}>
          {(i === 0 || day !== dayKey(data.commits[i - 1].date)) && <h3 className="git-day"><time dateTime={day}>{shortDate.format(time)}</time></h3>}
          <a data-git="commit" data-sha={c.sha} href={gitHref({ rev: c.sha, skip })} className="git-entry">
            <time className="git-time" dateTime={c.date} title={fullDate.format(time)}>{clock.format(time)}</time>
            <span className="git-entry-body"><strong>{c.subject || '（沒有提交標題）'}</strong><span className="git-entry-meta">
              <span>{c.author}</span>{c.sha === head && <span className="git-head-tag">最新版本</span>}
              <span>{number.format(c.files_changed)} 個檔案</span><Delta added={c.insertions} deleted={c.deletions} /></span></span>
            <ChevronRight size={16} aria-hidden="true" /></a>
        </li>;
      })}</ol>}
    {(skip > 0 || data.has_more) && <nav className="git-pages" aria-label="提交分頁">
      {skip > 0 && <a data-git="newer" href={gitHref({ skip: Math.max(0, skip - HISTORY_LIMIT) })}><ArrowLeft size={16} aria-hidden="true" />較新的提交</a>}
      {data.has_more && <a data-git="older" href={gitHref({ skip: skip + HISTORY_LIMIT })}>較舊的提交<ArrowRight size={16} aria-hidden="true" /></a>}
    </nav>}
  </>;
}

function BranchInfo({ summary, skip }: { summary: GitSummary; skip: number }) {
  const { branch, upstream, ahead, behind, head } = summary;
  return <><PanelHeading kicker="版本記錄">目前的專案版本</PanelHeading>
    <section className="git-tip"><div className="kicker">最近一次提交</div>{head ? <>
      <a className="git-tip-link" data-git="tip" data-sha={head.sha} href={gitHref({ rev: head.sha, skip })}><GitCommitHorizontal size={16} aria-hidden="true" />查看這次變更
        <ArrowRight size={16} aria-hidden="true" /></a><h3>{head.subject || '（沒有提交標題）'}</h3>
      <p className="git-notes">{head.author} · <time dateTime={head.date}>{fullDate.format(new Date(head.date))}</time></p>
    </> : <p className="git-notes">還沒有提交的版本。</p>}</section>
    <details className="git-details"><summary>查看 Git 分支資訊</summary>
      <div className="git-branch"><GitBranch size={20} aria-hidden="true" />{branch ? <code>{branch}</code> : <strong>正在看指定版本</strong>}</div>
      <dl className="git-facts"><div><dt>對應的遠端分支</dt><dd>{upstream ? <code>{upstream}</code> : '未設定'}</dd></div>
        {upstream && <div><dt>和遠端相比</dt><dd className="git-tracking"><span><ArrowUp size={14} aria-hidden="true" />多 {number.format(ahead)} 筆</span>
          <span><ArrowDown size={14} aria-hidden="true" />少 {number.format(behind)} 筆</span></dd></div>}</dl>
    </details>
  </>;
}

export function History({ skip, returnPoint }: { skip: number; returnPoint: RefObject<HistoryReturn | null> }) {
  const summary = useRead('gitSummary', []);
  const log = useRead('gitLog', [{ skip, limit: HISTORY_LIMIT }]);
  const held = useHeld(log.resource.state === 'ready' ? { state: 'ready', data: { log: log.resource.data, skip } } : log.resource);
  const shown = held.state === 'ready' ? held.data : null;
  const repo = summary.resource.state === 'ready' ? summary.resource.data : null;
  const page = useRef<HTMLElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const shownSkip = shown?.skip;
  const handledSkip = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (shownSkip === undefined || handledSkip.current === shownSkip) return;
    const first = handledSkip.current === undefined;
    handledSkip.current = shownSkip;
    const point = returnPoint.current;
    if (first && point?.skip === shownSkip) {
      window.scrollTo(0, point.top);
      page.current?.parentElement?.querySelector<HTMLElement>(point.target)?.focus({ preventScroll: true });
      return;
    }
    page.current?.scrollIntoView({ block: 'start' });
  }, [shownSkip, returnPoint]);
  useSwitchMotion(timeline, shownSkip, shownSkip === undefined ? undefined : shownSkip / HISTORY_LIMIT);
  if (summary.resource.state === 'error' && unavailable(summary.resource.error)) return <section className="work-main git-view" id="git-start">
    <PageHeading name="專案版本" title="Git 變更" /><Unavailable retry={summary.retry} /></section>;
  return <><section ref={page} className="work-main git-view" id="git-start"><PageHeading name="專案版本" title="Git 變更" />
    <a data-git="worktree" href={gitHref({ rev: WORKTREE, skip: shownSkip ?? skip })} className="git-worktree-link"><FolderGit2 size={20} aria-hidden="true" />
      <div><strong>尚未提交的變更</strong>
        <span>{repo ? repo.changed || repo.untracked ? `${number.format(repo.changed)} 檔有修改 · ${number.format(repo.untracked)} 個新檔案` : '目前檔案和最新版本相同' : '比較現在的檔案與最新版本'}</span></div>
      <ArrowRight size={16} aria-hidden="true" /></a>
    <div ref={shown ? timeline : undefined}>{held.state === 'ready' ? <Timeline data={held.data.log} skip={held.data.skip} head={repo?.head?.sha} />
      : <Pending resource={held} retry={log.retry} label="讀取提交時間軸…" />}</div></section>
    <Panel label="Git 分支資訊" className="git-view git-panel">{summary.resource.state === 'ready' ? <BranchInfo summary={summary.resource.data} skip={shownSkip ?? skip} />
      : <Pending resource={summary.resource} retry={summary.retry} label="讀取分支資訊…" />}</Panel></>;
}
