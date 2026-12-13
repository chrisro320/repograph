import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react';
import { ArrowDownToLine, ArrowUpRight, ChevronRight, ChevronsDown, ChevronsUp, Copy, Ellipsis, FileImage, FileText, Folder, FolderInput, FolderOpen, LoaderCircle, LocateFixed, Wand2 } from 'lucide-react';
import type { ChangeBatch, FileActionPlugin, Meta, Overview, TextFile, TreeNode, TreeResponse } from '@contract';
import { api, fileUrl, loadRead } from '../../api';
import { errorMessage, useHeld, useMeta, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { CodePreview, CodePreviewSkeleton } from '../../shared/previews';
import { StructureSummary } from '../../shared/StructureSummary';
import '../../shared/structureSummary.css';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { useSyntax, warmSyntax } from '../../shared/CodeText';
import type { SyntaxPreview } from '../../shared/CodeText';
import { centerCodeLine } from '../../shared/CodeViewport';
import { syntaxLanguage } from '../../shared/syntaxLanguage';
import { ArrowLink, Button, Empty, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { switchIn, usePresenceMotion, useSwitchMotion } from '../../design/motion';
import { Failure, RoleLabel } from '../../shared/ui';
import { RefSection } from '../../shared/RefSection';
import { SourceContext, SourceLink } from '../../shared/SourceLink';
import { referenceGroup } from '../../shared/referenceGroups';
import { extension, PluginPanels } from '../../shared/PluginPanels';
import { PagedPreview, previewApplies, usePluginPreview } from '../../shared/PluginPreview';
import { ChangeDialog } from '../../shared/ChangeDialog';
import type { ChangeTarget } from '../../shared/ChangeDialog';
import { UndoBar } from '../../shared/UndoBar';
import { BasketAction, undoBasketChange } from '../../shared/BasketAction';
import type { BasketChange } from '../../shared/BasketAction';
import type { ManageNotice } from '../../shared/manageNotice';
import { copyText } from '../../shared/contextMenuSupport';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import { fullDate, number, t } from '../../i18n';
import { bytes, kinds } from '../../shared/format';
import { iconForKind } from '../../shared/fileKindIcons';
import { UNZONED, inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { href } from '../../routes';
import { FileOutline } from './FileOutline';
import { ImpactView } from './ImpactView';
import { ModuleMap, TreeDisplay, TreeViewSwitch } from './ModuleMap';
import { readModuleLocation } from './moduleState';
import { TreeMediaPreview, useTreeMediaPreview } from './TreeMediaPreview';
import type { TreeMediaRead } from './TreeMediaPreview';
import { firstOpenFolders, folderTrail, isTreeText, isUnder, nodeAnnotation, parentPath, readOpenFolders, readTreeLocation, saveOpenFolders, visibleTreeNode, zoneAnnotations } from './treeState';
import type { ZoneAnnotations } from './treeState';
import '../../shared/atlas.css';
import './tree.css';

const gitState = { tracked: t.tree.tracked, ignored: t.tree.ignored, untracked: t.tree.untracked };
const fileTabs = ['summary', 'preview', 'inbound', 'outbound', 'impact'] as const;
type FileTab = (typeof fileTabs)[number];
const hasStructure = (node?: TreeNode) => node?.type === 'file' && /^(?:toml|json|ya?ml)$/.test(extension(node.path));
const folderDepth = (path: string) => path ? path.split('/').length : 0;
type ChangeNotice = ManageNotice & { batch?: string; label?: string; basketChange?: BasketChange };

function treeHref(path: string, heading: string) {
  return href('tree', { path, heading });
}

export default function Tree({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const location = readModuleLocation(params);
  return location.modules ? <ModuleMap key={meta.repo_root} {...location} meta={meta} /> : <TreeBrowser params={params} meta={meta} />;
}

function TreeBrowser({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const { resource: overview } = useRead('overview', []);
  const { resource, retry } = useRead('tree', ['', true]);
  if (resource.state !== 'ready' || overview.state === 'loading') return <section className="work-main tree-page">
    <PageHeading name={resource.state === 'error' ? t.tree.structureLoadError : t.tree.loadingTree} title={t.tree.title} />
    <div className="module-toolbar"><TreeViewSwitch modules={false} /></div>
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="tree" count={10} label={t.tree.loadingStructure} />}
  </section>;
  return <ProjectTree key={meta.repo_root} params={params} meta={meta} root={resource.data.children}
    overview={overview.state === 'ready' ? overview.data : null} />;
}

function ProjectTree({ params, meta, root, overview }: {
  params: URLSearchParams; meta: Meta; root: TreeNode[]; overview: Overview | null;
}) {
  const { zone, zoneMeta, path, target, includeNoise, line, heading } = readTreeLocation(params, overview);
  const excerpt = params.get('excerpt');
  const { resource, retry } = useRead('tree', target ? [parentPath(target), true] : null);
  const node = resource.state === 'ready' ? resource.data.children.find(child => child.path === target) : undefined;
  const selected = path;
  const revealTo = node?.type === 'dir' ? target : parentPath(target);
  const hasReference = line !== null || heading !== null || !!excerpt;
  const navigation = target ? JSON.stringify([target, revealTo, zone, line, heading, excerpt, params.get('tab')]) : '';
  const place = useContext(SourceContext)?.place;
  const restored = fileTabs.find(tab => tab === place?.tab);
  const [fileView, setFileView] = useState<{ navigation: string; tab: FileTab | null }>({ navigation, tab: null });
  if (fileView.navigation !== navigation) {
    const previous = fileView.tab;
    setFileView({ navigation, tab: hasReference ? 'preview' : params.get('tab') === 'impact' || node?.type === 'dir' ? 'impact'
      : previous === 'inbound' || previous === 'outbound' ? previous : null });
  }
  useLayoutEffect(() => {
    if (restored) setFileView({ navigation, tab: restored });
  }, [navigation, place, restored]);
  const [layout, setLayout] = useState(() => ({
    navigation,
    open: target ? folderTrail(revealTo) : readOpenFolders(meta.repo_root) ?? firstOpenFolders(root, overview, includeNoise),
  }));
  if (layout.navigation !== navigation) {
    setLayout({ navigation, open: target ? new Set([...layout.open, ...folderTrail(revealTo)]) : layout.open });
  }
  useEffect(() => saveOpenFolders(meta.repo_root, layout.open), [meta.repo_root, layout.open]);

  const annotations = useMemo(() => zoneAnnotations(overview?.zones ?? []), [overview]);
  const tree = useRef<HTMLUListElement>(null);
  const suppressExpansionScroll = useRef(false);
  useLayoutEffect(() => { suppressExpansionScroll.current = false; }, [layout.open]);
  const visibleFolders = useRef(new Set<string>());
  const [, setVisibleRevision] = useState(0);
  const registerFolder = useCallback((path: string) => {
    visibleFolders.current.add(path);
    setVisibleRevision(current => current + 1);
    return () => {
      visibleFolders.current.delete(path);
      setVisibleRevision(current => current + 1);
    };
  }, []);
  const loadingBranches = useRef(new Set<string>());
  const registerLoadingBranch = useCallback((path: string) => {
    loadingBranches.current.add(path);
    setVisibleRevision(current => current + 1);
    return () => {
      loadingBranches.current.delete(path);
      setVisibleRevision(current => current + 1);
    };
  }, []);
  const pendingFolders = useRef(new Map<string, symbol>());
  const [, setPendingRevision] = useState(0);
  const pendingFolderCount = pendingFolders.current.size;
  const [folderFailures, setFolderFailures] = useState<ReadonlyMap<string, unknown>>(() => new Map());
  const clearFolderFailure = useCallback((path: string) => {
    setFolderFailures(current => {
      if (!current.has(path)) return current;
      const next = new Map(current);
      next.delete(path);
      return next;
    });
  }, []);
  const expansionEpoch = useRef(0);
  const activeExpansion = useRef<Map<string, symbol> | null>(null);
  const expansionReads = useRef({ active: 0, waiting: [] as Array<() => void> });
  const [expanding, setExpanding] = useState(false);
  const expansionContext = JSON.stringify([navigation, target, zone, includeNoise]);
  const currentExpansionContext = useRef(expansionContext);
  const previousExpansionContext = useRef(expansionContext);
  currentExpansionContext.current = expansionContext;
  const locateEpoch = useRef(0);
  const currentNavigation = useRef(navigation);
  currentNavigation.current = navigation;
  const [locating, setLocating] = useState(false);
  const [locateTarget, setLocateTarget] = useState<{ path: string; origin: Element | null } | null>(null);
  useLayoutEffect(() => {
    locateEpoch.current++;
    setLocating(false);
    setLocateTarget(null);
  }, [navigation]);
  useEffect(() => () => { locateEpoch.current++; expansionEpoch.current++; pendingFolders.current.clear(); }, []);
  const panelBody = useRef<HTMLDivElement>(null);
  useSwitchMotion(panelBody, selected && !syntaxLanguage('', selected) ? 'selection' : 'empty');
  const [focusPath, setFocusPath] = useState('');
  useLayoutEffect(() => {
    if (focusPath && !tree.current?.querySelector('[role="treeitem"][tabindex="0"]')) setFocusPath('');
  }, [focusPath, includeNoise, layout.open, root, target, zone]);
  const link = (path: string) => href('tree', { path, noise: includeNoise ? 1 : null });
  const declarationHref = (path: string, line: number) => href('tree', { path, line, zone, noise: includeNoise ? 1 : null });
  const cancelLocate = () => {
    locateEpoch.current++;
    setLocating(false);
    setLocateTarget(null);
  };
  const cancelPending = (parent?: string) => {
    const count = pendingFolders.current.size;
    for (const path of pendingFolders.current.keys()) {
      if (parent === undefined || isUnder(path, parent)) pendingFolders.current.delete(path);
    }
    if (pendingFolders.current.size !== count) setPendingRevision(current => current + 1);
    if (activeExpansion.current) {
      for (const [path, token] of activeExpansion.current) {
        if (pendingFolders.current.get(path) !== token) activeExpansion.current.delete(path);
      }
      if (!activeExpansion.current.size) {
        activeExpansion.current = null;
        setExpanding(false);
      }
    }
  };
  const cancelExpansion = () => {
    expansionEpoch.current++;
    suppressExpansionScroll.current = false;
    setExpanding(false);
    cancelPending();
  };
  useLayoutEffect(() => {
    if (previousExpansionContext.current === expansionContext) return;
    previousExpansionContext.current = expansionContext;
    cancelExpansion();
  }, [expansionContext]);
  const toggle = (path: string) => {
    cancelLocate();
    if (pendingFolders.current.has(path)) {
      cancelPending(path);
      return;
    }
    if (layout.open.has(path)) {
      cancelPending(path);
      setLayout(current => {
        const open = new Set(current.open);
        open.delete(path);
        return { ...current, open };
      });
      return;
    }
    const open = () => setLayout(current => ({ ...current, open: new Set([...current.open, path]) }));
    if (!path) { open(); return; }
    const token = Symbol(path);
    pendingFolders.current.set(path, token);
    setPendingRevision(current => current + 1);
    const reveal = (failure?: { error: unknown }) => {
      if (pendingFolders.current.get(path) !== token) return;
      pendingFolders.current.delete(path);
      setPendingRevision(current => current + 1);
      if (failure) setFolderFailures(current => new Map(current).set(path, failure.error));
      else clearFolderFailure(path);
      open();
    };
    void loadRead('tree', [path, true]).then(() => reveal(), error => reveal({ error }));
  };
  const noiseFolder = path && node?.type === 'dir' && node.noise ? target : undefined;
  const rootHasVisibleChildren = root.some(child => visibleTreeNode(child, { includeNoise, target, noiseFolder },
    zone === UNZONED && !(target && isUnder(target, child.path))));
  const collapsedFolders = [...visibleFolders.current].filter(folder => !layout.open.has(folder) && (folder !== '' || rootHasVisibleChildren));
  const nextDepth = collapsedFolders.reduce((depth, folder) => Math.min(depth, folderDepth(folder)), Infinity);
  const nextFolders = collapsedFolders.filter(folder => folderDepth(folder) === nextDepth);
  const waitingForLevel = [...loadingBranches.current].some(folder => folderDepth(folder) + 1 <= nextDepth);
  const acquireExpansionRead = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const acquire = () => { expansionReads.current.active++; resolve(); };
    if (expansionReads.current.active < 6) acquire();
    else expansionReads.current.waiting.push(acquire);
    return promise;
  };
  const releaseExpansionRead = () => {
    expansionReads.current.active--;
    expansionReads.current.waiting.shift()?.();
  };
  async function expandNextLevel() {
    if (expanding || locating || waitingForLevel || !nextFolders.length) return;
    cancelLocate();
    const request = ++expansionEpoch.current;
    const context = expansionContext;
    const folders = nextFolders.map(folder => {
      const token = Symbol(folder);
      pendingFolders.current.set(folder, token);
      return { folder, token };
    });
    const tokens = new Map(folders.map(({ folder, token }) => [folder, token]));
    activeExpansion.current = tokens;
    setPendingRevision(current => current + 1);
    setExpanding(true);
    let index = 0;
    async function worker() {
      while (index < folders.length && request === expansionEpoch.current && context === currentExpansionContext.current) {
        const { folder, token } = folders[index++];
        if (pendingFolders.current.get(folder) !== token) continue;
        let failed = false;
        let failure: unknown;
        if (folder) {
          await acquireExpansionRead();
          if (request !== expansionEpoch.current || context !== currentExpansionContext.current || pendingFolders.current.get(folder) !== token) {
            releaseExpansionRead();
            continue;
          }
          try { await loadRead('tree', [folder, true]); } catch (error) { failed = true; failure = error; }
          finally { releaseExpansionRead(); }
        }
        if (request !== expansionEpoch.current || context !== currentExpansionContext.current || pendingFolders.current.get(folder) !== token) continue;
        pendingFolders.current.delete(folder);
        tokens.delete(folder);
        if (!tokens.size && activeExpansion.current === tokens) {
          activeExpansion.current = null;
          setExpanding(false);
        }
        setPendingRevision(current => current + 1);
        if (failed) setFolderFailures(current => new Map(current).set(folder, failure));
        else clearFolderFailure(folder);
        suppressExpansionScroll.current = true;
        setLayout(current => {
          if (request !== expansionEpoch.current || context !== currentExpansionContext.current) return current;
          const open = new Set([...current.open].filter(path => !isUnder(path, folder)));
          open.add(folder);
          return { ...current, open };
        });
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, folders.length) }, worker));
    if (request === expansionEpoch.current && context === currentExpansionContext.current) {
      if (activeExpansion.current === tokens) activeExpansion.current = null;
      setExpanding(false);
    }
  }
  const [change, setChange] = useState<ChangeTarget | null>(null);
  const [notice, setNotice] = useState<ChangeNotice | null>(null);
  const [undoing, setUndoing] = useState(false);
  const importer = meta.read_only ? undefined : meta.importers[0];
  useLayoutEffect(() => {
    if (!locateTarget) return;
    const item = Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])
      .find(element => element.dataset.path === locateTarget.path);
    setLocateTarget(null);
    if (!item) {
      setNotice({ message: t.tree.locateMissing, tone: 'error', undoable: false });
    } else if (document.activeElement === locateTarget.origin) {
      setFocusPath(locateTarget.path);
      item.focus({ preventScroll: true });
      item.querySelector<HTMLElement>(':scope > .tree-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [locateTarget]);
  async function locateCurrent() {
    const request = ++locateEpoch.current;
    const origin = document.activeElement;
    const folders = folderTrail(parentPath(selected));
    setLocating(true);
    try {
      await Promise.all([...folders].filter(Boolean).map(folder => loadRead('tree', [folder, true])));
      if (request !== locateEpoch.current || currentNavigation.current !== navigation) return;
      setLayout(current => ({ ...current, open: new Set([...current.open, ...folders]) }));
      setLocateTarget({ path: selected, origin });
    } catch (failure) {
      if (request === locateEpoch.current && currentNavigation.current === navigation)
        setNotice({ message: t.tree.locateFailed(errorMessage(failure)), tone: 'error', undoable: false });
    } finally {
      if (request === locateEpoch.current && currentNavigation.current === navigation) setLocating(false);
    }
  }
  async function undoChange(batch: string, label: string) {
    setUndoing(true);
    try {
      await api.undoChange(batch);
      setNotice({ message: t.tree.undoChange(label), undoable: false });
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setUndoing(false);
    }
  }
  async function undoBasket(change: BasketChange) {
    setUndoing(true);
    try {
      setNotice(await undoBasketChange(change));
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setUndoing(false);
    }
  }
  const branch: BranchProps = { includeNoise, target, noiseFolder, open: layout.open, pending: pendingFolders.current, focusPath, annotations, toggle, link, registerFolder,
    pendingBatch: activeExpansion.current, registerLoadingBranch, folderFailures, clearFolderFailure, suppressExpansionScroll,
    importTo: importer ? (folder: string) => setChange({ kind: 'import', importer, dest: folder }) : undefined };
  const location = target ? target.split('/') : [];
  useCommandSection({
    title: t.tree.title,
    shortcuts: [
      { keys: ['↑', '↓'], label: t.tree.previousNextItem },
      { keys: ['←', '→'], label: t.tree.collapseExpandFolder },
      { keys: ['Home', 'End'], label: t.tree.firstLastItem },
      { keys: ['Enter', 'Space'], label: t.tree.openItem },
      ...importer ? [{ keys: ['I'], label: t.tree.importFolderHere }] : [],
    ],
  }, sectionLevel.page);
  return <div className="tree-workspace">
    <section className="work-main tree-page">
      <PageHeading name={overview ? t.tree.fileCount(zoneMeta?.files ?? overview.totals.files) : t.tree.fileTree} title={t.tree.title} tools={<SourceLink />} />
      <div className="module-toolbar">
        <nav className="breadcrumbs" aria-label={t.tree.pathNavigation}>
          <a href={link('')}>{t.tree.projectRoot}</a>{location.map((part, i) => <span key={i}><ChevronRight size={14} aria-hidden="true" />
            <a href={link(location.slice(0, i + 1).join('/'))} aria-current={i === location.length - 1 ? 'page' : undefined}>{part}</a></span>)}
        </nav>
        <TreeViewSwitch modules={false} />
        <TreeDisplay root={meta.repo_root} onNotice={setNotice} busy={locating} actions={close => <>
          {zoneMeta?.files !== 0 && nextFolders.length > 0 && <Button className="quiet tree-menu-action" disabled={expanding || locating || waitingForLevel} onClick={() => {
            close();
            void expandNextLevel();
          }}><ChevronsDown size={16} aria-hidden="true" />{t.tree.expandNextLevel}</Button>}
          {root.length > 0 && zoneMeta?.files !== 0 && (layout.open.size !== 1 || !layout.open.has('') || pendingFolderCount > 0 || locating || expanding) &&
            <Button className="quiet tree-menu-action" onClick={() => {
              cancelLocate();
              cancelExpansion();
              setLayout(current => ({ ...current, open: new Set(['']) }));
              close();
            }}><ChevronsUp size={16} aria-hidden="true" />{t.tree.collapseFolders}</Button>}
          {selected && node?.type === 'file' && zoneMeta?.files !== 0 && <Button className="quiet tree-menu-action" disabled={locating || expanding} onClick={() => {
            close();
            void locateCurrent();
          }}><LocateFixed size={16} aria-hidden="true" />{locating ? t.tree.locatingFile : t.tree.locateFile}</Button>}
          {selected && node && <Button className="quiet tree-menu-action" onClick={() => {
            const copied = copyText(selected);
            close();
            void copied.then(ok => setNotice({ message: ok ? t.tree.currentPathCopied : t.tree.copyCurrentPathFailed, tone: ok ? undefined : 'error', undoable: false }));
          }}><Copy size={16} aria-hidden="true" />{t.tree.copyCurrentPath}</Button>}
        </>}><label className="toggle"><input type="checkbox" checked={includeNoise} onChange={event => {
          const next = new URLSearchParams(params);
          if (event.target.checked) next.set('noise', '1'); else next.delete('noise');
          window.location.hash = href('tree', Object.fromEntries(next));
        }} /><span>{t.tree.showHidden}</span></label></TreeDisplay>
      </div>
      {zoneMeta && <div className="tree-zone">
        <div className="tree-zone-summary"><RoleLabel role={zoneMeta.role} /><strong>{zoneLabel(zoneMeta)}</strong>
          {zoneMeta.inferred && <span>{inferredZoneLabel}</span>}<span>{t.tree.zoneSize(zoneMeta.files, bytes(zoneMeta.bytes))}</span></div>
        {zoneMeta.files > 0 && zoneMeta.paths.length > 1 && <nav className="zone-prefixes" aria-label={t.tree.zonePaths}>
          {zoneMeta.paths.map(path => <a className="select-row" key={path} href={href('tree', { path, zone, noise: includeNoise ? 1 : null })}
            aria-current={target && isUnder(target, path) ? 'location' : undefined}>{path}</a>)}
        </nav>}
      </div>}
      {zoneMeta?.files === 0 ? <Empty title={t.tree.emptyZone}><ArrowLink to={href('overview', { zones: 'all' })}>{t.tree.otherZones}</ArrowLink></Empty> :
        <SlidingSelection className="tree-frame atlas-directory-surface atlas-directory-scroll" options=".tree-row" reflow=".tree-row"><ul ref={tree} className="atlas-directory-list" role="tree" aria-label={t.tree.projectDirectory} onKeyDown={moveInTree} onFocus={event => {
          if (event.target instanceof HTMLElement && event.target.matches('[role="treeitem"]')) setFocusPath(event.target.dataset.path ?? '');
        }}>
          <TreeItem {...branch} name={meta.repo_name} path="" level={1} folder expandable>
            <TreeChildren {...branch} nodes={root} level={2} parentZone={null} unzoned={zone === UNZONED} />
          </TreeItem>
        </ul></SlidingSelection>}
    </section>
    <Panel label={t.tree.fileDetails} className="tree-panel"><div ref={panelBody}>
      {selected ? <TreeSelection path={selected} labels={annotations.labels} line={line} excerpt={excerpt} heading={heading} node={node} declarationHref={declarationHref}
        tab={fileView.tab ?? (hasReference ? 'preview' : params.get('tab') === 'impact' || node?.type === 'dir' ? 'impact' : hasStructure(node) ? 'summary' : 'preview')}
        includeNoise={includeNoise}
        chooseTab={tab => setFileView({ navigation, tab })} resource={resource} retry={retry} onClose={() => { window.location.hash = link(parentPath(selected)); }}
        onAction={action => setChange({ kind: 'action', action, paths: [selected] })} undoing={undoing} onUndoChange={batch => void undoChange(batch.id, batch.label)}
        onBasketNotice={(next, basketChange) => setNotice({ ...next, basketChange })} />
        : <EmptyFilePanel />}
    </div></Panel>
    {change && <ChangeDialog target={change} readOnly={meta.read_only} onClose={() => setChange(null)}
      onApplied={applied => setNotice({ message: t.tree.applied(applied.label, applied.files), undoable: true, batch: applied.batch_id, label: applied.label })} />}
    <UndoBar notice={notice} canJudge={false} canUndo={!!notice?.batch || !!notice?.basketChange} undoing={undoing} onDismiss={() => setNotice(null)}
      onUndo={() => { if (undoing) return; if (notice?.batch) void undoChange(notice.batch, notice.label ?? ''); else if (notice?.basketChange) void undoBasket(notice.basketChange); }} />
  </div>;
}

function EmptyFilePanel() {
  return <div><PanelHeading>{t.tree.fileDetails}</PanelHeading><Empty title={t.tree.selectFile}>
    <ArrowLink to={href('docs')}>{t.tree.openDocs}</ArrowLink></Empty></div>;
}

interface BranchProps {
  includeNoise: boolean;
  target: string;
  noiseFolder?: string;
  open: ReadonlySet<string>;
  pending: ReadonlyMap<string, symbol>;
  pendingBatch: ReadonlyMap<string, symbol> | null;
  focusPath: string;
  annotations: ZoneAnnotations;
  registerFolder: (path: string) => () => void;
  registerLoadingBranch: (path: string) => () => void;
  folderFailures: ReadonlyMap<string, unknown>;
  clearFolderFailure: (path: string) => void;
  suppressExpansionScroll: RefObject<boolean>;
  toggle: (path: string) => void;
  link: (path: string) => string;
  importTo?: (path: string) => void;
}

function moveInTree(event: KeyboardEvent<HTMLUListElement>) {
  const item = event.target;
  if (!(item instanceof HTMLElement) || !item.matches('[role="treeitem"]') || event.altKey || event.ctrlKey || event.metaKey) return;
  const expanded = item.getAttribute('aria-expanded');
  const row = item.querySelector<HTMLElement>(':scope > .tree-row');
  let destination: HTMLElement | null | undefined;
  switch (event.key) {
    case 'ArrowRight':
      if (expanded === 'false' && item.getAttribute('aria-busy') !== 'true') row?.click();
      else if (expanded === 'true') destination = item.querySelector<HTMLElement>(':scope > [role="group"] > [role="treeitem"]');
      break;
    case 'ArrowLeft':
      if (expanded === 'true') row?.click();
      else destination = item.parentElement?.closest<HTMLElement>('[role="treeitem"]');
      break;
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End': {
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'));
      const step = event.key === 'ArrowDown' ? 1 : -1;
      destination = items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : items.indexOf(item) + step];
      break;
    }
    case 'Enter':
      (item.querySelector<HTMLAnchorElement>(':scope > .tree-row .tree-folder-link') ?? row)?.click();
      break;
    case ' ':
      row?.click();
      break;
    case 'i': {
      const action = item.querySelector<HTMLElement>(':scope > .tree-row .tree-import-action');
      if (!action) return;
      action.click();
      break;
    }
    default:
      return;
  }
  event.preventDefault();
  destination?.focus({ preventScroll: true });
  destination?.querySelector(':scope > .tree-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function TreeBranch({ path, parentZone, level, ...props }: BranchProps & { path: string; parentZone: string | null; level: number }) {
  const failed = props.folderFailures.has(path);
  const { resource, retry } = useRead('tree', failed ? null : [path, true]);
  useLayoutEffect(() => !failed && resource.state === 'loading' ? props.registerLoadingBranch(path) : undefined,
    [failed, path, props.registerLoadingBranch, resource.state]);
  if (!failed && resource.state === 'ready') return <TreeChildren {...props} nodes={resource.data.children} level={level} parentZone={parentZone} />;
  return <ul className="atlas-directory-list tree-group" role="group"><li role="none">
    {failed ? <Failure error={props.folderFailures.get(path)} retry={() => props.clearFolderFailure(path)} />
      : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="tree" count={3} label={t.tree.loadingFolder} />}
  </li></ul>;
}

function TreeChildren({ nodes, level, parentZone, unzoned, ...props }: BranchProps & {
  nodes: TreeNode[]; level: number; parentZone: string | null; unzoned?: boolean;
}) {
  const children = nodes.filter(node => visibleTreeNode(node, props, unzoned && !(props.target && isUnder(props.target, node.path))));
  return <ul className="atlas-directory-list tree-group" role="group">
    {children.length ? children.map(node => <TreeItem key={node.path} {...props} path={node.path} name={node.name} level={level}
      folder={node.type === 'dir'} expandable={node.has_children} kind={node.kind} noise={node.noise} zone={node.zone}
      annotation={nodeAnnotation(node, parentZone, props.annotations)} />) :
      <li role="none" className="atlas-directory-row" style={{ '--atlas-depth': level - 1 } as CSSProperties}>
        <span className="atlas-directory-link tree-empty">{nodes.length ? t.tree.noMatchingItems : t.tree.emptyFolder}</span>
      </li>}
  </ul>;
}

function TreeItem({ path, name, level, folder, expandable, kind, noise, zone, annotation, children, ...props }: BranchProps & {
  path: string; name: string; level: number; folder: boolean; expandable: boolean; kind?: TreeNode['kind']; noise?: boolean; zone?: TreeNode['zone'];
  annotation?: { text: string; title: string; kind: string } | null; children?: ReactNode;
}) {
  const item = useRef<HTMLLIElement>(null);
  const actionId = useId();
  useLayoutEffect(() => expandable ? props.registerFolder(path) : undefined, [expandable, path, props.registerFolder]);
  const current = !!path && props.target === path;
  const open = expandable && props.open.has(path);
  const Icon = folder ? open ? FolderOpen : Folder : iconForKind[kind ?? 'other'];
  useLayoutEffect(() => {
    if (current && !props.suppressExpansionScroll.current) item.current?.firstElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  const content = <>
    <span className="atlas-directory-disclosure" aria-hidden="true">{expandable && <ChevronRight size={14} className="disclosure" data-open={open || undefined} />}</span>
    <span className="atlas-directory-link tree-row-content">
      <Icon size={16} aria-hidden="true" className="tree-icon" />
      {folder && path ? <a className="atlas-directory-label tree-name tree-folder-link" href={props.link(path)} tabIndex={-1} title={t.tree.viewPathImpact(path)}
        onClick={event => event.stopPropagation()}>{name}</a> : <span className="atlas-directory-label tree-name" title={name}>{name}</span>}
      {annotation && <span className="tree-purpose" data-kind={annotation.kind} title={annotation.title}>{annotation.text}</span>}
    </span>
    {props.pending.has(path) && <span className="tree-loading" role={props.pendingBatch?.get(path) === props.pending.get(path) ? undefined : 'status'}><LoaderCircle size={14} className="spinning" aria-hidden="true" />
      <span className="visually-hidden">{t.tree.loadingFolder}</span></span>}
    {folder && path && props.importTo && <>
      <button type="button" className="atlas-directory-action" tabIndex={props.focusPath === path ? 0 : -1} title={t.tree.folderActions} aria-label={t.tree.quotedActions(name)}
        popoverTarget={actionId} onClick={event => event.stopPropagation()}><Ellipsis size={16} aria-hidden="true" /></button>
      <div id={actionId} className="tree-row-menu" popover="auto" aria-label={t.tree.actions(name)} onClick={event => event.stopPropagation()}>
        <Button className="quiet tree-import-action" onClick={event => {
          event.stopPropagation();
          event.currentTarget.closest<HTMLElement>(':popover-open')?.hidePopover();
          props.importTo?.(path);
        }}><FolderInput size={16} aria-hidden="true" />{t.tree.importExternalFolder}</Button>
      </div>
    </>}
  </>;
  const style = { '--atlas-depth': level - 1 } as CSSProperties;
  return <li ref={item} className="tree-item select-row-host" role="treeitem" data-path={path} data-directory={folder || undefined}
    data-folder-path={folder ? path : undefined} data-file-path={folder ? undefined : path}
    aria-label={t.tree.itemLabel(name, annotation?.text, noise)} aria-level={level}
    aria-expanded={expandable ? open : undefined} aria-busy={props.pending.has(path) || undefined} aria-current={current ? 'location' : undefined}
    tabIndex={props.focusPath === path ? 0 : -1}>
    {folder ? <div className="tree-row atlas-directory-row select-row" style={style} onClick={() => {
      item.current?.focus({ preventScroll: true });
      if (expandable) props.toggle(path);
    }}>{content}</div> :
      <a className="tree-row atlas-directory-row select-row" data-file-path={path} style={style} href={props.link(path)} tabIndex={-1} onClick={() => { item.current?.focus({ preventScroll: true }); }}>{content}</a>}
    {open && (children ?? <TreeBranch {...props} path={path} level={level + 1} parentZone={zone ?? null} />)}
  </li>;
}

function TreeSelection({ path: requestedPath, line: requestedLine, excerpt, heading: requestedHeading, node: requestedNode, tab: requestedTab, labels, chooseTab, declarationHref, resource: tree, retry, onClose, onAction, undoing, onUndoChange, onBasketNotice, includeNoise }: {
  path: string; labels: ReadonlyMap<string, string>; line: number | null; excerpt: string | null; heading: string | null; node: TreeNode | undefined;
  tab: FileTab; chooseTab: (tab: FileTab) => void; resource: Resource<TreeResponse>; retry: () => void; onClose: () => void;
  includeNoise: boolean;
  onAction: (action: FileActionPlugin) => void; undoing: boolean; onUndoChange: (batch: ChangeBatch) => void;
  onBasketNotice: (notice: ManageNotice, change?: BasketChange) => void;
  declarationHref: (path: string, line: number) => string;
}) {
  const refs = useRead('refs', [requestedPath]);
  const structured = hasStructure(requestedNode);
  const structure = useRead('structure', structured && (requestedTab === 'summary'
    || requestedTab === 'preview' && requestedLine === null && requestedHeading === null && !excerpt) ? [requestedPath] : null);
  const summaryError = structure.resource.state === 'ready' ? structure.resource.data.error
    : structure.resource.state === 'error' ? errorMessage(structure.resource.error) : null;
  const selectedTab = requestedNode?.type === 'dir' ? 'impact' : requestedTab === 'summary' && summaryError ? 'preview' : requestedTab;
  const isText = structured || requestedLine !== null || !!excerpt || !!requestedNode && isTreeText(requestedNode);
  const previewPath = selectedTab === 'preview' && requestedNode?.type === 'file' ? requestedNode.path : null;
  const { meta } = useMeta();
  const previewed = !structured && requestedLine === null && !excerpt && !!meta && previewApplies(meta.previewers, previewPath);
  const sourcePath = structured ? requestedPath : previewPath && isText && !previewed ? previewPath : null;
  const sourceText = useRead('text', !excerpt && sourcePath ? [sourcePath] : null);
  const excerptText = useRead('searchExcerpt', previewPath && excerpt ? [previewPath, excerpt] : null);
  const text = excerpt ? excerptText : sourceText;
  const warmingLanguage = previewPath && isText && !previewed && text.resource.state === 'loading' ? syntaxLanguage('', previewPath) : null;
  useEffect(() => {
    if (warmingLanguage && (warmingLanguage !== 'markdown' || requestedLine !== null || requestedHeading !== null)) warmSyntax(warmingLanguage);
  }, [warmingLanguage, requestedLine, requestedHeading]);
  const input = previewPath && isText && !previewed && text.resource.state === 'ready' ? text.resource.data : null;
  const code = input && (input.language !== 'markdown' || requestedLine !== null || requestedHeading !== null) ? input : null;
  const syntax = useSyntax(code?.content ?? '', code ? syntaxLanguage(code.language, code.path) : null);
  const displayedText: Resource<TextFile> = syntax.pending ? { state: 'loading' } : text.resource;
  const asset = useTreeMediaPreview(isText || previewed ? null : previewPath);
  const plugin = usePluginPreview(previewed ? previewPath : null, 1);
  const changeable = !!meta && (meta.file_actions.length > 0 || meta.importers.length > 0) && requestedNode?.type === 'file';
  const change = useRead('lastChange', changeable ? [requestedPath] : null);
  const impact = useRead('impact', selectedTab === 'impact' ? [requestedPath, includeNoise] : null);
  const loaded = tree.state !== 'ready' ? tree : selectedTab === 'summary' ? structure.resource
    : selectedTab === 'impact' ? impact.resource
    : selectedTab !== 'preview' ? refs.resource : !previewPath ? tree : previewed ? plugin.resource : isText ? displayedText : asset.resource;
  const active = changeable && change.resource.state === 'loading' && loaded.state === 'ready' ? change.resource : loaded;
  const request = { path: requestedPath, line: requestedLine, excerpt, heading: requestedHeading, node: requestedNode,
    tab: selectedTab, tree, refs: refs.resource, text: text.resource, syntax, code: code !== null, media: asset.resource, change: changeable ? change.resource : null,
    structured, structure: structure.resource, impact: impact.resource, summaryError };
  const held = useHeld(active.state === 'ready' ? { state: 'ready', data: request } : active);
  const shown = held.state === 'ready' ? held.data : request;
  const { path, node, line, heading, tab } = shown;
  const available = shown.refs.state === 'ready' ? shown.refs.data : null;
  const panelContent = useRef<HTMLDivElement>(null);
  const tabContent = useRef<HTMLDivElement>(null);
  const inboundTab = useRef<HTMLButtonElement>(null);
  const displayed = useRef<{ path: string; tab: FileTab } | null>(null);
  const chip = usePresenceMotion<HTMLSpanElement>();
  const ready = held.state === 'ready';
  const showPending = useDelayedPending(active.state === 'loading' || selectedTab === 'impact' && impact.fetching);
  useLayoutEffect(() => {
    if (!ready) return;
    const previous = displayed.current;
    displayed.current = { path, tab };
    if (shown.code) return;
    if (previous && previous.path !== path && panelContent.current) switchIn(panelContent.current);
    else if (previous && previous.tab !== tab && tabContent.current) {
      switchIn(tabContent.current);
    }
  }, [ready, path, tab, shown.code]);
  useLayoutEffect(() => {
    const panel = panelContent.current?.closest('.panel');
    if (panel) panel.scrollTop = 0;
  }, [path, line, heading]);
  const inbound = useMemo(() => available?.inbound.filter(ref => ref.from !== path), [available, path]);
  const direct = useMemo(() => inbound?.filter(ref => referenceGroup(ref) === 'exact').length, [inbound]);
  const markdown = node?.kind === 'doc' && /\.(md|markdown)$/i.test(path);
  const media = node?.kind === 'image' || node?.kind === 'video' || node?.kind === 'audio' || node?.kind === 'model';
  const lastChange = shown.change?.state === 'ready' ? shown.change.data : null;
  const actions = meta && !meta.read_only && node?.type === 'file' ? meta.file_actions.filter(action => action.extensions.some(ext => ext.toLowerCase() === extension(path))) : [];
  if (held.state === 'loading' && !showPending && selectedTab !== 'impact') return <EmptyFilePanel />;
  return <div ref={panelContent} data-source-tab={tab} data-return-pending={active.state === 'loading' || undefined}>
    <PanelHeading onClose={onClose}>{path.split('/').at(-1)}</PanelHeading>
    <code className="panel-path" data-file-path={node?.type === 'file' ? path : undefined} data-folder-path={node?.type === 'dir' ? path : undefined}>{path}</code>
    {node && <>
      <div className="preview-metadata" key={path}><strong>{node.type === 'dir' ? t.tree.folder : node.kind && kinds[node.kind]}</strong><span>{node.type === 'dir' ? t.tree.fileCount(node.files ?? 0) : bytes(node.size)}</span>
        {node.zone && <span>{labels.get(node.zone) ?? node.zone}</span>}
        {node.git && <span>{gitState[node.git]}</span>}
        {lastChange && <span ref={chip} className="tree-change">{t.tree.changedAt(lastChange.label, fullDate.format(new Date(lastChange.created * 1000)))}
          {!meta?.read_only && <button type="button" className="tree-change-undo" disabled={undoing} onClick={() => onUndoChange(lastChange)}>{t.tree.undoBatch}</button>}</span>}</div>
      {node.type === 'file' && <div className="tree-file-actions">
        {markdown && <a className="button primary" href={href('docs', { path, heading })}><FileText size={16} aria-hidden="true" />{t.tree.readDocument}<ArrowUpRight size={14} aria-hidden="true" /></a>}
        {media && !node.noise && <a className="button primary" href={href('assets', { path })}><FileImage size={16} aria-hidden="true" />{t.tree.viewGallery}<ArrowUpRight size={14} aria-hidden="true" /></a>}
        {media && <BasketAction path={node.path} onNotice={onBasketNotice} />}
        <a href={fileUrl(node.path)} download={node.name} className="button quiet"><ArrowDownToLine size={16} aria-hidden="true" />{t.tree.downloadOriginal}</a>
        {actions.map(action => <Button key={`${action.plugin}:${action.id}`} className="quiet" onClick={() => onAction(action)}><Wand2 size={16} aria-hidden="true" />{action.label}</Button>)}
      </div>}
    </>}
    <SlidingSelection look="underline" className="panel-tabs" role="tablist" aria-label={t.tree.fileView} options="button[role='tab']" scrollSelection>
      {node?.type !== 'dir' && <>{shown.structured && <button type="button" role="tab" aria-selected={selectedTab === 'summary'} tabIndex={selectedTab === 'summary' ? 0 : -1}
        disabled={!!shown.summaryError} onClick={() => chooseTab('summary')}>{t.tree.summary}</button>}
      <button type="button" role="tab" aria-selected={selectedTab === 'preview'} tabIndex={selectedTab === 'preview' ? 0 : -1} onClick={() => chooseTab('preview')}>{shown.structured ? t.tree.originalText : t.tree.preview}</button>
      <button type="button" role="tab" ref={inboundTab} aria-selected={selectedTab === 'inbound'} tabIndex={selectedTab === 'inbound' ? 0 : -1} onClick={() => chooseTab('inbound')}>{t.tree.usedBy}{direct !== undefined && <span>{number.format(direct)}</span>}</button>
      <button type="button" role="tab" aria-selected={selectedTab === 'outbound'} tabIndex={selectedTab === 'outbound' ? 0 : -1} onClick={() => chooseTab('outbound')}>{t.tree.linksTo}{available && <span>{number.format(available.outbound.length)}</span>}</button>
      </>}
      <button type="button" role="tab" aria-selected={selectedTab === 'impact'} tabIndex={selectedTab === 'impact' ? 0 : -1} onClick={() => chooseTab('impact')}>{t.tree.impact}</button>
    </SlidingSelection>
    <PendingStatus show={showPending && held.state === 'ready'} label={selectedTab === 'impact' ? t.tree.loadingImpact : t.tree.loadingFile} />
    <div ref={tabContent} key={tab} role="tabpanel" data-file-path={node?.type === 'file' && (tab === 'preview' || tab === 'summary') ? path : undefined}
      className={tab === 'inbound' || tab === 'outbound' ? 'panel-section refs-panel' : 'panel-section'}>
      {tab === 'summary'
        ? <>{shown.structure.state === 'ready' && shown.structure.data.root
          ? <StructureSummary key={path} root={shown.structure.data.root} truncated={shown.structure.data.truncated} pathHref={path => href('tree', { path })} />
          : <Skeleton variant="detail" label={t.tree.loadingStructureSummary} />}<PluginPanels path={path} mount="file_detail" /></>
        : tab === 'preview'
        ? shown.tree.state === 'loading' ? <Skeleton variant="detail" label={t.tree.loadingFileDetails} /> : shown.tree.state === 'error' ? <Failure error={shown.tree.error} retry={retry} /> : node
          ? <>{shown.summaryError && <p className="inline-note" role="status">{shown.summaryError}</p>}
            <FilePreview key={`${path}:${shown.excerpt ?? ''}`} node={node} line={line} excerpt={shown.excerpt} heading={heading} resource={shown.text} retry={text.retry} syntax={shown.syntax}
              raw={shown.structured} declarationHref={declarationHref} media={{ resource: shown.media, retry: asset.retry }} />
            <PluginPanels path={path} mount="file_detail" /></>
          : <Empty title={t.tree.fileMissing}>
            <Button onClick={() => { chooseTab('inbound'); inboundTab.current?.focus(); }}>{t.tree.viewUsedBy}</Button></Empty>
        : tab === 'impact' ? <ImpactView path={path} resource={shown.impact} retry={impact.retry} showPending={showPending} askable={!!meta?.assistants.length} />
        : shown.refs.state === 'error' ? <Failure error={shown.refs.error} retry={refs.retry} />
        : !available ? <Skeleton variant="rows" count={4} label={t.tree.loadingReferenceList} />
        : tab === 'inbound' ? <RefSection key={`${path}:${tab}`} refs={inbound ?? []} direction="inbound" />
        : <RefSection key={`${path}:${tab}`} refs={available.outbound} direction="outbound"
          targetHref={ref => ref.target !== null && !ref.broken ? href('tree', { path: ref.target, heading: ref.anchor }) : null}
          footer={available.outbound.some(ref => ref.broken) && <ArrowLink to={href('hygiene', { section: 'broken', selected: path, noise: node?.noise ? 1 : null })}>{t.tree.viewBrokenLinks}</ArrowLink>} />}
    </div>
  </div>;
}

function FilePreview({ node, line, excerpt, heading, resource, retry, media, raw, declarationHref, syntax }: { node: TreeNode; line: number | null; excerpt: string | null; heading: string | null;
  resource: Resource<TextFile>; retry: () => void; media: TreeMediaRead; raw: boolean; declarationHref: (path: string, line: number) => string; syntax: SyntaxPreview }) {
  const { meta } = useMeta();
  const { resource: extracted } = useRead('extracts', node.type === 'file' && !excerpt && meta?.extracts.plugins.length ? [node.path] : null);
  const previewed = !raw && line === null && !excerpt && !!meta && previewApplies(meta.previewers, node.path);
  const isText = (raw || line !== null || !!excerpt || isTreeText(node)) && !previewed;
  const referenceMode = line !== null || heading !== null;
  const root = useRef<HTMLDivElement>(null);
  const text = resource.state === 'ready' ? resource.data : null;
  const codeSkeleton = isText && resource.state === 'loading' && (referenceMode || syntaxLanguage('', node.path) !== 'markdown');
  const hadSkeleton = useRef(false);
  useLayoutEffect(() => {
    if (hadSkeleton.current && text && !syntax.pending && root.current) switchIn(root.current);
    hadSkeleton.current = codeSkeleton;
  }, [codeSkeleton, text, syntax.pending]);
  const extracts = extracted.state === 'ready' ? extracted.data : null;
  const outlineLines = useMemo(() => {
    if (!text || !extracts?.contributions.some(entry => entry.symbols.some(symbol => symbol.line !== null))) return 0;
    let lines = 1;
    for (let at = text.content.indexOf('\n'); at !== -1; at = text.content.indexOf('\n', at + 1)) lines++;
    return lines;
  }, [text, extracts]);
  const targetLine = line ?? (heading && text ? text.content.split('\n').findIndex(value => {
    const match = value.match(/^#{1,6}\s+(.+)$/);
    return match && match[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-') === heading;
  }) + 1 : null);
  useEffect(() => { if (referenceMode) root.current?.focus({ preventScroll: true }); }, [referenceMode, targetLine]);
  return <div ref={root} className="file-preview" tabIndex={-1}>
    <FileOutline extracts={extracts} line={targetLine} lineHref={line => line > 0 && line <= outlineLines ? declarationHref(node.path, line) : null}
      onCurrentLine={() => {
        const viewport = root.current?.querySelector<HTMLElement>('.code-preview');
        if (viewport && targetLine !== null) centerCodeLine(viewport, targetLine);
      }} />
    {previewed && <PagedPreview key={node.path} path={node.path} />}
    {!isText && !previewed && <TreeMediaPreview {...media} />}
    {isText && (resource.state === 'loading' ? codeSkeleton ? <CodePreviewSkeleton bytes={node.size} /> : <Skeleton variant="article" label={t.tree.loadingFileContents} /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <>
      {excerpt && <p className="inline-note">{t.tree.extractedText}</p>}
      {resource.data.truncated && <p className="inline-note">{t.tree.fileTruncated}</p>}
      {resource.data.language === 'markdown' && !referenceMode ? <MarkdownPreview text={resource.data.content} path={node.path} linkHref={treeHref} />
        : <CodePreview text={resource.data} line={targetLine} highlighted={syntax.highlighted} late={syntax.late} pending={syntax.pending} />}
    </>)}
  </div>;
}

