import { number, t } from '../i18n';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import type { Progress } from '@contract';
import { useRescan } from '../api/hooks';
import { Button } from '../design/ui';

export function HygieneJob({ progress }: { progress: Progress }) {
  const { rescan, rescanning } = useRescan();
  if (progress.state === 'ready') return null;
  if (progress.state === 'error') return <div className="message failure" role="alert"><div><CircleAlert size={16} /><b>{t.shared.hygieneJob.healthCheckIncomplete}</b></div>
    <p>{progress.error || t.shared.hygieneJob.backgroundHealthError}</p>
    <Button onClick={rescan} disabled={rescanning}>{rescanning ? t.shared.hygieneJob.rescanning : t.shared.hygieneJob.rescan}</Button></div>;
  const waiting = progress.state === 'pending' || progress.total <= 0;
  const label = waiting ? t.shared.hygieneJob.waitingHealthCheck : t.shared.hygieneJob.healthProgress(progress.done, progress.total);
  return <div className="message loading" role="status" aria-label={label}>
    <LoaderCircle size={16} aria-hidden="true" className="spinning" />
    <progress aria-label={label} max={waiting ? 1 : progress.total} value={waiting ? undefined : progress.done} />
    {!waiting && <b aria-hidden="true">{number.format(progress.done)} / {number.format(progress.total)}</b>}
  </div>;
}
