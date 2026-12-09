import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Archive, Files, LockKeyhole } from 'lucide-react';
import type { DuplicateGroup, ReviewField } from '@contract';
import { api } from '../../api';
import { errorMessage, useHeld, useMeta } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { bytes, number, roles } from '../../shared/format';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import type { ManageNotice } from '../../shared/manageNotice';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { UndoBar } from '../../shared/UndoBar';
import { zoneName } from '../../shared/zones';
import { duplicateSelection, duplicateThumb, prepareDuplicates, preparedDuplicates, suggestedCopy } from './duplicateData';
import type { DuplicateContext, DuplicateCopy, Evidence } from './duplicateData';
import { DetailHeading, exactBytes } from './evidence';
import { DETAIL_SIZE, paginate } from './model';
import { Pager } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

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
  const shown = held.state === 'ready' ? held.data : requested;
  const transitioning = shown.group.hash !== group.hash;
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, held.state === 'ready' ? shown.group.hash : undefined, shown.position);
  return <div ref={held.state === 'ready' ? content : undefined}><DuplicateContent key={shown.group.hash} group={shown.group} route={shown.route} zones={zones}
    access={access} data={shown.data} fresh={!transitioning && fresh} transitioning={transitioning} redraw={redraw} /></div>;
}

function DuplicateContent({ group, route, zones, access, data, fresh, transitioning, redraw }: EvidenceProps & {
  data: Evidence | undefined; fresh: boolean; transitioning: boolean; redraw: () => void;
}) {
  const { revision, scanVersion, writable, reviewFields } = access;
  const { meta } = useMeta();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [actionError, setActionError] = useState('');
  const [rejections, setRejections] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [action, setAction] = useState<'add' | 'undo' | null>(null);
  const busy = useRef(false);
  const revisionToUndo = useRef<string>(undefined);
  const { copies, cover } = data ?? {};
  const keep = useMemo(() => copies && suggestedCopy(copies), [copies]);
  const comparison = useMemo(() => {
    if (!copies) return [];
    const images = [];
    for (const { asset } of copies.values()) {
      if (asset?.kind !== 'image') continue;
      const image = assetComparisonImage(asset);
      image.name = asset.path;
      if (asset.path === keep) { image.label = '建議保留'; images.unshift(image); }
      else images.push(image);
    }
    return images;
  }, [copies, keep]);

  const selected = duplicateSelection(group, copies, picked);
  const page = paginate(group.paths, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, page.page, page.page);
  const canAdd = writable && !!revision && fresh && !action;
  const selectedBytes = group.size * selected.paths.length;

  async function add() {
    if (!canAdd || !revision || busy.current) return;
    if (!selected.paths.length) {
      setActionError('請選取副本。');
      list.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')?.focus();
      return;
    }
    setActionError('');
    setNotice(null);
    busy.current = true;
    setAction('add');
    try {
      const { revision: saved, item } = await api.patchAssets({ paths: selected.paths, patch: { cleanup: 'to_clean' } }, revision);
      const { updated, rejected } = item;
      const names = rejected.map(({ path, reasons }) => `「${path}」：${protectionText(reasons, reviewFields)}`);
      setRejections(new Map(rejected.map(({ path, reasons }) => [path, protectionText(reasons, reviewFields)])));
      const added = updated.length > 0;
      revisionToUndo.current = added ? saved : undefined;
      setNotice({ message: `${added ? `已加入清理籃：${number.format(updated.length)} 份。` : ''}${names.length ? `未加入 ${names.join('；')}` : ''}`,
        undoable: added, tone: names.length ? 'error' : undefined, durationMs: names.length ? 12000 : undefined,
        queueHref: added ? href('cleanup') : undefined, queueLabel: '查看清理籃' });
      await prepareDuplicates(group, { scanVersion, revision: saved });
      setPicked(new Set());
      redraw();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally { busy.current = false; setAction(null); }
  }

  async function undo() {
    if (transitioning || !notice?.undoable || !writable || busy.current) return;
    busy.current = true;
    setAction('undo');
    try {
      if ((await api.planned()).revision !== revisionToUndo.current) {
        setNotice({ message: '清冊已變更，未復原這次操作。', undoable: false, tone: 'error' });
        return;
      }
      const { revision: restored } = await api.undo();
      setNotice({ message: '已復原，檔案已從清理籃移出。', undoable: false });
      await prepareDuplicates(group, { scanVersion, revision: restored });
      redraw();
    } catch (error) {
      setNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally { busy.current = false; setAction(null); }
  }

  return <div className="radar-duplicates">
    <PanelHeading kicker="重複檔案">同一份內容，{number.format(group.paths.length)} 個位置</PanelHeading>
    <div className="radar-duplicate-summary">
      <div className="radar-duplicate-thumb" role="img" aria-label={cover ? `代表縮圖：${cover.name}` : data ? '沒有可顯示的縮圖' : '代表縮圖準備中'}>
        {cover?.kind === 'image' || cover?.kind === 'video'
          ? <ContactImage path={cover.path} kind={cover.kind} mtime={cover.mtime} w={duplicateThumb} eager /> : <Files size={24} aria-hidden="true" />}
      </div>
      <div className="radar-duplicate-measures">
        <div>每份大小 <strong title={exactBytes(group.size)}>{bytes(group.size)}</strong></div>
        <div>重複占用 <strong title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></div>
        {comparison.length >= 2 && <ComparisonTrigger items={comparison} className="quiet" />}
      </div>
    </div>
    <DetailHeading count={`${number.format(page.total)} 份`}>各份檔案</DetailHeading>
    {!data && <Skeleton variant="rows" count={3} label="讀取重複檔案明細…" />}
    <ol ref={list} className="radar-duplicate-copies" start={page.start + 1} data-radar-copies>
      {page.items.map(path => {
        const copy = copies?.get(path);
        const checked = picked.has(path) && selected.eligible.has(path);
        const eligible = selected.eligible.has(path);
        return <li key={path} className="select-row" data-row-selected={checked || undefined}>
          {eligible ? <input type="checkbox" aria-label={`加入清理籃：${path}`} data-row-primary checked={checked}
            disabled={!fresh || !!action} onChange={event => {
              setActionError('');
              const on = event.currentTarget.checked;
              setPicked(previous => { const next = new Set(previous); if (on) next.add(path); else next.delete(path); return next; });
            }} /> : copy?.asset?.protect.length || (!copy?.asset && (copy?.file?.role === 'canonical' || copy?.file?.role === 'production' || copy?.file?.role === 'code'))
            ? <LockKeyhole className="radar-duplicate-lock" aria-label="不能加入清理籃" size={16} /> : <span aria-hidden="true" />}
          <CopyDetails path={path} copy={copy} keep={path === keep} zones={zones} reviewFields={reviewFields} rejection={rejections.get(path)} />
        </li>;
      })}
    </ol>
    <Pager {...page} label="重複路徑分頁" link={detailPage => radarHref(route, { detailPage })} />
    <div className="radar-duplicate-actions">
      <div className="radar-duplicate-action-line">
        <div aria-live="polite" aria-atomic="true"><span>已選 {number.format(selected.paths.length)} 份</span>
          <strong title={exactBytes(selectedBytes)}>{bytes(selectedBytes)}</strong></div>
        {selected.paths.length === group.paths.length && selected.paths.length > 0 && <p>將移入全部副本</p>}
        <Button className="primary" disabled={!canAdd} onClick={() => void add()}><Archive size={16} aria-hidden="true" />加入清理籃</Button>
      </div>
      {actionError && <p role="alert">{actionError}</p>}
      {!action && (!fresh || !revision) && <p>清冊尚未載入。</p>}
      <AccessNote meta={meta} />
      {!writable && !accessIssue(meta) && <p>無法讀取清冊狀態。</p>}
      <ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink>
    </div>
    <details className="radar-technical"><summary>查看比對依據</summary><div className="radar-hash"><b>SHA-256</b><code>{group.hash}</code></div></details>
    <UndoBar notice={notice} canUndo={!transitioning && !!notice?.undoable && writable} canJudge={false} undoing={action === 'undo'}
      onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}

function CopyDetails({ path, copy, keep, zones, reviewFields, rejection }: {
  path: string; copy?: DuplicateCopy; keep: boolean; zones: ReadonlyMap<string, string>; reviewFields: ReviewField[]; rejection?: string;
}) {
  const { asset, file, refs } = copy ?? {};
  const role = file?.role;
  const zone = asset?.zone ?? file?.zone;
  let exact = 0, folders = 0;
  for (const ref of refs ?? []) {
    if (ref.match === 'exact') exact++;
    else if (ref.match === 'via_dir') folders++;
  }
  const protectedZone = role === 'canonical' || role === 'production' || role === 'code';
  const protections = asset?.protect ?? [];
  const used = protections.includes('used');
  const reasons = [
    used ? '正式內容直接引用這個檔案或附屬檔' : '',
    protectionText(used ? protections.filter(reason => reason !== 'used') : protections, reviewFields),
    !asset && protectedZone ? `位於${roles[role]}` : '',
  ].filter(Boolean).join('；');
  return <div className="radar-duplicate-location">
    <div className="radar-duplicate-location-head">
      <strong>{zone ? zoneName(zones, zone) : role ? roles[role] : path.split('/').at(-1)}</strong>
      {keep && <span className="radar-duplicate-keep">建議保留</span>}
      {asset?.cleanup === 'to_clean' && <span className="radar-duplicate-in-basket">已在清理籃</span>}
    </div>
    <a className="radar-file-link" href={href('tree', { path, noise: file?.noise ? 1 : null })} title={`開啟 ${path} 的位置和引用`}><code>{path}</code></a>
    {rejection && <p className="radar-duplicate-reason" role="alert">{rejection}</p>}
    {reasons && <p className="radar-duplicate-reason">{reasons}</p>}
    {exact + folders > 0 && <p className="radar-duplicate-ref">{[
      exact ? `直接提及 ${number.format(exact)} 筆` : '', folders ? `資料夾提及 ${number.format(folders)} 筆` : '',
    ].filter(Boolean).join(' · ')}</p>}
    {copy && !asset && (file ? !reasons : true) && <p className="radar-duplicate-ref">{file ? '無法確認為可清理的素材。' : '無法核對位置。'}</p>}
    {asset && !reasons && !exact && !folders && <p className="radar-duplicate-ref">已分析來源未找到引用。</p>}
  </div>;
}
