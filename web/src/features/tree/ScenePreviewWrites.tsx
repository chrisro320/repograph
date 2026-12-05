import { useId, useState } from 'react';
import type { PreviewSession, PreviewWriteResult } from '@contract';
import { RequestError } from '../../api';
import { useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { fileName, latestUndoablePreviewSwap, previewApplyAction, previewWriteText } from './scenePreviewState';
import type { PreviewWriteIntent } from './scenePreviewState';
import { previewError } from './useTreePreview';

export interface ScenePreviewWriteControls {
  readOnly: boolean;
  pendingWrite: PreviewWriteIntent['type'] | null;
  changing: boolean;
  onWrite: (command: PreviewWriteIntent) => Promise<PreviewWriteResult | undefined>;
}

interface WriteFeedback { done?: string; written?: string | null; warning?: string | null; error?: string; restoredTrial?: number }

export function ScenePreviewWrites({ session, active, readOnly: projectReadOnly, pendingWrite, changing, onWrite }: ScenePreviewWriteControls & {
  session: PreviewSession; active: boolean;
}) {
  const reasonId = useId();
  const target = session.target;
  const { resource, retry } = useRead('previewSwaps', active && target ? [target] : null);
  const latest = latestUndoablePreviewSwap(resource.state === 'ready' ? resource.data.swaps : undefined);
  const [feedback, setFeedback] = useState<WriteFeedback>();
  const [appliedTrial, setAppliedTrial] = useState<number>();
  const blocked = !active || !!pendingWrite || changing;
  const readOnly = projectReadOnly || session.read_only;
  const { label, reason, alreadyApplied } = previewApplyAction({ current: session.current, target, read_only: readOnly, fatal: session.fatal,
    applicable: session.applicable && !readOnly && appliedTrial !== session.current.trial });
  const busyText = pendingWrite === 'apply' ? '正在套用…' : pendingWrite === 'undo' ? '正在復原…' : changing ? '正在更新試換選擇…' : '';
  const reported = appliedTrial === session.current.trial || feedback?.restoredTrial === session.current.trial ||
    (!feedback?.done && latest && session.candidates.some(candidate => candidate.key === session.current.key && candidate.sha256 === latest.to_sha));
  const disabledReason = busyText || (alreadyApplied && reported ? null : reason);
  const status = feedback?.done ?? (latest ? `已套用 ${fileName(latest.candidate)}` : '');
  const warning = feedback?.error ?? feedback?.warning ?? (resource.state === 'error' ? `無法讀取復原紀錄：${previewError(resource.error)}` : '');

  async function write(command: PreviewWriteIntent) {
    const key = command.type === 'apply' ? session.current.key : undefined;
    try {
      const result = await onWrite(command);
      if (!result) return;
      setAppliedTrial(command.type === 'apply' ? command.trial : undefined);
      setFeedback({ ...previewWriteText(result, key), restoredTrial: command.type === 'undo' ? session.current.trial : undefined });
    } catch (error) {
      setFeedback({ error: previewError(error) });
      if (error instanceof RequestError && error.status === 409) retry();
    }
  }

  return <section className="scene-preview-writes" aria-label="套用與復原">
    <div className="scene-preview-write-buttons">
      <Button className="primary" disabled={blocked || reason !== null} aria-describedby={reasonId} title={label}
        onClick={() => void write({ type: 'apply', trial: session.current.trial })}><span>{label}</span></Button>
      <Button className="scene-preview-undo" aria-hidden={!latest} data-available={!!latest}
        disabled={blocked || readOnly || !latest} onClick={() => { if (latest) void write({ type: 'undo', swapId: latest.id }); }}>復原</Button>
    </div>
    <div className="scene-preview-write-feedback" role="status">
      <p id={reasonId} title={disabledReason ?? undefined}>{disabledReason}</p>
      <p className="scene-preview-write-done" title={status}>{status}</p>
      <p className="scene-preview-write-done" title={feedback?.written ?? undefined}>{feedback?.written}</p>
      <p className="scene-preview-write-warning" title={warning}>{warning}</p>
    </div>
  </section>;
}
