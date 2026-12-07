import { Activity, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, RefObject } from 'react';
import { ChevronDown, CircleAlert, Inbox, LoaderCircle, Lock, LockOpen, Moon, PanelLeft, Search as SearchIcon, Settings, Sparkles, Sun } from 'lucide-react';
import { mockControls } from '../api';
import { errorMessage, useMeta, useRead, useRescan } from '../api/hooks';
import { Search } from './Search';
import { ShortcutMap } from './ShortcutMap';
import { Button, PageHeading, Skeleton } from '../design/ui';
import { switchIn, usePresenceMotion } from '../design/motion';
import { AnchorTooltip } from '../design/tooltip';
import { Failure } from '../shared/ui';
import { useInboxCounts } from '../shared/inboxCounts';
import { isTypingTarget, shortcutLabel } from '../shared/shortcuts';
import { sectionLevel, shortcutsFor, useCommandSection } from '../shared/commandRegistry';
import type { ShortcutGroup } from '../shared/commandRegistry';
import { SlidingSelection } from '../shared/SlidingSelection';
import { ScanContent, ScanIndicator, WatchDetails } from './Scan';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { navigationKey, rememberedHref, rememberNavigation } from './navigationHistory';
import { useRoute } from './useRoute';
import { useScreenPresentation } from './useScreenPresentation';
import { navigation, sections } from './registry';
import type { ScreenProps } from './registry';
import { themeNames, useTheme } from '../design/theme';
import { AssistantDrawer } from '../features/assistant/AssistantDrawer';
import { toggleAssistant, useAssistant } from '../shared/assistantStore';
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

declare global { interface Window { repographDesktop?: { ready(): void; readonly version?: string } } }

export function App() {
  const destination = useRoute();
  const { meta, error, refresh } = useMeta();
  const { active, slots, load, waiting, error: screenError, retry, shown, firstShown } = useScreenPresentation(destination.hash, meta?.scan.version ?? 0, meta?.repo_root ?? '');
  const hash = active ? slots[active]!.hash : destination.hash;
  const { view, params } = useMemo(() => parseHash(hash), [hash]);
  const { rescan, rescanning, error: rescanError } = useRescan();
  const { theme, toggle } = useTheme();
  const assistant = useAssistant();
  const hasAssistant = !!meta?.assistants.length;
  const [search, setSearch] = useState(false);
  const [shortcutMap, setShortcutMap] = useState<{ open: boolean; groups: readonly ShortcutGroup[] }>({ open: false, groups: [] });
  const notice = usePresenceMotion<HTMLDivElement>();
  const [directoryOpen, setDirectoryOpen] = useState(initialDirectoryOpen);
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
  const activeSlot = useRef<HTMLDivElement>(null);
  const previousView = useRef<View | null>(null);
  useLayoutEffect(() => {
    const previous = previousView.current;
    previousView.current = active;
    if (!previous || !active || previous === active || !activeSlot.current) return;
    const from = primary.findIndex(entry => entry.view === previous);
    const to = primary.findIndex(entry => entry.view === active);
    const direction = from < 0 || to < 0 ? 0 : Math.sign(to - from);
    for (const child of activeSlot.current.children) {
      if (child instanceof HTMLElement) switchIn(child, direction, active !== 'assets');
    }
  }, [active, primary]);
  const activeTool = maintenance.find(entry => entry.view === view && (view !== 'units' || entry.type === params.get('type')));
  const section = activeTool?.section ?? sections[view];
  const requestedTool = maintenance.find(entry => entry.view === destination.view &&
    (entry.view !== 'units' || entry.type === destination.params.get('type')));
  const requestedLabel = requestedTool?.section.label ?? sections[destination.view].label;
  const requestedHash = navigationKey(destination.hash) ? destination.hash : null;
  const projectStatus = !meta ? error ? '無法連線' : '正在開啟專案' : meta.watch.state === 'paused' ? '自動更新暫停'
    : meta.watch.state === 'recovering' ? '正在恢復自動更新'
    : meta.scan.state === 'error' ? '掃描未完成' : meta.scan.state === 'ready' ? '自動更新已開啟' : '正在核對檔案';
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShortcutMap(map => map.open ? { ...map, open: false } : map);
        setSearch(true);
      } else if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.defaultPrevented
          && !isTypingTarget(event.target)) {
        event.preventDefault();
        const groups = shortcutsFor(Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? null);
        setShortcutMap(map => map.open ? { ...map, open: false } : { open: true, groups });
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  const otherTheme = themeNames[theme === 'paper' ? 'stone' : 'paper'];
  useCommandSection({
    title: '全站',
    shortcuts: [
      { keys: [searchShortcut], label: '搜尋，或輸入 > 執行指令' },
      { keys: ['?'], label: '這一頁的快捷鍵' },
      { keys: ['Esc'], label: '關閉對話框或面板' },
      { keys: ['←', '→'], label: '聚焦分隔線時調整欄寬，Enter 還原' },
    ],
    commands: [
      { label: `切換為${otherTheme}主題`, run: toggle },
      ...hasDirectory ? [{ label: directoryOpen ? '收合目錄樹' : '展開目錄樹', run: toggleDirectory }] : [],
      ...meta && !rescanning ? [{ label: '重新掃描專案', detail: '重新核對專案裡的檔案', run: () => void rescan() }] : [],
      ...hasAssistant ? [{ label: assistant.open ? '關閉助理' : '開啟助理', detail: '問問這個專案', run: toggleAssistant }] : [],
      { label: '查看這一頁的快捷鍵', detail: '也可以按 ?', run: () => {
        const dialogs = Array.from(document.querySelectorAll('dialog[open]'));
        setShortcutMap({ open: true, groups: shortcutsFor(dialogs.at(search ? -2 : -1) ?? null) });
      } },
      ...maintenance.map(entry => ({ label: /^[A-Za-z]/.test(entry.section.label) ? `前往 ${entry.section.label}` : `前往${entry.section.label}`,
        detail: entry.view === 'units' ? '工作追蹤' : '專案維護',
        run: () => { window.location.hash = rememberedHref(href(entry.view, { type: entry.type })); } })),
    ],
  }, sectionLevel.site);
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
    const active = entry.type ? requestedTool === entry : entry.view === destination.view;
    const Icon = entry.section.icon;
    return <a className="select-row" key={key} href={active ? requestedHash ?? key : rememberedHref(key)} aria-current={active ? 'page' : undefined}
      onClick={inMenu ? event => event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover() : undefined}>
      {inMenu && <Icon size={16} aria-hidden="true" />}{entry.section.label}
    </a>;
  }
  return <>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>跳到主要內容</a>
    <header className="app-header">
      <div className="header-identity">
        <a href={href('overview')} className="wordmark" aria-label="Repograph 專案總覽">Repograph</a>
        <button type="button" className="project-trigger" popoverTarget="project-info" aria-label={`專案資訊：${repo}`} aria-description={projectStatus} title={repo}>
          <span className="project-name"><strong>{repo}</strong>
            <span className="project-status" role="status"><i className="project-signal" data-state={meta?.scan.state} data-watch={meta?.watch.state} />{projectStatus}</span>
          </span><ChevronDown size={14} aria-hidden="true" />
        </button>
        <div className="header-popover project-info" id="project-info" popover="auto">
          <span className="menu-label">目前開啟的專案</span>
          <strong>{repo}</strong>{meta && <p className="project-location">{meta.repo_root}</p>}
          <div className="project-facts"><ScanIndicator meta={meta} />
            {meta && (changeMockMode ? <button type="button" className="access-tag" onClick={changeMockMode} aria-label={meta.read_only ? '切換為可寫入模式' : '切換為唯讀模式'}>
              <ModeIcon size={14} />{access}</button> : <span className="access-tag"><ModeIcon size={14} />{access}</span>)}</div>
          {meta && <WatchDetails meta={meta} rescan={rescan} rescanning={rescanning} error={rescanError} />}
          {meta && <small>Repograph {meta.version}</small>}
        </div>
      </div>
      <SlidingSelection as="nav" aria-label="主要導覽" className="primary-nav">
        {primary.map(entry => navLink(entry))}
        <button type="button" className="maintenance-trigger select-row" popoverTarget="maintenance-links" data-row-selected={!!requestedTool || destination.view === 'units' || undefined}>
          任務與工具<ChevronDown size={14} aria-hidden="true" /></button>
        <div id="maintenance-links" className="header-popover maintenance-links" popover="auto">
          {!!unitTypes?.length && <><span className="menu-label">工作追蹤</span>
            {maintenance.filter(entry => entry.view === 'units').map(entry => navLink(entry, true))}</>}
          <span className="menu-label">專案維護</span>
          {maintenance.filter(entry => entry.view !== 'units').map(entry => navLink(entry, true))}
        </div>
      </SlidingSelection>
      <div className="header-controls">
        <button type="button" className="header-search" onClick={() => setSearch(true)} aria-label={`搜尋專案（${searchShortcut}）`}
          aria-keyshortcuts="Control+K Meta+K" title={`搜尋專案（${searchShortcut}）`}><SearchIcon size={16} aria-hidden="true" /><span>搜尋專案</span><kbd aria-hidden="true">{searchShortcut}</kbd></button>
        {hasAssistant && <button type="button" id="assistant-trigger" className="header-action" aria-expanded={assistant.open} aria-controls="assistant-drawer"
          title="助理" aria-label="助理" onClick={toggleAssistant}><Sparkles size={16} /><span>助理</span></button>}
        <a className="header-action inbox-trigger select-row" href={href('inbox')} aria-current={destination.view === 'inbox' ? 'page' : undefined}
          aria-label={counts?.total ? `待處理收件匣，${counts.total} 筆` : '待處理收件匣'} title="待處理收件匣">
          <Inbox size={16} /><span>待處理收件匣</span>{!!counts?.total && <b className="inbox-badge">{counts.total.toLocaleString()}</b>}</a>
        <button type="button" className="header-action directory-trigger" hidden={!hasDirectory} aria-expanded={hasDirectory ? directoryOpen : undefined}
          aria-label={directoryOpen ? '收合目錄樹' : '展開目錄樹'} aria-controls={hasDirectory && active ? `${view}-directory` : undefined}
          title={directoryOpen ? '收合目錄樹' : '展開目錄樹'} onClick={toggleDirectory}><PanelLeft size={16} /><span>目錄樹</span></button>
        <a className="header-action select-row" href={rememberedHref(href('settings'))} aria-current={destination.view === 'settings' ? 'page' : undefined} title="設定" aria-label="設定"><Settings size={16} /><span>設定</span></a>
        <button type="button" className="header-action" onClick={toggle} title={`切換為${themeNames[theme === 'paper' ? 'stone' : 'paper']}主題`}
          aria-label={`切換為${themeNames[theme === 'paper' ? 'stone' : 'paper']}主題`}><ThemeIcon size={16} /><span>{themeNames[theme]}</span></button>
      </div>
    </header>
    <main id="main-content" className="workspace" tabIndex={-1}>
      <ScanContent meta={meta} error={error} refresh={refresh} rescan={rescan} title={requestedLabel}>
        {meta && (Object.entries(slots) as [View, { hash: string; screen: ComponentType<ScreenProps> }][]).map(([kept, slot]) => <KeptScreen
          key={kept} view={kept} hash={slot.hash} requestedHash={kept === destination.view ? destination.hash : slot.hash}
          screen={slot.screen} active={kept === active} slotRef={kept === active ? activeSlot : undefined} meta={meta} directoryOpen={directoryOpen} shown={shown} />)}
        {!active && (screenError || load) && <section className="work-main workspace-start">
          <PageHeading name={repo} title={requestedLabel} />
          {screenError ? <Failure error={screenError.error} retry={retry} />
            : destination.view === 'assets' || destination.view === 'docs'
              ? <Skeleton variant="gallery" sidebar={directoryOpen} label={`正在開啟${requestedLabel}…`} />
            : destination.view === 'tree'
              ? <Skeleton variant="tree" count={10} label={`正在開啟${requestedLabel}…`} />
            : destination.view === 'inbox' || destination.view === 'cleanup'
              ? <Skeleton variant="rows" thumb count={6} label={`正在開啟${requestedLabel}…`} />
            : destination.view === 'git' || destination.view === 'settings'
              ? <Skeleton variant="rows" count={6} label={`正在開啟${requestedLabel}…`} />
            : destination.view === 'units'
              ? <Skeleton variant="cards" count={6} label={`正在開啟${requestedLabel}…`} />
              : <Skeleton variant="panel" label={`正在開啟${requestedLabel}…`} />}
        </section>}
      </ScanContent>
    </main>
    {active && screenError ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>暫時無法開啟{requestedLabel}</strong><small>{errorMessage(screenError.error)}</small></span>
      <Button onClick={retry}>重試</Button>
    </div> : active && rescanError ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>未能重新掃描</strong><small>{errorMessage(rescanError)}</small></span>
      <Button onClick={() => void rescan()}>再掃描一次</Button>
    </div> : active && error ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>專案暫時無法更新</strong><small>目前的畫面會保留，可以繼續閱讀。</small></span>
      <Button onClick={refresh}>重新連線</Button>
    </div> : active && waiting ? <div className="workspace-notice" role="status" ref={notice}>
      <LoaderCircle size={16} className="spinning workspace-notice-spinner" aria-hidden="true" /><span>正在準備{requestedLabel}…</span>
    </div> : null}
    <Search open={search} repoRoot={meta?.repo_root ?? null} onClose={() => setSearch(false)} />
    <ShortcutMap open={shortcutMap.open} groups={shortcutMap.groups} onClose={() => setShortcutMap(map => ({ ...map, open: false }))} />
    <AnchorTooltip />
    {meta && <AssistantDrawer meta={meta} />}
  </>;
}

function KeptScreen({ view, active, slotRef, screen: Screen, shown, ...props }: Omit<ScreenProps, 'params'> & {
  view: View; active: boolean; slotRef?: RefObject<HTMLDivElement | null>; screen: ComponentType<ScreenProps>; shown: (view: View) => void;
}) {
  const params = useMemo(() => parseHash(props.hash).params, [props.hash]);
  return <Activity mode={active ? 'visible' : 'hidden'}>
    <div className="screen-slot" ref={slotRef}>
      <Suspense fallback={<section className="work-main"><Skeleton variant="panel" label="讀取頁面…" /></section>}>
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
