import { useMemo, useRef, useState } from 'react';
import { Archive, File, LockKeyhole, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { CleanupCandidate, CleanupRisk, ReviewField } from '@contract';
import { api } from '../../api';
import { useMeta, useRead } from '../../api/hooks';
import { ArrowLink, Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { bytes, kinds, number, roles } from '../../shared/format';
import { useReflow } from '../../shared/listMotion';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { evidenceShown, RefEvidence } from '../../shared/RefEvidence';
import { Failure } from '../../shared/ui';
import { Pages, Paths } from './Details';
import { gitStates, groupPlan, moveInput, pickKey, riskOrder, risks } from './model';
import { RoomFrame, useCleanupRead } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

const icons = { safe: ShieldCheck, review: TriangleAlert, protected: LockKeyhole };
const subtitles = { safe: '預先勾選。不想移動的檔案可以取消勾選。', review: '只勾選你確定想移動的檔案。', protected: '預設不移動。看過下方證據、確認風險後才勾選；移入後仍可還原。' };
function RiskGroup({ risk, items, enabled, remove, reviewFields, picked, toggle }: {
  risk: CleanupRisk; items: CleanupCandidate[]; enabled: boolean; remove: (path: string) => void; reviewFields: ReviewField[];
  picked: ReadonlySet<string>; toggle: (item: CleanupCandidate, on: boolean) => void;
}) {
  const Icon = icons[risk];
  const size = useMemo(() => items.reduce((sum, item) => sum + item.size, 0), [items]);
  const cards = useRef<HTMLUListElement>(null);
  useReflow(cards, ':scope > li');
  return <section className="cleanup-group" data-cleanup-risk={risk} aria-label={risks[risk]}>
    <div className="cleanup-group-heading"><Icon size={20} strokeWidth={1.5} aria-hidden="true" /><h2>{risks[risk]}</h2>
      <span>{number.format(items.length)} 件 · {bytes(size)}</span></div>
    <p className="cleanup-group-note">{subtitles[risk]}</p>
    <Pages items={items} label={risks[risk]}>{page =>
      <ul ref={cards} className="atlas-cards cleanup-cards">{page.map(item => <li className="atlas-card atlas-card-body cleanup-card" key={item.path} data-flip={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-card-head"><label className="cleanup-pick"><input type="checkbox" data-cleanup-pick={item.path} checked={picked.has(item.path)}
            disabled={!enabled} onChange={event => toggle(item, event.target.checked)} aria-label={`${risk === 'protected' ? '確認風險並選擇移入' : '選擇移入'} ${item.path}`} />
            {risk === 'protected' ? '確認風險後移入' : '移入回收區'}</label>
          <span className="cleanup-size" title={`${number.format(item.size)} B`}>{bytes(item.size)}</span></div>
        <a className="cleanup-card-link" href={['image', 'video', 'audio', 'model'].includes(item.kind) ? href('assets', { path: item.path, preview: 1 }) : href('tree', { path: item.path })}>
          <span className="cleanup-thumb">{item.kind === 'image' || item.kind === 'video' ?
            <ContactImage path={item.path} kind={item.kind} mtime={item.sha256} w={160} /> : <File size={24} aria-hidden="true" />}</span>
          <div><h3 title={item.path.split('/').at(-1)}>{item.path.split('/').at(-1)}</h3><code className="cleanup-path" title={item.path}>{item.path}</code></div></a>
        {(item.reasons.length > 0 || evidenceShown(item.evidence, item.reasons)) && <div className="cleanup-evidence" data-cleanup-evidence={item.path}>
          {item.reasons.length > 0 && <p className="cleanup-protection">{protectionText(item.reasons, reviewFields)}</p>}
          <RefEvidence evidence={item.evidence} reasons={item.reasons} /></div>}
        <details className="cleanup-card-details"><summary>核對細節</summary><div className="cleanup-card-facts">
          <code className="cleanup-path">{item.path}</code>
          <p className="cleanup-meta">{kinds[item.kind]} · {item.role ? roles[item.role] : item.zone || '未分區'} · {item.git ? gitStates[item.git] : '無 Git 紀錄'}</p>
          {item.notes.map((note, i) => <p className="cleanup-note" key={i}>{note}</p>)}
          <Paths title="相同內容" paths={item.duplicates} /><Paths title="附屬檔" paths={item.sidecars} />
        </div></details>
        <Button className="quiet cleanup-row-action" data-cleanup="remove" disabled={!enabled} aria-label={`從清理籃移出 ${item.path}，只取消標記`}
          onClick={() => remove(item.path)}>取消清理標記</Button></li>)}
      </ul>}</Pages>
  </section>;
}

export function Basket({ session, state, lock, generation }: RoomControls) {
  const { meta } = useMeta();
  const basket = useRead('cleanupPlan', []);
  const taxonomy = useRead('taxonomy', []);
  const hasAssets = taxonomy.resource.state !== 'ready' || taxonomy.resource.data.counts.assets.total > 0;
  const catalog = useRead('planned', lock ? null : []);
  const plan = useCleanupRead(basket.resource);
  const grouped = useMemo(() => plan && groupPlan(plan), [plan]);
  const revision = catalog.resource.state === 'ready' ? catalog.resource.data.revision : null;
  const version = basket.resource.state === 'ready' && revision !== null ? readVersion(basket.resource.data, generation, revision) : null;
  const [choices, setChoices] = useState<ReadonlyMap<string, { key: string; picked: boolean }>>(() => new Map());
  const selection = useMemo(() => {
    const items: CleanupCandidate[] = [], paths = new Set<string>();
    let bytes = 0, sidecars = 0, acknowledged = 0, breaks = 0;
    if (grouped) for (const risk of riskOrder) for (const item of grouped.groups[risk]) {
      const choice = choices.get(item.path);
      if (!(choice?.key === pickKey(item) ? choice.picked : risk === 'safe')) continue;
      items.push(item);
      paths.add(item.path);
      bytes += item.size;
      sidecars += item.sidecars.length;
      if (risk === 'protected') { acknowledged++; breaks += item.evidence.hard_total; }
    }
    return { items, paths, bytes, sidecars, acknowledged, breaks };
  }, [grouped, choices]);
  const enabled = !lock && session.canStart(version);
  const retry = () => { basket.retry(); catalog.retry(); };
  function toggle(item: CleanupCandidate, picked: boolean) {
    setChoices(previous => new Map(previous).set(item.path, { key: pickKey(item), picked }));
  }

  function remove(path: string) {
    if (!enabled || version === null || revision === null) return;
    void session.run('remove', version, async () => ({ kind: 'remove', result: (await api.patchAssets({ paths: [path], patch: { cleanup: null } }, revision)).item }));
  }
  function apply() {
    if (!enabled || version === null || !selection.items.length) return;
    const input = moveInput(selection.items);
    void session.run('apply', version, async () => ({ kind: 'apply', result: await api.applyCleanup(input) }));
  }
  function undo() {
    if (!enabled || version === null || !state.receipt) return;
    const receipt = state.receipt;
    if (receipt.kind === 'apply' && receipt.result.batch) {
      const batch = receipt.result.batch.id;
      void session.run('restore', version, async () => ({ kind: 'restore', batch, result: await api.restoreTrash({ batch_id: batch }) }));
    } else if (receipt.kind === 'remove' && receipt.result.updated.length && revision !== null) {
      const paths = receipt.result.updated;
      void session.run('relabel', version, async () => ({ kind: 'relabel', result: (await api.patchAssets({ paths, patch: { cleanup: 'to_clean' } }, revision)).item }));
    }
  }
  const panel = <Panel label="清理籃摘要" className="cleanup-panel"><PanelHeading kicker="清理籃">選取摘要</PanelHeading>
    {grouped && <><div className="cleanup-total">
      <span>本次會移入</span><strong>{number.format(selection.items.length)} 件</strong>
      <small>{bytes(selection.bytes)}{selection.sidecars > 0 && ` · 另含 ${number.format(selection.sidecars)} 個附屬檔`}</small>
    </div><dl className="cleanup-counts">{riskOrder.map(risk => <div key={risk}><dt>{risks[risk]}</dt><dd>{number.format(grouped.groups[risk].length)} 件</dd></div>)}</dl></>}
    {catalog.resource.state === 'error' && !lock && <Failure error={catalog.resource.error} retry={retry} />}
    <div className="cleanup-instructions"><h3>檔案會去哪裡？</h3>
      <p>移到回收區不會永久刪除。移錯可以馬上復原，或稍後到回收區把檔案放回原處。</p>
      <p>「取消清理標記」只會移出清理籃，檔案仍在原處。</p>
      <ArrowLink to={href('cleanup', { tab: 'trash' })}>到回收區找回檔案</ArrowLink>
    </div>
  </Panel>;
  const action = plan && plan.items.length > 0 && <div className="cleanup-action-bar">
    <div><strong>本次選取 {number.format(selection.items.length)} 件 · {bytes(selection.bytes)}</strong>
      <p>清理籃共有 {number.format(plan.items.length)} 件。沒勾選的檔案留在原處。{selection.acknowledged > 0 &&
        `其中 ${number.format(selection.acknowledged)} 件受保護，${selection.breaks > 0 ? `移走會讓 ${number.format(selection.breaks)} 處正式引用失效` : '沒有正式引用'}。`}</p></div>
    <Button className="primary" data-cleanup="apply" disabled={!enabled || !selection.items.length} onClick={apply}>
      <Archive size={16} aria-hidden="true" />移到回收區
    </Button>
  </div>;
  return <RoomFrame tab="basket" lock={lock} state={state} retry={retry} panel={panel} onUndo={enabled ? undo : undefined} action={action}>
    {plan && grouped ? <>{plan.items.length > 0 ? <>
      {riskOrder.map(risk => grouped.groups[risk].length > 0 && <RiskGroup key={risk} risk={risk} items={grouped.groups[risk]}
        enabled={enabled} remove={remove} reviewFields={meta?.review_fields ?? []} picked={selection.paths} toggle={toggle} />)}</> :
      hasAssets ? <Empty title="清理籃是空的">在健檢報告的重複檔案或孤立素材、專案結構的檔案詳情、尚未提交的新圖片，或在資產畫廊勾選素材，都可以加入清理籃；這裡會列出移動前要核對的檔案。<br />
        <ArrowLink to={href('hygiene', { section: 'duplicates' })}>查看重複檔案</ArrowLink><ArrowLink to={href('hygiene', { section: 'orphans' })}>查看孤立素材</ArrowLink><ArrowLink to={href('assets')}>前往資產畫廊</ArrowLink></Empty>
      : <Empty title="清理籃是空的">清理籃只收圖片、影音與 3D 素材；這個專案目前沒有這類檔案，所以不會有要清理的項目。</Empty>}</> :
      basket.resource.state === 'error' ? <Failure error={basket.resource.error} retry={retry} /> : <Skeleton variant="rows" thumb count={5} label="讀取清理籃…" />}
  </RoomFrame>;
}
