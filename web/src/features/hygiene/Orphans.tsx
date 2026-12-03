import { useMemo } from 'react';
import type { Orphan } from '@contract';
import { useRead } from '../../api/hooks';
import { Empty, Loading } from '../../design/ui';
import { href } from '../../routes';
import { bytes, kinds, number, refMatches } from '../../shared/format';
import { Failure, RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { DetailHeading, exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, paginate, partitionOrphans } from './model';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

const labels = { silent: '完全無引用', indirect: '僅被資料夾或過程檔提到' } as const;

export function Orphans(props: SectionProps) {
  const { report, route, zones } = props;
  const groups = useMemo(() => partitionOrphans(report.orphans, route.noise), [report.orphans, route.noise]);
  return <RadarSection {...props} items={groups[route.orphan]} identify={item => item.path} title="孤立素材"
    count={`${number.format(groups.silent.length + groups.indirect.length)} 件素材`} columns={['素材路徑', '引用線索', '檔案大小']} empty={`目前範圍沒有「${labels[route.orphan]}」的素材`}
    filters={<div className="radar-orphan-filters"><NoiseToggle route={route} count={groups.noise} unit="件" />
      <nav className="radar-partition" aria-label="依孤立素材的引用情況篩選">
        {(['silent', 'indirect'] as const).map(key => <a key={key} data-radar-orphan={key} href={radarHref(route, { orphan: key })} aria-current={key === route.orphan ? 'true' : undefined}>
          {labels[key]} <b>{number.format(groups[key].length)} 件</b></a>)}
      </nav></div>}
    row={item => <><PathLabel path={item.path} noise={item.noise} />
      <span className="radar-meta radar-mentions">資料夾 {number.format(item.via_dir)} 筆<small>過程檔 {number.format(item.ephemeral_refs)} 筆</small></span>
      <span className="radar-value"><strong>{bytes(item.size)}</strong><small>{kinds[item.kind]}</small></span></>}
    detail={(item, current) => <OrphanEvidence item={item} route={current} zones={zones} />} />;
}

function OrphanEvidence({ item, route, zones }: { item: Orphan; route: RadarRoute; zones: ReadonlyMap<string, string> }) {
  const indirect = item.via_dir > 0 || item.ephemeral_refs > 0;
  return <><PathHeading label="孤立素材" path={item.path} />
    <Facts entries={[
      ['使用情況', labels[indirect ? 'indirect' : 'silent']], ['資料夾指向', `${number.format(item.via_dir)} 筆`], ['過程檔直接引用', `${number.format(item.ephemeral_refs)} 筆`],
      ['素材類型', kinds[item.kind]], ['檔案大小', <><strong>{bytes(item.size)}</strong><small>{exactBytes(item.size)}</small></>],
      ['所屬分區', zoneName(zones, item.zone)], ['角色', item.role ? <RoleLabel role={item.role} /> : '未指定'],
      ['檔案範圍', item.noise ? '過程檔、第三方或預設隱藏' : '一般素材'],
    ]} />
    <PathLinks path={item.path} noise={item.noise} asset />
    {indirect && <><DetailHeading>可追查的引用來源</DetailHeading><OrphanReferences path={item.path} route={route} /></>}
    <DetailHeading>孤立素材如何判定</DetailHeading><p className="radar-panel-note">沒有來自非過程檔的直接引用，即列為孤立素材。資料夾指向與過程檔引用仍保留作為追查線索。</p>
  </>;
}

function OrphanReferences({ path, route }: { path: string; route: RadarRoute }) {
  const { resource, retry } = useRead('refs', [path]);
  if (resource.state === 'loading') return <Loading>讀取入站引用…</Loading>;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const refs = paginate(resource.data.inbound, route.detailPage, DETAIL_SIZE);
  if (!refs.total) return <Empty title="沒有列出的入站位置" />;
  return <><ol className="radar-reference-list" start={refs.start + 1} data-radar-inbound>{refs.items.map((ref, i) => <li key={refs.start + i}>
    <a className="radar-file-link" href={href('tree', { path: ref.from, line: ref.line })}><code>{ref.from}:{ref.line}</code></a>
    <span className="radar-target"><span>{refMatches[ref.match]}</span><code>{ref.raw}</code></span></li>)}</ol>
    <Pager {...refs} label="素材引用分頁" link={detailPage => radarHref(route, { detailPage })} /></>;
}
