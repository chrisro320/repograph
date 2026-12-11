import { useMemo, useRef } from 'react';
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

const scopeReasons = { extension: '副檔名未設定', too_large: '超過 2 MiB' } as const;
const scopeCount = ({ ext, files }: { ext: string; files: number }) => `${ext || '無副檔名'} ${number.format(files)}`;

export function Orphans(props: SectionProps) {
  const { report, route, zones } = props;
  const groups = useMemo(() => partitionOrphans(report.orphans, route.noise), [report.orphans, route.noise]);
  const { analysed, skipped } = report.ref_scope;
  const basket = useBasketNotices();
  return <><RadarSection {...props} items={groups[route.orphan]} identify={item => item.path} title="孤立素材"
    visuals={current => <OrphanVisuals {...groups} zones={zones} route={current} />}
    count={`${number.format(groups.silent.length + groups.indirect.length)} 件素材`} columns={['素材路徑', '引用線索', '檔案大小']} empty={`目前範圍沒有「${orphanLabels[route.orphan]}」的素材`}
    note={<>
      已分析：{analysed.map(scopeCount).join('、') || '無'}<br />
      未分析：{skipped.map(row => `${scopeCount(row)}（${scopeReasons[row.reason]}）`).join('、') || '無'}
    </>}
    filters={<div className="radar-orphan-filters">
      <SlidingSelection as="nav" className="radar-partition" aria-label="依孤立素材的引用情況篩選">
        {(['silent', 'indirect'] as const).map(key => <a className="select-row" key={key} data-radar-orphan={key} href={radarHref(route, { orphan: key })} aria-current={key === route.orphan ? 'true' : undefined}>
          {orphanLabels[key]} <b data-empty={groups[key].length === 0 ? '' : undefined}>{number.format(groups[key].length)} 件</b></a>)}
      </SlidingSelection><NoiseToggle route={route} count={groups.noise} unit="件" /></div>}
    row={item => <><PathLabel path={item.path} noise={item.noise} />
      <span className="radar-meta radar-mentions">資料夾 {number.format(item.via_dir)} 筆<small>過程檔 {number.format(item.ephemeral_refs)} 筆</small></span>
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
  useSwitchMotion(content, held.state === 'ready' ? shown.item.path : undefined, shown.position);
  return <div ref={held.state === 'ready' ? content : undefined}>
    <OrphanFacts item={shown.item} zones={zones} report={report}>
      <DetailHeading>可追查的引用來源</DetailHeading><OrphanReferences key={shown.item.path} resource={shown.resource} route={shown.route} retry={retry} />
    </OrphanFacts>
  </div>;
}

function OrphanFacts({ item, zones, report, children }: { item: Orphan; zones: ReadonlyMap<string, string>; report: Report; children?: ReactNode }) {
  const indirect = item.via_dir > 0 || item.ephemeral_refs > 0;
  return <><PathHeading label="孤立素材" path={item.path} />
    <Facts entries={[
      ['使用情況', orphanLabels[indirect ? 'indirect' : 'silent']], ['資料夾指向', `${number.format(item.via_dir)} 筆`], ['過程檔直接引用', `${number.format(item.ephemeral_refs)} 筆`],
      ['素材類型', kinds[item.kind]], ['檔案大小', <><strong>{bytes(item.size)}</strong><small>{exactBytes(item.size)}</small></>],
      ['所屬分區', zoneName(zones, item.zone)], ['角色', item.role ? <RoleLabel role={item.role} /> : '未指定'],
      ['檔案範圍', item.noise ? '過程檔、第三方或預設隱藏' : '一般素材'],
    ]} />
    <PathLinks path={item.path} noise={item.noise} asset />
    <div className="radar-basket-action"><BasketAction path={item.path} onNotice={report} /></div>
    {children}
  </>;
}

function OrphanReferences({ resource, route, retry }: { resource: Resource<RefsResponse>; route: RadarRoute; retry: () => void }) {
  const list = useRef<HTMLOListElement>(null);
  const refs = resource.state === 'ready' ? paginate(resource.data.inbound, route.detailPage, DETAIL_SIZE) : null;
  useSwitchMotion(list, refs?.page, refs?.page);
  if (resource.state === 'loading') return <Skeleton variant="rows" count={4} label="讀取入站引用…" />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  if (!refs?.total) return <Empty title="沒有列出的入站位置" />;
  return <><ol ref={list} className="radar-reference-list" start={refs.start + 1} data-radar-inbound>{refs.items.map((ref, i) => <li key={refs.start + i}>
    <a className="radar-file-link" href={href('tree', { path: ref.from, line: ref.line })}><code>{ref.from}:{ref.line}</code></a>
    <span className="radar-target"><span>{refMatches[ref.match]}</span><code>{ref.raw}</code></span></li>)}</ol>
    <Pager {...refs} label="素材引用分頁" link={detailPage => radarHref(route, { detailPage })} /></>;
}
