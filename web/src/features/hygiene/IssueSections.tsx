import { useMemo, useRef } from 'react';
import type { FormatMismatch } from '@contract';
import { href } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink } from '../../design/ui';
import { bytes, number } from '../../shared/format';
import { zoneName } from '../../shared/zones';
import { DetailHeading, exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, groupBroken, managedEntries, paginate } from './model';
import type { BrokenSource } from './model';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { FormatVisuals, IssueVisuals, zoneCounts } from './RadarVisuals';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export function Broken(props: SectionProps) {
  const { report, route, zones } = props;
  const { groups, total, noise } = useMemo(() => groupBroken(report.broken, route.noise), [report.broken, route.noise]);
  return <RadarSection {...props} items={groups} identify={source => source.path} title="斷鏈來源" count={`${number.format(total)} 處斷鏈 · ${number.format(groups.length)} 個來源檔`}
    visuals={() => <IssueVisuals title="斷鏈來源分區" groups={zoneCounts(groups, source => source.refs[0].source_zone, zones, source => source.refs.length)}
      total={total} totalLabel="失效連結" affected={groups.length} affectedLabel="來源檔案" topLabel="最多來源分區" empty="無失效連結" noise={noise} includeNoise={route.noise} />}
    filters={<NoiseToggle route={route} count={noise} unit="處" />} columns={['來源檔案', '分區', '失效連結']} empty="目前範圍沒有斷鏈"
    row={source => <><PathLabel path={source.path} noise={source.refs[0].source_noise} />
      <span className="radar-meta">{zoneName(zones, source.refs[0].source_zone)}</span><strong className="radar-value">{number.format(source.refs.length)} 處</strong></>}
    detail={(source, current) => <BrokenEvidence key={source.path} source={source} route={current} zones={zones} />} />;
}

function BrokenEvidence({ source, route, zones }: { source: BrokenSource; route: RadarRoute; zones: ReadonlyMap<string, string> }) {
  const refs = paginate(source.refs, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, `${route.noise}:${refs.page}`, refs.page);
  return <><PathHeading label="斷鏈來源" path={source.path} />
    <Facts entries={[['來源分區', zoneName(zones, source.refs[0].source_zone)], ['來源範圍', source.refs[0].source_noise ? '過程檔、第三方或預設隱藏' : '一般來源']]} />
    <DetailHeading count={`${number.format(refs.total)} 處`}>前往出錯的連結</DetailHeading>
    <ol ref={list} className="radar-reference-list" start={refs.start + 1} data-radar-refs>
      {refs.items.map((ref, i) => <li key={refs.start + i}>
        <span className="radar-target"><span>找不到</span><code>{ref.raw}</code></span>
        <a className="radar-file-link" href={href('tree', { path: ref.from, line: ref.line, noise: ref.source_noise ? 1 : null })}
          title={`${ref.from}:${ref.line}`} aria-label={`打開 ${ref.from}:${ref.line}`}>打開第 {number.format(ref.line)} 行 →</a>
      </li>)}
    </ol><Pager {...refs} label="斷鏈位置分頁" link={detailPage => radarHref(route, { detailPage })} />
    <PathLinks path={source.path} noise={source.refs[0].source_noise} />
  </>;
}

export function Naming(props: SectionProps) {
  const { report: { naming }, zones } = props;
  return <RadarSection {...props} items={naming} identify={item => item.path} title="命名違規" count={`${number.format(naming.length)} 筆違規`}
    visuals={() => {
      const groups = zoneCounts(naming, item => item.zone, zones);
      return <IssueVisuals title="命名違規分區" groups={groups} total={naming.length} totalLabel="命名違規" affected={groups.length}
        affectedLabel="受影響分區" topLabel="最多分區" empty="無命名違規" />;
    }}
    columns={['檔案路徑', '分區', '命名規則']} empty="沒有違反分區命名規則的檔案"
    row={item => <><PathLabel path={item.path} /><span className="radar-meta">{zoneName(zones, item.zone)}</span><code className="radar-rule radar-value">{item.rule}</code></>}
    detail={item => <><PathHeading label="命名違規" path={item.path} /><Facts entries={[
      ['所屬分區', zoneName(zones, item.zone)], ['檔案名稱', <code>{item.path.slice(item.path.lastIndexOf('/') + 1)}</code>],
    ]} /><div className="radar-next-step">
      <ArrowLink to={href('tree', { path: item.path })}>開啟檔案與引用</ArrowLink></div>
      <details className="radar-technical"><summary>查看命名規則</summary><code className="radar-pattern">{item.rule}</code></details></>} />;
}

function FormatPair({ ext, detected }: Pick<FormatMismatch, 'ext' | 'detected'>) {
  return <span className="radar-format"><code>.{ext}</code><span aria-label="內容實為">→</span><code>{detected}</code></span>;
}

export function Formats(props: SectionProps) {
  const { report, route, zones } = props;
  const { items, noise } = useMemo(() => managedEntries(report.format_mismatches, route.noise), [report.format_mismatches, route.noise]);
  return <RadarSection {...props} items={items} identify={item => item.path} title="副檔名與內容不符" count={`${number.format(items.length)} 個檔案`}
    visuals={() => <FormatVisuals items={items} noise={noise} includeNoise={route.noise} />}
    filters={<NoiseToggle route={route} count={noise} unit="檔" />} columns={['檔案路徑', '檔名格式 → 實際格式', '檔案大小']} empty="目前範圍沒有發現副檔名與內容不符的檔案"
    row={item => <><PathLabel path={item.path} noise={item.noise} /><span className="radar-meta"><FormatPair {...item} /></span>
      <span className="radar-value"><strong>{bytes(item.size)}</strong><small>{zoneName(zones, item.zone)}</small></span></>}
    detail={item => <><PathHeading label="格式不符" path={item.path} /><Facts entries={[
      ['副檔名 → 內容', <FormatPair {...item} />], ['檔案大小', <><strong>{bytes(item.size)}</strong><small>{exactBytes(item.size)}</small></>],
      ['所屬分區', zoneName(zones, item.zone)], ['檔案範圍', item.noise ? '過程檔、第三方或預設隱藏' : '一般檔案'],
    ]} /><div className="radar-next-step">
      <ArrowLink to={href('tree', { path: item.path, noise: item.noise ? 1 : null })}>開啟原檔確認</ArrowLink></div></>} />;
}
