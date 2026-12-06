import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Archive, Files, LockKeyhole } from 'lucide-react';
import type { DuplicateGroup, ReviewField } from '@contract';
import { api } from '../../api';
import { errorMessage, useHeld } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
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
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<ManageNotice | null>(null);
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
  const canEdit = writable && !!revision && fresh && !action;
  const canAdd = canEdit && selected.valid && selected.paths.length > 0;

  async function add() {
    if (!canAdd || !revision || busy.current) return;
    busy.current = true;
    setAction('add');
    try {
      const { revision: saved, item } = await api.patchAssets({ paths: selected.paths, patch: { cleanup: 'to_clean' } }, revision);
      const { updated, rejected } = item;
      const names = rejected.map(({ path, reasons }) => `「${path}」：${protectionText(reasons, reviewFields)}`);
      const added = updated.length > 0;
      revisionToUndo.current = added ? saved : undefined;
      setNotice({ message: `${added ? `已加入清理籃：${number.format(updated.length)} 份。` : ''}${names.length ? `未加入 ${names.join('；')}` : ''}`,
        undoable: added, tone: names.length ? 'error' : undefined, durationMs: names.length ? 12000 : undefined,
        queueHref: added ? href('cleanup') : undefined, queueLabel: '查看清理籃' });
      await prepareDuplicates(group, { scanVersion, revision: saved });
      setPicked(new Set());
      redraw();
    } catch (error) {
      setNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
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
          ? <ContactImage path={cover.path} kind={cover.kind} mtime={cover.mtime} w={duplicateThumb} eager /> : <Files size={25} aria-hidden="true" />}
      </div>
      <div className="radar-duplicate-measures">
        <div>每份大小 <strong title={exactBytes(group.size)}>{bytes(group.size)}</strong></div>
        <div>重複占用 <strong title={exactBytes(group.wasted)}>{bytes(group.wasted)}</strong></div>
        {comparison.length >= 2 && <ComparisonTrigger items={comparison} className="quiet" />}
      </div>
    </div>
    <DetailHeading count={`${number.format(page.total)} 份`}>各份檔案</DetailHeading>
    {data ? <p className="radar-duplicate-tip">{keep ? '優先保留有明確用途的檔案，再勾選要清理的副本。' : '沒有足夠依據建議保留哪一份，請先核對各位置。'}</p>
      : <Skeleton variant="rows" count={3} label="讀取重複檔案明細…" />}
    <ol ref={list} className="radar-duplicate-copies" start={page.start + 1} data-radar-copies>
      {page.items.map(path => {
        const copy = copies?.get(path);
        const checked = picked.has(path) && selected.eligible.has(path);
        const eligible = selected.eligible.has(path);
        return <li key={path} className="select-row" data-row-selected={checked || undefined}>
          {eligible ? <input type="checkbox" aria-label={`加入清理籃：${path}`} data-row-primary checked={checked}
            disabled={!canEdit || (!checked && selected.paths.length >= selected.limit)} onChange={event => {
              const on = event.currentTarget.checked;
              setPicked(previous => { const next = new Set(previous); if (on) next.add(path); else next.delete(path); return next; });
            }} /> : copy?.asset?.protect.length || (!copy?.asset && (copy?.file?.role === 'canonical' || copy?.file?.role === 'production' || copy?.file?.role === 'code'))
            ? <LockKeyhole className="radar-duplicate-lock" aria-label="不能加入清理籃" size={16} /> : <span aria-hidden="true" />}
          <CopyDetails path={path} copy={copy} keep={path === keep} zones={zones} reviewFields={reviewFields} />
        </li>;
      })}
    </ol>
    <Pager {...page} label="重複路徑分頁" link={detailPage => radarHref(route, { detailPage })} />
    <div className="radar-duplicate-actions">
      <div className="radar-duplicate-action-line">
        <div aria-live="polite" aria-atomic="true"><span>清除 {number.format(selected.paths.length)} 份可回收</span>
          <strong title={exactBytes(selected.bytes)}>{bytes(selected.bytes)}</strong></div>
        <Button className="primary" aria-disabled={!canAdd} onClick={() => void add()}><Archive size={15} aria-hidden="true" />加入清理籃</Button>
      </div>
      <p>{selected.valid ? '只計選取的副本，不含附屬檔。永久清除後才會釋出空間。' : '至少留一份在清理籃之外，請取消勾選。'}</p>
      {writable && selected.valid && selected.eligible.size > selected.limit && <p>至少留一份在清理籃之外。</p>}
      {!writable && <p>目前無法寫入清冊。</p>}
      <ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink>
    </div>
    <details className="radar-technical"><summary>查看比對依據</summary><div className="radar-hash"><b>SHA-256</b><code>{group.hash}</code></div></details>
    <UndoBar notice={notice} canUndo={!transitioning && !!notice?.undoable && writable} canJudge={false} undoing={action === 'undo'}
      onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}

function CopyDetails({ path, copy, keep, zones, reviewFields }: {
  path: string; copy?: DuplicateCopy; keep: boolean; zones: ReadonlyMap<string, string>; reviewFields: ReviewField[];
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
    {reasons && <p className="radar-duplicate-reason">{reasons}</p>}
    {exact + folders > 0 && <p className="radar-duplicate-ref">{[
      exact ? `直接提及 ${number.format(exact)} 筆` : '', folders ? `資料夾提及 ${number.format(folders)} 筆` : '',
    ].filter(Boolean).join(' · ')}</p>}
    {copy && !asset && (file ? !reasons : true) && <p className="radar-duplicate-ref">{file ? '無法確認為可清理的素材。' : '無法核對這個位置，不加入清理籃。'}</p>}
    {asset && !reasons && !exact && !folders && <p className="radar-duplicate-ref">已分析來源未找到引用。</p>}
  </div>;
}
