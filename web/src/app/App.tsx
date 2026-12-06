import { Activity, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { ChevronDown, Inbox, Lock, LockOpen, Moon, PanelLeft, Search as SearchIcon, Settings, Sun } from 'lucide-react';
import { mockControls } from '../api';
import { useMeta, useRead, useRescan } from '../api/hooks';
import { Search } from './Search';
import { Loading } from '../design/ui';
import { Failure } from '../shared/ui';
import { useInboxCounts } from '../shared/inboxCounts';
import { shortcutLabel } from '../shared/shortcuts';
import { ScanContent, ScanIndicator, WatchDetails } from './Scan';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { navigationKey, rememberedHref, rememberNavigation } from './navigationHistory';
import { useRoute } from './useRoute';
import { useScreenPresentation } from './useScreenPresentation';
import { navigation, sections } from './registry';
import type { ScreenProps } from './registry';
import { themeNames, useTheme } from '../design/theme';
import './shell.css';

const searchShortcut = shortcutLabel('K');
const directoryKey = 'repograph.atlas.open';

function initialDirectoryOpen() {
  try {
    const saved = localStorage.getItem(directoryKey);
    if (saved !== null) return saved === 'true';
  } catch {}
  return window.matchMedia('(min-width: 961px)').matches;
}

declare global { interface Window { repographDesktop?: { ready(): void } } }

export function App() {
  const destination = useRoute();
  const { meta, error, refresh } = useMeta();
  const { active, slots, load, error: screenError, retry, shown, firstShown } = useScreenPresentation(destination.hash, meta?.scan.version ?? 0, meta?.repo_root ?? '');
  const hash = active ? slots[active]!.hash : destination.hash;
  const { view, params } = useMemo(() => parseHash(hash), [hash]);
  const currentHash = navigationKey(hash) ? hash : null;
  const { rescan, rescanning, error: rescanError } = useRescan();
  const { theme, toggle } = useTheme();
  const [search, setSearch] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(initialDirectoryOpen);
  const projectTrigger = useRef<HTMLButtonElement>(null);
  const projectInfo = useRef<HTMLDivElement>(null);
  const watchFocused = useRef(false);
  const watchDegraded = !!meta && meta.watch.state !== 'active';
  useLayoutEffect(() => {
    if (watchDegraded) return;
    const openDetails = projectInfo.current?.matches(':popover-open');
    if (!openDetails && !watchFocused.current) return;
    if (openDetails) projectInfo.current?.hidePopover();
    watchFocused.current = false;
    projectTrigger.current?.focus({ preventScroll: true });
  }, [watchDegraded]);
  const hasDirectory = view === 'assets' || view === 'docs';
  function toggleDirectory() {
    const next = !directoryOpen;
    setDirectoryOpen(next);
    try { localStorage.setItem(directoryKey, String(next)); } catch {}
  }
  const repo = meta?.project_name ?? '本機專案';
  const directory = useRead('units', meta?.scan.version ? [] : null);
  const { counts, taxonomy, review } = useInboxCounts(!!meta?.scan.version);
  const headerSettled = (counts !== null || taxonomy.resource.state === 'error' || review.resource.state === 'error')
    && directory.resource.state !== 'loading';
  const settled = !!firstShown && headerSettled;
  useEffect(() => {
    if (!settled) return;
    let live = true;
    void document.fonts.ready.then(() => { if (live) window.repographDesktop?.ready(); });
    return () => { live = false; };
  }, [settled]);
  const unitTypes = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const { primary, maintenance } = useMemo(() => navigation(unitTypes ?? []), [unitTypes]);
  const activeTool = maintenance.find(entry => entry.view === view && (view !== 'units' || entry.type === params.get('type')));
  const section = activeTool?.section ?? sections[view];
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  useEffect(() => {
    const remember = (event: HashChangeEvent) => rememberNavigation(new URL(event.newURL).hash);
    rememberNavigation(window.location.hash);
    window.addEventListener('hashchange', remember, true);
    return () => window.removeEventListener('hashchange', remember, true);
  }, []);
  useEffect(() => { document.title = `${section.label} · ${repo} — Repograph`; }, [repo, section.label]);

  const toggleReadOnly = mockControls?.toggleReadOnly;
  const changeMockMode = toggleReadOnly && (() => { toggleReadOnly(); refresh(); });
  const ThemeIcon = theme === 'paper' ? Sun : Moon;
  const ModeIcon = meta?.catalog_writable ? LockOpen : Lock;
  const access = meta?.read_only ? '唯讀' : meta?.catalog_writable ? '可寫入' : '無法寫入';
  function navLink(entry: (typeof primary)[number], inMenu = false) {
    const key = href(entry.view, { type: entry.type });
    const active = entry.type ? activeTool === entry : entry.view === view;
    const Icon = entry.section.icon;
    return <a key={key} href={active ? currentHash ?? key : rememberedHref(key)} aria-current={active ? 'page' : undefined}
      onClick={inMenu ? event => event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover() : undefined}>
      {inMenu && <Icon size={16} aria-hidden="true" />}{entry.section.label}
    </a>;
  }
  return <>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>跳到主要內容</a>
    <header className="app-header">
      <div className="header-identity">
        <a href={href('overview')} className="wordmark" aria-label="Repograph 專案總覽"><span className="brand-seal" aria-hidden="true">圖</span><span>Repograph</span></a>
        <button type="button" ref={projectTrigger} className="project-trigger" popoverTarget="project-info" aria-label={`專案資訊：${repo}`} title={repo}>
          <i className="project-signal" data-state={meta?.scan.state} data-watch={meta?.watch.state} /><strong>{repo}</strong><ChevronDown size={13} aria-hidden="true" />
        </button>
        {watchDegraded && <button type="button" className="header-action watch-trigger" popoverTarget="project-info"
          onFocus={() => { watchFocused.current = true; }} onBlur={() => { watchFocused.current = false; }}>
          {meta.watch.state === 'paused' ? '自動更新暫停' : '恢復核對中…'}</button>}
        <div className="header-popover project-info" ref={projectInfo} id="project-info" popover="auto">
          <strong>{repo}</strong>{meta && <code>{meta.repo_root}</code>}
          <div className="project-facts"><ScanIndicator meta={meta} />
            {meta && (changeMockMode ? <button type="button" className="access-tag" onClick={changeMockMode} aria-label={meta.read_only ? '切換為可寫入模式' : '切換為唯讀模式'}>
              <ModeIcon size={13} />{access}</button> : <span className="access-tag"><ModeIcon size={13} />{access}</span>)}</div>
          {meta && <WatchDetails meta={meta} rescan={rescan} rescanning={rescanning} />}
          {meta && <small>Repograph / v{meta.version}</small>}
        </div>
        <button type="button" className="header-search" onClick={() => setSearch(true)} aria-label="搜尋專案（Ctrl 或 Command + K）" title={`搜尋專案（${searchShortcut}）`}><SearchIcon size={17} /></button>
      </div>
      <nav aria-label="主要導覽" className="primary-nav">
        {primary.map(entry => navLink(entry))}
        <button type="button" className="maintenance-trigger" popoverTarget="maintenance-links" data-active={!!activeTool || view === 'units' || undefined}>
          維護與任務<ChevronDown size={13} aria-hidden="true" /></button>
        <div id="maintenance-links" className="header-popover maintenance-links" popover="auto">
          {maintenance.map(entry => navLink(entry, true))}
        </div>
      </nav>
      <div className="header-controls">
        <a className="header-action inbox-trigger" href={href('inbox')} aria-current={view === 'inbox' ? 'page' : undefined}
          aria-label={counts?.total ? `待處理收件匣，${counts.total} 筆` : '待處理收件匣'} title="待處理收件匣">
          <Inbox size={16} /><span>待處理收件匣</span>{!!counts?.total && <b className="inbox-badge">{counts.total.toLocaleString()}</b>}</a>
        <button type="button" className="header-action" disabled={!hasDirectory} aria-expanded={hasDirectory ? directoryOpen : undefined}
          aria-label={hasDirectory && directoryOpen ? '收合目錄樹' : '展開目錄樹'} aria-controls={hasDirectory && active ? `${view}-directory` : undefined}
          title={hasDirectory ? (directoryOpen ? '收合目錄樹' : '展開目錄樹') : '畫廊與文件閱覽提供目錄樹'} onClick={toggleDirectory}><PanelLeft size={16} /><span>目錄樹</span></button>
        <a className="header-action" href={href('settings')} aria-current={view === 'settings' ? 'page' : undefined} title="設定" aria-label="設定"><Settings size={16} /><span>設定</span></a>
        <button type="button" className="header-action" onClick={toggle} title={`切換為${themeNames[theme === 'paper' ? 'stone' : 'paper']}主題`}
          aria-label={`切換為${themeNames[theme === 'paper' ? 'stone' : 'paper']}主題`}><ThemeIcon size={16} /><span>{themeNames[theme]}</span></button>
      </div>
    </header>
    <main id="main-content" className="workspace" tabIndex={-1}>
      {rescanError != null && <div className="workspace-error"><Failure error={rescanError} retry={() => void rescan()} /></div>}
      <ScanContent meta={meta} error={error} refresh={refresh} rescan={rescan} title={section.label}>
        {meta && (Object.entries(slots) as [View, Pick<ScreenProps, 'hash' | 'previewTarget'> & { screen: ComponentType<ScreenProps> }][]).map(([kept, slot]) => <KeptScreen
          key={kept} view={kept} hash={slot.hash} requestedHash={kept === destination.view ? destination.hash : slot.hash}
          screen={slot.screen} active={kept === active} meta={meta} directoryOpen={directoryOpen} previewTarget={slot.previewTarget} shown={shown} />)}
        {screenError ? <section className="work-main"><Failure error={screenError.error} retry={retry} /></section>
          : load ? <section className="work-main"><Loading>讀取頁面…</Loading></section> : null}
      </ScanContent>
    </main>
    <Search open={search} onClose={() => setSearch(false)} />
  </>;
}

function KeptScreen({ view, active, screen: Screen, shown, ...props }: Omit<ScreenProps, 'params'> & {
  view: View; active: boolean; screen: ComponentType<ScreenProps>; shown: (view: View) => void;
}) {
  const params = useMemo(() => parseHash(props.hash).params, [props.hash]);
  return <Activity mode={active ? 'visible' : 'hidden'}>
    <div className="screen-slot">
      <Suspense fallback={<section className="work-main"><Loading>讀取頁面…</Loading></section>}>
        <Screen {...props} params={params} />
        <ScreenShown view={view} shown={shown} />
      </Suspense>
    </div>
  </Activity>;
}

function ScreenShown({ view, shown }: { view: View; shown: (view: View) => void }) {
  useEffect(() => { shown(view); }, [shown, view]);
  return null;
}
