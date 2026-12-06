import { useMemo } from 'react';
import type { DuplicateGroup } from '@contract';
import { Empty, PanelHeading, VolumeBar } from '../../design/ui';
import { href } from '../../routes';
import { bytes, number } from '../../shared/format';
import { RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { DetailHeading, exactBytes, Facts, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, paginate } from './model';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export function Hotspots(props: SectionProps) {
  const { report: { hotspots }, zones } = props;
  const ranked = useMemo(() => [...hotspots].sort((a, b) => b.bytes - a.bytes), [hotspots]);
  return <RadarSection {...props} items={ranked} identify={item => item.path} title="哪些資料夾占空間" count={`${number.format(ranked.length)} 個資料夾`}
    columns={['目錄路徑', '檔案數', '相對體積']} empty="沒有體積熱區"
    row={item => <><PathLabel path={item.path} /><span className="radar-meta">{number.format(item.files)} 檔</span>
      <span className="radar-value radar-volume"><strong>{bytes(item.bytes)}</strong><VolumeBar size={item.bytes} max={ranked[0].bytes} /></span></>}
    detail={item => <><PathHeading label="體積熱區" path={item.path} />
      <Facts entries={[
        ['目錄體積', <><strong>{bytes(item.bytes)}</strong><small>{exactBytes(item.bytes)}</small></>], ['包含檔案', `${number.format(item.files)} 個檔案`],
        ['所屬分區', zoneName(zones, item.zone)], ['角色', item.role ? <RoleLabel role={item.role} /> : '未指定'],
      ]} />
      <PathLinks path={item.path} noise={item.role === 'ephemeral'} />
      <DetailHeading>如何閱讀體積條</DetailHeading><p className="radar-panel-note">以最大目錄為基準，使用平方根刻度比較大小。目錄體積已包含子目錄，父層與子層不可相加。</p>
    </>} />;
}

export function Duplicates(props: SectionProps) {
  const { duplicates, duplicate_wasted_bytes: wasted, state } = props.report;
  return <RadarSection {...props} items={duplicates} identify={item => item.hash} title="找出內容完全相同的檔案" count={`${number.format(duplicates.length)} 組`}
    note={duplicates.length || state === 'ready' ? <>重複占用 <strong>{bytes(wasted)}</strong>（{exactBytes(wasted)}），不等於可刪除空間。</> : undefined}
    columns={['群組代表路徑', '相同檔案', '重複占用']} empty="沒有內容相同的非空檔案"
    row={group => <>{group.paths.length ? <PathLabel path={group.paths[0]} /> : <code className="radar-path-label">{group.hash}</code>}
      <span className="radar-meta">{number.format(group.paths.length)} 份</span>
      <strong className="radar-value" title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></>}
    detail={(group, route) => <DuplicateEvidence group={group} route={route} />} />;
}

function DuplicateEvidence({ group, route }: { group: DuplicateGroup; route: RadarRoute }) {
  const copies = paginate(group.paths, route.detailPage, DETAIL_SIZE);
  return <><PanelHeading kicker="重複檔案">同一份內容，{number.format(group.paths.length)} 個位置</PanelHeading>
    <p className="radar-next-step">先打開每份檔案，確認哪些正在使用，再把不需要的素材放入清理籃。</p>
    <Facts entries={[
      ['每份大小', <><strong>{bytes(group.size)}</strong><small>{exactBytes(group.size)}</small></>],
      ['重複占用', <><strong>{bytes(group.wasted)}</strong><small>{exactBytes(group.wasted)}</small></>],
    ]} />
    <DetailHeading count={`${number.format(copies.total)} 個檔案`}>相同內容的路徑</DetailHeading>
    {copies.total ? <ol className="radar-evidence-list" start={copies.start + 1} data-radar-copies>
      {copies.items.map((path, i) => <li key={path}><span className="radar-evidence-number">{String(copies.start + i + 1).padStart(2, '0')}</span>
        <a className="radar-file-link" href={href('tree', { path })} title={path}><strong>{path.slice(path.lastIndexOf('/') + 1)}</strong>
          <code>{path}</code><span>開啟檔案與引用 →</span></a></li>)}
    </ol> : <Empty title="這個群組尚未列出路徑" />}
    <Pager {...copies} label="重複路徑分頁" link={detailPage => radarHref(route, { detailPage })} />
    <details className="radar-technical"><summary>查看比對依據</summary><div className="radar-hash"><b>SHA-256</b><code>{group.hash}</code></div></details>
    <p className="radar-panel-note">重複占用不等於可刪除空間。不同位置的檔案可能各有用途。</p>
  </>;
}
