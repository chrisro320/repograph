import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, FolderGit2, GitBranch, GitCommitHorizontal } from 'lucide-react';
import type { GitLog, GitSummary } from '@contract';
import { useHeld, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { fullDate, number, shortDate, t } from '../../i18n';
import { dayKey } from '../../shared/format';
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

function Timeline({ data, skip, head }: { data: GitLog; skip: number; head?: string }) {
  return <><header className="git-section-title"><h2>{t.git.committedVersions}</h2>{data.commits.length > 0 &&
    <small>{t.git.commitRange(skip + 1, skip + data.commits.length)}</small>}</header>
    {data.commits.length === 0 ? <Empty title={skip ? t.git.noCommitsPage : t.git.noCommits}>
      {skip > 0 && <a className="arrow-link" href={gitHref()}>{t.git.latestCommits}</a>}</Empty> :
      <ol className="git-timeline">{data.commits.map((c, i) => {
        const day = dayKey(c.date), time = new Date(c.date);
        const clock = [time.getHours(), time.getMinutes()].map(value => number.format(value).padStart(2, '0')).join(':');
        return <li key={c.sha}>
          {(i === 0 || day !== dayKey(data.commits[i - 1].date)) && <h3 className="git-day"><time dateTime={day}>{shortDate.format(time)}</time></h3>}
          <a data-git="commit" data-sha={c.sha} data-commit-id={c.sha} href={gitHref({ rev: c.sha, skip })} className="git-entry">
            <time className="git-time" dateTime={c.date} title={fullDate.format(time)}>{clock}</time>
            <span className="git-entry-body"><strong>{c.subject || t.git.noCommitSubject}</strong><span className="git-entry-meta">
              <span>{c.author}</span>{c.sha === head && <span className="git-head-tag">{t.git.latestVersion}</span>}
              <span>{t.git.fileCount(c.files_changed)}</span><Delta added={c.insertions} deleted={c.deletions} /></span></span>
            <ChevronRight size={16} aria-hidden="true" /></a>
        </li>;
      })}</ol>}
    {(skip > 0 || data.has_more) && <nav className="git-pages" aria-label={t.git.commitPages}>
      {skip > 0 && <a data-git="newer" href={gitHref({ skip: Math.max(0, skip - HISTORY_LIMIT) })}><ArrowLeft size={16} aria-hidden="true" />{t.git.newerCommits}</a>}
      {data.has_more && <a data-git="older" href={gitHref({ skip: skip + HISTORY_LIMIT })}>{t.git.olderCommits}<ArrowRight size={16} aria-hidden="true" /></a>}
    </nav>}
  </>;
}

function BranchInfo({ summary, skip }: { summary: GitSummary; skip: number }) {
  const { branch, upstream, ahead, behind, head } = summary;
  return <><PanelHeading kicker={t.git.versionHistory}>{t.git.currentVersion}</PanelHeading>
    <section className="git-tip"><div className="kicker">{t.git.latestCommit}</div>{head ? <>
      <a className="git-tip-link" data-git="tip" data-sha={head.sha} data-commit-id={head.sha} href={gitHref({ rev: head.sha, skip })}><GitCommitHorizontal size={16} aria-hidden="true" />{t.git.viewChanges}
        <ArrowRight size={16} aria-hidden="true" /></a><h3 data-commit-id={head.sha}>{head.subject || t.git.noCommitSubject}</h3>
      <p className="git-notes">{head.author} · <time dateTime={head.date}>{fullDate.format(new Date(head.date))}</time></p>
    </> : <p className="git-notes">{t.git.noCommittedVersion}</p>}</section>
    <details className="git-details"><summary>{t.git.viewBranchInfo}</summary>
      <div className="git-branch"><GitBranch size={20} aria-hidden="true" />{branch ? <code>{branch}</code> : <strong>{t.git.viewingRevision}</strong>}</div>
      <dl className="git-facts"><div><dt>{t.git.remoteBranch}</dt><dd>{upstream ? <code>{upstream}</code> : t.git.notConfigured}</dd></div>
        {upstream && <div><dt>{t.git.comparedToRemote}</dt><dd className="git-tracking"><span><ArrowUp size={14} aria-hidden="true" />{t.git.ahead(ahead)}</span>
          <span><ArrowDown size={14} aria-hidden="true" />{t.git.behind(behind)}</span></dd></div>}</dl>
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
  useSwitchMotion(timeline, shownSkip);
  if (summary.resource.state === 'error' && unavailable(summary.resource.error)) return <section className="work-main git-view" id="git-start">
    <PageHeading name={t.git.projectVersion} title={t.git.title} /><Unavailable retry={summary.retry} /></section>;
  const status = repo ? [repo.branch, repo.changed || repo.untracked
    ? t.git.statusSummary(repo.changed, repo.untracked) : t.git.noUncommitted].filter(Boolean).join(' · ') : t.git.projectVersion;
  return <><section ref={page} className="work-main git-view" id="git-start">
    <PageHeading name={status} title={t.git.title} tools={
      <a data-git="worktree" href={gitHref({ rev: WORKTREE, skip: shownSkip ?? skip })} className="button quiet"><FolderGit2 size={16} aria-hidden="true" />
        {t.git.uncommittedChanges}<ArrowRight size={14} aria-hidden="true" /></a>
    } />
    <div ref={shown ? timeline : undefined}>{held.state === 'ready' ? <Timeline data={held.data.log} skip={held.data.skip} head={repo?.head?.sha} />
      : <Pending resource={held} retry={log.retry} label={t.git.loadingTimeline} />}</div></section>
    <Panel label={t.git.branchInfo} className="git-view git-panel">{summary.resource.state === 'ready' ? <BranchInfo summary={summary.resource.data} skip={shownSkip ?? skip} />
      : <Pending resource={summary.resource} retry={summary.retry} label={t.git.loadingBranch} />}</Panel></>;
}
