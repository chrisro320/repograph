import { useMemo, useState } from 'react';
import { Archive, ArrowRight, File, LockKeyhole, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { CleanupCandidate, CleanupRisk, ReviewField } from '@contract';
import { api } from '../../api';
import { useMeta, useRead } from '../../api/hooks';
import { ArrowLink, Button, Empty, Loading, Panel, PanelHeading, StatusDot } from '../../design/ui';
import { href } from '../../routes';
import { bytes, kinds, number, roles } from '../../shared/format';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { Failure } from '../../shared/ui';
import { MoveConfirm } from './Confirm';
import { Pages, Paths } from './Details';
import { freezeMove, gitStates, groupPlan, moveInput, riskOrder, risks } from './model';
import type { MoveSheet } from './model';
import { RoomFrame } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

const icons = { safe: ShieldCheck, review: TriangleAlert, protected: LockKeyhole };
function RiskGroup({ risk, items, enabled, remove, reviewFields }: {
  risk: CleanupRisk; items: CleanupCandidate[]; enabled: boolean; remove: (path: string) => void; reviewFields: ReviewField[];
}) {
  const Icon = icons[risk];
  const size = useMemo(() => items.reduce((sum, item) => sum + item.size, 0), [items]);
  return <section className="cleanup-group" data-cleanup-risk={risk} aria-label={risks[risk]}>
    <div className="cleanup-group-heading"><Icon size={19} strokeWidth={1.65} aria-hidden="true" /><h2>{risks[risk]}</h2>
      <span>{number.format(items.length)} 件{items.length > 0 && <> · {bytes(size)}</>}</span></div>
    {items.length === 0 ? <p className="cleanup-group-empty">沒有{risks[risk]}項目。</p> : <Pages items={items} label={risks[risk]}>{page =>
      <ul className="atlas-cards cleanup-cards">{page.map(item => <li className="atlas-card atlas-card-body cleanup-card" key={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-card-head"><StatusDot label={risks[risk]} tone={risk === 'safe' ? 'good' : risk === 'review' ? 'warm' : 'alert'} />
          <span className="cleanup-size" title={`${number.format(item.size)} B`}>{bytes(item.size)}</span></div>
        <a className="cleanup-card-link" href={href(['image', 'video', 'audio', 'model'].includes(item.kind) ? 'assets' : 'tree', { path: item.path })}>
          <span className="cleanup-thumb">{item.kind === 'image' || item.kind === 'video' ?
            <ContactImage path={item.path} kind={item.kind} mtime={item.sha256} w={160} /> : <File size={25} aria-hidden="true" />}</span>
          <div><h3 title={item.path.split('/').at(-1)}>{item.path.split('/').at(-1)}</h3><code className="cleanup-path" title={item.path}>{item.path}</code></div></a>
        <details className="cleanup-card-details"><summary>核對細節</summary><div className="cleanup-card-facts">
          <code className="cleanup-path">{item.path}</code>
          <p className="cleanup-meta">{kinds[item.kind]} · {item.role ? roles[item.role] : item.zone || '未分區'} · {item.git ? gitStates[item.git] : '無 Git 紀錄'}</p>
          {item.reasons.length > 0 && <p className="cleanup-protection">{protectionText(item.reasons, reviewFields)}</p>}
          {item.notes.map((note, i) => <p className="cleanup-note" key={i}>{note}</p>)}
          <Paths title="相同內容" paths={item.duplicates} /><Paths title="附屬檔" paths={item.sidecars} />
        </div></details>
        <Button className="quiet cleanup-row-action" data-cleanup="remove" disabled={!enabled} aria-label={`從清理籃移出 ${item.path}，只取消標記`}
          onClick={() => remove(item.path)}>移出籃子</Button></li>)}
      </ul>}</Pages>}
  </section>;
}

export function Basket({ session, state, lock, generation }: RoomControls) {
  const { meta } = useMeta();
  const basket = useRead('cleanupPlan', []);
  const catalog = useRead('planned', lock ? null : []);
  const plan = basket.resource.state === 'ready' ? basket.resource.data : null;
  const grouped = useMemo(() => plan && groupPlan(plan), [plan]);
  const revision = catalog.resource.state === 'ready' ? catalog.resource.data.revision : null;
  const version = plan && revision !== null ? readVersion(plan, generation, revision) : null;
  const [confirmation, confirm] = useState<{ version: string; sheet: MoveSheet } | null>(null);
  const enabled = !lock && session.canStart(version);
  const retry = () => { basket.retry(); catalog.retry(); };
  const blocked = lock ?? (!enabled || confirmation?.version !== version ? '清單或圖錄版本已更新，請重新讀取並核對。原來的清單不會送出。' : null);

  function remove(path: string) {
    if (!enabled || version === null || revision === null) return;
    void session.run('remove', version, async () => ({ kind: 'remove', result: (await api.patchAssets({ paths: [path], patch: { cleanup: null } }, revision)).item }));
  }
  function apply(reason: string, chosen: ReadonlySet<string>) {
    if (!confirmation || blocked || !session.canStart(confirmation.version)) return;
    const input = moveInput(confirmation.sheet, reason, chosen);
    if (!input.items.length) return;
    confirm(null);
    void session.run('apply', confirmation.version, async () => ({ kind: 'apply', result: await api.applyCleanup(input) }));
  }
  const panel = <Panel label="移入摘要" className="cleanup-panel"><PanelHeading kicker="執行前核對 / 07">移入摘要</PanelHeading>
    {grouped ? <><div className="cleanup-total"><span>可移入回收區</span><strong>{bytes(grouped.bytes)}</strong>
      {grouped.bytes >= 1024 && <small>{number.format(grouped.bytes)} B</small>}
      <small>{number.format(grouped.eligible)} 件素材，含 {number.format(grouped.sidecars)} 個附屬檔</small></div>
      <dl className="cleanup-counts">{riskOrder.map(risk => <div key={risk}><dt>{risks[risk]}</dt><dd>{number.format(grouped.groups[risk].length)} 件</dd></div>)}</dl>
      <Button className="primary cleanup-apply-open" data-cleanup="open-apply" disabled={!enabled || !grouped.eligible} onClick={() => {
        if (version !== null && enabled && grouped.eligible) confirm({ version, sheet: freezeMove(grouped) });
      }}><Archive size={16} aria-hidden="true" />移到回收區…<ArrowRight size={15} aria-hidden="true" /></Button>
      {!grouped.eligible && grouped.groups.protected.length > 0 && <p className="cleanup-fine">清理籃內只有受保護素材，沒有可移入的檔案。</p>}
      {!lock && catalog.resource.state !== 'ready' && (catalog.resource.state === 'error' ?
        <><p className="cleanup-fine">尚無法核對圖錄版本，已停用操作。</p><Failure error={catalog.resource.error} retry={retry} /></> : <Loading>核對圖錄版本…</Loading>)}
      <div className="cleanup-instructions"><h3>檔案會去哪裡？</h3>
        <p>清理籃只做標記。確認後，檔案與附屬檔會一起移到專案內的 <code>.repograph/trash/</code>，可從回收區還原。</p>
        <p>受保護素材不會移動。「移出籃子」只取消標記，不會刪除檔案。</p>
        <ArrowLink to={href('cleanup', { tab: 'trash' })}>查看回收區</ArrowLink></div></> : <p className="cleanup-fine">讀取清理籃後，這裡會列出可移入的檔案數與體積。</p>}
    </Panel>;
  return <RoomFrame tab="basket" lock={lock} state={state} retry={retry} panel={panel}>
    {plan && grouped ? <>{plan.items.length > 0 ? <>
      <p className="cleanup-list-caption">清理籃內共 {number.format(plan.items.length)} 件 · 依風險分組</p>
      {riskOrder.map(risk => <RiskGroup key={risk} risk={risk} items={grouped.groups[risk]} enabled={enabled} remove={remove} reviewFields={meta?.review_fields ?? []} />)}</> :
      <Empty title="清理籃是空的">在資產畫廊勾選素材並加入清理籃，這裡就會列出移動前要核對的檔案。<br /><ArrowLink to={href('assets')}>前往資產畫廊</ArrowLink></Empty>}</> :
      basket.resource.state === 'error' ? <Failure error={basket.resource.error} retry={retry} /> : <Loading>讀取清理籃…</Loading>}
    {confirmation && <MoveConfirm sheet={confirmation.sheet} blocked={blocked} close={() => confirm(null)} submit={apply}
      refresh={() => { confirm(null); retry(); }} />}
  </RoomFrame>;
}
