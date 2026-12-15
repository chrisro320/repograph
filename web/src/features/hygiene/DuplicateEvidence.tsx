import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { t } from '../../i18n';
import { CheckSquare, Files, LockKeyhole, Shield, ShieldCheck, Trash2 } from 'lucide-react';
import type { DuplicateGroup, ReviewField } from '@contract';
import { useHeld, useMeta } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Button, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { bytes, number, roles } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { referenceGroups } from '../../shared/referenceGroups';
import { zoneName } from '../../shared/zones';
import { duplicateRepair, duplicateSelection, duplicateThumb, prepareDuplicates, preparedDuplicates } from './duplicateData';
import type { DuplicateContext, DuplicateCopy, Evidence } from './duplicateData';
import { exactBytes } from './evidence';
import { Mark } from './Signals';
import { DETAIL_SIZE, paginate } from './model';
import { RadarFileVisual, RadarImagePreview } from './RadarMedia';
import { Pager } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';
import './duplicateRepair.css';
import { useRadarRepairs } from './RadarRepairs';

export interface DuplicateAccess extends DuplicateContext { writable: boolean; reviewFields: ReviewField[] }

type EvidenceProps = { group: DuplicateGroup; route: RadarRoute; zones: ReadonlyMap<string, string>; access: DuplicateAccess };

export function DuplicateEvidence({ group, route, zones, access, position }: EvidenceProps & { position: number | undefined }) {
  const { revision, scanVersion } = access;
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const { data, fresh } = preparedDuplicates(group, access);
  useEffect(() => {
    let active = true;
    void prepareDuplicates(group, { scanVersion, revision })?.then(() => { if (active) redraw(); });
    return () => { active = false; };
  }, [group, revision, scanVersion]);
  const requested = { group, route, position, data };
  const held = useHeld(data ? { state: 'ready', data: requested } : { state: 'loading' });
  const transitioning = held.state === 'ready' && held.data.group.hash !== group.hash;
  const shown = held.state === 'ready' && !transitioning ? held.data : requested;
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, shown.data ? shown.group.hash : undefined);
  return <div ref={held.state === 'ready' ? content : undefined}><DuplicateContent key={shown.group.hash} group={shown.group} route={shown.route} zones={zones}
    access={access} data={shown.data} fresh={!transitioning && fresh} /></div>;
}

function DuplicateContent({ group, route, zones, access, data, fresh }: EvidenceProps & {
  data: Evidence | undefined; fresh: boolean;
}) {
  const { revision, writable, reviewFields } = access;
  const { meta } = useMeta();
  const { busy: repairing, enabled, deduplicate, discard } = useRadarRepairs();
  const [choice, setChoice] = useState<string>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const { copies, cover } = data ?? {};
  const repair = useMemo(() => duplicateRepair(group, copies, choice), [group, copies, choice]);
  const { keep } = repair;
  const keeperLabel = repair.suggested ? t.hygiene.text.suggestKeep : t.hygiene.text.keepSelected;
  const comparison = useMemo(() => {
    if (!copies) return [];
    const images = [];
    for (const { asset } of copies.values()) {
      if (asset?.kind !== 'image') continue;
      const image = assetComparisonImage(asset);
      image.name = asset.path;
      if (asset.path === keep) { image.label = keeperLabel; images.unshift(image); }
      else images.push(image);
    }
    return images;
  }, [copies, keep, keeperLabel]);

  const selected = duplicateSelection(group, copies, picked);
  const page = paginate(group.paths, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, page.page);
  const active = writable && !!revision && fresh && !repairing;
  const canDiscard = writable && fresh && !repairing && selected.paths.length > 0;
  const canRecycle = active && enabled && !!keep && repair.paths.length > 0 && !selected.paths.length;

  function choose(path: string) {
    setChoice(path);
    setPicked(previous => { const next = new Set(previous); next.delete(path); return next; });
  }

  function recycle() {
    if (!canRecycle || !keep) return;
    void deduplicate({ hash: group.hash, keep, paths: repair.paths });
  }

  async function discardSelected() {
    if (!canDiscard) return;
    if (await discard({ paths: selected.paths, reason: t.hygiene.text.duplicateFiles })) setPicked(new Set());
  }

  return <div className="radar-duplicates">
    <h2 className="visually-hidden">{t.hygiene.text.duplicateFiles}</h2>
    <div className="radar-duplicate-summary">
      <div className="copy-stack">
        <div className="copy-layer" aria-hidden="true" />
        {group.paths.length > 2 && <div className="copy-layer" aria-hidden="true" />}
        {fresh && cover?.kind === 'image' ? <RadarImagePreview key={cover.path} path={cover.path} />
        : <div className="radar-duplicate-thumb" role="img" aria-label={fresh && cover ? t.hygiene.dynamic.thumbnail(cover.name) : data && fresh ? t.hygiene.text.noThumbnail : t.hygiene.text.thumbnailPreparing}>
          {fresh && cover?.kind === 'video'
            ? <ContactImage path={cover.path} kind={cover.kind} mtime={cover.mtime} w={duplicateThumb} eager /> : <Files size={24} aria-hidden="true" />}
        </div>}
        <Mark kind="copies" value={page.total} label={t.hygiene.dynamic.copies(page.total)} />
      </div>
      <div className="radar-duplicate-measures">
        <Mark kind="file" value={group.size} label={`${t.hygiene.dynamic.eachSize} ${bytes(group.size)}`} />
        <Mark kind="reclaim" value={group.wasted} label={`${t.hygiene.text.wastedSpace} ${bytes(group.wasted)}`} />
        {comparison.length >= 2 && <ComparisonTrigger items={comparison} className="quiet" />}
      </div>
    </div>
    {data && <div className="radar-copy-repair">
      <div className="radar-keeper" aria-live="polite" aria-atomic="true">
        <ShieldCheck size={20} aria-hidden="true" />
        <span>{keep ? keeperLabel : t.hygiene.text.keepCopy}</span>
        {keep && <code>{keep}</code>}
      </div>
      <div className="radar-recycle-line">
        <Button className="primary" disabled={!canRecycle} onClick={recycle}>
          <Trash2 size={16} aria-hidden="true" />{t.hygiene.dynamic.recycleCopies(repair.paths.length)}
          {repair.bytes > 0 && <b title={exactBytes(repair.bytes)}>{bytes(repair.bytes)}</b>}
        </Button>
        {repair.skipped > 0 && <span><LockKeyhole size={16} aria-hidden="true" />{t.hygiene.dynamic.skipCopies(repair.skipped)}</span>}
      </div>
    </div>}
    {!data && <Skeleton variant="rows" count={3} label={t.hygiene.text.loadingDuplicates} />}
    <ol ref={list} className="radar-duplicate-copies" start={page.start + 1} aria-label={t.hygiene.text.copiesHeading} data-radar-copies>
      {page.items.map(path => {
        const copy = copies?.get(path);
        const checked = picked.has(path) && selected.eligible.has(path);
        const eligible = selected.eligible.has(path);
        const kept = path === keep;
        return <li key={path} className="select-row" data-file-path={path} data-row-selected={checked || undefined} data-kept={kept || undefined}>
          {eligible ? <input type="checkbox" aria-label={t.hygiene.dynamic.selectDiscardPath(path)} data-row-primary checked={checked}
            disabled={!fresh || repairing} onChange={event => {
              const on = event.currentTarget.checked;
              setPicked(previous => { const next = new Set(previous); if (on) next.add(path); else next.delete(path); return next; });
            }} /> : <span aria-hidden="true" />}
          <RadarFileVisual path={path} kind={copy?.asset?.kind ?? copy?.file?.kind ?? undefined} />
          <CopyDetails path={path} copy={copy} zones={zones} reviewFields={reviewFields} />
          {repair.keepers.has(path) && <button type="button" className="icon-button radar-keep-copy"
            aria-label={`${t.hygiene.text.keepCopy} · ${path}`} title={kept ? keeperLabel : t.hygiene.text.keepCopy}
            aria-pressed={kept} disabled={!active || !enabled} onClick={() => choose(path)}>
            {kept ? <ShieldCheck size={20} aria-hidden="true" /> : <Shield size={20} aria-hidden="true" />}
          </button>}
        </li>;
      })}
    </ol>
    <Pager {...page} label={t.hygiene.text.duplicatePaging} link={detailPage => radarHref(route, { detailPage })} />
    <div className="radar-duplicate-actions">
      <div className="radar-duplicate-action-line">
        <div aria-live="polite" aria-atomic="true"><span className="visually-hidden">{t.hygiene.dynamic.selectedCopies(selected.paths.length)}</span>
          <CheckSquare size={16} aria-hidden="true" /><b aria-hidden="true">{number.format(selected.paths.length)}</b>
          <strong title={exactBytes(selected.bytes)}>{bytes(selected.bytes)}</strong></div>
        <Button disabled={!canDiscard} onClick={() => void discardSelected()}><Trash2 size={16} aria-hidden="true" />{t.shared.objectDiscard.action(false)}</Button>
      </div>
      {!fresh && <p>{t.hygiene.text.catalogNotLoaded}</p>}
      <AccessNote meta={meta} />
      {!writable && !accessIssue(meta) && <p>{t.hygiene.text.catalogUnavailable}</p>}
    </div>
    <details className="radar-technical"><summary>{t.hygiene.text.comparisonBasis}</summary><div className="radar-hash"><b>SHA-256</b><code>{group.hash}</code></div></details>
  </div>;
}

function CopyDetails({ path, copy, zones, reviewFields }: {
  path: string; copy?: DuplicateCopy; zones: ReadonlyMap<string, string>; reviewFields: ReviewField[];
}) {
  const { asset, file, refs } = copy ?? {};
  const role = file?.role;
  const zone = asset?.zone ?? file?.zone;
  const { exact, process, via_dir: folders } = referenceGroups(refs ?? []);
  const protectedZone = role === 'canonical' || role === 'production' || role === 'code';
  const protections = asset?.protect ?? [];
  const used = protections.includes('used');
  const reasons = t.hygiene.dynamic.reasonList([
    used ? t.hygiene.text.formalReferences : '',
    protectionText(used ? protections.filter(reason => reason !== 'used') : protections, reviewFields),
    !asset && protectedZone ? t.hygiene.dynamic.locatedIn(roles[role]) : '',
  ].filter(Boolean));
  return <div className="radar-duplicate-location">
    <div className="radar-duplicate-location-head">
      <a className="radar-file-link" href={href('tree', { path, noise: file?.noise ? 1 : null })} aria-label={t.hygiene.dynamic.openLocation(path)}>
        {path.includes('/') && <code>{path.slice(0, path.lastIndexOf('/') + 1)}</code>}
        <strong>{path.slice(path.lastIndexOf('/') + 1)}</strong>
      </a>
    </div>
    {reasons && <p className="radar-duplicate-reason">{reasons}</p>}
    <div className="radar-duplicate-ref">
      {(zone || role) && <span>{zone ? zoneName(zones, zone) : role ? roles[role] : ''}</span>}
      {exact.length > 0 && <Mark kind="direct" value={exact.length} label={t.hygiene.dynamic.directMentions(exact.length)} />}
      {process.length > 0 && <Mark kind="process" value={process.length} label={t.hygiene.dynamic.workingMentions(process.length)} />}
      {folders.length > 0 && <Mark kind="indirect" value={folders.length} label={t.hygiene.dynamic.directoryMentions(folders.length)} />}
      {!reasons && refs?.length === 0 && <Mark kind="direct" value={0} label={t.hygiene.text.noAnalyzedRefs} />}
    </div>
    {copy && (!file || !refs) && <p className="radar-duplicate-ref">{t.hygiene.text.cannotVerifyLocation}</p>}
  </div>;
}
