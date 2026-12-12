import { useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, File, LockKeyhole, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { CleanupCandidate, CleanupRisk, ReviewField } from '@contract';
import { api } from '../../api';
import { useMeta, useRead } from '../../api/hooks';
import { ArrowLink, Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { t } from '../../i18n';
import { href } from '../../routes';
import { bytes, kinds, number, roles } from '../../shared/format';
import { useReflow } from '../../shared/listMotion';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { evidenceShown, RefEvidence } from '../../shared/RefEvidence';
import { Failure } from '../../shared/ui';
import { Pages, Paths } from './Details';
import { gitStates, groupPlan, moveInput, pickKey, riskOrder, risks } from './model';
import { CleanupRowAction, RoomFrame, useCleanupRead } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

const icons = { safe: ShieldCheck, review: TriangleAlert, protected: LockKeyhole };
function RiskGroup({ risk, items, enabled, current, remove, reviewFields, picked, toggle }: {
  risk: CleanupRisk; items: CleanupCandidate[]; enabled: boolean; current: boolean; remove: (path: string) => void; reviewFields: ReviewField[];
  picked: ReadonlySet<string>; toggle: (item: CleanupCandidate, on: boolean) => void;
}) {
  const Icon = icons[risk];
  const size = useMemo(() => items.reduce((sum, item) => sum + item.size, 0), [items]);
  const cards = useRef<HTMLUListElement>(null);
  useReflow(cards, ':scope > li');
  return <section className="cleanup-group" data-cleanup-risk={risk} aria-label={risks[risk]}>
    <div className="cleanup-group-heading"><Icon size={20} strokeWidth={1.5} aria-hidden="true" /><h2>{risks[risk]}</h2>
      <span>{t.cleanup.basketView.itemSize(items.length, bytes(size))}</span></div>
    {risk === 'protected' && <p className="cleanup-group-note">{t.cleanup.basketView.confirmRisk}</p>}
    <Pages items={items} label={risks[risk]}>{page =>
      <ul ref={cards} className="atlas-cards cleanup-cards">{page.map(item => <li className="atlas-card atlas-card-body cleanup-card" key={item.path} data-flip={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-card-head"><label className="cleanup-pick"><input type="checkbox" data-cleanup-pick={item.path} checked={picked.has(item.path)}
            disabled={!enabled} onChange={event => toggle(item, event.target.checked)} aria-label={risk === 'protected' ? t.cleanup.basketView.pickProtected(item.path) : t.cleanup.basketView.pick(item.path)} />
            {risk === 'protected' ? t.cleanup.basketView.moveProtected : t.cleanup.basketView.moveIn}</label>
          <span className="cleanup-size" title={`${number.format(item.size)} B`}>{bytes(item.size)}</span></div>
        <a className="cleanup-card-link" data-file-path={current ? item.path : undefined} data-copy-path={current ? undefined : item.path}
          href={['image', 'video', 'audio', 'model'].includes(item.kind) ? href('assets', { path: item.path, preview: 1 }) : href('tree', { path: item.path })}>
          <span className="cleanup-thumb">{item.kind === 'image' || item.kind === 'video' ?
            <ContactImage path={item.path} kind={item.kind} mtime={item.sha256} w={160} /> : <File size={24} aria-hidden="true" />}</span>
          <div><h3 title={item.path.split('/').at(-1)}>{item.path.split('/').at(-1)}</h3><code className="cleanup-path" title={item.path}>{item.path}</code></div></a>
        {(item.reasons.length > 0 || evidenceShown(item.evidence, item.reasons)) && <div className="cleanup-evidence" data-cleanup-evidence={item.path}>
          {item.reasons.length > 0 && <p className="cleanup-protection">{protectionText(item.reasons, reviewFields)}</p>}
          <RefEvidence evidence={item.evidence} reasons={item.reasons} /></div>}
        <details className="cleanup-card-details"><summary>{t.cleanup.basketView.details}</summary><div className="cleanup-card-facts">
          <code className="cleanup-path" data-file-path={current ? item.path : undefined} data-copy-path={current ? undefined : item.path} tabIndex={0}>{item.path}</code>
          <p className="cleanup-meta">{kinds[item.kind]} · {item.role ? roles[item.role] : item.zone || t.cleanup.basketView.unzoned} · {item.git ? gitStates[item.git] : t.cleanup.basketView.noGit}</p>
          {item.notes.map((note, i) => <p className="cleanup-note" key={i}>{note}</p>)}
          <Paths title={t.cleanup.basketView.duplicates} paths={item.duplicates} current={current} /><Paths title={t.cleanup.sidecars} paths={item.sidecars} current={current} />
        </div></details>
        <CleanupRowAction disabled={!enabled} label={t.cleanup.rowActions(item.path.split('/').at(-1) ?? '')}>
          <Button className="quiet" data-cleanup="remove" aria-label={t.cleanup.basketView.removePath(item.path)} onClick={() => remove(item.path)}>{t.cleanup.removeMark}</Button>
        </CleanupRowAction></li>)}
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
  const current = basket.resource.state === 'ready' && !basket.fetching && !state.pending && (version === null || state.consumed !== version);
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
  const panel = <Panel label={t.cleanup.basketView.summary} className="cleanup-panel"><PanelHeading kicker={t.cleanup.basket}>{t.cleanup.basketView.selectionSummary}</PanelHeading>
    {grouped && <><div className="cleanup-total">
      <span>{t.cleanup.basketView.moving}</span><strong data-empty={selection.items.length === 0 ? '' : undefined}>{t.cleanup.items(selection.items.length)}</strong>
      <small>{bytes(selection.bytes)}{selection.sidecars > 0 && t.cleanup.basketView.extraSidecars(selection.sidecars)}</small>
    </div><dl className="cleanup-counts">{riskOrder.map(risk => <div key={risk}><dt>{risks[risk]}</dt><dd data-empty={grouped.groups[risk].length === 0 ? '' : undefined}>{t.cleanup.items(grouped.groups[risk].length)}</dd></div>)}</dl></>}
    {catalog.resource.state === 'error' && !lock && <Failure error={catalog.resource.error} retry={retry} />}
    <div className="cleanup-instructions">
      <ArrowLink to={href('cleanup', { tab: 'trash' })}>{t.cleanup.basketView.findInTrash}</ArrowLink>
    </div>
  </Panel>;
  const action = plan && plan.items.length > 0 && <div className="cleanup-action-bar">
    <div><strong>{t.cleanup.basketView.selected(selection.items.length, bytes(selection.bytes))}</strong>
      {selection.acknowledged > 0 && <p>{t.cleanup.basketView.protectedCount(selection.acknowledged, selection.breaks > 0 ? t.cleanup.basketView.affectedRefs(selection.breaks) : t.cleanup.basketView.noRefs)}</p>}</div>
    <Button className="primary" data-cleanup="apply" disabled={!enabled || !selection.items.length} onClick={apply}>
      <Archive size={16} aria-hidden="true" />{t.cleanup.moveToTrash}
    </Button>
  </div>;
  return <RoomFrame tab="basket" status={plan ? t.cleanup.basketView.status(plan.items.length) : t.cleanup.basket} lock={lock} state={state} retry={retry} panel={panel} onUndo={enabled ? undo : undefined} action={action}>
    {plan && grouped ? <>{plan.items.length > 0 ? <>
      {riskOrder.map(risk => grouped.groups[risk].length > 0 && <RiskGroup key={risk} risk={risk} items={grouped.groups[risk]}
        enabled={enabled} current={current} remove={remove} reviewFields={meta?.review_fields ?? []} picked={selection.paths} toggle={toggle} />)}</> :
      hasAssets ? <Empty page icon={ArchiveRestore} title={t.cleanup.basketView.empty} action={<><ArrowLink to={href('hygiene', { section: 'duplicates' })}>{t.cleanup.basketView.viewDuplicates}</ArrowLink>
        <ArrowLink to={href('hygiene', { section: 'orphans' })}>{t.cleanup.basketView.viewOrphans}</ArrowLink><ArrowLink to={href('assets')}>{t.cleanup.basketView.gallery}</ArrowLink></>} />
      : <Empty page icon={ArchiveRestore} title={t.cleanup.basketView.empty}>{t.cleanup.basketView.noAssets}</Empty>}</> :
      basket.resource.state === 'error' ? <Failure error={basket.resource.error} retry={retry} /> : <Skeleton variant="rows" thumb count={5} label={t.cleanup.basketView.loading} />}
  </RoomFrame>;
}
