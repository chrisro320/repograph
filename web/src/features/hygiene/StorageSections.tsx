import { useMemo } from 'react';
import { t } from '../../i18n';
import { VolumeBar } from '../../design/ui';
import { bytes } from '../../shared/format';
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
  return <RadarSection {...props} items={ranked} identify={item => item.path} title={t.hygiene.text.folderSpace} count={t.hygiene.dynamic.folders(ranked.length)}
    visuals={current => <HotspotVisuals items={ranked} route={current} />}
    filters={<NoiseToggle route={route} count={noise} unit={t.hygiene.dynamic.folders} />} columns={[t.hygiene.text.directoryPath, t.hygiene.text.fileCount, t.hygiene.text.relativeSize]} empty={t.hygiene.text.noHotspots}
    row={item => <><PathLabel path={item.path} noise={item.noise} /><span className="radar-meta">{t.hygiene.dynamic.shortFiles(item.files)}</span>
      <span className="radar-value radar-volume"><strong>{bytes(item.bytes)}</strong><VolumeBar size={item.bytes} max={ranked[0].bytes} /></span></>}
    detail={item => <><PathHeading label={t.hygiene.text.hotspot} path={item.path} />
      <Facts entries={[
        [t.hygiene.text.directorySize, <><strong>{bytes(item.bytes)}</strong><small>{exactBytes(item.bytes)}</small></>], [t.hygiene.text.includedFiles, t.hygiene.dynamic.files(item.files)],
        [t.hygiene.text.zone, zoneName(zones, item.zone)], [t.hygiene.text.role, item.role ? <RoleLabel role={item.role} /> : t.hygiene.text.unspecified],
        [t.hygiene.text.scope, item.noise ? t.hygiene.text.noiseFolder : t.hygiene.text.managedContent],
      ]} />
      <PathLinks path={item.path} noise={item.noise} />
    </>} />;
}

export function Duplicates(props: SectionProps & { duplicateAccess: DuplicateAccess }) {
  const { report: { duplicates }, route } = props;
  const { items, noise } = useMemo(() => managedEntries(duplicates, route.noise), [duplicates, route.noise]);
  const wasted = useMemo(() => items.reduce((sum, group) => sum + group.wasted, 0), [items]);
  return <RadarSection {...props} items={items} identify={item => item.hash} title={t.hygiene.text.findDuplicates} count={t.hygiene.dynamic.groups(items.length)}
    visuals={current => <DuplicateVisuals items={items} wasted={wasted} route={current} />}
    filters={<NoiseToggle route={route} count={noise} unit={t.hygiene.dynamic.groups} />} columns={[t.hygiene.text.representativePath, t.hygiene.text.identicalFiles, t.hygiene.text.wastedSpace]} empty={t.hygiene.text.noIdenticalFiles}
    row={group => <>{group.paths.length ? <PathLabel path={group.paths[0]} noise={group.noise} /> : <code className="radar-path-label">{group.hash}</code>}
      <span className="radar-meta">{t.hygiene.dynamic.copies(group.paths.length)}</span>
      <strong className="radar-value" title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></>}
    detailMotion={false} detail={(group, route, position) => <DuplicateEvidence group={group} route={route} position={position} zones={props.zones} access={props.duplicateAccess} />} />;
}
