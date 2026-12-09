import { useRef } from 'react';
import type { JudgeToolDescription, Meta } from '@contract';
import { Boxes, Info, ScanLine, SlidersHorizontal } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { Empty, PageHeading, Skeleton, Tag } from '../../design/ui';
import { useSwitchMotion } from '../../design/motion';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { href } from '../../routes';
import { ModelEditor } from './ModelEditor';
import { ModelSources } from './ModelSources';
import { orderable } from './settingsPreparation';
import { Plugins } from './Plugins';
import { chooseJudge, isJudge, settingsView } from './pluginPresentation';
import './settings.css';
import './plugins.css';

const tabs = ['plugins', 'models', 'about'] as const;

function OrderForm({ id, description, readOnly }: { id: string; description: JudgeToolDescription; readOnly: boolean }) {
  const config = useRead('judgeConfig', [id]);
  const catalog = useRead('judgeModels', [id]);
  if (config.resource.state === 'loading') return <Skeleton variant="rows" count={3} label="讀取模型順序…" />;
  if (config.resource.state === 'error') return <Failure error={config.resource.error} retry={config.retry} />;
  const available = catalog.resource.state === 'ready' ? catalog.resource.data : null;
  return <>
    {description.capabilities.includes('model_sources') && <ModelSources tool={id} config={config.resource.data} readOnly={readOnly}
      changed={() => { config.retry(); catalog.retry(); }} />}
    <ModelEditor tool={id} models={available?.models ?? []} initial={config.resource.data} readOnly={readOnly}
      canTest={description.capabilities.includes('test_connection')} catalogReady={!!available} reload={config.retry}
      catalogNote={available?.catalog_status === 'local_only' ? '僅顯示此工具已知模型。'
        : catalog.resource.state === 'error' ? '暫時無法取得可新增的模型。' : ''}
      retryCatalog={catalog.resource.state === 'error' ? catalog.retry : undefined} />
  </>;
}

function ToolSettings({ id, readOnly }: { id: string; readOnly: boolean }) {
  const { resource, retry } = useRead('judgeTool', [id]);
  if (resource.state === 'loading') return <Skeleton variant="rows" count={3} label="正在開啟本機工具…" />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const tool = resource.data;
  return <><div className="settings-byline"><b>{tool.name}</b>
    {readOnly && <Tag className="tag-warm">唯讀模式</Tag>}</div>
    {orderable(tool)
      ? <OrderForm id={id} description={tool} readOnly={readOnly} /> : <Empty title="此工具的模型順序無法調整。" />}</>;
}

type SettingsProps = { meta: Meta; params: URLSearchParams };

function PluginSettings({ meta, params, view }: SettingsProps & { view: 'plugins' | 'models' }) {
  const { resource, retry } = useRead('plugins', []);
  const registry = resource.state === 'ready' ? resource.data : null;
  const readOnly = meta.read_only || !!registry?.read_only;
  const judge = registry && chooseJudge(registry.installed, params.get('tool'));
  const judges = view === 'models' ? registry?.installed.filter(p => p.enabled && isJudge(p)) : undefined;
  return resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !registry ? <Skeleton variant="rows" count={4} label="讀取本機外掛…" />
      : view === 'plugins' ? <Plugins list={registry} readOnly={readOnly} project={meta.project_name || meta.repo_name} reload={retry} />
      : judge ? <><header className="plugin-heading"><h2>判讀模型</h2>{judges && judges.length > 1 &&
        <label className="settings-choose">判讀外掛 <select value={judge.id} onChange={event => { window.location.hash = href('settings', { section: 'models', tool: event.target.value }); }}>
          {judges.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}</header>
        <ToolSettings key={`${judge.id}:${judge.revision}`} id={judge.id} readOnly={readOnly} /></>
      : <div className="settings-empty"><ScanLine size={24} aria-hidden="true" /><Empty title="尚未啟用判讀外掛">
        <a href={href('settings')} className="button">查看本專案外掛</a></Empty></div>;
}

function About({ meta }: { meta: Meta }) {
  const desktopVersion = window.repographDesktop?.version;
  return <section className="settings-card settings-about" aria-labelledby="settings-about-title">
    <h2 id="settings-about-title">關於 Repograph</h2>
    <dl>
      <div><dt>程式版本</dt><dd>{meta.version}</dd></div>
      <div><dt>版本識別碼</dt><dd>{meta.build_commit ?? '未提供'}</dd></div>
      <div><dt>製作日期</dt><dd>{meta.build_date ? <time dateTime={meta.build_date}>{meta.build_date}</time> : '未提供'}</dd></div>
      {desktopVersion && <div><dt>桌面版版本</dt><dd>{desktopVersion}</dd></div>}
    </dl>
    {meta.build_dirty && <p>製作時還有未記錄的修改。</p>}
  </section>;
}

export function SettingsScreen({ meta, params }: SettingsProps) {
  const view = settingsView(params);
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, view, tabs.indexOf(view));
  return <section className="work-main settings-feature"><div className="settings-page">
    <PageHeading name="設定" title="設定" />
    <SlidingSelection look="underline" className="settings-tabs" role="tablist" aria-label="設定分類">
      <a role="tab" href={href('settings')} aria-selected={view === 'plugins'} tabIndex={view === 'plugins' ? 0 : -1}><Boxes size={16} />外掛</a>
      {meta.judge && <a role="tab" href={href('settings', { section: 'models' })} aria-selected={view === 'models'} tabIndex={view === 'models' ? 0 : -1}><SlidersHorizontal size={16} />判讀模型</a>}
      <a role="tab" href={href('settings', { section: 'about' })} aria-selected={view === 'about'} tabIndex={view === 'about' ? 0 : -1}><Info size={16} />關於</a>
    </SlidingSelection>
    <div ref={content} role="tabpanel">{view === 'about' ? <About meta={meta} /> : <PluginSettings meta={meta} params={params} view={view} />}</div>
  </div></section>;
}
