import { useRef, useState } from 'react';
import { api, mockControls } from '../../api';
import { errorMessage, usePreviewStatus } from '../../api/hooks';
import { Button, Empty, StatusDot } from '../../design/ui';
import { Failure } from '../../shared/ui';

export function PreviewerSettings() {
  const { status, error, retry } = usePreviewStatus();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [mockConflict, setMockConflict] = useState(() => mockControls?.previewConflictEnabled() ?? false);
  const setConflict = mockControls?.setPreviewConflict;

  async function setEnabled(previewer: string, enabled: boolean) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSaveError(undefined);
    try { await api.enablePreviewer({ previewer, enabled }); }
    catch (cause) { setSaveError(errorMessage(cause)); }
    finally { busy.current = false; setSaving(false); }
  }

  return <section className="settings-card settings-previewers" aria-labelledby="scene-preview-settings">
    <div className="settings-card-head"><div><h2 id="scene-preview-settings">場景預覽外掛</h2>
      <p>在本機登記外掛，再選擇要在此專案啟用的外掛。</p></div></div>
    {error && !status && <Failure error={error} retry={retry} />}
    {status && (status.previewers.length > 0 ?
      <ul className="settings-previewer-list">{status.previewers.map(({ id, enabled, description, error: descriptionError }) => <li key={id}>
        <div className="settings-previewer-heading"><h3>{description?.label ?? id}</h3>
          <label className="settings-previewer-switch"><input type="checkbox" role="switch" checked={enabled} disabled={saving}
            aria-label={`在此專案啟用${description?.label ?? id}`} onChange={event => void setEnabled(id, event.target.checked)} />在此專案啟用</label>
        </div>
        {descriptionError && <p className="settings-previewer-fix">{descriptionError}</p>}
        {description && description.requirements.length > 0 && <ul className="settings-previewer-requirements">{description.requirements.map(requirement => <li key={requirement.id}>
          <span>{requirement.label}</span>
          <StatusDot tone={requirement.ok ? 'good' : 'warm'} label={requirement.ok ? '就緒' : '需要修正'} />
          {!requirement.ok && requirement.fix && <p className="settings-previewer-fix">{requirement.fix}</p>}
        </li>)}</ul>}
      </li>)}</ul> : <Empty title="還沒有登記場景預覽外掛">
      在 <code>~/.config/repograph/tools.toml</code> 加入外掛名稱和執行檔的絕對路徑，然後重新讀取。
      <pre className="settings-example">{'[previewers.名稱]\npath = "外掛執行檔的絕對路徑"'}</pre>
      <Button onClick={retry}>重新讀取外掛</Button>
    </Empty>)}
    {status && <div className="settings-previewer-feedback">
      <p className="settings-previewer-result" role="status" title={saveError ?? (error ? errorMessage(error) : undefined)}>
        {saveError ?? (error ? errorMessage(error) : '')}</p>
      {error && <Button onClick={retry}>重新讀取外掛</Button>}
    </div>}
    {setConflict && <label className="settings-previewer-switch"><input type="checkbox" checked={mockConflict} onChange={event => {
      const enabled = event.target.checked;
      setConflict(enabled);
      setMockConflict(enabled);
    }} />示範：模擬目標檔已被修改</label>}
  </section>;
}
