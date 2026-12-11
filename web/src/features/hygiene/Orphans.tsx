import { useMemo, useRef } from 'react';
import { t } from '../../i18n';
import type { ReactNode } from 'react';
import type { Orphan, RefsResponse } from '@contract';
import { useHeld, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { bytes, kinds, number, orphanLabels, refMatches } from '../../shared/format';
import { Failure, RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BasketAction, useBasketNotices } from '../../shared/BasketAction';
import type { BasketChange } from '../../shared/BasketAction';
import type { ManageNotice } from '../../shared/manageNotice';
import { DetailHeading, exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, paginate, partitionOrphans } from './model';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { OrphanVisuals } from './RadarVisuals';
import { radarHref } from './route';
import type { RadarRoute } from './route';

type Report = (notice: ManageNotice, change?: BasketChange) => void;

const scopeReasons = { extension: t.hygiene.text.extensionUnset, too_large: t.hygiene.text.tooLarge } as const;
const scopeCount = ({ ext, files }: { ext: string; files: number }) => `${ext || t.hygiene.text.noExtension} ${number.format(files)}`;

export function Orphans(props: SectionProps) {
  const { report, route, zones } = props;
  const groups = useMemo(() => partitionOrphans(report.orphans, route.noise), [report.orphans, route.noise]);
  const { analysed, skipped } = report.ref_scope;
  const basket = useBasketNotices();
  return <><RadarSection {...props} items={groups[route.orphan]} identify={item => item.path} title={t.hygiene.text.orphanAssets}
    visuals={current => <OrphanVisuals {...groups} zones={zones} route={current} />}
    count={t.hygiene.dynamic.assets(groups.silent.length + groups.indirect.length)} columns={[t.hygiene.text.assetPath, t.hygiene.text.referenceClues, t.hygiene.text.fileSize]} empty={t.hygiene.dynamic.noOrphansOfType(orphanLabels[route.orphan])}
    note={<>
      {t.hygiene.dynamic.analyzed(t.hygiene.dynamic.list(analysed.map(scopeCount)) || t.hygiene.text.none)}<br />
      {t.hygiene.dynamic.skipped(t.hygiene.dynamic.list(skipped.map(row => t.hygiene.dynamic.scopeReason(scopeCount(row), scopeReasons[row.reason]))) || t.hygiene.text.none)}
    </>}
    filters={<div className="radar-orphan-filters">
      <SlidingSelection as="nav" className="radar-partition" aria-label={t.hygiene.text.filterOrphans}>
        {(['silent', 'indirect'] as const).map(key => <a className="select-row" key={key} data-radar-orphan={key} href={radarHref(route, { orphan: key })} aria-current={key === route.orphan ? 'true' : undefined}>
          {orphanLabels[key]} <b data-empty={groups[key].length === 0 ? '' : undefined}>{t.hygiene.dynamic.items(groups[key].length)}</b></a>)}
      </SlidingSelection><NoiseToggle route={route} count={groups.noise} unit={t.hygiene.dynamic.items} /></div>}
    row={item => <><PathLabel path={item.path} noise={item.noise} />
      <span className="radar-meta radar-mentions">{t.hygiene.dynamic.folderMentions(item.via_dir)}<small>{t.hygiene.dynamic.workingMentions(item.ephemeral_refs)}</small></span>
      <span className="radar-value"><strong>{bytes(item.size)}</strong><small>{kinds[item.kind]}</small></span></>}
    detailMotion={route.orphan === 'silent'} detail={(item, current, position) => current.orphan === 'silent'
      ? <OrphanFacts item={item} zones={zones} report={basket.report} />
      : <OrphanEvidence item={item} route={current} position={position} zones={zones} report={basket.report} />} />
    {basket.bar}</>;
}

function OrphanEvidence({ item, route, position, zones, report }: { item: Orphan; route: RadarRoute; position: number | undefined; zones: ReadonlyMap<string, string>; report: Report }) {
  const { resource, retry } = useRead('refs', [item.path]);
  const requested = { item, route, position, resource };
  const held = useHeld(resource.state === 'ready' ? { state: 'ready', data: requested } : resource);
  const shown = held.state === 'ready' ? held.data : requested;
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, held.state === 'ready' ? shown.item.path : undefined);
  return <div ref={held.state === 'ready' ? content : undefined}>
    <OrphanFacts item={shown.item} zones={zones} report={report}>
      <DetailHeading>{t.hygiene.text.traceableRefs}</DetailHeading><OrphanReferences key={shown.item.path} resource={shown.resource} route={shown.route} retry={retry} />
    </OrphanFacts>
  </div>;
}

function OrphanFacts({ item, zones, report, children }: { item: Orphan; zones: ReadonlyMap<string, string>; report: Report; children?: ReactNode }) {
  const indirect = item.via_dir > 0 || item.ephemeral_refs > 0;
  return <><PathHeading label={t.hygiene.text.orphanAssets} path={item.path} />
    <Facts entries={[
      [t.hygiene.text.usage, orphanLabels[indirect ? 'indirect' : 'silent']], [t.hygiene.text.folderReferences, t.hygiene.dynamic.findings(item.via_dir)], [t.hygiene.text.workingReferences, t.hygiene.dynamic.findings(item.ephemeral_refs)],
      [t.hygiene.text.assetType, kinds[item.kind]], [t.hygiene.text.fileSize, <><strong>{bytes(item.size)}</strong><small>{exactBytes(item.size)}</small></>],
      [t.hygiene.text.zone, zoneName(zones, item.zone)], [t.hygiene.text.role, item.role ? <RoleLabel role={item.role} /> : t.hygiene.text.unspecified],
      [t.hygiene.text.fileScope, item.noise ? t.hygiene.text.noiseScope : t.hygiene.text.normalAsset],
    ]} />
    <PathLinks path={item.path} noise={item.noise} asset />
    <div className="radar-basket-action"><BasketAction path={item.path} onNotice={report} /></div>
    {children}
  </>;
}

function OrphanReferences({ resource, route, retry }: { resource: Resource<RefsResponse>; route: RadarRoute; retry: () => void }) {
  const list = useRef<HTMLOListElement>(null);
  const refs = resource.state === 'ready' ? paginate(resource.data.inbound, route.detailPage, DETAIL_SIZE) : null;
  useSwitchMotion(list, refs?.page);
  if (resource.state === 'loading') return <Skeleton variant="rows" count={4} label={t.hygiene.text.loadingInbound} />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  if (!refs?.total) return <Empty title={t.hygiene.text.noInbound} />;
  return <><ol ref={list} className="radar-reference-list" start={refs.start + 1} data-radar-inbound>{refs.items.map((ref, i) => <li key={refs.start + i}>
    <a className="radar-file-link" href={href('tree', { path: ref.from, line: ref.line })}><code>{ref.from}:{ref.line}</code></a>
    <span className="radar-target"><span>{refMatches[ref.match]}</span><code>{ref.raw}</code></span></li>)}</ol>
    <Pager {...refs} label={t.hygiene.text.assetRefPaging} link={detailPage => radarHref(route, { detailPage })} /></>;
}
