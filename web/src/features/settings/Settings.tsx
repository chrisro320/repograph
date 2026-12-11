import { useEffect, useRef, useState } from 'react';
import type { JudgeModels, JudgeToolConfig, JudgeToolDescription, Meta, ToolAssistantSettings } from '@contract';
import { Boxes, Info, Monitor, Palette, ScanLine, SlidersHorizontal } from 'lucide-react';
import { judgeTools } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Empty, PageHeading, Skeleton, Tag } from '../../design/ui';
import { useSwitchMotion } from '../../design/motion';
import { chooseSkin, chooseTheme, skinNames, themeNames, useAppearance } from '../../design/theme';
import type { Skin, Theme } from '../../design/theme';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { href } from '../../routes';
import { chooseLocale, localeChoice, localeNames, locales, localeSamples, t } from '../../i18n';
import type { LocaleChoice } from '../../i18n';
import { ModelEditor } from './ModelEditor';
import { ModelSources } from './ModelSources';
import { orderable } from './settingsPreparation';
import { useModelOrder } from './useModelOrder';
import { Plugins } from './Plugins';
import { chooseJudge, isJudge, settingsView } from './pluginPresentation';
import './settings.css';
import './plugins.css';

function OrderLoaded({ id, description, readOnly, initial, catalog, catalogError, reload, refreshCatalog }: {
  id: string; description: JudgeToolDescription; readOnly: boolean; initial: JudgeToolConfig; catalog: JudgeModels | null;
  catalogError: boolean; reload: () => void; refreshCatalog: () => void;
}) {
  const hasSources = description.capabilities.includes('model_sources');
  const order = useModelOrder(id, initial, readOnly, refreshCatalog);
  return <>
    <ModelSources tool={id} config={initial} judgeModels={catalog?.models ?? []} order={hasSources ? order : null} assistant={null} readOnly={readOnly}
      changed={() => { reload(); refreshCatalog(); }} />
    <ModelEditor tool={id} models={catalog?.models ?? []} orderState={order} readOnly={readOnly} hasSources={hasSources}
      canTest={description.capabilities.includes('test_connection')} catalogReady={!!catalog} reload={reload}
      catalogNote={catalog?.catalog_status === 'local_only' ? '部分來源暫時無法取得模型清單。'
        : catalogError ? '暫時無法取得可新增的模型。' : ''}
      retryCatalog={catalogError ? refreshCatalog : undefined} />
  </>;
}

function OrderForm({ id, description, readOnly }: { id: string; description: JudgeToolDescription; readOnly: boolean }) {
  const config = useRead('judgeConfig', [id]);
  const catalog = useRead('judgeModels', [id]);
  if (config.resource.state === 'loading') return <Skeleton variant="rows" count={3} label="讀取模型順序…" />;
  if (config.resource.state === 'error') return <Failure error={config.resource.error} retry={config.retry} />;
  const available = catalog.resource.state === 'ready' ? catalog.resource.data : null;
  return <OrderLoaded id={id} description={description} readOnly={readOnly} initial={config.resource.data} catalog={available}
    catalogError={catalog.resource.state === 'error'} reload={config.retry} refreshCatalog={catalog.retry} />;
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

function AssistantModelSettings({ id, label, readOnly }: { id: string; label: string; readOnly: boolean }) {
  const [config, setConfig] = useState<JudgeToolConfig | null>(null), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    setConfig(null); setError('');
    void Promise.all([judgeTools.describe(id), judgeTools.config(id)]).then(([description, result]) => {
      if (!active) return;
      if (!(['settings', 'list_models', 'model_sources'] as const).every(capability => description.capabilities.includes(capability))) {
        setError('此外掛沒有提供模型來源設定。'); return;
      }
      setConfig(result);
    }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [id]);
  async function save(next: ToolAssistantSettings) {
    if (saving || readOnly) return;
    setSaving(true); setError('');
    try { setConfig(await judgeTools.saveAssistant(id, next)); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  }
  const assistant = config ? { model: config.model ?? null, thinking: config.thinking ?? null } : null;
  return <section className="settings-tool-section" aria-label={`${label} 模型設定`}><header className="plugin-heading"><h2>助理</h2><span className="muted">{label}</span></header>
    {error && <p role="alert" className="pending-ink">{error}</p>}
    {config && assistant ? <ModelSources tool={id} config={config} judgeModels={[]} order={null} assistant={assistant} readOnly={readOnly || saving}
      changed={setConfig} onAssistantChange={next => void save(next)} /> : !error && <Skeleton variant="rows" count={3} label="讀取助理模型設定…" />}
  </section>;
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
      : <>{judge ? <section className="settings-tool-section" aria-label="判讀模型設定"><header className="plugin-heading"><h2>判讀</h2>{judges && judges.length > 1 &&
        <label className="settings-choose">判讀外掛 <select value={judge.id} onChange={event => { window.location.hash = href('settings', { section: 'models', tool: event.target.value }); }}>
          {judges.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}</header>
        <ToolSettings key={`${judge.id}:${judge.revision}`} id={judge.id} readOnly={readOnly} /></section>
        : !meta.assistants.length && <Empty page icon={ScanLine} title="尚未啟用判讀或助理外掛"
          action={<a href={href('settings')} className="button">查看本專案外掛</a>} />}
        {meta.assistants.map(assistant => <AssistantModelSettings key={`${assistant.plugin}:${assistant.revision}`} id={assistant.plugin} label={assistant.label} readOnly={readOnly} />)}</>;
}

function Appearance() {
  const { theme, skin } = useAppearance();
  return <div className="settings-card settings-appearance">
    <fieldset role="radiogroup" aria-labelledby="appearance-theme-label">
      <legend id="appearance-theme-label">主題</legend>
      <div className="appearance-options">
        {(Object.keys(themeNames) as Theme[]).map(key => <label key={key} className="appearance-option">
          <input className="visually-hidden" type="radio" name="appearance-theme" value={key} checked={theme === key} onChange={() => chooseTheme(key)} />
          <span className="appearance-sample appearance-theme theme-scope" data-theme={key} aria-hidden="true">
            <i /><i /><i /><i />
          </span>
          <span>{themeNames[key]}</span>
        </label>)}
      </div>
    </fieldset>
    <fieldset role="radiogroup" aria-labelledby="appearance-skin-label">
      <legend id="appearance-skin-label">材質</legend>
      <div className="appearance-options">
        {(Object.keys(skinNames) as Skin[]).map(key => <label key={key} className="appearance-option">
          <input className="visually-hidden" type="radio" name="appearance-skin" value={key} checked={skin === key} onChange={() => chooseSkin(key)} />
          <span className="appearance-sample appearance-material theme-scope" data-theme={theme} data-material={key} aria-hidden="true">
            <i />
          </span>
          <span>{skinNames[key]}</span>
        </label>)}
      </div>
    </fieldset>
    <fieldset role="radiogroup" aria-labelledby="appearance-language-label">
      <legend id="appearance-language-label">{t.settings.language}</legend>
      <div className="appearance-options">
        {(['system', ...locales] as LocaleChoice[]).map(key => <label key={key} className="appearance-option">
          <input className="visually-hidden" type="radio" name="appearance-language" value={key} checked={localeChoice === key}
            onChange={() => chooseLocale(key)} />
          <span className="appearance-sample appearance-language" lang={key === 'system' ? undefined : key} aria-hidden="true">
            {key === 'system' ? <Monitor size={24} /> : localeSamples[key]}
          </span>
          <span lang={key === 'system' ? undefined : key}>{key === 'system' ? t.settings.languageSystem : localeNames[key]}</span>
        </label>)}
      </div>
    </fieldset>
  </div>;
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
  useSwitchMotion(content, view);
  return <section className="work-main settings-feature"><div className="settings-page">
    <PageHeading name={{ plugins: '專案外掛', models: '判讀與助理模型', appearance: '主題與材質', about: '版本資訊' }[view]} title="設定" />
    <SlidingSelection look="underline" className="settings-tabs" role="tablist" aria-label="設定分類">
      <a role="tab" href={href('settings')} aria-selected={view === 'plugins'} tabIndex={view === 'plugins' ? 0 : -1}><Boxes size={16} />外掛</a>
      {(meta.judge || meta.assistants.length > 0) && <a role="tab" href={href('settings', { section: 'models' })} aria-selected={view === 'models'} tabIndex={view === 'models' ? 0 : -1}><SlidersHorizontal size={16} />模型</a>}
      <a role="tab" href={href('settings', { section: 'appearance' })} aria-selected={view === 'appearance'} tabIndex={view === 'appearance' ? 0 : -1}><Palette size={16} />外觀</a>
      <a role="tab" href={href('settings', { section: 'about' })} aria-selected={view === 'about'} tabIndex={view === 'about' ? 0 : -1}><Info size={16} />關於</a>
    </SlidingSelection>
    <div ref={content} role="tabpanel">{view === 'about' ? <About meta={meta} /> : view === 'appearance' ? <Appearance /> : <PluginSettings meta={meta} params={params} view={view} />}</div>
  </div></section>;
}
