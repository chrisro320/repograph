import { CircleAlert, LoaderCircle } from 'lucide-react';
import type { Progress } from '@contract';
import { useRescan } from '../api/hooks';
import { Button } from '../design/ui';
import { number } from './format';

export function HygieneJob({ progress }: { progress: Progress }) {
  const { rescan, rescanning } = useRescan();
  if (progress.state === 'ready') return null;
  if (progress.state === 'error') return <div className="message failure" role="alert"><div><CircleAlert size={16} /><b>健檢未完成</b></div>
    <p>{progress.error || '背景健檢發生錯誤。'} 已完成的檢查結果仍可瀏覽。</p>
    <Button onClick={rescan} disabled={rescanning}>{rescanning ? '重新掃描中…' : '重新掃描'}</Button></div>;
  return <div className="message loading" role="status"><LoaderCircle size={16} aria-hidden="true" />{progress.state === 'pending' ? '等待背景健檢' : `健檢中 · ${number.format(progress.done)} / ${number.format(progress.total)}`}</div>;
}
