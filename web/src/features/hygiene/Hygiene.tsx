import { useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Meta } from '@contract';
import { useRead, useRescan } from '../../api/hooks';
import { Button, Loading, PageHeading, Panel, PanelHeading } from '../../design/ui';
import { HygieneJob } from '../../shared/HygieneJob';
import { Failure } from '../../shared/ui';
import { zoneLabels } from '../../shared/zones';
import { Broken, Formats, Naming } from './IssueSections';
import { jobProgress } from './model';
import { Orphans } from './Orphans';
import { radarHref, readRoute, sections } from './route';
import type { Section } from './route';
import { Duplicates, Hotspots } from './StorageSections';
import './radar.css';

const screens = { hotspots: Hotspots, duplicates: Duplicates, orphans: Orphans, broken: Broken, formats: Formats, naming: Naming };
const sectionKeys = Object.keys(sections) as Section[];

export default function Hygiene({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const { resource, retry } = useRead('hygiene', []);
  const overview = useRead('overview', []);
  const zoneList = overview.resource.state === 'ready' ? overview.resource.data.zones : undefined;
  const zones = useMemo(() => zoneLabels(zoneList ?? []), [zoneList]);
  const { rescan, rescanning } = useRescan();
  const route = readRoute(params);
  const progress = jobProgress(resource.state === 'ready' ? resource.data.progress : undefined, meta.hygiene);
  const Screen = screens[route.section];
  const header = <>
    <PageHeading index="06" name="重構線索" title="健檢雷達" tools={progress.state === 'ready' ?
      <Button className="quiet" disabled={rescanning} onClick={rescan}><RefreshCw size={15} aria-hidden="true" />{rescanning ? '重新掃描中…' : '重新掃描'}</Button> : undefined} />
    <nav className="radar-sections" aria-label="健檢分類">{sectionKeys.map(key =>
      <a key={key} href={radarHref(route, { section: key })} data-radar-tab={key} aria-current={route.section === key ? 'page' : undefined}>{sections[key]}</a>)}
    </nav>
    {progress.state !== 'ready' && <div className="radar-job" data-radar-job={progress.state}><HygieneJob progress={progress} />
      {progress.state === 'running' && progress.total > 0 && <progress aria-label="背景健檢進度" value={progress.done} max={progress.total} />}</div>}
  </>;
  return <div className="hygiene-radar" data-radar-section={route.section} data-radar-resource={resource.state}>
    {resource.state === 'ready' ? <Screen report={resource.data} route={route} header={header} zones={zones} /> : <>
      <section className="work-main radar-page" aria-label="健檢雷達">{header}
        {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取健檢報告…</Loading>}
      </section>
      <Panel label="線索明細" className="radar-panel"><PanelHeading kicker="檢視筆記 / 06">線索明細</PanelHeading>
        <p className="radar-panel-note">讀取報告後可選取項目，核對路徑、體積或引用位置。</p></Panel>
    </>}
  </div>;
}
