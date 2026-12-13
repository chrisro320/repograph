import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Archive, CheckSquare, Files, LockKeyhole, Shield, ShieldCheck, Trash2 } from 'lucide-react';
import type { DuplicateGroup, ReviewField } from '@contract';
import { api } from '../../api';
import { errorMessage, useHeld, useMeta } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { bytes, number, roles } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import type { ManageNotice } from '../../shared/manageNotice';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { referenceGroups } from '../../shared/referenceGroups';
import { UndoBar } from '../../shared/UndoBar';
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
    access={access} data={shown.data} fresh={!transitioning && fresh} transitioning={transitioning} redraw={redraw} /></div>;
}

function DuplicateContent({ group, route, zones, access, data, fresh, transitioning, redraw }: EvidenceProps & {
  data: Evidence | undefined; fresh: boolean; transitioning: boolean; redraw: () => void;
}) {
  const { revision, scanVersion, writable, reviewFields } = access;
  const { meta } = useMeta();
  const { busy: repairing, enabled, deduplicate } = useRadarRepairs();
  const [choice, setChoice] = useState<string>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [actionError, setActionError] = useState('');
  const [rejections, setRejections] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [action, setAction] = useState<'add' | 'undo' | null>(null);
  const busy = useRef(false);
  const revisionToUndo = useRef<string>(undefined);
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

  const selected = duplicateSelection(group, copies, picked, keep);
  const page = paginate(group.paths, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, page.page);
  const active = writable && !!revision && fresh && !action && !repairing;
  const canAdd = active && selected.valid && selected.paths.length > 0;
  const canRecycle = active && enabled && !!keep && repair.paths.length > 0 && !selected.paths.length;

  function choose(path: string) {
    setChoice(path);
    setPicked(previous => { const next = new Set(previous); next.delete(path); return next; });
    setActionError('');
  }

  function recycle() {
    if (!canRecycle || !keep || busy.current) return;
    setNotice(null);
    setActionError('');
    void deduplicate({ hash: group.hash, keep, paths: repair.paths });
  }

  async function add() {
    if (!canAdd || !revision || busy.current) return;
    setActionError('');
    setNotice(null);
    busy.current = true;
    setAction('add');
    try {
      const { revision: saved, item } = await api.patchAssets({ paths: selected.paths, patch: { cleanup: 'to_clean' } }, revision);
      const { updated, rejected } = item;
      const names = rejected.map(({ path, reasons }) => t.hygiene.dynamic.rejection(path, protectionText(reasons, reviewFields)));
      setRejections(new Map(rejected.map(({ path, reasons }) => [path, protectionText(reasons, reviewFields)])));
      const added = updated.length > 0;
      revisionToUndo.current = added ? saved : undefined;
      setNotice({ message: t.hygiene.dynamic.duplicateUpdate(updated.length, t.hygiene.dynamic.reasonList(names)),
        undoable: added, tone: names.length ? 'error' : undefined, durationMs: names.length ? 12000 : undefined,
        queueHref: added ? href('cleanup') : undefined, queueLabel: t.hygiene.text.viewBasket });
      await prepareDuplicates(group, { scanVersion, revision: saved });
      setPicked(new Set());
      redraw();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally { busy.current = false; setAction(null); }
  }

  async function undo() {
    if (transitioning || !notice?.undoable || !writable || busy.current || repairing) return;
    busy.current = true;
    setAction('undo');
    try {
      if ((await api.planned()).revision !== revisionToUndo.current) {
        setNotice({ message: t.hygiene.text.catalogChanged, undoable: false, tone: 'error' });
        return;
      }
      const { revision: restored } = await api.undo();
      setNotice({ message: t.hygiene.text.undoRemoved, undoable: false });
      await prepareDuplicates(group, { scanVersion, revision: restored });
      redraw();
    } catch (error) {
      setNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally { busy.current = false; setAction(null); }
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
        const locked = !!copy && !repair.movable.has(path);
        return <li key={path} className="select-row" data-file-path={path} data-row-selected={checked || undefined} data-kept={kept || undefined}>
          {eligible ? <input type="checkbox" aria-label={t.hygiene.dynamic.addPath(path)} data-row-primary checked={checked}
            disabled={!fresh || !!action || repairing || (!checked && selected.paths.length >= selected.limit)} onChange={event => {
              setActionError('');
              const on = event.currentTarget.checked;
              setPicked(previous => { const next = new Set(previous); if (on) next.add(path); else next.delete(path); return next; });
            }} /> : <span aria-hidden="true" />}
          <RadarFileVisual path={path} kind={copy?.asset?.kind ?? copy?.file?.kind ?? undefined} />
          <CopyDetails path={path} copy={copy} locked={locked} zones={zones} reviewFields={reviewFields} rejection={rejections.get(path)} />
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
        <Button disabled={!canAdd} onClick={() => void add()}><Archive size={16} aria-hidden="true" />{t.hygiene.text.addBasket}</Button>
      </div>
      {actionError && <p role="alert">{actionError}</p>}
      {!action && (!fresh || !revision) && <p>{t.hygiene.text.catalogNotLoaded}</p>}
      <AccessNote meta={meta} />
      {!writable && !accessIssue(meta) && <p>{t.hygiene.text.catalogUnavailable}</p>}
      <ArrowLink to={href('cleanup')}>{t.hygiene.text.viewBasket}</ArrowLink>
    </div>
    <details className="radar-technical"><summary>{t.hygiene.text.comparisonBasis}</summary><div className="radar-hash"><b>SHA-256</b><code>{group.hash}</code></div></details>
    <UndoBar notice={notice} canUndo={!transitioning && !repairing && !!notice?.undoable && writable} canJudge={false} undoing={action === 'undo'}
      onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}

function CopyDetails({ path, copy, locked, zones, reviewFields, rejection }: {
  path: string; copy?: DuplicateCopy; locked: boolean; zones: ReadonlyMap<string, string>; reviewFields: ReviewField[]; rejection?: string;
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
      {locked && <LockKeyhole size={16} className="radar-duplicate-lock" aria-label={asset?.protect.length ? t.hygiene.text.cannotAddBasket : t.cleanup.risks.protected} />}
      {asset?.cleanup === 'to_clean' && <Archive size={16} className="radar-duplicate-in-basket" aria-label={t.hygiene.text.inBasket} />}
    </div>
    {rejection && <p className="radar-duplicate-reason" role="alert">{rejection}</p>}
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
