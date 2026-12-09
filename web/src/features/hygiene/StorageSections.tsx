import { useMemo } from 'react';
import { VolumeBar } from '../../design/ui';
import { bytes, number } from '../../shared/format';
import { RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { DuplicateEvidence } from './DuplicateEvidence';
import type { DuplicateAccess } from './DuplicateEvidence';
import { exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { managedEntries } from './model';
import { RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { DuplicateVisuals, HotspotVisuals } from './RadarVisuals';

export function Hotspots(props: SectionProps) {
  const { report: { hotspots }, route, zones } = props;
  const { items, noise } = useMemo(() => managedEntries(hotspots, route.noise), [hotspots, route.noise]);
  const ranked = useMemo(() => [...items].sort((a, b) => b.bytes - a.bytes), [items]);
  return <RadarSection {...props} items={ranked} identify={item => item.path} title="哪些資料夾占空間" count={`${number.format(ranked.length)} 個資料夾`}
    visuals={current => <HotspotVisuals items={ranked} route={current} />}
    filters={<NoiseToggle route={route} count={noise} unit="個資料夾" />} columns={['目錄路徑', '檔案數', '相對體積']} empty="沒有體積熱區"
    row={item => <><PathLabel path={item.path} noise={item.noise} /><span className="radar-meta">{number.format(item.files)} 檔</span>
      <span className="radar-value radar-volume"><strong>{bytes(item.bytes)}</strong><VolumeBar size={item.bytes} max={ranked[0].bytes} /></span></>}
    detail={item => <><PathHeading label="體積熱區" path={item.path} />
      <Facts entries={[
        ['目錄體積', <><strong>{bytes(item.bytes)}</strong><small>{exactBytes(item.bytes)}</small></>], ['包含檔案', `${number.format(item.files)} 個檔案`],
        ['所屬分區', zoneName(zones, item.zone)], ['角色', item.role ? <RoleLabel role={item.role} /> : '未指定'],
        ['計算範圍', item.noise ? '過程檔、第三方或預設隱藏的整個資料夾' : '受管內容'],
      ]} />
      <PathLinks path={item.path} noise={item.noise} />
    </>} />;
}

export function Duplicates(props: SectionProps & { duplicateAccess: DuplicateAccess }) {
  const { report: { duplicates }, route } = props;
  const { items, noise } = useMemo(() => managedEntries(duplicates, route.noise), [duplicates, route.noise]);
  const wasted = useMemo(() => items.reduce((sum, group) => sum + group.wasted, 0), [items]);
  return <RadarSection {...props} items={items} identify={item => item.hash} title="找出內容完全相同的檔案" count={`${number.format(items.length)} 組`}
    visuals={current => <DuplicateVisuals items={items} wasted={wasted} route={current} />}
    filters={<NoiseToggle route={route} count={noise} unit="組" />} columns={['群組代表路徑', '相同檔案', '重複占用']} empty="沒有內容相同的非空檔案"
    row={group => <>{group.paths.length ? <PathLabel path={group.paths[0]} noise={group.noise} /> : <code className="radar-path-label">{group.hash}</code>}
      <span className="radar-meta">{number.format(group.paths.length)} 份</span>
      <strong className="radar-value" title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></>}
    detailMotion={false} detail={(group, route, position) => <DuplicateEvidence group={group} route={route} position={position} zones={props.zones} access={props.duplicateAccess} />} />;
}
