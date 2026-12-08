import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowRight, ChevronDown, FileText, Images, List, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { DocSummary, KeyDoc, Meta, Overview as OverviewData, SizeEntry, Taxonomy, ZoneSummary } from '@contract';
import { api, loadRead, thumbUrl } from '../../api';
import { errorMessage, useRead, useRescan } from '../../api/hooks';
import { ArrowLink, Empty, Skeleton } from '../../design/ui';
import { usePresenceMotion } from '../../design/motion';
import { href } from '../../routes';
import { bytes, number, roles } from '../../shared/format';
import { HygieneJob } from '../../shared/HygieneJob';
import { reviewQuery, useInboxCounts } from '../../shared/inboxCounts';
import { prepareImage } from '../../shared/imagePreparation';
import { ContactImage } from '../../shared/previews';
import { Failure } from '../../shared/ui';
import { DocPicker } from '../../shared/DocPicker';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { zoneLabel } from '../../shared/zones';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import { findCategoryNode, taxonomyHasVisuals } from '../../shared/categoryPreview';
import { categoryHref, OverviewSearch } from './OverviewSearch';
import { compositionSegments, layoutTreemap, planOverviewSpace, zoneHref } from './treemap';
import type { OverviewSpace, SpaceTile } from './treemap';
import { PackSuggestions } from './PackSuggestions';
import { prepareWorkLists, WorkLists } from './WorkLists';
import './overview.css';

type PendingCounts = { assets: number; docs: number; review: number; total: number };
const percent = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 1 });

export async function prepareOverview(repoRoot: string, signal: AbortSignal) {
  const counts = loadRead('assets', [{ ...reviewQuery, limit: 1 }]);
  const workLists = prepareWorkLists(repoRoot);
  const units = loadRead('units', []);
  const coverWork = Promise.allSettled([loadRead('overview', []), loadRead('taxonomy', [])]).then(async ([overview, tax]) => {
    if (signal.aborted) return;
    const { active, tiles } = planOverviewSpace(overview.status === 'fulfilled' ? overview.value.zones : []);
    const thumbnails = tiles.flatMap(({ cover }) => cover ? prepareImage(thumbUrl(cover.path, 640, cover.mtime)) : []);
    if (tax.status === 'fulfilled') {
      const assets = populatedAssetCategories(tax.value);
      const documents = !assets.length && tax.value.docs.length
        ? await loadRead('docs', []).then(data => data.docs, () => null) : null;
      if (signal.aborted) return;
      const { items } = overviewCatalog(tax.value, assets, documents, active);
      for (const { cover } of items) if (cover) thumbnails.push(prepareImage(thumbUrl(cover.path, 128, cover.mtime)));
    }
    await Promise.all(thumbnails);
  });
  await Promise.allSettled([counts, workLists, coverWork, units]);
}

export default function Overview({ meta, params }: { meta: Meta; params: URLSearchParams }) {
  const { rescan, rescanning } = useRescan();
  const { resource, retry } = useRead('overview', []);
  const { counts, taxonomy, review } = useInboxCounts();
  const units = useRead('units', []);
  const unitTypes = units.resource.state === 'ready' ? units.resource.data.types : [];
  const data = resource.state === 'ready' ? resource.data : null;
  const space = useMemo(() => planOverviewSpace(data?.zones ?? []), [data?.zones]);
  if (!data) return <section className="work-main overview overview-bd2"><h1>{meta.project_name}</h1>
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="panel" label="讀取專案總覽…" />}</section>;
  const { project, totals, zones, health } = data;
  const tax = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const eligible = tax ? tax.counts.assets.total + tax.counts.docs.total : 0;
  const classified = tax && eligible ? Math.round((eligible - tax.counts.assets.none - tax.counts.docs.none) / eligible * 100) : null;
  const segments = compositionSegments(totals);
  return <section className="work-main overview overview-bd2">
    <header className="bd2-top">
      <div>
        <div className="bd2-title-line"><h1 tabIndex={-1}>{project.name}</h1>
          <span className="bd2-summary">{number.format(totals.files)} 檔案 · {bytes(totals.bytes)} · {tax && !eligible ? '無可歸類檔案' : tax && !tax.assets.length && !tax.docs.length ? '尚未建立分類' : `已歸類 ${classified === null ? '—' : `${classified}%`}`}</span>
          <button type="button" className="icon-button bd2-rescan" onClick={rescan} disabled={rescanning}
            aria-label="重新掃描" title="重新掃描"><RefreshCw size={16} className={rescanning ? 'spinning' : ''} aria-hidden="true" /></button>
        </div>
        {segments.length > 0 && <div className="bd2-spec-mini" aria-label="檔案組成">
          <div className="spec-bar" aria-hidden="true">{segments.map(s => <span key={s.kind} data-segment={s.kind} style={{ flexGrow: s.count }} />)}</div>
          <div className="spec-legend">{segments.map(s => <span key={s.kind} title={`${s.label} · ${number.format(s.count)} 檔`}>
            <i data-segment={s.kind} aria-hidden="true" />{s.label} <b>{percent.format(s.share)}%</b></span>)}</div>
        </div>}
      </div>
      <div className="bd2-right">
        <OverviewSearch zones={zones} keyDocs={project.key_docs} taxonomy={tax} />
        {unitTypes.map(type => <a key={type.id} className="bd2-inbox" href={href('units', { type: type.id })}>{type.label}<ArrowRight size={16} aria-hidden="true" /></a>)}
      </div>
    </header>
    <PackSuggestions meta={meta} />
    <NextActions counts={counts} health={health} git={data.git} taxonomy={tax}
      failed={taxonomy.resource.state === 'error' || review.resource.state === 'error'} />
    {meta.hygiene.state === 'error' && <HygieneJob progress={meta.hygiene} />}
    <WorkLists key={meta.repo_root} meta={meta} zones={zones} taxonomy={taxonomy.resource} />
    <ActiveSpace space={space} data={data} mode={params.get('zones')} />
    <div className="bd2-split">
      <section>
        {taxonomy.resource.state === 'error' ? <Failure error={taxonomy.resource.error} retry={taxonomy.retry} /> :
          tax ? <CategoryCatalog taxonomy={tax} active={space.active} /> : <Skeleton variant="cards" count={4} label="正在讀取分類圖錄…" />}
        <a className="health-inline" href={href('hygiene')}>查看完整健檢報告<ArrowRight size={14} aria-hidden="true" /></a>
      </section>
      <section>
        <div className="bd2-section-head"><h2>核心文件</h2><ArrowLink to={href('docs')}>全部文件</ArrowLink></div>
        <KeyDocuments docs={project.key_docs} meta={meta} />
      </section>
    </div>
  </section>;
}

function tileDetails(tile: SpaceTile) {
  return `${tile.label} · ${tile.role ? roles[tile.role] : '合併分區'} · ${number.format(tile.files)} 檔 · ${bytes(tile.bytes)} · 佔 ${percent.format(tile.share)}%`;
}

function ActiveSpace({ data, space, mode }: { data: OverviewData; space: OverviewSpace; mode: string | null }) {
  const chart = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null), [focused, setFocused] = useState<number | null>(null);
  const hasTiles = space.tiles.length > 0;
  useLayoutEffect(() => {
    const node = chart.current;
    if (!node) return;
    const measure = () => {
      const { width, height } = node.getBoundingClientRect();
      if (width) setAspect(height ? width / height : 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasTiles]);
  const tiles = useMemo(() => aspect ? layoutTreemap(space.tiles, aspect) : [], [space.tiles, aspect]);
  const highlighted = tiles[hovered ?? focused ?? -1];
  const listOpen = mode === 'all' || mode === 'rest';
  return <section className="treemap-wrap" aria-labelledby="overview-map">
    <div className="bd2-section-head tm-head">
      <h2 id="overview-map">{space.allEphemeral ? '專案空間版圖' : '活躍內容空間版圖'}</h2>
      <span className="tm-readout" aria-live="polite">{highlighted ? tileDetails(highlighted) :
        `${number.format(space.active.length)} 個分區 · ${number.format(space.activeFiles)} 檔 · ${bytes(space.activeBytes)}`}</span>
      <button className="bd2-quiet" type="button" aria-expanded={listOpen} aria-controls="overview-zone-list"
        onClick={() => { window.location.hash = href('overview', { zones: listOpen ? undefined : 'all' }); }}>
        <List size={16} aria-hidden="true" />全部分區（{number.format(data.zones.length)}）<ChevronDown size={14} aria-hidden="true" />
      </button>
    </div>
    {hasTiles ? <div className="treemap" ref={chart}>{tiles.map((tile, i) => {
      const { x, y, w, h } = tile;
      const details = tileDetails(tile);
      const rel = `${Math.max(2, Math.min(100, tile.share)).toFixed(1)}%`;
      return <a key={tile.id === null ? 'rest' : `zone:${tile.id}`} className="tm-cell" href={tile.to} aria-label={details} title={details}
        style={{ '--x': `${x}%`, '--y': `${y}%`, '--w': `${w}%`, '--h': `${h}%`, '--rel': rel } as CSSProperties}
        onPointerEnter={() => setHovered(i)} onPointerLeave={() => setHovered(null)} onFocus={() => setFocused(i)} onBlur={() => setFocused(null)}>
        <div className={`tm-face ${tile.kind === 'image' ? 'has-img' : tile.kind === 'muted' ? 'muted-tile' : tile.kind}${tile.share >= 15 ? ' big' : ''}`}>
          {tile.cover && <ContactImage path={tile.cover.path} kind="image" mtime={tile.cover.mtime} w={640} eager />}
          <div className="tm-copy"><span className="tm-badge">{tile.role ? roles[tile.role] : '合併分區'}</span>
            <strong className="tm-title">{tile.label}</strong><span className="tm-sub">{number.format(tile.files)} 檔 · {bytes(tile.bytes)}</span>
          </div>
          <span className={`tm-share${tile.share < 15 ? ' mobile-only' : ''}`}>{percent.format(tile.share)}%</span>
          <span className="tm-mobile-bar" aria-hidden="true"><i /></span>
        </div>
      </a>;
    })}</div> : <Empty title="沒有可列出的分區">掃描未找到任何可瀏覽的檔案。</Empty>}
    {space.hiddenRemainder && <a className="tm-remainder-bar" href={href('overview', { zones: 'rest' })}>
      <span>另有 <strong>{number.format(space.hiddenRemainder.count)} 個小型分區</strong> · {number.format(space.hiddenRemainder.files)} 檔 · {bytes(space.hiddenRemainder.bytes)}（佔 {percent.format(space.hiddenRemainder.share)}%）</span>
      <span className="tm-remainder-cta">查看全部<ArrowRight size={14} aria-hidden="true" /></span>
    </a>}
    <EphemeralStrip zones={space.ephemeral} hotspots={data.ephemeral_hotspots} totalBytes={data.totals.bytes} />
    {listOpen && <ZoneList key={mode} zones={mode === 'rest' ? space.remainder : data.zones} remainder={mode === 'rest'} />}
  </section>;
}

function EphemeralStrip({ zones, hotspots, totalBytes }: { zones: ZoneSummary[]; hotspots: SizeEntry[]; totalBytes: number }) {
  const [open, setOpen] = useState(false);
  const drawerExit = usePresenceMotion<HTMLDivElement>();
  const files = zones.reduce((sum, z) => sum + z.files, 0);
  if (!files) return null;
  const size = zones.reduce((sum, z) => sum + z.bytes, 0);
  const folders = hotspots.length ? hotspots.map(h => ({ ...h, label: h.path, to: href('tree', { path: h.path, noise: 1 }) }))
    : zones.filter(z => z.files > 0).sort((a, b) => b.bytes - a.bytes)
      .map(z => ({ path: z.id, label: zoneLabel(z), bytes: z.bytes, files: z.files, to: href('tree', { zone: z.id, noise: 1 }) }));
  const largest = folders[0];
  const shownFiles = folders.reduce((sum, f) => sum + f.files, 0);
  const shownBytes = folders.reduce((sum, f) => sum + f.bytes, 0);
  const partial = shownFiles < files || shownBytes < size;
  return <>
    <div className="eph-strip">
      <span className="eph-pill">暫存與快取 {bytes(size)} · 佔全倉 {percent.format(totalBytes ? size / totalBytes * 100 : 0)}%</span>
      <span className="eph-summary">{number.format(files)} 檔{largest && <> · {hotspots.length ? '最大資料夾' : '最大分區'}：
        <a href={largest.to}><bdi>{largest.label}</bdi>（{bytes(largest.bytes)}）</a></>}</span>
      <button type="button" className="bd2-quiet" aria-expanded={open} aria-controls="overview-space-detail" onClick={() => setOpen(!open)}>
        {open ? '收合空間明細 ▴' : '展開空間明細 ▾'}</button>
    </div>
    {open && <div className="eph-drawer" id="overview-space-detail" ref={drawerExit}>
      <div className="eph-drawer-head">
        <span>{partial
          ? `顯示前 ${number.format(folders.length)} 大${hotspots.length ? '目錄' : '分區'}（共 ${number.format(shownFiles)} / ${number.format(files)} 檔 · ${bytes(shownBytes)} / ${bytes(size)}）`
          : `全部 ${number.format(folders.length)} 個暫存${hotspots.length ? '目錄' : '分區'}（${number.format(files)} 檔 · ${bytes(size)}）`}</span>
        <a href={href('overview', { zones: 'all' })}>查看全部分區</a>
      </div>
      {folders.map((f, i) => <a key={`${i}:${f.path}`} href={f.to}>
        <span title={f.label}>{f.label}</span><small>{number.format(f.files)} 檔 · {bytes(f.bytes)}</small>
        <i aria-hidden="true"><i style={{ width: `${largest.bytes ? f.bytes / largest.bytes * 100 : 0}%` }} /></i>
      </a>)}
    </div>}
  </>;
}

function ZoneList({ zones, remainder }: { zones: ZoneSummary[]; remainder: boolean }) {
  const [text, setText] = useState('');
  const needle = text.trim().toLocaleLowerCase();
  const rows = zones.filter(z => `${zoneLabel(z)} ${z.id} ${roles[z.role]} ${z.description} ${z.paths.join(' ')}`.toLocaleLowerCase().includes(needle));
  return <div className="bd2-zone-list" id="overview-zone-list">
    <div className="bd2-zone-tools"><h3>{remainder ? `其餘 ${number.format(zones.length)} 區` : '全部分區'}</h3>
      {remainder && <a href={href('overview', { zones: 'all' })}>顯示全部分區</a>}
      <label className="bd2-search-box"><Search size={16} aria-hidden="true" />
        <input type="search" value={text} aria-label="篩選分區" placeholder="篩選名稱、性質或路徑" onChange={e => setText(e.target.value)} /></label>
    </div>
    {rows.length ? <table><caption className="visually-hidden">分區列表</caption>
      <thead><tr><th scope="col">分區</th><th scope="col">性質</th><th scope="col">檔案</th><th scope="col">體積</th></tr></thead>
      <tbody>{rows.map(z => <tr key={z.id}>
        <th scope="row"><a href={zoneHref(z)}>{zoneLabel(z)}</a></th>
        <td>{roles[z.role]}</td><td>{number.format(z.files)}</td><td>{bytes(z.bytes)}</td>
      </tr>)}</tbody>
    </table> : <p className="muted">沒有相符的分區。</p>}
  </div>;
}

const populatedAssetCategories = (taxonomy: Taxonomy) => taxonomy.assets.filter(n => n.count + n.suggested > 0);

function overviewCatalog(taxonomy: Taxonomy, assetPopulated: Taxonomy['assets'], docs: DocSummary[] | null, active: ZoneSummary[]) {
  const docNodes = docs ? (() => {
    const counts = new Map<string, number>();
    for (const d of docs) {
      if (d.unit || !d.category) continue;
      const root = d.category.split('/')[0];
      counts.set(root, (counts.get(root) ?? 0) + 1);
    }
    return taxonomy.docs.map(n => ({ ...n, count: counts.get(n.id) ?? 0 })).filter(n => n.count > 0);
  })() : [];
  const scope = assetPopulated.length ? 'assets' : docNodes.length ? 'docs' : null;
  const title = scope === 'assets' ? '視覺分類圖錄' : scope === 'docs' ? '文件分類圖錄' : '專案分區索引';
  const items = scope === 'assets'
    ? [...assetPopulated].sort((a, b) => (b.count + b.suggested) - (a.count + a.suggested)).slice(0, 9)
      .map(n => ({ ...n, to: categoryHref('assets', [n]) }))
    : scope === 'docs'
      ? [...docNodes].sort((a, b) => b.count - a.count).slice(0, 9).map(n => ({ ...n, suggested: 0, to: categoryHref('docs', [n]) }))
      : active.slice(0, 9).map(z => ({ id: z.id, label: zoneLabel(z), count: z.files, suggested: 0, cover: z.cover, to: zoneHref(z) }));
  return { scope, title, items };
}

function CategoryCatalog({ taxonomy, active }: { taxonomy: Taxonomy; active: ZoneSummary[] }) {
  const assets = useMemo(() => populatedAssetCategories(taxonomy), [taxonomy]);
  const docs = useRead('docs', !assets.length && taxonomy.docs.length ? [] : null);
  const documents = docs.resource.state === 'ready' ? docs.resource.data.docs : null;
  const { scope, title, items } = useMemo(() => overviewCatalog(taxonomy, assets, documents, active), [taxonomy, assets, documents, active]);
  const visuals = useMemo(() => scope === 'assets' && taxonomyHasVisuals(taxonomy.assets), [scope, taxonomy.assets]);
  const preview = useCategoryPreview(!visuals);
  return <>
    <div className="bd2-section-head"><h2>{title}</h2>{!scope && <ArrowLink to={href('overview', { zones: 'all' })}>全部分區</ArrowLink>}</div>
    {items.length ? <div className="cat-tiles">{items.map(n => {
      const taxNode = visuals ? findCategoryNode(taxonomy.assets, n.id) : null;
      return <a
        key={n.id}
        className="cat-tile"
        href={n.to}
        title={taxNode ? undefined : n.label}
        onPointerEnter={taxNode ? event => preview.enter({ node: taxNode, anchor: event.currentTarget }, event) : undefined}
        onPointerLeave={taxNode ? event => preview.leave(event.currentTarget) : undefined}
        onClick={() => preview.dismiss()}
      >
        {n.cover && <ContactImage path={n.cover.path} kind="image" mtime={n.cover.mtime} w={128} eager />}
        <span><strong>{n.label}</strong><span className="cat-count">{number.format(n.count)}<span className="visually-hidden"> 檔</span>
          {n.suggested > 0 && <b className="pending-ink" aria-label={`${number.format(n.suggested)} 件待確認`}>+{number.format(n.suggested)}</b>}</span></span>
      </a>;
    })}</div> : <p className="muted">目前沒有可瀏覽的分類或分區。</p>}
    {visuals && <CategoryPreviewPopover controller={preview} onSelect={entry => { window.location.hash = href('assets', { category: entry.id }); }} />}
  </>;
}

const inboxQueues = [
  { key: 'assets', scope: 'assets', title: '確認素材分類', unit: '組', icon: Images },
  { key: 'docs', scope: 'docs', title: '確認文件分類', unit: '份', icon: FileText },
  { key: 'review', scope: 'assets', title: '審閱素材', unit: '件', icon: List },
] as const;

function NextActions({ counts, health, git, taxonomy, failed }: {
  counts: PendingCounts | null; health: OverviewData['health']; git: OverviewData['git']; taxonomy: Taxonomy | null; failed: boolean;
}) {
  const maintenance = [
    { title: '修正失效連結', value: health.broken_refs ? `${number.format(health.broken_refs)} 處` : '未發現', to: href('hygiene', { section: 'broken' }) },
    { title: '核對檔案格式', value: health.format_mismatches ? `${number.format(health.format_mismatches)} 檔` : '未發現', to: href('hygiene', { section: 'formats' }) },
    { title: '檢查重複檔案', value: health.duplicate_groups === null ? health.hygiene_state === 'error' ? '健檢未完成' : '檢查中' : `${number.format(health.duplicate_groups)} 組`, to: href('hygiene', { section: 'duplicates' }) },
  ];
  const queues = inboxQueues.filter(queue => !taxonomy || taxonomy.counts[queue.scope].total > 0);
  const unsorted = taxonomy ? taxonomy.counts.assets.none + taxonomy.counts.docs.none : 0;
  const bare = (key: typeof inboxQueues[number]['key']) => key !== 'review' && !!taxonomy && !taxonomy[key].length;
  const organized = !!taxonomy && taxonomy.assets.length + taxonomy.docs.length > 0;
  const summary = !counts ? null : counts.total ? `共 ${number.format(counts.total)} 筆`
    : unsorted ? organized ? `沒有待確認的建議，還有 ${number.format(unsorted)} 項尚未分類` : `還沒有建立分類，${number.format(unsorted)} 項都未分類` : '都處理完了';
  return <section className="overview-next" aria-labelledby="overview-next-title">
    <div className="bd2-section-head"><h2 id="overview-next-title">接下來做什麼</h2><ArrowLink to={href('inbox')}>全部收件匣</ArrowLink></div>
    <div className="overview-next-grid">
      <div className="overview-next-review">
        <h3>待你確認 {summary && <span>{summary}</span>}</h3>
        {!counts && <p className="bd2-calm">{failed ? '待辦數量暫時無法取得，可直接開啟收件匣。' : '正在確認待辦數量…'}</p>}
        <ul>{queues.map(({ key, title, unit, icon: Icon }) =>
          <li key={key}><a href={href('inbox', { queue: key })} data-pending={!!counts?.[key]}>
            <Icon size={16} aria-hidden="true" /><strong>{title}</strong>
            <small>{counts ? counts[key] ? `${number.format(counts[key])} ${unit}` : bare(key) ? '還沒有分類' : '沒有待辦' : '查看'}</small><ArrowRight size={16} aria-hidden="true" />
          </a></li>)}</ul>
      </div>
      <div className="overview-next-maintenance">
        <h3>專案維護 <a href={href('cleanup')}>清理與回收<ArrowRight size={14} aria-hidden="true" /></a></h3>
        <ul>{maintenance.map(item => <li key={item.to}><a href={item.to}><strong>{item.title}</strong><small>{item.value}</small><ArrowRight size={16} aria-hidden="true" /></a></li>)}</ul>
      </div>
    </div>
    {git && <div className="overview-next-git"><strong>最近變更</strong>
      {git.head && <a href={href('git', { sha: git.head.sha })} title={git.head.subject}>{git.head.subject || '沒有標題的版本'}</a>}
      <ArrowLink to={href('git', { worktree: 1 })}>{git.changed || git.untracked ? `${number.format(git.changed + git.untracked)} 檔尚未提交` : '沒有尚未提交的改動'}</ArrowLink>
    </div>}
  </section>;
}

function KeyDocuments({ docs, meta }: { docs: KeyDoc[]; meta: Meta }) {
  const [choices, setChoices] = useState<DocSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = canOrganize(meta);
  const paths = docs.map(d => d.path);
  async function save(next: string[], reason: string) {
    setBusy(true);
    setError('');
    try {
      await requireProjectConfig(meta, reason);
      await api.setKeyDocs({ paths: next });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  async function pick() {
    setBusy(true);
    setError('');
    try { setChoices((await loadRead('docs', [])).docs.filter(d => !paths.includes(d.path))); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  const add = editable && <button type="button" className="bd2-quiet doc-chip-add" disabled={busy} onClick={() => void pick()}>
    <Plus size={14} aria-hidden="true" />{docs.length ? '加入核心文件' : '挑選核心文件'}</button>;
  return <>
    {docs.length ? <div className="doc-chips" aria-label="核心文件">{docs.map(d => d.exists ?
      <a className="doc-chip" key={d.path} title={`${d.title} · ${d.path}`} href={href('docs', { path: d.path })}>
        <FileText size={14} aria-hidden="true" /><span>{d.title}</span></a> :
      <span key={d.path} className="doc-chip missing" title={d.path}><span>{d.title} · 找不到檔案</span>
        {editable && <button type="button" className="icon-button doc-chip-remove" disabled={busy} aria-label={`從核心文件移除「${d.title}」`} title="從核心文件移除"
          onClick={() => void save(paths.filter(path => path !== d.path), '移除核心文件')}><X size={14} aria-hidden="true" /></button>}</span>)}
      {add}</div>
      : <div className="bd2-no-docs"><p>還沒有核心文件。{editable ? '挑出最常回頭查的幾份文件，會固定顯示在這裡。' : ''}</p>{add}</div>}
    {error && <p className="doc-chip-error" role="alert">{error}</p>}
    {choices && <DocPicker title="挑選核心文件" caption="選一份文件固定顯示在專案總覽；之後也可以在文件頁直接加入或移除。" searchLabel="搜尋文件"
      docs={choices} close={() => setChoices(null)} select={path => { setChoices(null); void save([...paths, path], '加入核心文件'); }} />}
  </>;
}
