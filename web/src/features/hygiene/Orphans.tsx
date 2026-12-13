import { useMemo, useRef } from 'react';
import { t } from '../../i18n';
import type { ReactNode } from 'react';
import type { Orphan } from '@contract';
import { useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, Skeleton } from '../../design/ui';
import { bytes, kinds, orphanLabels, refMatches } from '../../shared/format';
import { referenceGroup, referenceHref } from '../../shared/referenceGroups';
import { Failure, RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BasketAction, useBasketNotices } from '../../shared/BasketAction';
import type { BasketChange } from '../../shared/BasketAction';
import type { ManageNotice } from '../../shared/manageNotice';
import { DetailHeading, exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, paginate, partitionOrphans } from './model';
import { RadarImagePreview } from './RadarMedia';
import { Pager, RadarSection } from './RadarSection';
import { Mark } from './Signals';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

type Report = (notice: ManageNotice, change?: BasketChange) => void;

export function Orphans(props: SectionProps) {
  const { report, route, zones } = props;
  const groups = useMemo(() => partitionOrphans(report.orphans, route.noise), [report.orphans, route.noise]);
  const basket = useBasketNotices();
  return <><RadarSection {...props} scope={report.ref_scope} items={groups[route.orphan]} identify={item => item.path} title={t.hygiene.text.orphanAssets}
    measures={[{ kind: 'assets', value: groups.silent.length + groups.indirect.length, label: t.hygiene.dynamic.assets(groups.silent.length + groups.indirect.length) }]}
    columns={[t.hygiene.text.assetPath, route.orphan === 'silent' ? t.hygiene.text.zoneLabel : t.hygiene.text.referenceClues, t.hygiene.text.fileSize]} empty={t.hygiene.dynamic.noOrphansOfType(orphanLabels[route.orphan])}
    filters={<div className="radar-orphan-filters">
      <SlidingSelection as="nav" className="radar-partition" aria-label={t.hygiene.text.filterOrphans}>
        {(['silent', 'indirect'] as const).map(key => <a className="select-row" key={key} data-radar-orphan={key} href={radarHref(route, { orphan: key })} aria-current={key === route.orphan ? 'true' : undefined}>
          {key === 'silent' ? t.hygiene.text.noClues : t.hygiene.text.indirectClues} <b data-empty={groups[key].length === 0 ? '' : undefined}>{t.hygiene.dynamic.items(groups[key].length)}</b></a>)}
      </SlidingSelection><NoiseToggle route={route} count={groups.noise} unit={t.hygiene.dynamic.items} /></div>}
    row={item => <><PathLabel path={item.path} noise={item.noise} kind={item.kind} />
      <span className="radar-meta">{route.orphan === 'silent' ? zoneName(zones, item.zone)
        : <span className="signal-clues"><Mark kind="indirect" value={item.via_dir} label={t.hygiene.dynamic.folderMentions(item.via_dir)} />
          <Mark kind="process" value={item.ephemeral_refs} label={t.hygiene.dynamic.workingMentions(item.ephemeral_refs)} /></span>}</span>
      <span className="radar-value"><strong>{bytes(item.size)}</strong><small>{kinds[item.kind]}</small></span></>}
    detail={(item, current) => <OrphanFacts item={item} zones={zones} report={basket.report}>
      {current.orphan === 'indirect' && <><DetailHeading>{t.hygiene.text.traceableRefs}</DetailHeading>
        <OrphanReferences key={item.path} path={item.path} route={current} /></>}
    </OrphanFacts>} />
    {basket.bar}</>;
}

function OrphanFacts({ item, zones, report, children }: { item: Orphan; zones: ReadonlyMap<string, string>; report: Report; children?: ReactNode }) {
  const indirect = item.via_dir > 0 || item.ephemeral_refs > 0;
  return <><PathHeading label={t.hygiene.text.orphanAssets} path={item.path} />
    {item.kind === 'image' && <RadarImagePreview key={item.path} path={item.path} />}
    <Facts entries={[
      [t.hygiene.text.usage, <span className="signal-clues" role="group" aria-label={orphanLabels[indirect ? 'indirect' : 'silent']}>
        <Mark kind="direct" value={0} label={t.hygiene.text.referencesMissing} />
        <Mark kind="indirect" value={item.via_dir} label={t.hygiene.dynamic.folderMentions(item.via_dir)} />
        <Mark kind="process" value={item.ephemeral_refs} label={t.hygiene.dynamic.workingMentions(item.ephemeral_refs)} />
      </span>],
      [t.hygiene.text.assetType, kinds[item.kind]], [t.hygiene.text.fileSize, <strong title={exactBytes(item.size)}>{bytes(item.size)}</strong>],
      [t.hygiene.text.zone, zoneName(zones, item.zone)], [t.hygiene.text.role, item.role ? <RoleLabel role={item.role} /> : t.hygiene.text.unspecified],
      [t.hygiene.text.fileScope, item.noise ? t.hygiene.text.noiseScope : t.hygiene.text.normalAsset],
    ]} />
    <PathLinks path={item.path} noise={item.noise} asset />
    <div className="radar-basket-action"><BasketAction path={item.path} onNotice={report} /></div>
    {children}
  </>;
}

function OrphanReferences({ path, route }: { path: string; route: RadarRoute }) {
  const { resource, retry } = useRead('refs', [path]);
  const list = useRef<HTMLOListElement>(null);
  const refs = resource.state === 'ready' ? paginate(resource.data.inbound, route.detailPage, DETAIL_SIZE) : null;
  useSwitchMotion(list, refs?.page);
  if (resource.state === 'loading') return <Skeleton variant="rows" count={4} label={t.hygiene.text.loadingInbound} />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  if (!refs?.total) return <Empty title={t.hygiene.text.noInbound} />;
  return <><ol ref={list} className="radar-reference-list" start={refs.start + 1} data-radar-inbound>{refs.items.map((ref, i) => <li key={refs.start + i}>
    <a className="radar-file-link" href={referenceHref(ref)}><code>{ref.from}:{ref.line}</code></a>
    <span className="radar-target"><span>{referenceGroup(ref) === 'process' ? t.shared.refSection.processRefs : refMatches[ref.match]}</span><code>{ref.raw}</code></span></li>)}</ol>
    <Pager {...refs} label={t.hygiene.text.assetRefPaging} link={detailPage => radarHref(route, { detailPage })} /></>;
}
