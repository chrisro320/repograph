import { Suspense, useEffect, useMemo, useState } from 'react';
import { Boxes, CircleAlert, Database, Lock, LockOpen, Moon, ScanLine, Search as SearchIcon, Sun } from 'lucide-react';
import type { Meta } from '@contract';
import { mockControls } from '../api';
import { useMeta, useRead, useRescan } from '../api/hooks';
import { Search } from './Search';
import { Loading, PageHeading, ResizeHandle } from '../design/ui';
import { Failure } from '../shared/ui';
import { bytes, number } from '../shared/format';
import { href } from '../routes';
import { navigationKey, rememberedHref, rememberNavigation } from './navigationHistory';
import { useRoute } from './useRoute';
import { navigation, sections } from './registry';
import { themeNames, useTheme } from '../design/theme';
import './shell.css';

const searchShortcut = /Mac|iPad|iPhone/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K';

function ScanIndicator({ meta }: { meta: Meta | null }) {
  if (!meta) return <span className="scan-tag muted" role="status"><ScanLine size={14} />連線中</span>;
  if (meta.scan.state === 'error') return <span className="scan-tag failed" role="status" title={meta.scan.error ?? undefined}><CircleAlert size={14} />掃描失敗</span>;
  if (meta.scan.state !== 'ready') return <span className="scan-tag" role="status"><span className="scan-dot running" />掃描中<span className="scan-files"> · {number.format(meta.scan.files)} 檔</span></span>;
  return <span className="scan-tag" role="status" title={`${number.format(meta.scan.files)} 個檔案 · ${bytes(meta.scan.bytes)}`}><span className="scan-dot" />掃描完成</span>;
}

export function App() {
  const { view, params } = useRoute();
  const hash = window.location.hash;
  const currentHash = navigationKey(hash) ? hash : null;
  const { meta, error, refresh } = useMeta();
  const { rescan, error: rescanError } = useRescan();
  const { theme, toggle } = useTheme();
  const [search, setSearch] = useState(false);
  const scanReady = meta?.scan.state === 'ready';
  const repo = meta?.repo_name ?? '本機專案';
  const directory = useRead('units', scanReady ? [] : null);
  const unitTypes = directory.resource.state === 'ready' ? directory.resource.data.types : null;
  const entries = useMemo(() => navigation(unitTypes ?? []), [unitTypes]);
  const active = entries.find(entry => entry.view === view && (view !== 'units' || entry.type === params.get('type')));
  const section = active?.section ?? sections[view];
  const Screen = section.screen;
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
    // Record each hash before route subscribers render the navigation links.
    window.addEventListener('hashchange', remember, true);
    return () => window.removeEventListener('hashchange', remember, true);
  }, []);
  useEffect(() => { document.title = `${section.label} · ${repo} — Repograph`; }, [repo, section.label]);

  const toggleReadOnly = mockControls?.toggleReadOnly;
  const changeMockMode = toggleReadOnly && (() => { toggleReadOnly(); refresh(); });
  const ThemeIcon = theme === 'paper' ? Sun : Moon;
  const ModeIcon = meta?.catalog_writable ? LockOpen : Lock;
  const access = meta?.read_only ? '唯讀' : meta?.catalog_writable ? '可寫入' : '無法寫入';
  return <>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>跳到主要內容</a>
    <header className="app-header">
      <a href={href('overview')} className="wordmark" aria-label="Repograph 專案總覽">
        <span className="brand-icon"><Boxes size={19} strokeWidth={1.55} /></span><span>Repograph</span>
      </a>
      <div className="header-project"><span className="header-project-label">專案</span><strong title={repo}>{repo}</strong><ScanIndicator meta={meta} /></div>
      <div className="header-controls">
        {meta && (changeMockMode ? <button type="button" className="access-tag" onClick={changeMockMode} aria-label={meta.read_only ? '切換為可寫入模式' : '切換為唯讀模式'}>
          <ModeIcon size={14} />{access}</button> : <span className="access-tag"><ModeIcon size={14} />{access}</span>)}
        <button type="button" className="search-trigger" onClick={() => setSearch(true)} aria-label="搜尋專案（Ctrl 或 Command + K）">
          <SearchIcon size={17} /><span>搜尋</span><kbd>{searchShortcut}</kbd>
        </button>
        <button type="button" className="button theme-toggle" onClick={toggle} aria-label={`切換為${themeNames[theme === 'paper' ? 'stone' : 'paper']}主題`}>
          <ThemeIcon size={17} /><span>{themeNames[theme]}</span>
        </button>
      </div>
    </header>
    <div className="app-grid">
      <aside className="sidebar" aria-label="圖錄導覽">
        <ResizeHandle edge="end" scope="root" property="--navigation-user" storageKey="repograph.navigation-width"
          min={160} max={360} reserve={900} label="調整左側導覽寬度" />
        <div className="sidebar-content">
          <div className="nav-caption kicker">專案典藏</div>
          <nav aria-label="主要導覽" className="nav-list">
            {entries.map(entry => {
              const { label, icon: Icon, ordinal } = entry.section;
              const key = href(entry.view, { type: entry.type });
              const url = entry === active ? currentHash ?? key : rememberedHref(key);
              return <a href={url} key={key} aria-current={entry === active ? 'page' : undefined} title={label}>
                <Icon size={17} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span><small>{ordinal}</small>
              </a>;
            })}
          </nav>
          <footer className="nav-footer">
            <div className="local-label"><Database size={15} aria-hidden="true" />本機圖錄</div>
            <div className="local-path" title={meta?.repo_root}>
              {meta ? meta.repo_root.split(/(?<=\/)/).map((part, i) => <span key={i}>{part}<wbr /></span>) : '尚未連線'}
            </div>
            {meta && <div className="local-version">Repograph / v{meta.version}</div>}
          </footer>
        </div>
      </aside>
      <main id="main-content" className="workspace" tabIndex={-1}>
        {rescanError != null && <div className="workspace-error"><Failure error={rescanError} retry={() => void rescan()} /></div>}
        {!meta || !scanReady ? <section className="work-main">
          <PageHeading index={section.ordinal} name="專案典藏" title={section.label} />
          {error != null ? <Failure error={error} retry={refresh} /> : meta?.scan.state === 'error'
            ? <Failure error={new Error(meta.scan.error ?? '專案掃描失敗。')} retry={() => void rescan()} />
            : <div className="scan-progress" role="status"><Loading>正在建立專案索引…</Loading><progress aria-label="掃描進度" />
              {meta && <span>{number.format(meta.scan.files)} 個檔案已掃描 · {bytes(meta.scan.bytes)}</span>}</div>}
        </section> : <Suspense fallback={<section className="work-main"><Loading>讀取頁面…</Loading></section>}>
          <Screen key={view} params={params} meta={meta} index={section.ordinal} /></Suspense>}
      </main>
    </div>
    <Search open={search} onClose={() => setSearch(false)} />
  </>;
}
