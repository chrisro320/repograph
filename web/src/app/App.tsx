import { Activity, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, RefObject } from 'react';
import { ChevronDown, CircleAlert, Inbox, LoaderCircle, Moon, PanelLeft, Search as SearchIcon, Settings, Sun } from 'lucide-react';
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
import { UndoBar } from '../shared/UndoBar';
import { ScanContent } from './Scan';
import { ProjectSwitcher } from './ProjectSwitcher';
import { useFollowProject } from '../shared/projectHost';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { navigationKey, rememberedHref, rememberNavigation, scopeNavigation } from './navigationHistory';
import { changeNavPlacement, readNavPreferences, saveNavPreferences, undoNavPlacement } from './navPreferences';
import type { NavPlacement, NavPreferences, NavSettings } from './navPreferences';
import { useRoute } from './useRoute';
import { useScreenPresentation } from './useScreenPresentation';
import { navigation, sections } from './registry';
import type { NavEntry, ScreenProps } from './registry';
import { chooseSkin, skinNames, themeNames, useTheme } from '../design/theme';
import type { Skin } from '../design/theme';
import { AssistantBubble } from '../features/assistant/AssistantBubble';
import { AssistantDrawer } from '../features/assistant/AssistantDrawer';
import type { AssistantSpot } from '../features/assistant/assistantPlacement';
import { toggleAssistant, useAssistant } from '../shared/assistantStore';
import './shell.css';

const searchShortcut = shortcutLabel('K');
const directoryKey = 'repograph.atlas.open';
const noComposition = { files: 0, media: 0, docs: 0, code: 0 };
const placementLabels = { primary: '主要導覽', tools: '工具選單' } satisfies Record<NavPlacement, string>;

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
  useFollowProject(meta);
  scopeNavigation(meta?.repo_root ?? '');
  const { active, slots, load, waiting, error: screenError, retry, shown, firstShown } = useScreenPresentation(destination.hash, meta?.scan.version ?? 0, meta?.repo_root ?? '');
  const hash = active ? slots[active]!.hash : destination.hash;
  const { view, params } = useMemo(() => parseHash(hash), [hash]);
  const { rescan, rescanning, error: rescanError } = useRescan();
  const { theme, skin, toggle } = useTheme();
  const assistant = useAssistant();
  const [assistantSpot, setAssistantSpot] = useState<AssistantSpot | null>(null);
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
  const repoRoot = meta?.repo_root ?? null;
  const [personalNav, setPersonalNav] = useState<(NavSettings & { root: string }) | null>(null);
  const initialNav = useMemo(() => ({ value: repoRoot ? readNavPreferences(repoRoot) : {} }), [repoRoot]);
  const settings: NavSettings = personalNav?.root === repoRoot ? personalNav : initialNav;
  const { value: preferences } = settings;
  const unitTypes = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const composition = meta?.composition ?? noComposition;
  const navigationSettled = meta ? meta.scan.state === 'error' && !meta.scan.version
    || (!!meta.composition && directory.resource.state !== 'loading') : error != null;
  const git = meta?.git_available ?? false;
  const { primary, maintenance, entries } = useMemo(() => navigation(unitTypes ?? [], composition, git, preferences),
    [unitTypes, composition.files, composition.media, composition.docs, composition.code, git, preferences]);
  function placeNavigation(next: NavSettings) {
    if (!repoRoot) return;
    try {
      saveNavPreferences(repoRoot, next.value);
      setPersonalNav({ root: repoRoot, ...next });
    } catch {
      const previous = next.notice ? undefined : settings.notice?.previous;
      setPersonalNav({ root: repoRoot, value: preferences, notice: { message: '無法儲存導覽設定。', previous, undoable: !!previous, tone: 'error' } });
    }
  }
  const activeSlot = useRef<HTMLDivElement>(null);
  const previousView = useRef<View | null>(null);
  useLayoutEffect(() => {
    const previous = previousView.current;
    previousView.current = active;
    if (!previous || !active || previous === active || !activeSlot.current) return;
    const from = primary.findIndex(entry => entry.view === previous);
    const to = primary.findIndex(entry => entry.view === active);
    const direction = from < 0 || to < 0 ? 0 : Math.sign(to - from);
    switchIn(activeSlot.current, direction, active !== 'assets');
  }, [active, primary]);
  const section = entries.find(entry => entry.view === view && (view !== 'units' || entry.type === params.get('type')))?.section ?? sections[view];
  const requestedEntry = entries.find(entry => entry.view === destination.view &&
    (entry.view !== 'units' || entry.type === destination.params.get('type')));
  const requestedLabel = requestedEntry?.section.label ?? sections[destination.view].label;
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
      ...(Object.keys(skinNames) as Skin[]).filter(other => other !== skin).map(other => ({ label: `改用${skinNames[other]}材質`, run: () => chooseSkin(other) })),
      ...hasDirectory ? [{ label: directoryOpen ? '收合目錄樹' : '展開目錄樹', run: toggleDirectory }] : [],
      ...meta && !rescanning ? [{ label: '重新掃描專案', run: () => void rescan() }] : [],
      ...hasAssistant ? [{ label: assistant.open ? '關閉助理' : '開啟助理', run: toggleAssistant }] : [],
      { label: '查看這一頁的快捷鍵', run: () => {
        const dialogs = Array.from(document.querySelectorAll('dialog[open]'));
        setShortcutMap({ open: true, groups: shortcutsFor(dialogs.at(search ? -2 : -1) ?? null) });
      } },
      ...maintenance.map(entry => ({ label: /^[A-Za-z]/.test(entry.section.label) ? `前往 ${entry.section.label}` : `前往${entry.section.label}`,
        detail: entry.view === 'units' ? '專案單元' : '專案維護',
        run: () => { window.location.hash = rememberedHref(href(entry.view, { type: entry.type })); } })),
    ],
  }, sectionLevel.site);
  const projectRoot = meta?.repo_root ?? '';
  useEffect(() => {
    if (!projectRoot) return;
    const remember = (event: HashChangeEvent) => rememberNavigation(new URL(event.newURL).hash);
    rememberNavigation(window.location.hash);
    window.addEventListener('hashchange', remember, true);
    return () => window.removeEventListener('hashchange', remember, true);
  }, [projectRoot]);
  useEffect(() => { document.title = `${section.label} · ${repo} — Repograph`; }, [repo, section.label]);

  const ThemeIcon = theme === 'paper' ? Sun : Moon;
  const toolsMenu = useRef<HTMLDivElement>(null);
  const liveMenu = useRef({ entries, preferences, maintenance });
  liveMenu.current = { entries, preferences, maintenance };
  const [closingMenu, setClosingMenu] = useState<{ entries: NavEntry[]; preferences: NavPreferences; maintenance: NavEntry[] } | null>(null);
  useEffect(() => {
    const element = toolsMenu.current;
    if (!element) return;
    let closeGeneration = 0;
    let closeFrame = 0;
    const unpin = () => {
      element.removeAttribute('data-closing');
      element.style.removeProperty('position-anchor');
      element.style.removeProperty('inset');
      element.style.removeProperty('margin');
      element.style.removeProperty('inline-size');
      element.style.removeProperty('block-size');
    };
    const clearClose = () => {
      closeGeneration++;
      cancelAnimationFrame(closeFrame);
      closeFrame = 0;
      unpin();
      setClosingMenu(null);
    };
    const onBeforeToggle = (event: Event) => {
      const { newState } = event as ToggleEvent;
      if (newState === 'closed') {
        const generation = ++closeGeneration;
        cancelAnimationFrame(closeFrame);
        const rect = element.getBoundingClientRect();
        const width = element.offsetWidth;
        const height = element.offsetHeight;
        if (width > 0 && height > 0) {
          const translate = getComputedStyle(element).translate;
          const parts = translate && translate !== 'none' ? translate.split(/\s+/) : [];
          const tx = parseFloat(parts[0] ?? '') || 0;
          const ty = parseFloat(parts[1] ?? '') || 0;
          const left = rect.left + (rect.width - width) / 2 - tx;
          const top = rect.top + (rect.height - height) / 2 - ty;
          element.style.setProperty('position-anchor', 'none');
          element.style.setProperty('inset', `${top}px auto auto ${left}px`);
          element.style.setProperty('margin', '0');
          element.style.setProperty('inline-size', `${width}px`);
          element.style.setProperty('block-size', `${height}px`);
        }
        element.setAttribute('data-closing', '');
        setClosingMenu(liveMenu.current);
        closeFrame = requestAnimationFrame(() => {
          closeFrame = 0;
          if (generation !== closeGeneration || element.matches(':popover-open')) return;
          const exitAnimations = element.getAnimations().filter(animation => animation.playState === 'running');
          if (!exitAnimations.length) {
            clearClose();
            return;
          }
          void Promise.allSettled(exitAnimations.map(animation => animation.finished)).then(() => {
            if (generation === closeGeneration && !element.matches(':popover-open')) clearClose();
          });
        });
      } else {
        clearClose();
      }
    };
    element.addEventListener('beforetoggle', onBeforeToggle);
    return () => {
      element.removeEventListener('beforetoggle', onBeforeToggle);
      closeGeneration++;
      cancelAnimationFrame(closeFrame);
      unpin();
    };
  }, []);
  const menu = closingMenu ?? { entries, preferences, maintenance };
  function navLink(entry: NavEntry, inMenu = false) {
    const location = (inMenu ? menu.preferences : preferences)[entry.key] ?? entry.automatic;
    return <NavigationLink key={entry.key} entry={entry} inMenu={inMenu} visible={location === (inMenu ? 'tools' : 'primary')}
      active={entry.key === requestedEntry?.key} requestedHash={requestedHash} />;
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
        <ProjectSwitcher meta={meta} repo={repo} rescan={rescan} rescanning={rescanning} rescanError={rescanError} refresh={refresh} />
      </div>
      <div className="header-navigation" data-pending={!navigationSettled || undefined}>
        <SlidingSelection as="nav" aria-label="主要導覽" className="primary-nav" scrollSelection>
          {entries.map(entry => navLink(entry))}
        </SlidingSelection>
        <button type="button" className="maintenance-trigger select-row" popoverTarget="maintenance-links"
          data-row-selected={maintenance.some(entry => entry === requestedEntry) || undefined}>
          工具<ChevronDown size={14} aria-hidden="true" />
        </button>
        <div id="maintenance-links" ref={toolsMenu} className="header-popover maintenance-links" popover="auto">
          <span className="menu-label" inert={!menu.maintenance.some(entry => entry.view === 'units')}>專案單元</span>
          {menu.entries.filter(entry => entry.view === 'units').map(entry => navLink(entry, true))}
          <span className="menu-label" inert={!menu.maintenance.some(entry => entry.view !== 'units')}>專案工具</span>
          {menu.entries.filter(entry => entry.view !== 'units').map(entry => navLink(entry, true))}
          {repoRoot && <details className="nav-preferences">
            <summary className="select-row">自訂此專案的導覽</summary>
            {menu.entries.map(({ key, section, automatic }) => <label key={key}>
              <span>{section.label}</span>
              <select value={menu.preferences[key] ?? ''} aria-label={`${section.label}的導覽位置`} aria-keyshortcuts="Control+Z Meta+Z" onChange={event => {
                const place = event.currentTarget.value as NavPlacement | '';
                placeNavigation(changeNavPlacement(preferences, key, section.label, place));
              }}>
                <option value="">自動（{placementLabels[automatic]}）</option>
                <option value="primary">固定至主要導覽</option>
                <option value="tools">移到工具選單</option>
              </select>
            </label>)}
            <Button className="quiet" aria-disabled={!Object.keys(menu.preferences).length} onClick={() => {
              if (Object.keys(preferences).length) placeNavigation({ value: {}, notice: { message: '已恢復自動導覽', undoable: true, previous: preferences } });
            }}>全部恢復自動</Button>
          </details>}
        </div>
      </div>
      <div className="header-controls">
        <button type="button" className="header-search" onClick={() => setSearch(true)} aria-label={`搜尋專案（${searchShortcut}）`}
          aria-keyshortcuts="Control+K Meta+K" title={`搜尋專案（${searchShortcut}）`}><SearchIcon size={16} aria-hidden="true" /><span>搜尋專案</span><kbd aria-hidden="true">{searchShortcut}</kbd></button>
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
      <CircleAlert size={20} aria-hidden="true" /><span><strong>專案暫時無法更新</strong></span>
      <Button onClick={refresh}>重新連線</Button>
    </div> : active && waiting ? <div className="workspace-notice" role="status" ref={notice}>
      <LoaderCircle size={16} className="spinning workspace-notice-spinner" aria-hidden="true" /><span>正在準備{requestedLabel}…</span>
    </div> : null}
    <UndoBar notice={settings.notice ?? null} canUndo={!!settings.notice?.previous} canJudge={false} undoing={false}
      onUndo={() => placeNavigation(undoNavPlacement(settings))} onDismiss={() => setPersonalNav(current => current && { root: current.root, value: current.value })} />
    <Search open={search} repoRoot={meta?.repo_root ?? null} onClose={() => setSearch(false)} />
    <ShortcutMap open={shortcutMap.open} groups={shortcutMap.groups} onClose={() => setShortcutMap(map => ({ ...map, open: false }))} />
    <AnchorTooltip />
    {meta && <AssistantDrawer meta={meta} spot={assistantSpot} />}
    {hasAssistant && <AssistantBubble onPositionChange={setAssistantSpot} />}
  </>;
}

function NavigationLink({ entry, inMenu, visible, active, requestedHash }: {
  entry: NavEntry; inMenu: boolean; visible: boolean; active: boolean; requestedHash: string | null;
}) {
  const key = href(entry.view, { type: entry.type });
  const Icon = entry.section.icon;
  return <a className="select-row" inert={!visible} href={active ? requestedHash ?? key : rememberedHref(key)}
    aria-current={active && visible ? 'page' : undefined}
    onClick={inMenu ? event => event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover() : undefined}>
    {inMenu && <Icon size={16} aria-hidden="true" />}<span>{entry.section.label}</span>
  </a>;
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
