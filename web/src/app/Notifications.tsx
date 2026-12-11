import { useState } from 'react';
import { Bell, Layers } from 'lucide-react';
import type { Meta, PackImpact, PackSuggestion } from '@contract';
import { api } from '../api';
import { errorMessage, useRead } from '../api/hooks';
import { Button } from '../design/ui';
import { number, t } from '../i18n';
import type { ManageNotice } from '../shared/manageNotice';
import { UndoBar } from '../shared/UndoBar';
import './notifications.css';

const metrics: [keyof PackImpact, string, (count: number) => string][] = [
  ['cover_priority_changed', t.app.notifications.metrics.cover.label, t.app.notifications.metrics.cover.text],
  ['set_keys_changed', t.app.notifications.metrics.keys.label, t.app.notifications.metrics.keys.text],
  ['set_roles_changed', t.app.notifications.metrics.roles.label, t.app.notifications.metrics.roles.text],
  ['zone_changed', t.app.notifications.metrics.zone.label, t.app.notifications.metrics.zone.text],
  ['kind_changed', t.app.notifications.metrics.kind.label, t.app.notifications.metrics.kind.text],
  ['broken_refs_resolved', t.app.notifications.metrics.broken.label, t.app.notifications.metrics.broken.text],
  ['units_added', t.app.notifications.metrics.units.label, t.app.notifications.metrics.units.text],
  ['sidecar_pairs_added', t.app.notifications.metrics.sidecar.label, t.app.notifications.metrics.sidecar.text],
  ['family_pairs_added', t.app.notifications.metrics.family.label, t.app.notifications.metrics.family.text],
  ['newly_protected', t.app.notifications.metrics.protected.label, t.app.notifications.metrics.protected.text],
  ['newly_excluded', t.app.notifications.metrics.excluded.label, t.app.notifications.metrics.excluded.text],
];

type Revert = { kind: 'enable' | 'dismiss'; pack: PackSuggestion };

export function useNotifications(meta: Meta | null) {
  const root = meta?.repo_root ?? '';
  const read = useRead('packSuggestions', meta ? [] : null);
  const [hidden, setHidden] = useState<{ root: string; names: ReadonlySet<string> }>({ root, names: new Set() });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<(ManageNotice & { revert?: Revert }) | null>(null);
  const names = hidden.root === root ? hidden.names : new Set<string>();
  const packs = read.resource.state === 'ready' ? read.resource.data.packs.filter(pack => !names.has(pack.name)) : [];

  async function act(pack: PackSuggestion, kind: Revert['kind'], restoring = false) {
    if (busy) return;
    setBusy(pack.name);
    try {
      if (kind === 'enable') await api.choosePack(pack.name, { choice: restoring ? null : true });
      else await api.setPackSuggestion(pack.name, { dismissed: !restoring });
      setHidden(current => {
        const next = new Set(current.root === root ? current.names : []);
        if (restoring) next.delete(pack.name);
        else next.add(pack.name);
        return { root, names: next };
      });
      const message = restoring ? kind === 'enable' ? t.app.notifications.restoredEnable(pack.label) : t.app.notifications.restoredDismiss(pack.label)
        : kind === 'enable' ? t.app.notifications.enabled(pack.label) : t.app.notifications.dismissed(pack.label);
      setNotice({ message, undoable: !restoring, revert: restoring ? undefined : { kind, pack } });
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  return { packs, busy, notice, readOnly: meta?.read_only ?? true, act, clearNotice: () => setNotice(null) };
}

export type Notifications = ReturnType<typeof useNotifications>;

export function NotificationTrigger({ count, tip }: { count: number; tip?: string }) {
  return <button type="button" className="sidebar-link select-row notification-trigger" popoverTarget="notification-drawer"
    aria-label={count ? t.app.notifications.unread(count) : t.app.notifications.title} title={tip}>
    <Bell size={16} aria-hidden="true" /><span>{t.app.notifications.title}</span>
    {count > 0 && <b className="sidebar-count">{number.format(count)}</b>}
  </button>;
}

export function NotificationDrawer({ state }: { state: Notifications }) {
  const { packs, busy, notice, readOnly, act, clearNotice } = state;
  return <>
    <section id="notification-drawer" className="notification-drawer" popover="auto" aria-labelledby="notification-drawer-title">
      <header className="notification-head">
        <h2 id="notification-drawer-title">{t.app.notifications.title}</h2>
        {packs.length > 0 && <small>{t.app.notifications.total(packs.length)}</small>}
      </header>
      {packs.length ? <ul className="notification-list">
        {packs.map((pack, index) => {
          const effects = metrics.filter(([key]) => pack.impact[key].count > 0);
          const working = busy === pack.name;
          return <li key={pack.name} className="notification-item">
            <Layers size={16} aria-hidden="true" />
            <div className="notification-body">
              <p><b>{t.app.notifications.recommend(pack.label)}</b></p>
              <p className="notification-detail">{t.app.notifications.estimate(t.app.notifications.list(effects.map(([key, , text]) => text(pack.impact[key].count))))}</p>
              <details>
                <summary>{t.app.notifications.evidence}</summary>
                <p>{pack.description}</p>
                {pack.evidence.length > 0 && <p>{t.app.notifications.detected(t.app.notifications.list(pack.evidence.map(item => item.path)))}</p>}
                <dl>{effects.map(([key, label]) => <div key={key}><dt>{label}</dt>
                  <dd>{pack.impact[key].count > pack.impact[key].examples.length ? t.app.notifications.moreExamples(t.app.notifications.list(pack.impact[key].examples)) : t.app.notifications.list(pack.impact[key].examples)}</dd></div>)}</dl>
              </details>
              <div className="notification-actions">
                <Button className="quiet" disabled={!!busy} onClick={() => void act(pack, 'dismiss')}>{t.app.notifications.dismiss}</Button>
                {readOnly ? <small>{t.app.notifications.readOnly}</small>
                  : <Button className={index === 0 ? 'primary' : ''} disabled={!!busy} onClick={() => void act(pack, 'enable')}>{working ? t.app.notifications.applying : t.app.notifications.enable}</Button>}
              </div>
            </div>
          </li>;
        })}
      </ul> : <p className="notification-empty">{t.app.notifications.empty}</p>}
    </section>
    <UndoBar notice={notice} canJudge={false} canUndo={!busy && !!notice?.revert} undoing={!!busy}
      onDismiss={clearNotice} onUndo={() => { if (notice?.revert) void act(notice.revert.pack, notice.revert.kind, true); }} />
  </>;
}
