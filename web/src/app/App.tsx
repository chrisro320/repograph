import { Activity, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, RefObject } from 'react';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { errorMessage, useMeta, useRead, useRescan } from '../api/hooks';
import { Search } from './Search';
import { ShortcutMap } from './ShortcutMap';
import { Button, DirectoryToggle, PageHeading, Skeleton } from '../design/ui';
import { switchIn, usePresenceMotion } from '../design/motion';
import { AnchorTooltip } from '../design/tooltip';
import { ScrollRail } from '../design/ScrollRail';
import { t } from '../i18n';
import { Failure } from '../shared/ui';
import { FileContext } from './FileContext';
import { useInboxCounts } from '../shared/inboxCounts';
import { isTypingTarget, shortcutLabel } from '../shared/shortcuts';
import { sectionLevel, shortcutsFor, useCommandSection } from '../shared/commandRegistry';
import type { ShortcutGroup } from '../shared/commandRegistry';
import { ScanContent } from './Scan';
import { ProjectSwitcher } from './ProjectSwitcher';
import { WindowBar } from './WindowBar';
import { useFollowProject } from '../shared/projectHost';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { navigationKey, rememberedHref, rememberNavigation, scopeNavigation } from './navigationHistory';
import { Sidebar, useNarrow } from './Sidebar';
import { NotificationDrawer, NotificationTrigger, useNotifications } from './Notifications';
import { useRoute } from './useRoute';
import { trackPlace } from './readingPlace';
import { SourceContext } from '../shared/SourceLink';
import type { SearchPlace } from '../shared/sourceHistory';
import { useScreenPresentation } from './useScreenPresentation';
import { navigation, sections } from './registry';
import type { ScreenProps } from './registry';
import { chooseSkin, skinNames, themeNames, useTheme } from '../design/theme';
import type { Skin } from '../design/theme';
import { AssistantBubble } from '../features/assistant/AssistantBubble';
import { AssistantDrawer } from '../features/assistant/AssistantDrawer';
import type { AssistantSpot } from '../features/assistant/assistantPlacement';
import { openAssistant, toggleAssistant, useAssistant } from '../shared/assistantStore';
import './shell.css';

const searchShortcut = shortcutLabel('K');
const directoryKey = 'repograph.atlas.open';
const noComposition = { files: 0, media: 0, docs: 0, code: 0 };
const railKey = 'repograph.sidebar.rail';
const selectableContent = 'pre, .markdown, .patch-table, .git-commit-body, .structure-value, .assistant-turn[data-role="user"]';

function initialRail() {
  try { return localStorage.getItem(railKey) === 'true'; } catch { return false; }
}

function initialDirectoryOpen() {
  try {
    const saved = localStorage.getItem(directoryKey);
    if (saved !== null) return saved === 'true';
  } catch {}
  return window.matchMedia('(min-width: 961px)').matches;
}

declare global {
  interface Window {
    repographDesktop?: {
      ready(): void;
      readonly version?: string;
      copyFiles?(paths: string[]): Promise<boolean>;
      copyText?(text: string): Promise<boolean>;
    };
  }
}

export function App() {
  const { meta, error, refresh } = useMeta();
  const projectRoot = meta?.repo_root ?? '';
  const destination = useRoute(projectRoot);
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
  const [search, setSearch] = useState<boolean | SearchPlace>(false);
  const notifications = useNotifications(meta);
  const [shortcutMap, setShortcutMap] = useState<{ open: boolean; groups: readonly ShortcutGroup[] }>({ open: false, groups: [] });
  const notice = usePresenceMotion<HTMLDivElement>();
  const [directoryOpen, setDirectoryOpen] = useState(initialDirectoryOpen);
  const hasDirectory = view === 'assets' || view === 'docs';
  function toggleDirectory() {
    const next = !directoryOpen;
    setDirectoryOpen(next);
    try { localStorage.setItem(directoryKey, String(next)); } catch {}
  }
  const repo = meta?.project_name ?? t.app.localProject;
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
  const composition = meta?.composition ?? noComposition;
  const navigationSettled = meta ? meta.scan.state === 'error' && !meta.scan.version
    || (!!meta.composition && directory.resource.state !== 'loading') : error != null;
  const git = meta?.git_available ?? false;
  const { groups, entries } = useMemo(() => navigation(unitTypes ?? [], composition, git),
    [unitTypes, composition.files, composition.media, composition.docs, composition.code, git]);
  const narrow = useNarrow();
  const [railChoice, setRailChoice] = useState(initialRail);
  const rail = narrow || railChoice;
  useLayoutEffect(() => { document.documentElement.toggleAttribute('data-rail', rail); }, [rail]);
  function toggleRail() {
    const next = !railChoice;
    setRailChoice(next);
    try { localStorage.setItem(railKey, String(next)); } catch {}
  }
  const activeSlot = useRef<HTMLDivElement>(null);
  const previousView = useRef<View | null>(null);
  useLayoutEffect(() => {
    const previous = previousView.current;
    previousView.current = active;
    if (!previous || !active || previous === active || !activeSlot.current) return;
    switchIn(activeSlot.current);
  }, [active]);
  const section = entries.find(entry => entry.view === view && (view !== 'units' || entry.type === params.get('type')))?.section ?? sections[view];
  const requestedEntry = entries.find(entry => entry.view === destination.view &&
    (entry.view !== 'units' || entry.type === destination.params.get('type')));
  const requestedLabel = requestedEntry?.section.label ?? sections[destination.view].label;
  const requestedHash = navigationKey(destination.hash) ? destination.hash : null;
  const projectStatus = !meta ? error ? t.app.disconnected : t.app.openingProject : meta.watch.state === 'paused' ? t.app.watchPaused
    : meta.watch.state === 'recovering' ? t.app.watchRecovering
    : meta.scan.state === 'error' ? t.app.scanIncomplete : meta.scan.state === 'ready' ? t.app.watching : t.app.checkingFiles;
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShortcutMap(map => map.open ? { ...map, open: false } : map);
        setSearch(true);
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a' && !event.defaultPrevented
          && !isTypingTarget(event.target)) {
        event.preventDefault();
        const selection = document.getSelection();
        const focus = event.target instanceof Element ? event.target : null;
        const anchor = selection?.anchorNode;
        const caret = anchor instanceof Element ? anchor : anchor?.parentElement ?? null;
        const region = focus?.closest(selectableContent)
          ?? (caret && (!focus || focus === document.body || focus.contains(caret)) ? caret.closest(selectableContent) : null);
        if (region) selection?.selectAllChildren(region);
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
    title: t.app.global,
    shortcuts: [
      { keys: [searchShortcut], label: t.app.searchCommand },
      { keys: ['?'], label: t.app.shortcuts },
      { keys: ['Esc'], label: t.app.closeDialogPanel },
      { keys: ['←', '→'], label: t.app.resizeShortcut },
      { keys: [shortcutLabel('A')], label: t.app.selectContent },
    ],
    commands: [
      { label: t.app.switchTheme(otherTheme), run: toggle },
      ...(Object.keys(skinNames) as Skin[]).filter(other => other !== skin).map(other => ({ label: t.app.switchSkin(skinNames[other]), run: () => chooseSkin(other) })),
      ...hasDirectory ? [{ label: directoryOpen ? t.design.collapseDirectory : t.design.expandDirectory, run: toggleDirectory }] : [],
      ...meta && !rescanning ? [{ label: t.app.rescanProject, run: () => void rescan() }] : [],
      ...hasAssistant ? [{ label: assistant.open ? t.assistant.close : t.app.openAssistant, run: toggleAssistant }] : [],
      { label: t.app.viewShortcuts, run: () => {
        const dialogs = Array.from(document.querySelectorAll('dialog[open]'));
        setShortcutMap({ open: true, groups: shortcutsFor(dialogs.at(search ? -2 : -1) ?? null) });
      } },
      ...narrow ? [] : [{ label: rail ? t.app.expandSidebar : t.app.collapseSidebar, run: toggleRail }],
      ...groups.flatMap(group => group.entries.map(entry => ({ label: t.app.goTo(entry.section.label),
        detail: group.label,
        run: () => { window.location.hash = rememberedHref(href(entry.view, { type: entry.type })); } }))),
    ],
  }, sectionLevel.site);
  const entry = active && destination.hash === hash ? destination.entry : null;
  useLayoutEffect(() => {
    if (!entry || !activeSlot.current) return;
    setSearch(entry.place?.search ?? false);
    if (entry.place?.assistant && !assistant.open) openAssistant();
    return trackPlace(activeSlot.current, hash, entry.place, destination.save);
  }, [entry, hash, destination.save]);
  useEffect(() => {
    if (!projectRoot) return;
    const remember = () => rememberNavigation(window.location.hash);
    remember();
    window.addEventListener('hashchange', remember, true);
    return () => window.removeEventListener('hashchange', remember, true);
  }, [projectRoot]);
  useEffect(() => { document.title = t.app.windowTitle(section.label, repo); }, [repo, section.label]);

  return <SourceContext value={entry}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>{t.app.skipContent}</a>
    <Sidebar groups={groups} activeKey={requestedEntry?.key} requestedHash={requestedHash} view={destination.view} inboxCount={counts?.total ?? 0}
      repo={repo} projectStatus={projectStatus} meta={meta} settled={navigationSettled} rail={rail} narrow={narrow} onRail={toggleRail}
      theme={theme} onTheme={toggle} onSearch={() => setSearch(true)} searchShortcut={searchShortcut}
      switcher={<ProjectSwitcher meta={meta} repo={repo} rescan={rescan} rescanning={rescanning} rescanError={rescanError} refresh={refresh} />}
      notifications={<NotificationTrigger count={notifications.packs.length} tip={rail ? t.app.notifications.title : undefined} />} />
    <WindowBar />
    <NotificationDrawer state={notifications} />
    <main id="main-content" className="workspace" tabIndex={-1}>
      <ScanContent meta={meta} error={error} refresh={refresh} rescan={rescan} title={requestedLabel}>
        {meta && (Object.entries(slots) as [View, { hash: string; screen: ComponentType<ScreenProps> }][]).map(([kept, slot]) => <DirectoryToggle key={kept}
          value={kept === 'assets' || kept === 'docs' ? { open: directoryOpen, toggle: toggleDirectory, controls: `${kept}-directory` } : null}>
          <KeptScreen view={kept} hash={slot.hash} requestedHash={kept === destination.view ? destination.hash : slot.hash}
            screen={slot.screen} active={kept === active} slotRef={kept === active ? activeSlot : undefined} meta={meta} directoryOpen={directoryOpen} shown={shown} />
        </DirectoryToggle>)}
        {!active && (screenError || load) && <section className="work-main workspace-start">
          <PageHeading name={repo} title={requestedLabel} />
          {screenError ? <Failure error={screenError.error} retry={retry} />
            : destination.view === 'assets' || destination.view === 'docs'
              ? <Skeleton variant="gallery" sidebar={directoryOpen} label={t.app.opening(requestedLabel)} />
            : destination.view === 'tree'
              ? <Skeleton variant="tree" count={10} label={t.app.opening(requestedLabel)} />
            : destination.view === 'inbox' || destination.view === 'cleanup'
              ? <Skeleton variant="rows" thumb count={6} label={t.app.opening(requestedLabel)} />
            : destination.view === 'git' || destination.view === 'settings'
              ? <Skeleton variant="rows" count={6} label={t.app.opening(requestedLabel)} />
            : destination.view === 'units'
              ? <Skeleton variant="cards" count={6} label={t.app.opening(requestedLabel)} />
              : <Skeleton variant="panel" label={t.app.opening(requestedLabel)} />}
        </section>}
      </ScanContent>
    </main>
    {window.repographWindow && <ScrollRail className="window-scrollbar" controls="main-content" label={section.label} />}
    {active && screenError ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>{t.app.cannotOpen(requestedLabel)}</strong><small>{errorMessage(screenError.error)}</small></span>
      <Button onClick={retry}>{t.common.retry}</Button>
    </div> : active && rescanError ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>{t.app.rescanFailed}</strong><small>{errorMessage(rescanError)}</small></span>
      <Button onClick={() => void rescan()}>{t.app.rescanAgain}</Button>
    </div> : active && error ? <div className="workspace-notice is-error" role="alert" ref={notice}>
      <CircleAlert size={20} aria-hidden="true" /><span><strong>{t.app.projectUpdateFailed}</strong></span>
      <Button onClick={refresh}>{t.app.reconnect}</Button>
    </div> : active && waiting ? <div className="workspace-notice" role="status" ref={notice}>
      <LoaderCircle size={16} className="spinning workspace-notice-spinner" aria-hidden="true" /><span>{t.app.preparing(requestedLabel)}</span>
    </div> : null}
    <Search open={!!search} restore={typeof search === 'object' ? search : undefined} repoRoot={meta?.repo_root ?? null} onClose={() => setSearch(false)} />
    <ShortcutMap open={shortcutMap.open} groups={shortcutMap.groups} onClose={() => setShortcutMap(map => ({ ...map, open: false }))} />
    <AnchorTooltip />
    {projectRoot && <FileContext key={projectRoot} route={destination.hash} />}
    {meta && <AssistantDrawer meta={meta} spot={assistantSpot} />}
    {hasAssistant && <AssistantBubble onPositionChange={setAssistantSpot} />}
  </SourceContext>;
}

function KeptScreen({ view, active, slotRef, screen: Screen, shown, ...props }: Omit<ScreenProps, 'params'> & {
  view: View; active: boolean; slotRef?: RefObject<HTMLDivElement | null>; screen: ComponentType<ScreenProps>; shown: (view: View) => void;
}) {
  const params = useMemo(() => parseHash(props.hash).params, [props.hash]);
  return <Activity mode={active ? 'visible' : 'hidden'}>
    <div className="screen-slot" ref={slotRef}>
      <Suspense fallback={<section className="work-main"><Skeleton variant="panel" label={t.app.loadingPage} /></section>}>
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
