import { t } from '../i18n';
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
  return <div className="message loading" role="status"><LoaderCircle size={16} aria-hidden="true" />{progress.state === 'pending' ? t.shared.hygieneJob.waitingHealthCheck : t.shared.hygieneJob.healthProgress(progress.done, progress.total)}</div>;
}
