import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, File, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, FolderOpen, Package, Play } from 'lucide-react';
import type { Meta, Overview, Ref, TreeNode, TreeResponse } from '@contract';
import { fileUrl } from '../../api';
import { usePreviewStatus, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { ContextMenu } from '../../shared/ContextMenu';
import { isContextMenuKey } from '../../shared/contextMenu';
import { CodePreview } from '../../shared/previews';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { ArrowLink, Button, Empty, Loading, PageHeading, Panel, PanelHeading, VolumeBar } from '../../design/ui';
import { Failure, RoleLabel } from '../../shared/ui';
import { RefSection } from '../../shared/RefSection';
import { bytes, kinds, number } from '../../shared/format';
import { UNZONED, inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { href, treePreviewScene } from '../../routes';
import { ScenePreview } from './ScenePreview';
import { scenePreviewer } from './scenePreviewState';
import { usePreviewDrag } from './previewDrag';
import type { PreviewRowDrag } from './previewDrag';
import { previewError, useTreePreview } from './useTreePreview';
import { TreeMediaPreview } from './TreeMediaPreview';
import { firstOpenFolders, folderTrail, isTreeText, isUnder, nodeAnnotation, parentPath, readOpenFolders, readTreeLocation, saveOpenFolders, visibleTreeNode, zoneAnnotations } from './treeState';
import type { ZoneAnnotations } from './treeState';
import './tree.css';
import '../../shared/contextMenu.css';
import './scenePreview.css';

const iconForKind = { image: FileImage, video: FileVideo, audio: FileAudio, model: Package, doc: FileText, code: FileCode, data: FileCode, other: File };
const gitState = { tracked: '已追蹤', ignored: 'Git 忽略', untracked: '未追蹤' };
const openSceneLabel = '在場景中預覽';
const scenePanelResize = { property: '--scene-preview-width', storageKey: 'repograph.scene-preview-width',
  min: 480, reserve: 360, label: '調整場景預覽寬度' } as const;

function sourceHref(ref: Ref) {
  return href('tree', { path: ref.from, line: ref.line });
}

function treeHref(path: string, heading: string) {
  return href('tree', { path, heading });
}

export default function Tree({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const { resource: overview } = useRead('overview', []);
  const { resource, retry } = useRead('tree', ['', true]);
  if (resource.state !== 'ready' || overview.state === 'loading') return <section className="work-main tree-page">
    <PageHeading name="專案結構" title="專案結構" />
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取專案結構…</Loading>}
  </section>;
  return <ProjectTree key={meta.repo_root} params={params} meta={meta} root={resource.data.children}
    overview={overview.state === 'ready' ? overview.data : null} />;
}

function ProjectTree({ params, meta, root, overview }: {
  params: URLSearchParams; meta: Meta; root: TreeNode[]; overview: Overview | null;
}) {
  const { zone, zoneMeta, path, target, includeNoise, line, heading } = readTreeLocation(params, overview);
  const { status } = usePreviewStatus();
  const presentedScene = treePreviewScene(params);
  const preview = useTreePreview(presentedScene);
  const activePreview = !!preview.scene && !preview.issue?.ended;
  const running = activePreview && !preview.opening && !preview.pendingWrite ? preview.session : null;
  const { rowDrag, overlay } = usePreviewDrag(running, preview.drop);
  const [menu, setMenu] = useState<{ path: string; previewer: string; trigger: HTMLElement; x: number; y: number } | null>(null);
  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) menu?.trigger.focus({ preventScroll: true });
  }, [menu]);
  const offerMenu = (row: HTMLElement, point?: { x: number; y: number }) => {
    const path = row.dataset.previewPath;
    if (row.dataset.previewDirectory || !path) return false;
    const previewer = scenePreviewer({ type: 'file', path }, status?.previewers);
    const trigger = row.parentElement;
    if (!previewer || !trigger) return false;
    if (point) setMenu({ ...point, path, previewer: previewer.id, trigger });
    else {
      const rect = row.getBoundingClientRect();
      setMenu({ x: rect.left, y: rect.bottom, path, previewer: previewer.id, trigger });
    }
    return true;
  };
  const { resource, retry } = useRead('tree', target ? [parentPath(target), true] : null);
  const node = resource.state === 'ready' ? resource.data.children.find(child => child.path === target) : undefined;
  const selected = node?.type !== 'dir' ? path : '';
  const fallback = preview.session ? null : presentedScene;
  const alternate = fallback !== null && fallback !== target;
  const fallbackRead = useRead('tree', alternate ? [parentPath(fallback), true] : null);
  const detail = alternate ? fallbackRead : { resource, retry };
  const detailPath = fallback ?? selected;
  const detailNode = alternate ? detail.resource.state === 'ready'
    ? detail.resource.data.children.find(child => child.path === fallback) : undefined : node;
  const detailLine = fallback ? null : line;
  const detailHeading = fallback ? null : heading;
  const entry = scenePreviewer(detailNode, status?.previewers);
  const previewErrorText = preview.error ?? (preview.issue?.error ? previewError(preview.issue.error) : undefined);
  const previewNotice = previewErrorText ?? (preview.opening ? '正在開啟場景預覽…' : undefined);
  const revealTo = node?.type === 'dir' ? target : parentPath(target);
  const navigation = target ? JSON.stringify([target, revealTo, zone, line, heading]) : '';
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
  const [focusPath, setFocusPath] = useState('');
  useLayoutEffect(() => {
    if (focusPath && !tree.current?.querySelector('[role="treeitem"][tabindex="0"]')) setFocusPath('');
  }, [focusPath, includeNoise, layout.open, root, target, zone]);
  const link = (path: string) => href('tree', { path, noise: includeNoise ? 1 : null, preview: preview.scene });
  const toggle = (path: string) => setLayout(current => {
    const open = new Set(current.open);
    if (open.has(path)) open.delete(path);
    else open.add(path);
    return { ...current, open };
  });
  const branch: BranchProps = { includeNoise, target, open: layout.open, focusPath, annotations, toggle, link, rowDrag };
  const location = target ? target.split('/') : [];
  return <div className={preview.session ? 'tree-workbench tree-workbench-preview' : 'tree-workbench'}>
    <section className="work-main tree-page">
      <PageHeading name="專案結構" title="專案結構" tools={
        <label className="toggle"><input type="checkbox" checked={includeNoise} onChange={event => {
          const next = new URLSearchParams(params);
          if (event.target.checked) next.set('noise', '1'); else next.delete('noise');
          window.location.hash = href('tree', Object.fromEntries(next));
        }} /><span>包含雜訊</span></label>} />
      {location.length > 0 && <nav className="breadcrumbs" aria-label="路徑導覽">
        <a href={link('')}>專案根目錄</a>{location.map((part, i) => <span key={i}><ChevronRight size={14} aria-hidden="true" />
          <a href={link(location.slice(0, i + 1).join('/'))} aria-current={i === location.length - 1 ? 'page' : undefined}>{part}</a></span>)}
      </nav>}
      {zoneMeta && <div className="tree-zone">
        <div className="tree-zone-summary"><RoleLabel role={zoneMeta.role} /><strong>{zoneLabel(zoneMeta)}</strong>
          {zoneMeta.inferred && <span>{inferredZoneLabel}</span>}<span>{number.format(zoneMeta.files)} 個檔案 / {bytes(zoneMeta.bytes)}</span></div>
        {zoneMeta.files > 0 && zoneMeta.paths.length > 1 && <nav className="zone-prefixes" aria-label="分區路徑">
          {zoneMeta.paths.map(path => <a key={path} href={href('tree', { path, zone, noise: includeNoise ? 1 : null, preview: preview.scene })}
            aria-current={target && isUnder(target, path) ? 'location' : undefined}>{path}</a>)}
        </nav>}
      </div>}
      {zoneMeta?.files === 0 ? <Empty title="空分區">這個分區還沒有檔案。</Empty> :
        <ul ref={tree} className="tree-frame tree-list" role="tree" aria-label="專案目錄" onKeyDown={event => {
          if (isContextMenuKey(event)) {
            const row = event.target instanceof HTMLElement && event.target.querySelector<HTMLElement>(':scope > [data-preview-path]');
            if (row && offerMenu(row)) event.preventDefault();
          } else moveInTree(event);
        }} onContextMenu={event => {
          const row = event.target instanceof Element && event.target.closest<HTMLElement>('[data-preview-path]');
          if (row && offerMenu(row, { x: event.clientX, y: event.clientY })) event.preventDefault();
        }} onFocus={event => {
          if (event.target instanceof HTMLElement && event.target.matches('[role="treeitem"]')) setFocusPath(event.target.dataset.path ?? '');
        }}>
          <TreeItem {...branch} name={meta.repo_name} path="" level={1} folder expandable>
            <TreeChildren {...branch} nodes={root} level={2} parentZone={null} unzoned={zone === UNZONED} />
          </TreeItem>
        </ul>}
      {menu && <ContextMenu label={`檔案操作：${menu.path}`} x={menu.x} y={menu.y} onClose={closeMenu}
        items={[{ id: 'scene-preview', label: openSceneLabel, icon: <Play size={16} aria-hidden="true" />, disabled: preview.opening,
          onSelect: () => void preview.open(menu.path, menu.previewer) }]} />}
      {overlay}
    </section>
    <Panel label={preview.session ? '場景預覽' : '檔案預覽與引用'} className="tree-panel"
      resize={preview.session ? scenePanelResize : undefined}>
      {preview.session ? <ScenePreview session={preview.session} opening={preview.opening} active={activePreview}
        readOnly={meta.read_only} pendingWrite={preview.pendingWrite} changing={preview.changing} onWrite={preview.write}
        error={previewNotice} onClose={preview.close} onSelect={preview.select} /> : <>
        {status?.previewers.length || previewNotice ? <p className="scene-preview-notice" role="status" title={previewNotice}>{previewNotice}</p> : null}
        {detailPath ? <TreeSelection key={`${detailPath}:${detailLine ?? ''}:${detailHeading ?? ''}`} path={detailPath} labels={annotations.labels} line={detailLine}
          heading={detailHeading} node={detailNode} resource={detail.resource} retry={detail.retry}
          onClose={() => { if (fallback) preview.close(); else window.location.hash = link(''); }}
          previewAction={entry ? <Button disabled={preview.opening} onClick={() => void preview.open(detailPath, entry.id)}>
            <Play size={15} aria-hidden="true" />{openSceneLabel}</Button> : undefined} />
          : <><PanelHeading>檔案與引用</PanelHeading><Empty title="尚未選取檔案">從左側選取檔案，就能預覽內容、檢視檔案大小與路徑引用。</Empty></>}
      </>}
    </Panel>
  </div>;
}

interface BranchProps {
  includeNoise: boolean;
  target: string;
  open: ReadonlySet<string>;
  focusPath: string;
  annotations: ZoneAnnotations;
  toggle: (path: string) => void;
  link: (path: string) => string;
  rowDrag: PreviewRowDrag;
}

function moveInTree(event: KeyboardEvent<HTMLUListElement>) {
  const item = event.target;
  if (!(item instanceof HTMLElement) || !item.matches('[role="treeitem"]') || event.altKey || event.ctrlKey || event.metaKey) return;
  const expanded = item.getAttribute('aria-expanded');
  const row = item.querySelector<HTMLElement>(':scope > .tree-row');
  let destination: HTMLElement | null | undefined;
  switch (event.key) {
    case 'ArrowRight':
      if (expanded === 'false') row?.click();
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
    case ' ':
      row?.click();
      break;
    default:
      return;
  }
  event.preventDefault();
  destination?.focus({ preventScroll: true });
  destination?.querySelector(':scope > .tree-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function TreeBranch({ path, parentZone, level, ...props }: BranchProps & { path: string; parentZone: string | null; level: number }) {
  const { resource, retry } = useRead('tree', [path, true]);
  if (resource.state === 'ready') return <TreeChildren {...props} nodes={resource.data.children} level={level} parentZone={parentZone} />;
  return <ul className="tree-list tree-group" role="group"><li role="none">
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取資料夾…</Loading>}
  </li></ul>;
}

function TreeChildren({ nodes, level, parentZone, unzoned, ...props }: BranchProps & {
  nodes: TreeNode[]; level: number; parentZone: string | null; unzoned?: boolean;
}) {
  const children = nodes.filter(node => visibleTreeNode(node, props, unzoned));
  return <ul className="tree-list tree-group" role="group">
    {children.length ? children.map(node => <TreeItem key={node.path} {...props} path={node.path} name={node.name} level={level}
      folder={node.type === 'dir'} expandable={node.has_children} kind={node.kind} noise={node.noise} zone={node.zone}
      annotation={nodeAnnotation(node, parentZone, props.annotations)} />) :
      <li role="none" className="tree-empty">{nodes.length ? '沒有符合目前顯示條件的項目。' : '此資料夾沒有檔案。'}</li>}
  </ul>;
}

function TreeItem({ path, name, level, folder, expandable, kind, noise, zone, annotation, children, ...props }: BranchProps & {
  path: string; name: string; level: number; folder: boolean; expandable: boolean; kind?: TreeNode['kind']; noise?: boolean; zone?: TreeNode['zone'];
  annotation?: { text: string; title: string; kind: string } | null; children?: ReactNode;
}) {
  const item = useRef<HTMLLIElement>(null);
  const current = !!path && props.target === path;
  const open = expandable && props.open.has(path);
  const Icon = folder ? open ? FolderOpen : Folder : iconForKind[kind ?? 'other'];
  const row = { path, type: folder ? 'dir' as const : 'file' as const };
  const canDrag = props.rowDrag.canDrag(row);
  const hint = props.rowDrag.over === path ? props.rowDrag.hint : null;
  const dragAttrs = { 'data-preview-path': path, 'data-preview-directory': folder || undefined,
    'data-preview-drop': hint ? hint.valid ? 'yes' : 'no' : undefined };
  useLayoutEffect(() => {
    if (current) item.current?.firstElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  const content = <>
    <span className="tree-chevron" aria-hidden="true">{expandable && (open ? <ChevronDown size={15} /> : <ChevronRight size={15} />)}</span>
    <Icon size={16} aria-hidden="true" className="tree-icon" />
    <span className="tree-name" title={path || name}>{name}</span>
    {annotation && <span className="tree-purpose" data-kind={annotation.kind} title={annotation.title}>{annotation.text}</span>}
    {hint && <span className="scene-drop-hint" title={hint.text}>{hint.text}</span>}
  </>;
  return <li ref={item} className="tree-item" role="treeitem" data-path={path} data-directory={folder || undefined}
    aria-label={`${name}${annotation ? `，${annotation.text}` : ''}${noise ? '（雜訊）' : ''}`} aria-level={level}
    aria-expanded={expandable ? open : undefined} aria-current={current ? 'location' : undefined} tabIndex={props.focusPath === path ? 0 : -1}>
    {folder ? <div className="tree-row" {...dragAttrs} onClick={() => {
      item.current?.focus({ preventScroll: true });
      if (expandable) props.toggle(path);
    }}>{content}</div> :
      <a className="tree-row" {...dragAttrs} href={props.link(path)} tabIndex={-1} draggable={false}
        data-preview-draggable={canDrag || undefined} data-preview-dragging={props.rowDrag.source === path || undefined}
        onPointerDown={canDrag ? event => props.rowDrag.start(event, row) : undefined}
        onClick={() => { item.current?.focus({ preventScroll: true }); }}>{content}</a>}
    {open && (children ?? <TreeBranch {...props} path={path} level={level + 1} parentZone={zone ?? null} />)}
  </li>;
}

function TreeSelection({ path, labels, line, heading, node, resource, retry, onClose, previewAction }: {
  path: string; labels: ReadonlyMap<string, string>; line: number | null; heading: string | null; node: TreeNode | undefined;
  resource: Resource<TreeResponse>; retry: () => void; onClose: () => void;
  previewAction?: ReactNode;
}) {
  const [tab, setTab] = useState<'preview' | 'refs'>('preview');
  const refs = useRead('refs', [path]);
  const refCount = refs.resource.state === 'ready' ? refs.resource.data.inbound.length + refs.resource.data.outbound.length : null;
  const max = resource.state === 'ready' ? resource.data.children.reduce((max, sibling) => Math.max(max, sibling.size), 0) : 0;
  return <>
    <PanelHeading kicker="檔案預覽" onClose={onClose}>{path.split('/').at(-1)}</PanelHeading>
    <code className="panel-path">{path}</code>
    {node && <>
      <div className="preview-metadata"><span>{node.kind && kinds[node.kind]}</span>{node.zone && <span>{labels.get(node.zone) ?? node.zone}</span>}
        {node.git && <span>{gitState[node.git]}</span>}</div>
      <div className="preview-volume"><span>檔案大小 <strong>{bytes(node.size)}</strong></span><VolumeBar size={node.size} max={max} /></div>
    </>}
    {previewAction && <div className="scene-preview-entry">{previewAction}</div>}
    <div className="panel-tabs" aria-label="檔案檢視方式">
      <button type="button" className={tab === 'preview' ? 'active' : ''} aria-pressed={tab === 'preview'} onClick={() => setTab('preview')}>預覽</button>
      <button type="button" className={tab === 'refs' ? 'active' : ''} aria-pressed={tab === 'refs'} onClick={() => setTab('refs')}>路徑引用{refCount !== null && <span>{refCount}</span>}</button>
    </div>
    {tab === 'preview' ? <div className="panel-section">
      {resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : node
        ? <FilePreview node={node} line={line} heading={heading} referenceMode={line !== null || heading !== null} />
        : <Empty title="找不到這個路徑">可切換到「路徑引用」，追查仍指向此路徑的位置。</Empty>}
    </div> : <div className="panel-section refs-panel">
      {refs.resource.state === 'loading' ? <Loading /> : refs.resource.state === 'error' ? <Failure error={refs.resource.error} retry={refs.retry} /> : <>
        <RefSection refs={refs.resource.data.inbound} direction="inbound" sourceHref={sourceHref} />
        <RefSection refs={refs.resource.data.outbound} direction="outbound" sourceHref={sourceHref}
          targetHref={ref => ref.target !== null && !ref.broken ? href('tree', { path: ref.target, heading: ref.anchor }) : null}
          footer={refs.resource.data.outbound.some(ref => ref.broken) && <ArrowLink to={href('hygiene', { section: 'broken', selected: path, noise: node?.noise ? 1 : null })}>檢視斷鏈清單</ArrowLink>} />
      </>}
    </div>}
  </>;
}

function FilePreview({ node, line, heading, referenceMode }: { node: TreeNode; line: number | null; heading: string | null; referenceMode: boolean }) {
  const isText = isTreeText(node);
  const { resource, retry } = useRead('text', isText ? [node.path] : null);
  const media = useRead('asset', node.type === 'file' && !isText ? [node.path] : null);
  const root = useRef<HTMLDivElement>(null);
  const text = resource.state === 'ready' ? resource.data : null;
  const targetLine = line ?? (heading && text ? text.content.split('\n').findIndex(value => {
    const match = value.match(/^#{1,6}\s+(.+)$/);
    return match && match[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-') === heading;
  }) + 1 : null);
  useEffect(() => { if (referenceMode) root.current?.focus({ preventScroll: true }); }, [referenceMode, targetLine]);
  return <div ref={root} className="file-preview" tabIndex={-1}>
    {!isText && <TreeMediaPreview resource={media.resource} retry={media.retry} />}
    {isText && (resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <>
      {resource.data.truncated && <p className="inline-note">只顯示檔案的開頭。</p>}
      {resource.data.language === 'markdown' && !referenceMode ? <MarkdownPreview text={resource.data.content} path={node.path} linkHref={treeHref} />
        : <CodePreview text={resource.data} line={targetLine} />}
    </>)}
    <a href={fileUrl(node.path)} download={node.name} className="arrow-link">下載原檔<ArrowRight size={15} aria-hidden="true" /></a>
  </div>;
}

