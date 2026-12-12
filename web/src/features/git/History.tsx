import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FolderGit2, GitBranch, GitCommitHorizontal, GitMerge, Search } from 'lucide-react';
import type { GitLog, GitSummary } from '@contract';
import { useHeld, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { fullDate, shortDate, t } from '../../i18n';
import { parseHash } from '../../routes';
import { Delta, Pending, Unavailable, unavailable } from './GitState';
import { useCommitPreview } from './CommitPreview';
import { commitGraph } from './CommitGraph';
import { gitHref, HISTORY_LIMIT, logQuery, readGitLocation, WORKTREE } from './gitRoutes';
import type { HistoryLocation } from './gitRoutes';

export interface HistoryReturn { key: string; target: string; top: number }

export function historyReturn(target: EventTarget): HistoryReturn | null {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[data-git="commit"], a[data-git="worktree"], a[data-git="tip"]') : null;
  if (!link) return null;
  const sha = link.dataset.sha;
  const { skip, scope, q } = readGitLocation(parseHash(link.getAttribute('href')!).params);
  return { key: gitHref({ skip, scope, q }), top: window.scrollY,
    target: `a[data-git="${link.dataset.git}"]${sha ? `[data-sha="${CSS.escape(sha)}"]` : ''}` };
}

function HistoryControls({ route, branches, repo }: { route: HistoryLocation; branches: string[]; repo: GitSummary | null }) {
  const { scope, q } = route;
  const [value, setValue] = useState(q);
  useLayoutEffect(() => { setValue(q); }, [q, scope]);
  const branch = repo?.branch ?? (repo?.head ? 'HEAD' : '');
  return <form className="git-history-controls" role="search" aria-label={t.git.searchCommits} onSubmit={event => {
    event.preventDefault();
    window.location.hash = gitHref({ scope, q: value.trim() });
  }}>
    <label><GitBranch size={16} aria-hidden="true" />
      <select aria-label={t.git.branchScope} value={scope} onChange={event => {
        window.location.hash = gitHref({ scope: event.target.value, q: value.trim() });
      }}>
        <option value="current">{t.git.currentBranch}{branch && ` · ${branch}`}</option>
        <option value="all">{t.git.allBranches}</option>
        {scope !== 'current' && scope !== 'all' && !branches.includes(scope) && <option value={scope}>{scope}</option>}
        {(['refs/heads/', 'refs/remotes/'] as const).map(prefix => {
          const names = branches.filter(name => name.startsWith(prefix));
          return names.length > 0 && <optgroup key={prefix} label={prefix === 'refs/heads/' ? t.git.localBranches : t.git.remoteBranches}>
            {names.map(name => <option key={name} value={name}>{name.slice(prefix.length)}</option>)}
          </optgroup>;
        })}
      </select>
    </label>
    <div className="git-history-search">
      <input type="search" value={value} aria-label={t.git.searchCommits} placeholder={t.git.searchHint} onChange={event => {
        setValue(event.target.value);
        if (!event.target.value && q) window.location.hash = gitHref({ scope });
      }} />
      <button type="submit" aria-label={t.common.search} title={t.common.search}><Search size={16} aria-hidden="true" /></button>
    </div>
  </form>;
}

function Timeline({ data, route, head }: { data: GitLog; route: HistoryLocation; head?: string }) {
  const { trigger, preview } = useCommitPreview(data.commits);
  const graph = commitGraph(data);
  const { skip, scope, q } = route;
  return <><header className="git-section-title"><h2>{graph ? t.git.commitGraph : t.git.searchResults}</h2>{data.commits.length > 0 &&
    <small>{t.git.commitRange(skip + 1, skip + data.commits.length)}</small>}</header>
    {q && <p className="git-filtered">{t.git.flatMatches} <a href={gitHref({ scope })}>{t.git.clearSearch}</a></p>}
    {data.commits.length === 0 ? <Empty title={skip ? t.git.noCommitsPage : q ? t.git.noMatches : t.git.noCommits}>
      {skip > 0 && <a className="arrow-link" href={gitHref({ scope, q })}>{t.git.latestCommits}</a>}</Empty> :
      <ol className="git-timeline">{data.commits.map((c, i) => {
        const time = new Date(c.date);
        const refs = c.decorations ? c.decorations.split(', ') : [];
        return <li key={c.sha}>
          <a data-git="commit" data-sha={c.sha} data-commit-id={c.sha} href={gitHref({ rev: c.sha, skip, scope, q })} className="git-entry" {...trigger(c.sha)}>
            {graph?.[i]}
            <span className="git-entry-body">
              <span className="git-entry-subject">
                {c.parents.length > 1 && <><GitMerge size={16} aria-hidden="true" />
                  <span className="visually-hidden">{t.git.mergeParents(c.parents.map(id => id.slice(0, 8)).join(', '))}</span></>}
                {refs.slice(0, 2).map((ref, index) =>
                  <code className="git-ref" data-head={c.sha === head && ref.startsWith('HEAD') || undefined} key={index}>{ref}</code>)}
                {refs.length > 2 && <span className="git-more-refs">…</span>}
                <strong>{c.subject || t.git.noCommitSubject}</strong>
              </span>
              <span className="git-entry-meta"><span>{c.author}</span>
                <span>{t.git.fileCount(c.files_changed)}</span><Delta added={c.insertions} deleted={c.deletions} hints={false} /></span>
            </span>
            <span className="git-entry-id"><code>{c.short}</code>
              <time dateTime={c.date} aria-label={fullDate.format(time)}>{shortDate.format(time)}</time></span>
          </a>
        </li>;
      })}</ol>}
    {preview}
    {(skip > 0 || data.has_more) && <nav className="git-pages" aria-label={t.git.commitPages}>
      {skip > 0 && <a data-git="newer" href={gitHref({ skip: Math.max(0, skip - HISTORY_LIMIT), scope, q })}><ArrowLeft size={16} aria-hidden="true" />{t.git.newerCommits}</a>}
      {data.has_more && <a data-git="older" href={gitHref({ skip: skip + HISTORY_LIMIT, scope, q })}>{t.git.olderCommits}<ArrowRight size={16} aria-hidden="true" /></a>}
    </nav>}
  </>;
}

function BranchInfo({ summary, route }: { summary: GitSummary; route: HistoryLocation }) {
  const { branch, upstream, ahead, behind, head } = summary;
  return <><PanelHeading kicker={t.git.versionHistory}>{t.git.currentVersion}</PanelHeading>
    <section className="git-tip"><div className="kicker">{t.git.latestCommit}</div>{head ? <>
      <a className="git-tip-link" data-git="tip" data-sha={head.sha} data-commit-id={head.sha} href={gitHref({ ...route, rev: head.sha })}><GitCommitHorizontal size={16} aria-hidden="true" />{t.git.viewChanges}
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

export function History({ route, returnPoint }: { route: HistoryLocation; returnPoint: RefObject<HistoryReturn | null> }) {
  const summary = useRead('gitSummary', []);
  const log = useRead('gitLog', [logQuery(route)]);
  const held = useHeld(log.resource.state === 'ready' ? { state: 'ready', data: { log: log.resource.data, route } } : log.resource);
  const shown = held.state === 'ready' && held.data.route.scope === route.scope && held.data.route.q === route.q ? held.data : null;
  const repo = summary.resource.state === 'ready' ? summary.resource.data : null;
  const page = useRef<HTMLElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const shownKey = shown && gitHref(shown.route);
  const handled = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!shownKey || handled.current === shownKey) return;
    const first = handled.current === null;
    handled.current = shownKey;
    const point = returnPoint.current;
    if (first && point?.key === shownKey) {
      window.scrollTo(0, point.top);
      page.current?.parentElement?.querySelector<HTMLElement>(point.target)?.focus({ preventScroll: true });
      return;
    }
    page.current?.scrollIntoView({ block: 'start' });
  }, [shownKey, returnPoint]);
  useSwitchMotion(timeline, shownKey);
  if (summary.resource.state === 'error' && unavailable(summary.resource.error)) return <section className="work-main git-view" id="git-start">
    <PageHeading name={t.git.projectVersion} title={t.git.title} /><Unavailable retry={summary.retry} /></section>;
  const status = repo ? [repo.branch, repo.changed || repo.untracked
    ? t.git.statusSummary(repo.changed, repo.untracked) : t.git.noUncommitted].filter(Boolean).join(' · ') : t.git.projectVersion;
  return <><section ref={page} className="work-main git-view" id="git-start">
    <PageHeading name={status} title={t.git.title} tools={
      <a data-git="worktree" href={gitHref({ ...(shown?.route ?? route), rev: WORKTREE })} className="button quiet"><FolderGit2 size={16} aria-hidden="true" />
        {t.git.uncommittedChanges}<ArrowRight size={14} aria-hidden="true" /></a>
    } />
    <HistoryControls route={route} branches={held.state === 'ready' ? held.data.log.branches : []} repo={repo} />
    <div ref={shown ? timeline : undefined} aria-busy={log.fetching}>{shown ? <Timeline data={shown.log} route={shown.route} head={repo?.head?.sha} />
      : <Pending resource={held.state === 'ready' ? { state: 'loading' } : held} retry={log.retry} label={t.git.loadingTimeline} />}</div></section>
    <Panel label={t.git.branchInfo} className="git-view git-panel">{summary.resource.state === 'ready' ? <BranchInfo summary={summary.resource.data} route={shown?.route ?? route} />
      : <Pending resource={summary.resource} retry={summary.retry} label={t.git.loadingBranch} />}</Panel></>;
}
