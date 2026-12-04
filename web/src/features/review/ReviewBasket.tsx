import { useId } from 'react';
import type { Cleanup } from '@contract';
import { ArrowLink } from '../../design/ui';
import { href } from '../../routes';
import { cleanupLabels, fieldLabels } from './catalog';

interface Props {
  value: Cleanup | null; reason: string | null; disabled: boolean; inBasket: boolean; readOnly: boolean;
  change: (value: Cleanup | null) => void;
}

export function ReviewBasket({ value, reason, disabled, inBasket, readOnly, change }: Props) {
  const note = useId();
  return <section className="review-basket" aria-label="檔案清理">
    <label className="review-field">{fieldLabels.cleanup}
      <select data-review="cleanup" value={value ?? ''} aria-describedby={note} disabled={disabled || readOnly}
        onChange={event => change((event.target.value || null) as Cleanup | null)}>
        <option value="">不標記</option>
        <option value="to_clean" disabled={!!reason && !inBasket}>{cleanupLabels.to_clean}（加入清理籃）</option>
        <option value="to_archive">{cleanupLabels.to_archive}</option>
      </select>
    </label>
    <p id={note} data-review="basket-reason">{reason || (inBasket ? '已列入清理籃，檔案仍在原處。' : '待清理會立即加入清理籃，不會移動檔案。')}
      {readOnly ? ' 唯讀模式下無法更動清理標記。' : ' 其他標記在按下「儲存資料」後更新。'}</p>
    {inBasket && <ArrowLink to={href('cleanup')}>檢視清理籃</ArrowLink>}
  </section>;
}
