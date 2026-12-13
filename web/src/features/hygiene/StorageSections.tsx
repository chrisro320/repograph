import { useMemo } from 'react';
import type { SpaceLevel } from '@contract';
import type { Resource } from '../../api/hooks';
import { t } from '../../i18n';
import { ArrowLink, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { bytes } from '../../shared/format';
import { Failure, RoleLabel } from '../../shared/ui';
import { zoneName } from '../../shared/zones';
import { DuplicateEvidence } from './DuplicateEvidence';
import type { DuplicateAccess } from './DuplicateEvidence';
import { exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { managedEntries } from './model';
import { RadarImagePreview, radarImage, radarRaster } from './RadarMedia';
import { RadarSection } from './RadarSection';
import { Mark } from './Signals';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';

export function Hotspots({ route, header, zones, resource, retry }: Omit<SectionProps, 'report'> & { resource: Resource<SpaceLevel>; retry: () => void }) {
  const level = resource.state === 'ready' ? resource.data : null;
  const items = level?.children ?? [];
  const total = items.reduce((sum, item) => sum + item.bytes, 0);
  const files = items.reduce((sum, item) => sum + item.files, 0);
  const parts = route.dir ? route.dir.split('/') : [];
  const trail = <nav className="radar-trail" aria-label={t.hygiene.text.directoryPath}>
    <a href={radarHref(route, { dir: '' })} aria-current={route.dir ? undefined : 'location'}>{t.hygiene.text.projectRoot}</a>
    {parts.map((name, i) => <span key={i}>/ <a href={radarHref(route, { dir: parts.slice(0, i + 1).join('/') })} aria-current={i === parts.length - 1 ? 'location' : undefined}>{name}</a></span>)}
  </nav>;
  return <RadarSection header={header} route={route} report={{ state: 'ready' }} items={items} identify={item => item.path} isFolder={item => item.directory}
    title={t.hygiene.text.folderSpace} measures={level ? [
      { kind: 'space', value: total, label: `${t.hygiene.text.folderSpace} ${bytes(total)}` },
      { kind: 'files', value: files, label: t.hygiene.dynamic.files(files) },
    ] : undefined} note={trail}
    placeholder={resource.state === 'loading' ? <Skeleton variant="rows" label={t.hygiene.text.folderSpace} /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : null}
    filters={level && <NoiseToggle route={route} count={level.noise_files} unit={t.hygiene.dynamic.shortFiles} />}
    columns={[t.hygiene.text.filePath, t.hygiene.text.fileCount, t.hygiene.text.fileSize]} empty={t.hygiene.text.noHotspots}
    row={item => <><PathLabel path={item.path} noise={item.noise} directory={item.directory} secondary={zoneName(zones, item.zone)} />
      <span className="radar-meta">{t.hygiene.dynamic.shortFiles(item.files)}</span><strong className="radar-value" title={exactBytes(item.bytes)}>{bytes(item.bytes)}</strong></>}
    detail={item => <><PathHeading label={t.hygiene.text.folderSpace} path={item.path} />
      {!item.directory && radarImage(item.path) && <RadarImagePreview key={item.path} path={item.path} />}
      <Facts entries={[
        [item.directory ? t.hygiene.text.directorySize : t.hygiene.text.fileSize, <strong title={exactBytes(item.bytes)}>{bytes(item.bytes)}</strong>],
        [t.hygiene.text.includedFiles, t.hygiene.dynamic.files(item.files)], [t.hygiene.text.zone, zoneName(zones, item.zone)],
        [t.hygiene.text.role, item.role ? <RoleLabel role={item.role} /> : t.hygiene.text.unspecified],
        [t.hygiene.text.scope, item.noise ? t.hygiene.text.noiseScope : route.noise ? t.hygiene.text.includeWorking : t.hygiene.text.managedContent],
      ]} />
      {item.directory && <div className="radar-links"><ArrowLink to={radarHref(route, { dir: item.path })}>{t.hygiene.text.openFolder}</ArrowLink>
        {item.managed_media && <ArrowLink to={href('assets', { q: `${item.path}/` })}>{t.hygiene.text.searchGallery}</ArrowLink>}</div>}
      <PathLinks path={item.path} noise={route.noise} asset={!item.directory && item.managed_media} />
    </>} />;
}

export function Duplicates(props: SectionProps & { duplicateAccess: DuplicateAccess }) {
  const { report: { duplicates }, route } = props;
  const { items, noise } = useMemo(() => managedEntries(duplicates, route.noise), [duplicates, route.noise]);
  const wasted = useMemo(() => items.reduce((sum, group) => sum + group.wasted, 0), [items]);
  return <RadarSection {...props} items={items} identify={item => item.hash} title={t.hygiene.text.findDuplicates}
    measures={[
      { kind: 'groups', value: items.length, label: t.hygiene.dynamic.groups(items.length) },
      { kind: 'reclaim', value: wasted, label: `${t.hygiene.text.reclaimable} ${bytes(wasted)}` },
    ]}
    filters={<NoiseToggle route={route} count={noise} unit={t.hygiene.dynamic.groups} />} columns={[t.hygiene.text.representativePath, t.hygiene.text.identicalFiles, t.hygiene.text.wastedSpace]} empty={t.hygiene.text.noIdenticalFiles}
    row={group => <><PathLabel path={group.paths.find(path => radarRaster(path)) ?? group.paths[0] ?? group.hash} noise={group.noise} />
      <span className="radar-meta"><Mark kind="copies" value={group.paths.length} label={t.hygiene.dynamic.copies(group.paths.length)} /></span>
      <span className="radar-value"><strong title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></span></>}
    detailMotion={false} detail={(group, route, position) => <DuplicateEvidence group={group} route={route} position={position} zones={props.zones} access={props.duplicateAccess} />} />;
}
