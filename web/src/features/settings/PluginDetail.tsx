import { useRef } from 'react';
import { ArrowRight, Box, CircleAlert, CircleCheck, ExternalLink, RotateCcw, Trash2 } from 'lucide-react';
import type { BundledPlugin, PluginDetail as Detail, PluginPermission, PluginProgram } from '@contract';
import { Button, Tag } from '../../design/ui';
import { href } from '../../routes';
import { useReflow } from '../../shared/listMotion';
import { featureNames, isJudge, permissionLabels } from './pluginPresentation';

const none: Partial<Record<PluginPermission['kind'], string>> = { read: '未要求讀取資料', network: '未要求連線', cost: '未列出費用' };
const always: PluginPermission['kind'][] = ['read', 'network', 'cost'];
const declared: PluginPermission['kind'][] = ['exec', 'gpu', 'stage_write'];
const when = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function Permissions({ plugin }: { plugin: Pick<Detail, 'permissions'> & Partial<Pick<Detail, 'source' | 'writable_dirs'>> }) {
  if (plugin.source === 'local_registration') return <>
    <p className="plugin-permission-note">原本的本機登記沒有列出讀取內容、連線對象或費用。請只使用你認識的工具。</p>
    {!!plugin.writable_dirs?.length && <dl className="plugin-permissions"><div><dt>可寫入的資料夾</dt><dd>{plugin.writable_dirs.map(dir => <div key={dir}>
      <strong>{dir}</strong><span>你在 tools.toml 允許這個工具寫入，例如保存登入狀態；專案本身仍然只能讀取。</span></div>)}</dd></div></dl>}
  </>;
  const kinds = [...always, ...declared.filter(kind => plugin.permissions.some(p => p.kind === kind))];
  return <dl className="plugin-permissions">{kinds.map(kind => {
    const rows = plugin.permissions.filter(p => p.kind === kind);
    return <div key={kind}><dt>{permissionLabels[kind]}</dt><dd>{rows.length ? rows.map((p, i) => <div key={i}><strong>{p.target}</strong><span>{p.purpose}</span></div>) : <span>{none[kind]}</span>}</dd></div>;
  })}</dl>;
}
export function BundledChoice({ item, locked, recommended, install }: { item: BundledPlugin; locked: boolean; recommended?: boolean; install: (path: string) => void }) {
  const installed = item.status === 'installed', replacing = item.status === 'different_version';
  return <section className="plugin-consent" aria-label={`${item.name} ${item.version}`}>
    <strong>{item.name} <Tag>{item.version}</Tag></strong><p>{item.description}</p>
    <Permissions plugin={item} />
    {replacing && <small>這台電腦已安裝其他版本。</small>}
    <Button type="button" disabled={locked || installed} onClick={() => install(item.path)}>
      {installed ? '已安裝此版本' : replacing ? '改裝內附版本' : recommended ? '安裝內附版本' : '安裝'}
    </Button>
  </section>;
}
function Programs({ plugin, programs, locked, choose, clear }: { plugin: string; programs: PluginProgram[]; locked: boolean; choose: (program: PluginProgram) => void; clear: (program: PluginProgram) => void }) {
  return <ul className="plugin-programs">{programs.map(program => <li key={program.name} data-flip={`${plugin}:program:${program.name}`} data-problem={program.problem ? true : undefined}>
    <div className="plugin-program-name"><strong>{program.name}</strong>{program.custom && <Tag>自訂位置</Tag>}</div>
    <small>{program.purpose}</small>
    {program.path && <code className="plugin-program-path">{program.path}</code>}
    {program.problem && <p className="plugin-result needs-help"><CircleAlert size={16} aria-hidden="true" /><span>{program.problem}</span></p>}
    <div className="plugin-program-actions"><Button className="quiet" disabled={locked} onClick={() => choose(program)}>{program.problem ? '指定程式位置…' : '改用其他程式…'}</Button>
      {program.custom && <Button className="quiet" disabled={locked} onClick={() => clear(program)}>改回自動尋找</Button>}</div>
  </li>)}</ul>;
}
export function PluginDetail({ plugin: p, missing, bundled, locked, install, installBundle, remove, rollback, enable, chooseProgram, clearProgram }: {
  plugin?: Detail; missing?: string; bundled?: BundledPlugin; locked: boolean; install: () => void; installBundle: (path: string) => void; remove: () => void; rollback: () => void; enable: () => void;
  chooseProgram: (program: PluginProgram) => void; clearProgram: (program: PluginProgram) => void;
}) {
  const local = p?.source === 'local_registration';
  const models = p && href('settings', { section: 'models', tool: p.id });
  const last = p?.last_result;
  const root = useRef<HTMLElement>(null);
  useReflow(root, '[data-flip]');
  return <aside className="plugin-detail" aria-label="外掛詳情" ref={root}><header><span className="plugin-symbol"><Box aria-hidden="true" size={20} /></span><div><small>外掛詳情</small><h2>{p?.name ?? missing ?? '尚未選擇外掛'}</h2></div></header>
    {!p ? <div className="plugin-info-block">{bundled ? <><p>專案建議使用這個內附外掛。安裝後仍需為本專案啟用。</p><BundledChoice item={bundled} locked={locked} recommended install={installBundle} /></> : <p>{missing ? '專案建議使用這個外掛，但這台電腦還沒安裝。請向作者取得資料夾，安裝後才能查看用途與權限。' : '安裝外掛後，可在這裡查看作者、用途與設定。'}</p>}</div> : <>
      <div className="plugin-info-block"><p>{p.description}</p><p className="plugin-features">{featureNames(p)}</p>
        <dl className="plugin-facts"><div><dt>作者</dt><dd>{p.author || '未提供'} <Tag>未驗證</Tag></dd></div><div><dt>版本</dt><dd>{p.version ?? '未提供'}</dd></div>
          <div><dt>來源</dt><dd>{local ? '本機登記' : '本機資料夾'}{p.source_url && <a href={p.source_url} target="_blank" rel="noreferrer">來源網頁 <ExternalLink size={14} aria-hidden="true" /></a>}</dd></div></dl>
      </div>
      <section className="plugin-info-block"><h3>用途與權限</h3><Permissions plugin={p} /></section>
      {p.programs.length > 0 && <section className="plugin-info-block"><h3>本機程式</h3><Programs plugin={p.id} programs={p.programs} locked={locked} choose={chooseProgram} clear={clearProgram} /></section>}
      <section className="plugin-info-block" data-flip={`${p.id}:settings`}><h3>外掛設定</h3>{isJudge(p) ? p.enabled ? <a className="arrow-link" href={models}>調整判讀模型 <ArrowRight size={16} aria-hidden="true" /></a> : <p>在本專案啟用後，就能調整模型順序。</p> : <p>這個外掛在目前版本沒有可調整的設定。</p>}</section>
      <section className="plugin-info-block" data-flip={`${p.id}:result`}><h3>最近結果</h3>{last ? <><p className={last.ok ? 'plugin-result' : 'plugin-result needs-help'}>{last.ok ? <CircleCheck size={16} /> : <CircleAlert size={16} />}<span>{last.message} <small>{when.format(new Date(last.at))}</small></span></p>
        {!last.ok && (last.fix === 'reinstall' ? local ? <p>請檢查本機登記的判讀程式與版本。</p> : <Button disabled={locked} onClick={install}>重新選擇外掛資料夾</Button> : p.enabled && isJudge(p) ? <a className="arrow-link" href={models}>{last.fix === 'retry' ? '前往判讀模型重試' : '檢查判讀設定'} <ArrowRight size={16} /></a> : <Button disabled={locked} onClick={enable}>查看啟用用途</Button>)}</> : <p>本次開啟專案後，還沒有使用紀錄。</p>}</section>
      <footer className="plugin-detail-actions" data-flip={`${p.id}:actions`}>{local ? <p>原有登記會保留；不想在此專案使用時，可關閉開關。</p> : <>{p.previous_version && <Button className="quiet" disabled={locked} onClick={rollback}><RotateCcw size={14} />回到 {p.previous_version} 版</Button>}<Button className="quiet plugin-remove" disabled={locked} onClick={remove}><Trash2 size={14} />移除外掛</Button></>}</footer>
    </>}</aside>;
}
