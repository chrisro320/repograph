import { useId, useState, useSyncExternalStore } from 'react';
import type { Meta, ProjectConfigInput } from '@contract';
import { api } from '../api';
import { errorMessage, useMeta } from '../api/hooks';
import { Button, Dialog } from '../design/ui';
import './projectConfig.css';

type Request = { reason: string; resolve: (ready: boolean) => void };

let pending: Request | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => pending;

function settle(ready: boolean) {
  const request = pending;
  pending = null;
  for (const listener of listeners) listener();
  request?.resolve(ready);
}

export function canOrganize(meta: Meta | null | undefined) {
  return !!meta && (meta.taxonomy_editable || meta.config_creatable);
}

export function ensureProjectConfig(meta: Meta | null | undefined, reason: string): Promise<boolean> {
  if (!meta || meta.taxonomy_editable) return Promise.resolve(!!meta);
  if (!meta.config_creatable || !listeners.size) return Promise.resolve(false);
  if (pending) settle(false);
  return new Promise(resolve => {
    pending = { reason, resolve };
    for (const listener of listeners) listener();
  });
}

export async function requireProjectConfig(meta: Meta | null | undefined, reason: string) {
  if (!(await ensureProjectConfig(meta, reason))) throw new Error(`還沒有專案設定檔，所以沒有${reason}。`);
}

export function ProjectConfigDialog() {
  const request = useSyncExternalStore(subscribe, snapshot);
  const { meta, refresh } = useMeta();
  const home = meta?.config_home ?? null;
  const [location, setLocation] = useState<ProjectConfigInput['location']>('data');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const chosen = home ? location : 'repo';
  const close = () => { if (!saving) { setError(''); settle(false); } };
  async function create() {
    setSaving(true);
    setError('');
    try {
      await api.createProjectConfig({ location: chosen });
      refresh();
      settle(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }
  return <Dialog title="建立專案設定檔" open={!!request} onClose={close}>
    <form className="project-config-form" aria-describedby={`${id}-why`} onSubmit={event => { event.preventDefault(); if (!saving) void create(); }}>
      <p id={`${id}-why`}>{request?.reason}需要一份專案設定檔來記住你的整理結果，例如分類與核心文件。這個專案還沒有設定檔，建立後就會繼續剛才的動作。</p>
      {home ? <fieldset className="project-config-places" disabled={saving}>
        <legend>設定檔要放在哪裡</legend>
        <label><input type="radio" name={`${id}-place`} checked={chosen === 'data'} onChange={() => setLocation('data')} />
          <span><strong>RepoGraph 資料夾（建議）</strong><small>不會寫進專案資料夾，和這個專案的清冊放在一起。</small><code title={home}>{home}</code></span></label>
        <label><input type="radio" name={`${id}-place`} checked={chosen === 'repo'} onChange={() => setLocation('repo')} />
          <span><strong>專案根目錄</strong><small>建立 repograph.toml，可以隨專案一起提交到 Git。</small><code title={meta?.repo_root}>{meta?.repo_root}/repograph.toml</code></span></label>
      </fieldset> : <p className="project-config-only">這個專案的清冊放在專案資料夾裡，所以設定檔會建立在專案根目錄：<code>{meta?.repo_root}/repograph.toml</code></p>}
      {error && <p className="project-config-error" role="alert">{error}</p>}
      <div className="project-config-actions"><Button className="quiet" disabled={saving} onClick={close}>取消</Button>
        <Button className="primary" type="submit" disabled={saving}>{saving ? '建立中…' : '建立並繼續'}</Button></div>
    </form>
  </Dialog>;
}
