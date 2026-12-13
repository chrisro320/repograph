import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { ChevronsUpDown, CircleAlert, CircleCheck, CirclePause, LoaderCircle, Moon, PanelLeftClose, PanelLeftOpen, Search as SearchIcon, Settings, Sun } from 'lucide-react';
import type { Meta } from '@contract';
import { SlidingSelection } from '../shared/SlidingSelection';
import { SourceLink } from '../shared/SourceLink';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { themeNames } from '../design/theme';
import type { Theme } from '../design/theme';
import { ResizeHandle } from '../design/ui';
import { number, t } from '../i18n';
import { rememberedHref } from './navigationHistory';
import type { NavEntry, NavGroup } from './registry';
import './sidebar.css';

const narrowQuery = window.matchMedia('(max-width: 900px)');
const subscribeNarrow = (listener: () => void) => {
  narrowQuery.addEventListener('change', listener);
  return () => narrowQuery.removeEventListener('change', listener);
};
export const useNarrow = () => useSyncExternalStore(subscribeNarrow, () => narrowQuery.matches);

export function Sidebar({ groups, activeKey, requestedHash, view, inboxCount, repo, projectStatus, meta, settled, rail, narrow, onRail, theme, onTheme, onSearch, searchShortcut, switcher, notifications }: {
  groups: NavGroup[]; activeKey: string | undefined; requestedHash: string | null; view: View; inboxCount: number;
  repo: string; projectStatus: string; meta: Meta | null; settled: boolean; rail: boolean; narrow: boolean; onRail: () => void;
  theme: Theme; onTheme: () => void; onSearch: () => void; searchShortcut: string; switcher: ReactNode; notifications: ReactNode;
}) {
  const ThemeIcon = theme === 'paper' ? Sun : Moon;
  const StatusIcon = meta?.scan.state === 'error' ? CircleAlert : meta?.watch.state === 'paused' ? CirclePause
    : meta?.scan.state === 'ready' && meta.watch.state === 'active' ? CircleCheck : LoaderCircle;
  const otherTheme = themeNames[theme === 'paper' ? 'stone' : 'paper'];
  const tip = (label: string) => rail ? label : undefined;
  const { params } = parseHash(requestedHash ?? '');
  const inlineReturn = view === 'docs' && params.has('path') || view === 'tree' && params.get('view') !== 'modules' || view === 'units'
    || view === 'assets' && (params.has('quick') || params.has('path') || params.has('set'))
    || view === 'inbox' && (params.has('round') || params.has('preview'));
  return <aside className="app-sidebar" aria-label={t.app.sidebar.label}>
    {!rail && <ResizeHandle className="sidebar-resize" scope="root" property="--sidebar-user" storageKey="repograph.sidebar-width"
      min={200} max={360} reserve={720} label={t.app.sidebar.resize} />}
    <div className="sidebar-top">
      <a href={href('overview')} className="wordmark" aria-label={t.app.sidebar.overview} title={tip('Repograph')}>
        <span className="wordmark-full" aria-hidden="true">Repograph</span><span className="wordmark-mark" aria-hidden="true">R</span>
      </a>
      {!narrow && <button type="button" className="icon-button sidebar-rail-toggle" onClick={onRail} aria-expanded={!rail}
        aria-label={rail ? t.app.expandSidebar : t.app.collapseSidebar} title={rail ? t.app.expandSidebar : t.app.collapseSidebar}>
        {rail ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
      </button>}
    </div>
    <button type="button" className="project-trigger" popoverTarget="project-info" aria-label={t.app.sidebar.projectInfo(repo)} aria-description={projectStatus} title={repo}>
      <span className="project-mark" aria-hidden="true">{Array.from(repo)[0]}<StatusIcon size={16} className="project-signal" data-state={meta?.scan.state} data-watch={meta?.watch.state} /></span>
      <span className="project-name"><strong>{repo}</strong><span className="visually-hidden" role="status">{projectStatus}</span></span>
      <ChevronsUpDown size={14} aria-hidden="true" />
    </button>
    {switcher}
    <button type="button" className="sidebar-search" onClick={onSearch} aria-label={t.app.sidebar.search(searchShortcut)}
      aria-keyshortcuts="Control+K Meta+K" title={tip(t.app.sidebar.search(searchShortcut))}>
      <SearchIcon size={16} aria-hidden="true" /><span>{t.common.search}</span><kbd aria-hidden="true">{searchShortcut}</kbd>
    </button>
    {!inlineReturn && <SourceLink sidebar />}
    <SlidingSelection as="nav" aria-label={t.app.sidebar.navigation} className="sidebar-nav" options=".sidebar-link" scrollSelection data-pending={!settled || undefined}>
      {groups.map(group => <div key={group.label} className="sidebar-group" role="group" aria-label={group.label}>
        <span className="sidebar-group-label" aria-hidden="true">{group.label}</span>
        {group.entries.map(entry => <SidebarLink key={entry.key} entry={entry} active={entry.key === activeKey} requestedHash={requestedHash}
          count={entry.view === 'inbox' ? inboxCount : 0} tip={tip(entry.section.label)} />)}
      </div>)}
    </SlidingSelection>
    <div className="sidebar-foot">
      {notifications}
      <a className="sidebar-link select-row" href={rememberedHref(href('settings'))} aria-current={view === 'settings' ? 'page' : undefined} title={tip(t.app.sections.settings)}>
        <Settings size={16} aria-hidden="true" /><span>{t.app.sections.settings}</span>
      </a>
      <button type="button" className="sidebar-link select-row" onClick={onTheme} aria-label={t.app.switchTheme(otherTheme)} title={tip(t.app.switchTheme(otherTheme))}>
        <ThemeIcon size={16} aria-hidden="true" /><span>{themeNames[theme]}</span>
      </button>
    </div>
  </aside>;
}

function SidebarLink({ entry, active, requestedHash, count, tip }: { entry: NavEntry; active: boolean; requestedHash: string | null; count: number; tip?: string }) {
  const key = href(entry.view, { type: entry.type });
  const Icon = entry.section.icon;
  return <a className="sidebar-link select-row" href={active ? requestedHash ?? key : rememberedHref(key)} aria-current={active ? 'page' : undefined} title={tip}>
    <Icon size={16} aria-hidden="true" /><span>{entry.section.label}</span>
    {count > 0 && <b className="sidebar-count">{number.format(count)}</b>}
  </a>;
}
