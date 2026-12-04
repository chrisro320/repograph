import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, File, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, FolderOpen, Package } from 'lucide-react';
import type { Ref, TreeNode } from '@contract';
import { fileUrl } from '../../api';
import { useRead } from '../../api/hooks';
import { CodePreview, MediaPreview } from '../../shared/previews';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import { ArrowLink, Empty, Loading, PageHeading, Panel, PanelHeading, VolumeBar } from '../../design/ui';
import { Failure, RoleLabel } from '../../shared/ui';
import { RefSection } from '../../shared/RefSection';
import { bytes, kinds, number } from '../../shared/format';
import { inferredZoneLabel, zoneLabel } from '../../shared/zones';
import { href } from '../../routes';
import { TreeImagePreview } from './TreeImagePreview';
import './tree.css';

const isUnder = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
const parentPath = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
const ignoresNoise = (node: TreeNode, path: string, include: boolean) => !include && node.noise && !isUnder(path, node.path);
const iconForKind = { image: FileImage, video: FileVideo, audio: FileAudio, model: Package, doc: FileText, code: FileCode, data: FileCode, other: File };
const gitState = { tracked: '已追蹤', ignored: 'Git 忽略', untracked: '未追蹤' };

function sourceHref(ref: Ref) {
  return href('tree', { path: ref.from, line: ref.line });
}

function treeHref(path: string, heading: string) {
  return href('tree', { path, heading });
}

export default function Tree({ params }: { params: URLSearchParams }) {
  const selected = params.get('path') ?? '';
  const zone = params.get('zone') ?? '';
  const includeNoise = params.get('noise') === '1';
  const line = Number(params.get('line')) || null;
  const [expanded, setExpanded] = useState<Map<string, boolean>>(() => new Map());
  const overview = useRead('overview', []);
  const zones = overview.resource.state === 'ready' ? overview.resource.data.zones : undefined;
  const { labels, nestedZones } = useMemo(() => {
    const labels = new Map<string, string>();
    const nestedZones = new Map<string, Set<string>>();
    for (const zone of zones ?? []) {
      const label = zoneLabel(zone);
      labels.set(zone.id, label);
      for (const path of zone.paths) {
        for (let ancestor = parentPath(path); ancestor; ancestor = parentPath(ancestor)) {
          const names = nestedZones.get(ancestor) ?? new Set<string>();
          names.add(label);
          nestedZones.set(ancestor, names);
        }
      }
    }
    return { labels, nestedZones };
  }, [zones]);
  const zoneMeta = zones?.find(item => item.id === zone);
  const toggleFolder = (path: string, open: boolean) => setExpanded(previous => new Map(previous).set(path, !open));
  const link = (path: string) => href('tree', { path, noise: includeNoise ? 1 : null });
  const branchProps = { includeNoise, selected, expanded, labels, nestedZones, toggleFolder, link };
  const remainder = zone === '_unzoned';
  const location = selected ? selected.split('/') : [];
  const referenceMode = line !== null || params.get('heading') !== null;
  return <>
    <section className="work-main tree-page">
      <PageHeading index="02" name="專案大綱" title="語意樹" tools={
        <label className="toggle"><input type="checkbox" checked={includeNoise} onChange={event => {
          const next = new URLSearchParams(params);
          if (event.target.checked) next.set('noise', '1'); else next.delete('noise');
          window.location.hash = href('tree', Object.fromEntries(next));
        }} /><span>包含雜訊</span></label>} />
      <nav className="breadcrumbs" aria-label="路徑導覽">
        <a href={link('')}>專案根目錄</a>{location.map((part, i) => <span key={i}><ChevronRight size={14} aria-hidden="true" />
          <a href={link(location.slice(0, i + 1).join('/'))} aria-current={i === location.length - 1 ? 'page' : undefined}>{part}</a></span>)}
      </nav>
      {zoneMeta && <div className="tree-zone">
        <div className="tree-zone-summary"><RoleLabel role={zoneMeta.role} /><strong>{zoneLabel(zoneMeta)}</strong>
          {zoneMeta.inferred && <span>{inferredZoneLabel}</span>}<span>{number.format(zoneMeta.files)} 個檔案 / {bytes(zoneMeta.bytes)}</span></div>
        {zoneMeta.files > 0 && zoneMeta.paths.length > 1 && <nav className="zone-prefixes" aria-label="分區路徑">
          {zoneMeta.paths.map(path => <a key={path} href={href('tree', { path, zone, noise: includeNoise ? 1 : null })}
            aria-current={isUnder(selected, path) ? 'location' : undefined}>{path}</a>)}
        </nav>}
      </div>}
      {zoneMeta?.files === 0 ? <Empty title="空分區">這個分區還沒有檔案。</Empty> : <div className="tree-frame">
        <div className="tree-head" aria-hidden="true"><span>檔名</span><span>分區／角色</span><span>相對體積</span></div>
        <TreeBranch {...branchProps} depth={0} path="" unzoned={remainder} />
      </div>}
    </section>
    <Panel label="檔案預覽與引用" className="tree-panel" key={`${selected}:${line ?? ''}:${params.get('heading') ?? ''}`}>
      {selected ? <TreeSelection path={selected} labels={labels} line={line} heading={params.get('heading')} referenceMode={referenceMode}
        onClose={() => { window.location.hash = link(''); }} />
        : <><PanelHeading kicker="資料夾索引">檔案與引用</PanelHeading><Empty title="選取一個檔案或資料夾">在語意樹選取項目，即可檢視內容、入站與出站引用。</Empty>
          <div className="panel-section tree-legend"><h3>大小與雜訊</h3><p>體積條以同層最大項目為基準。勾選「包含雜訊」可展開建置產物、快取與預設隱藏的分區。</p></div></>}
    </Panel>
  </>;
}

interface BranchProps {
  includeNoise: boolean;
  selected: string;
  expanded: ReadonlyMap<string, boolean>;
  labels: ReadonlyMap<string, string>;
  nestedZones: ReadonlyMap<string, ReadonlySet<string>>;
  toggleFolder: (path: string, open: boolean) => void;
  link: (path: string) => string;
}

function TreeBranch({ path, depth, unzoned, ...props }: BranchProps & { path: string; depth: number; unzoned?: boolean }) {
  const { labels, selected, expanded, includeNoise, toggleFolder, link } = props;
  const { resource, retry } = useRead('tree', [path, true]);
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  if (resource.state === 'loading') return <Loading>讀取資料夾…</Loading>;
  const children = resource.data.children.filter(node => (!unzoned || node.zone === null) && !ignoresNoise(node, selected, includeNoise));
  if (!children.length) return <div className="tree-empty" style={{ '--depth': depth } as CSSProperties}>
    {resource.data.children.length ? '沒有符合目前顯示條件的項目。' : '此資料夾沒有檔案。'}
  </div>;
  const max = Math.max(...children.map(node => node.size));
  return <ul className="tree-list">
    {children.map(node => {
      const directory = node.type === 'dir';
      const descendants = !node.zone && directory ? props.nestedZones.get(node.path) : undefined;
      const open = directory && (expanded.get(node.path) ?? isUnder(selected, node.path));
      const Icon = directory ? open ? FolderOpen : Folder : iconForKind[node.kind ?? 'other'];
      return <li key={node.path}>
        <div className={`tree-row${selected === node.path ? ' selected' : ''}`} style={{ '--depth': depth } as CSSProperties}>
          <span className="tree-ident">
            {directory && node.has_children ? <button type="button" className="tree-disclosure" aria-expanded={open} aria-label={`${open ? '收合' : '展開'} ${node.name}`}
              onClick={() => toggleFolder(node.path, open)}>{open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button> : <span className="tree-spacer" />}
            <a className="tree-name" title={node.path} href={link(node.path)} aria-current={selected === node.path ? 'page' : undefined}
              onClick={() => { if (directory && expanded.get(node.path) === false) toggleFolder(node.path, false); }}>
              <Icon size={16} aria-hidden="true" /> <span>{node.name}</span>{node.noise && <span className="visually-hidden">（雜訊）</span>}
            </a>
          </span>
          <span className="tree-zone-cell">{node.role && <RoleLabel role={node.role} />}
            {node.zone ? <span title={labels.get(node.zone) ?? node.zone}>{labels.get(node.zone) ?? node.zone}</span>
              : descendants && <span title={[...descendants].join('、')}>{descendants.size > 1 ? `跨 ${descendants.size} 分區` : [...descendants][0]}</span>}
          </span>
          <span className="tree-size"><span>{bytes(node.size)}</span><VolumeBar size={node.size} max={max} /></span>
        </div>
        {open && node.has_children && <TreeBranch {...props} depth={depth + 1} path={node.path} />}
      </li>;
    })}
  </ul>;
}

function TreeSelection({ path, labels, line, heading, referenceMode, onClose }: {
  path: string; labels: ReadonlyMap<string, string>; line: number | null; heading: string | null; referenceMode: boolean; onClose: () => void;
}) {
  const { resource, retry } = useRead('tree', [parentPath(path), true]);
  const [tab, setTab] = useState<'preview' | 'refs'>('preview');
  const refs = useRead('refs', [path]);
  const refCount = refs.resource.state === 'ready' ? refs.resource.data.inbound.length + refs.resource.data.outbound.length : null;
  const node = resource.state === 'ready' ? resource.data.children.find(child => child.path === path) : undefined;
  return <>
    <PanelHeading kicker={node?.type === 'dir' ? '資料夾' : '檔案預覽'} onClose={onClose}>{path.split('/').at(-1)}</PanelHeading>
    <code className="panel-path">{path}</code>
    {node && <div className="preview-metadata"><span>{bytes(node.size)}</span>{node.files !== null && <span>{number.format(node.files)} 個檔案</span>}
      {node.kind && <span>{kinds[node.kind]}</span>}{node.zone && <span>{labels.get(node.zone) ?? node.zone}</span>}{node.git && <span>{gitState[node.git]}</span>}
    </div>}
    <div className="panel-tabs" aria-label="檔案檢視方式">
      <button type="button" className={tab === 'preview' ? 'active' : ''} aria-pressed={tab === 'preview'} onClick={() => setTab('preview')}>預覽</button>
      <button type="button" className={tab === 'refs' ? 'active' : ''} aria-pressed={tab === 'refs'} onClick={() => setTab('refs')}>路徑引用{refCount !== null && <span>{refCount}</span>}</button>
    </div>
    {tab === 'preview' ? <div className="panel-section">
      {resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : node
        ? <FilePreview node={node} line={line} heading={heading} referenceMode={referenceMode} />
        : <Empty title="找不到這個路徑">可切換到「路徑引用」，追查仍指向此路徑的位置。</Empty>}
    </div> : <div className="panel-section refs-panel">
      {refs.resource.state === 'loading' ? <Loading /> : refs.resource.state === 'error' ? <Failure error={refs.resource.error} retry={refs.retry} /> : <>
        <RefSection refs={refs.resource.data.inbound} direction="inbound" sourceHref={sourceHref} />
        <RefSection refs={refs.resource.data.outbound} direction="outbound" sourceHref={sourceHref}
          targetHref={ref => ref.target !== null && !ref.broken ? href('tree', { path: ref.target, heading: ref.anchor }) : null}
          footer={refs.resource.data.outbound.some(ref => ref.broken) && <ArrowLink to={href('hygiene', { section: 'broken', selected: node?.type === 'file' ? path : null, noise: node?.noise ? 1 : null })}>檢視斷鏈清單</ArrowLink>} />
      </>}
    </div>}
  </>;
}

function FilePreview({ node, line, heading, referenceMode }: { node: TreeNode; line: number | null; heading: string | null; referenceMode: boolean }) {
  const isText = node.type === 'file' && (node.kind === 'doc' || node.kind === 'code' || node.kind === 'data' || node.kind === 'other');
  const { resource, retry } = useRead('text', isText ? [node.path] : null);
  const image = useRead('asset', node.type === 'file' && node.kind === 'image' ? [node.path] : null);
  const root = useRef<HTMLDivElement>(null);
  const text = resource.state === 'ready' ? resource.data : null;
  const targetLine = line ?? (heading && text ? text.content.split('\n').findIndex(value => {
    const match = value.match(/^#{1,6}\s+(.+)$/);
    return match && match[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-') === heading;
  }) + 1 : null);
  useEffect(() => { if (referenceMode) root.current?.focus({ preventScroll: true }); }, [referenceMode, targetLine]);
  if (node.type === 'dir') return node.has_children ? <Empty title="資料夾內容在左側展開">使用「路徑引用」查看指向資料夾或其內部項目的引用。</Empty>
    : <Empty title="空資料夾">此處沒有檔案，仍可檢視引用。</Empty>;
  return <div ref={root} className="file-preview" tabIndex={-1}>
    {node.kind === 'image' ? <TreeImagePreview resource={image.resource} retry={image.retry} />
      : !isText && <MediaPreview path={node.path} kind={node.kind ?? 'other'} />}
    {isText && (resource.state === 'loading' ? <Loading /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <>
      {resource.data.truncated && <p className="inline-note">只顯示檔案的開頭。</p>}
      {resource.data.language === 'markdown' && !referenceMode ? <MarkdownPreview text={resource.data.content} path={node.path} linkHref={treeHref} />
        : <CodePreview text={resource.data} line={targetLine} />}
    </>)}
    <a href={fileUrl(node.path)} download={node.name} className="arrow-link">下載原檔<ArrowRight size={15} aria-hidden="true" /></a>
  </div>;
}

