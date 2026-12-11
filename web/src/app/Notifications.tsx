import { useState } from 'react';
import { Bell, Layers } from 'lucide-react';
import type { Meta, PackImpact, PackSuggestion } from '@contract';
import { api } from '../api';
import { errorMessage, useRead } from '../api/hooks';
import { Button } from '../design/ui';
import { number } from '../shared/format';
import type { ManageNotice } from '../shared/manageNotice';
import { UndoBar } from '../shared/UndoBar';
import './notifications.css';

const metrics: [keyof PackImpact, string, (count: string) => string][] = [
  ['cover_priority_changed', '封面排序', count => `${count} 個檔案的封面優先順序改變`],
  ['set_keys_changed', '分組名稱', count => `${count} 個未分組檔案改用不同的分組名稱`],
  ['set_roles_changed', '成員角色', count => `${count} 個媒體檔在素材組的角色判讀改變`],
  ['zone_changed', '換分區', count => `${count} 個檔案換分區`],
  ['kind_changed', '改判種類', count => `${count} 個檔案改判種類`],
  ['broken_refs_resolved', '連結所在檔案', count => `${count} 處失效連結可以接上`],
  ['units_added', '可追蹤項目', count => `${count} 個檔案成為可追蹤項目`],
  ['sidecar_pairs_added', '附屬檔配對', count => `${count} 個附屬檔配對到主檔`],
  ['family_pairs_added', '同系列檔案', count => `${count} 組同系列檔案歸在一起`],
  ['newly_protected', '清理保護', count => `${count} 個檔案受清理保護`],
  ['newly_excluded', '改列雜訊', count => `${count} 個檔案改列為雜訊`],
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
      const message = restoring ? `已復原：「${pack.label}」${kind === 'enable' ? '回到未啟用' : '的建議會再次顯示'}。`
        : kind === 'enable' ? `已在本專案啟用「${pack.label}」，索引已依新規則更新。` : `不再建議「${pack.label}」。`;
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
    aria-label={count ? `通知，${count} 則未處理` : '通知'} title={tip}>
    <Bell size={16} aria-hidden="true" /><span>通知</span>
    {count > 0 && <b className="sidebar-count">{count.toLocaleString()}</b>}
  </button>;
}

export function NotificationDrawer({ state }: { state: Notifications }) {
  const { packs, busy, notice, readOnly, act, clearNotice } = state;
  return <>
    <section id="notification-drawer" className="notification-drawer" popover="auto" aria-labelledby="notification-drawer-title">
      <header className="notification-head">
        <h2 id="notification-drawer-title">通知</h2>
        {packs.length > 0 && <small>{packs.length.toLocaleString()} 則</small>}
      </header>
      {packs.length ? <ul className="notification-list">
        {packs.map((pack, index) => {
          const effects = metrics.filter(([key]) => pack.impact[key].count > 0);
          const working = busy === pack.name;
          return <li key={pack.name} className="notification-item">
            <Layers size={16} aria-hidden="true" />
            <div className="notification-body">
              <p><b>建議啟用「{pack.label}」</b></p>
              <p className="notification-detail">啟用後預估：{effects.map(([key, , text]) => text(number.format(pack.impact[key].count))).join('、')}。</p>
              <details>
                <summary>查看依據</summary>
                <p>{pack.description}</p>
                {pack.evidence.length > 0 && <p>偵測到：{pack.evidence.map(item => item.path).join('、')}</p>}
                <dl>{effects.map(([key, label]) => <div key={key}><dt>{label}</dt>
                  <dd>{pack.impact[key].examples.join('、')}{pack.impact[key].count > pack.impact[key].examples.length ? ' 等' : ''}</dd></div>)}</dl>
              </details>
              <div className="notification-actions">
                <Button className="quiet" disabled={!!busy} onClick={() => void act(pack, 'dismiss')}>不再建議</Button>
                {readOnly ? <small>唯讀模式</small>
                  : <Button className={index === 0 ? 'primary' : ''} disabled={!!busy} onClick={() => void act(pack, 'enable')}>{working ? '正在套用…' : '啟用'}</Button>}
              </div>
            </div>
          </li>;
        })}
      </ul> : <p className="notification-empty">沒有新的通知</p>}
    </section>
    <UndoBar notice={notice} canJudge={false} canUndo={!busy && !!notice?.revert} undoing={!!busy}
      onDismiss={clearNotice} onUndo={() => { if (notice?.revert) void act(notice.revert.pack, notice.revert.kind, true); }} />
  </>;
}
