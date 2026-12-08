import { useLayoutEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import type { Meta, PackImpact, PackSuggestion } from '@contract';
import { api, cachedRead } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import { number } from '../../shared/format';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';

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

export function PackSuggestions({ meta }: { meta: Meta }) {
  const [shown, setShown] = useState<PackSuggestion[]>(() => cachedRead('packSuggestions', [])?.packs ?? []);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<(ManageNotice & { revert?: Revert }) | null>(null);
  useLayoutEffect(() => {
    const latest = cachedRead('packSuggestions', []);
    if (latest) setShown(latest.packs);
  }, []);
  async function act(pack: PackSuggestion, kind: Revert['kind'], restoring = false) {
    if (busy) return;
    setBusy(pack.name);
    try {
      if (kind === 'enable') await api.choosePack(pack.name, { choice: restoring ? null : true });
      else await api.setPackSuggestion(pack.name, { dismissed: !restoring });
      setShown(list => restoring ? list.some(p => p.name === pack.name) ? list : [...list, pack] : list.filter(p => p.name !== pack.name));
      const message = restoring ? `已復原：「${pack.label}」${kind === 'enable' ? '回到未啟用' : '的建議會再次顯示'}。`
        : kind === 'enable' ? `已在本專案啟用「${pack.label}」，索引已依新規則更新。` : `之後不再建議「${pack.label}」；設定的規則包清單仍可隨時啟用。`;
      setNotice({ message, undoable: !restoring, revert: restoring ? undefined : { kind, pack } });
    } catch (failure) {
      setNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
    } finally {
      setBusy(null);
    }
  }
  const undo = <UndoBar notice={notice} canJudge={false} canUndo={!busy && !!notice?.revert} undoing={!!busy}
    onDismiss={() => setNotice(null)} onUndo={() => { if (notice?.revert) void act(notice.revert.pack, notice.revert.kind, true); }} />;
  if (!shown.length) return undo;
  return <>
    <section className="pack-suggestions" aria-label="建議啟用的規則包">
      {shown.map(pack => {
        const effects = metrics.filter(([key]) => pack.impact[key].count > 0);
        const working = busy === pack.name;
        return <article key={pack.name} className="pack-suggestion">
          <Layers size={20} aria-hidden="true" />
          <div className="pack-suggestion-body">
            <p><b>建議啟用「{pack.label}」</b><span>啟用後預估：{effects.map(([key, , text]) => text(number.format(pack.impact[key].count))).join('、')}。</span></p>
            <details>
              <summary>查看依據</summary>
              <p>{pack.description}</p>
              {pack.evidence.length > 0 && <p>偵測到：{pack.evidence.map(item => item.path).join('、')}</p>}
              <dl>{effects.map(([key, label]) => <div key={key}><dt>{label}</dt>
                <dd>{pack.impact[key].examples.join('、')}{pack.impact[key].count > pack.impact[key].examples.length ? ' 等' : ''}</dd></div>)}</dl>
              <p>只影響這台電腦上的「{meta.project_name}」，之後可在設定的規則包清單關閉。</p>
            </details>
          </div>
          <div className="pack-suggestion-actions">
            {meta.read_only ? <small>唯讀模式下不能啟用</small>
              : <Button className="primary" disabled={!!busy} onClick={() => void act(pack, 'enable')}>{working ? '正在套用…' : '啟用'}</Button>}
            <Button className="quiet" disabled={!!busy} onClick={() => void act(pack, 'dismiss')}>不再建議</Button>
          </div>
        </article>;
      })}
    </section>
    {undo}
  </>;
}
