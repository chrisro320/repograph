import { fullDate, t } from '../../i18n';
import { useRef } from 'react';
import { ArrowRight, Box, CircleAlert, CircleCheck, ExternalLink, RotateCcw, Trash2 } from 'lucide-react';
import type { BundledPlugin, PluginDetail as Detail, PluginPermission, PluginProgram } from '@contract';
import { Button, Tag } from '../../design/ui';
import { href } from '../../routes';
import { useReflow } from '../../shared/listMotion';
import { featureNames, isJudge, permissionLabels } from './pluginPresentation';

type PermissionPlugin = Pick<Detail, 'permissions'> & Partial<Pick<Detail, 'source' | 'writable_dirs' | 'extensions'>>;
const order: Exclude<PluginPermission['kind'], 'cost'>[] = ['read', 'network', 'exec', 'gpu', 'stage_write'];

export function Permissions({ plugin }: { plugin: PermissionPlugin }) {
  if (plugin.source === 'local_registration') return <>
    <p className="plugin-permission-note">{t.settings.noPermissionsDeclared}</p>
    {!!plugin.writable_dirs?.length && <dl className="plugin-permissions"><div><dt>{t.settings.writableFolders}</dt><dd>{plugin.writable_dirs.map(dir => <div key={dir}>
      <strong>{dir}</strong><span>{t.settings.writeAccessGrantedByToolsToml}</span></div>)}</dd></div></dl>}
  </>;
  const kinds = order.filter(kind => plugin.permissions.some(p => p.kind === kind));
  if (!kinds.length) return null;
  return <dl className="plugin-permissions">{kinds.map(kind => {
    const rows = plugin.permissions.filter(p => p.kind === kind);
    const configured = rows.filter(p => kind === 'network' && p.target === 'model_sources');
    return <div key={kind}><dt>{permissionLabels[kind]}</dt><dd>
      {!!configured.length && <div><strong>{t.settings.connectToExtensionConfiguredEndpoints}</strong></div>}
      {rows.filter(p => !configured.includes(p)).map((p, i) => <div key={i}><strong>{p.target}</strong><span>{p.purpose}</span></div>)}
    </dd></div>;
  })}</dl>;
}
export function BundledChoice({ item, locked, recommended, install }: { item: BundledPlugin; locked: boolean; recommended?: boolean; install: (path: string) => void }) {
  const installed = item.status === 'installed', replacing = item.status === 'different_version';
  return <section className="plugin-consent" aria-label={`${item.name} ${item.version}`}>
    <strong>{item.name} <Tag>{item.version}</Tag></strong><p>{item.description}</p>
    <Permissions plugin={item} />
    {replacing && <small>{t.settings.anotherVersionIsInstalledOnThis}</small>}
    <Button type="button" disabled={locked || installed} onClick={() => install(item.path)}>
      {installed ? t.settings.thisVersionIsInstalled : replacing ? t.settings.switchToBundledVersion : recommended ? t.settings.installBundledVersion : t.settings.install}
    </Button>
  </section>;
}
function Programs({ plugin, programs, locked, choose, clear }: { plugin: string; programs: PluginProgram[]; locked: boolean; choose: (program: PluginProgram) => void; clear: (program: PluginProgram) => void }) {
  return <ul className="plugin-programs">{programs.map(program => <li key={program.name} data-flip={`${plugin}:program:${program.name}`} data-problem={program.problem ? true : undefined}>
    <div className="plugin-program-name"><strong>{program.name}</strong>{program.custom && <Tag>{t.settings.customLocation}</Tag>}</div>
    <small>{program.purpose}</small>
    {program.path && <code className="plugin-program-path">{program.path}</code>}
    {program.problem && <p className="plugin-result needs-help"><CircleAlert size={16} aria-hidden="true" /><span>{program.problem}</span></p>}
    <div className="plugin-program-actions"><Button className="quiet" disabled={locked} onClick={() => choose(program)}>{program.problem ? t.settings.specifyProgramLocation : t.settings.useAnotherProgram}</Button>
      {program.custom && <Button className="quiet" disabled={locked} onClick={() => clear(program)}>{t.settings.useAutomaticDetection}</Button>}</div>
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
  return <aside className="plugin-detail" aria-label={t.settings.extensionDetails} ref={root}><header><span className="plugin-symbol"><Box aria-hidden="true" size={20} /></span><div><small>{t.settings.extensionDetails}</small><h2>{p?.name ?? missing ?? t.settings.noExtensionSelected}</h2></div></header>
    {!p ? (bundled ? <div className="plugin-info-block"><p>{t.settings.thisProjectRecommendsThisBundledExtension}</p><BundledChoice item={bundled} locked={locked} recommended install={installBundle} /></div> : missing ? <div className="plugin-info-block"><p>{t.settings.thisProjectRecommendsThisExtensionBut}</p></div> : null) : <>
      <div className="plugin-info-block"><p>{p.description}</p><p className="plugin-features">{featureNames(p)}</p>
        <dl className="plugin-facts"><div><dt>{t.settings.author}</dt><dd>{p.author || t.common.notProvided} <Tag>{t.settings.unverified}</Tag></dd></div><div><dt>{t.settings.version}</dt><dd>{p.version ?? t.common.notProvided}</dd></div>
          <div><dt>{t.settings.source}</dt><dd>{local ? t.settings.localRegistration : t.settings.localFolder}{p.source_url && <a href={p.source_url} target="_blank" rel="noreferrer">{t.settings.sourceWebsite} <ExternalLink size={14} aria-hidden="true" /></a>}</dd></div></dl>
      </div>
      {(local || order.some(kind => p.permissions.some(permission => permission.kind === kind))) && <section className="plugin-info-block plugin-access"><h3>{t.settings.purposeAndPermissions}</h3><Permissions plugin={p} /></section>}
      <div>
        {p.programs.length > 0 && <section className="plugin-info-block"><h3>{t.settings.localPrograms}</h3><Programs plugin={p.id} programs={p.programs} locked={locked} choose={chooseProgram} clear={clearProgram} /></section>}
        <section className="plugin-info-block" data-flip={`${p.id}:settings`}><h3>{t.settings.extensionSettings}</h3>{isJudge(p) ? p.enabled ? <a className="arrow-link" href={models}>{t.settings.adjustClassificationModels} <ArrowRight size={16} aria-hidden="true" /></a> : <p>{t.settings.enableToAdjustTheModelOrder}</p> : <p>{t.settings.noSettingsToAdjust}</p>}</section>
        <section className="plugin-info-block" data-flip={`${p.id}:result`}><h3>{t.settings.latestResult}</h3>{last ? <><p className={last.ok ? 'plugin-result' : 'plugin-result needs-help'}>{last.ok ? <CircleCheck size={16} /> : <CircleAlert size={16} />}<span>{last.message} <small>{fullDate.format(new Date(last.at))}</small></span></p>
          {!last.ok && (last.fix === 'reinstall' ? local ? <p>{t.settings.checkTheLocallyRegisteredClassificationProgram}</p> : <Button disabled={locked} onClick={install}>{t.settings.selectExtensionFolderAgain}</Button> : p.enabled && isJudge(p) ? <a className="arrow-link" href={models}>{last.fix === 'retry' ? t.settings.goToClassificationModelsToRetry : t.settings.checkClassificationSettings} <ArrowRight size={16} /></a> : <Button disabled={locked} onClick={enable}>{t.settings.reviewWhatEnablingDoes}</Button>)}</> : <p>{t.settings.noUsageHistoryYet}</p>}</section>
        {!local && <footer className="plugin-detail-actions" data-flip={`${p.id}:actions`}>{p.previous_version && <Button className="quiet" disabled={locked} onClick={rollback}><RotateCcw size={14} />{t.settings.rollbackToVersion(p.previous_version)}</Button>}<Button className="quiet plugin-remove" disabled={locked} onClick={remove}><Trash2 size={14} />{t.settings.removeExtension}</Button></footer>}
      </div>
    </>}</aside>;
}
