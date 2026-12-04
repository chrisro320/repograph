import { useCallback, useEffect, useState } from 'react';
import type { JudgeToolDescription } from '@contract';
import { judgeTools } from '../../api';
import type { Resource } from '../../api/hooks';
import { Button, Empty, Loading, PageHeading, Tag } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { ModelEditor } from './ModelEditor';
import './settings.css';

function useToolResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [resource, set] = useState<Resource<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    set({ state: 'loading' });
    void load(controller.signal).then(
      data => { if (!controller.signal.aborted) set({ state: 'ready', data }); },
      error => { if (!controller.signal.aborted) set({ state: 'error', error }); },
    );
    return () => controller.abort();
  }, [load, attempt]);
  return { resource, retry: () => setAttempt(i => i + 1) };
}

function OrderForm({ id, description, readOnly }: { id: string; description: JudgeToolDescription; readOnly: boolean }) {
  const config = useToolResource(useCallback(signal => judgeTools.config(id, signal), [id]));
  const catalog = useToolResource(useCallback(signal => judgeTools.models(id, signal), [id]));
  if (config.resource.state === 'loading') return <Loading>讀取模型順序…</Loading>;
  if (config.resource.state === 'error') return <Failure error={config.resource.error} retry={config.retry} />;
  const available = catalog.resource.state === 'ready' ? catalog.resource.data : null;
  return <>{catalog.resource.state === 'error' && <Failure error={catalog.resource.error} retry={catalog.retry} />}
    <ModelEditor tool={id} models={available?.models ?? []} initial={config.resource.data} readOnly={readOnly}
      canTest={description.capabilities.includes('test_connection')} catalogReady={!!available} reload={config.retry}
      catalogNote={available?.catalog_status === 'local_only' ? '暫時連不上供應商的模型清單，目前顯示工具已知的模型。'
        : catalog.resource.state === 'loading' ? '正在讀取可用模型…' : ''} /></>;
}

function ToolSettings({ id, readOnly }: { id: string; readOnly: boolean }) {
  const { resource, retry } = useToolResource(useCallback(signal => judgeTools.describe(id, signal), [id]));
  if (resource.state === 'loading') return <Loading>正在開啟本機工具…</Loading>;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const tool = resource.data;
  return <><div className="settings-byline"><span>判讀工具</span><b>{tool.name}</b><code>v{tool.version}</code>
    {readOnly && <Tag className="tag-warm">唯讀模式</Tag>}</div>
    {tool.capabilities.includes('settings') && tool.capabilities.includes('list_models') && tool.settings_schema?.model_order === 'ordered_model_ids'
      ? <OrderForm id={id} description={tool} readOnly={readOnly} /> : <Empty title="這個工具不提供模型排序設定。" />}</>;
}

export function SettingsScreen() {
  const { resource, retry } = useToolResource(judgeTools.list);
  const [selected, setSelected] = useState('');
  const registry = resource.state === 'ready' ? resource.data : null;
  const id = registry?.tools.includes(selected) ? selected : registry?.tools[0];
  return <section className="work-main settings-feature"><div className="settings-page">
    <PageHeading index="05" name="設定" title="判讀模型" tools={registry && registry.tools.length > 1 &&
      <label className="settings-choose">切換工具 <select value={id} onChange={e => setSelected(e.target.value)}>
        {registry.tools.map(key => <option key={key}>{key}</option>)}</select></label>} />
    {resource.state === 'loading' ? <Loading>讀取本機工具…</Loading>
      : resource.state === 'error' ? <Failure error={resource.error} retry={retry} />
      : id ? <ToolSettings key={id} id={id} readOnly={resource.data.read_only} />
      : <Empty title="還沒有登記判讀工具">
        在 <code>~/.config/repograph/tools.toml</code> 加入工具名稱和執行檔的絕對路徑，然後重新讀取。
        <pre className="settings-example">{'[tools.local]\npath = "/絕對路徑/工具執行檔"'}</pre>
        <Button onClick={retry}>重新讀取工具</Button>
      </Empty>}
  </div></section>;
}
