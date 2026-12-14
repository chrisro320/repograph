import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Unlink2 } from 'lucide-react';
import { t } from '../../i18n';
import type { FormatMismatch } from '@contract';
import { href } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink } from '../../design/ui';
import { bytes } from '../../shared/format';
import { zoneName } from '../../shared/zones';
import { exactBytes, Facts, NoiseToggle, PathHeading, PathLabel, PathLinks } from './evidence';
import { Mark } from './Signals';
import { BrokenBulkActions, FixAllExtensions, FixExtension, LinkCauseNote, Relink } from './PathRepairs';
import { useRadarRepairs } from './RadarRepairs';
import { DETAIL_SIZE, groupBroken, managedEntries, paginate } from './model';
import type { BrokenSource } from './model';
import { RadarImagePreview, radarImage } from './RadarMedia';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export function Broken(props: SectionProps) {
  const { report, route, zones } = props;
  const { groups, total, noise } = useMemo(() => groupBroken(report.broken, route.noise), [report.broken, route.noise]);
  return <RadarSection {...props} scope={report.ref_scope} items={groups} identify={source => source.path} title={t.hygiene.text.brokenSources}
    measures={[
      { kind: 'broken', value: total, label: `${t.hygiene.text.brokenLinks} ${t.hygiene.dynamic.occurrences(total)}` },
      { kind: 'files', value: groups.length, label: `${t.hygiene.text.sourceFiles} ${t.hygiene.dynamic.files(groups.length)}` },
    ]}
    filters={<><NoiseToggle route={route} count={noise} unit={t.hygiene.dynamic.occurrences} /><BrokenBulkActions refs={report.broken} /></>}
    columns={[t.hygiene.text.sourceFiles, t.hygiene.text.zoneLabel, t.hygiene.text.brokenLinks]} empty={t.hygiene.text.noBrokenInScope}
    row={source => <><PathLabel path={source.path} noise={source.refs[0].source_noise} />
      <span className="radar-meta">{zoneName(zones, source.refs[0].source_zone)}</span>
      <span className="radar-value"><Mark kind="broken" value={source.refs.length} label={t.hygiene.dynamic.occurrences(source.refs.length)} /></span></>}
    detail={(source, current) => <BrokenEvidence key={source.path} source={source} route={current} zones={zones} />} />;
}

function BrokenEvidence({ source, route, zones }: { source: BrokenSource; route: RadarRoute; zones: ReadonlyMap<string, string> }) {
  const refs = paginate(source.refs, route.detailPage, DETAIL_SIZE);
  const { cause } = useRadarRepairs();
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, `${route.noise}:${refs.page}`);
  return <><PathHeading label={t.hygiene.text.brokenSources} path={source.path} />
    {radarImage(source.path) && <RadarImagePreview key={source.path} path={source.path} />}
    <div className="source-context">
      <span>{zoneName(zones, source.refs[0].source_zone)}</span>
      {source.refs[0].source_noise && <span>{t.hygiene.text.noiseScope}</span>}
      <Mark kind="broken" value={refs.total} label={t.hygiene.dynamic.occurrences(refs.total)} />
    </div>
    <ol ref={list} className="radar-reference-list" start={refs.start + 1} aria-label={t.hygiene.text.goToBroken} data-radar-refs>
      {refs.items.map(ref => {
        const id = `${ref.line}:${ref.col}:${ref.kind}:${ref.raw}`;
        const found = cause(ref);
        return <li className="radar-broken-link" key={id}>
          <a className="signal-target" href={href('tree', { path: ref.from, line: ref.line, noise: ref.source_noise ? 1 : null })}
            aria-label={`${t.hygiene.text.notFound} ${ref.raw} · ${t.hygiene.dynamic.openLine(ref.line)}`}>
            <Unlink2 size={16} aria-hidden="true" /><code>{ref.raw}</code><b>:{ref.line}</b><ArrowUpRight size={16} aria-hidden="true" />
          </a>
          <Relink link={ref} expanded={editing === id} toggle={() => setEditing(editing === id ? null : id)} />
          {found && <LinkCauseNote link={ref} cause={found} />}
        </li>;
      })}
    </ol><Pager {...refs} label={t.hygiene.text.brokenPaging} link={detailPage => radarHref(route, { detailPage })} />
    <PathLinks path={source.path} noise={source.refs[0].source_noise} />
  </>;
}

export function Naming(props: SectionProps) {
  const { report: { naming }, zones } = props;
  return <RadarSection {...props} items={naming} identify={item => item.path} title={t.hygiene.text.namingViolation}
    measures={[{ kind: 'findings', value: naming.length, label: t.hygiene.dynamic.namingCount(naming.length) }]}
    columns={[t.hygiene.text.filePath, t.hygiene.text.zoneLabel, t.hygiene.text.namingRule]} empty={t.hygiene.text.noNamingViolations}
    row={item => <><PathLabel path={item.path} /><span className="radar-meta">{zoneName(zones, item.zone)}</span><code className="radar-rule radar-value">{item.rule}</code></>}
    detail={item => <><PathHeading label={t.hygiene.text.namingViolation} path={item.path} />
      {radarImage(item.path) && <RadarImagePreview key={item.path} path={item.path} />}<Facts entries={[
      [t.hygiene.text.zone, zoneName(zones, item.zone)], [t.hygiene.text.fileName, <code>{item.path.slice(item.path.lastIndexOf('/') + 1)}</code>],
    ]} /><div className="radar-next-step">
      <ArrowLink to={href('tree', { path: item.path })}>{t.hygiene.text.openFileRefs}</ArrowLink></div>
      <details className="radar-technical"><summary>{t.hygiene.text.viewNamingRule}</summary><code className="radar-pattern">{item.rule}</code></details></>} />;
}

function FormatPair({ ext, detected }: Pick<FormatMismatch, 'ext' | 'detected'>) {
  return <span className="radar-format"><code>.{ext}</code><span aria-label={t.hygiene.text.actualContent}>→</span><code>{detected}</code></span>;
}

export function Formats(props: SectionProps) {
  const { report, route, zones } = props;
  const { items, noise } = useMemo(() => managedEntries(report.format_mismatches, route.noise), [report.format_mismatches, route.noise]);
  return <RadarSection {...props} items={items} identify={item => item.path} title={t.hygiene.text.extensionMismatch}
    measures={[{ kind: 'files', value: items.length, label: t.hygiene.dynamic.files(items.length) }]}
    filters={<><NoiseToggle route={route} count={noise} unit={t.hygiene.dynamic.shortFiles} /><FixAllExtensions items={report.format_mismatches} /></>}
    columns={[t.hygiene.text.filePath, t.hygiene.text.formatColumns, t.hygiene.text.fileSize]} empty={t.hygiene.text.noMismatchInScope}
    row={item => <><PathLabel path={item.path} noise={item.noise} thumbnail={radarImage(`file.${item.detected}`) && !/^(svg|avif)$/i.test(item.detected)} /><span className="radar-meta"><FormatPair {...item} /></span>
      <span className="radar-value"><strong>{bytes(item.size)}</strong><small>{zoneName(zones, item.zone)}</small></span></>}
    detail={item => <><PathHeading label={t.hygiene.text.formatMismatch} path={item.path} />
      {radarImage(item.path) && radarImage(`file.${item.detected}`) && <RadarImagePreview key={item.path} path={item.path} />}<Facts entries={[
      [t.hygiene.text.extensionContent, <FormatPair {...item} />], [t.hygiene.text.fileSize, <strong title={exactBytes(item.size)}>{bytes(item.size)}</strong>],
      [t.hygiene.text.zone, zoneName(zones, item.zone)], [t.hygiene.text.fileScope, item.noise ? t.hygiene.text.noiseScope : t.hygiene.text.normalFile],
    ]} /><FixExtension item={item} /><div className="radar-next-step">
      <ArrowLink to={href('tree', { path: item.path, noise: item.noise ? 1 : null })}>{t.hygiene.text.openOriginal}</ArrowLink></div></>} />;
}
