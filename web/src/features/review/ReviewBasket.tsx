import { useId } from 'react';
import { ListPlus, LockKeyhole } from 'lucide-react';
import { ArrowLink, Button } from '../../design/ui';
import { href } from '../../routes';

interface Props { reason: string | null; disabled: boolean; inBasket: boolean; readOnly: boolean; add(): void }

export function ReviewBasket({ reason, disabled, inBasket, readOnly, add }: Props) {
  const note = useId();
  const Icon = reason || readOnly ? LockKeyhole : ListPlus;
  return <section className="review-basket" aria-label="檔案清理">
    <h3>檔案清理</h3>
    <p id={note} data-review="basket-reason">{reason || (inBasket ? '已列入清理籃，檔案仍在原處。' : '加入清理籃只做標記，不會移動檔案。')}
      {readOnly && ' 唯讀模式下無法更動清理標記。'}</p>
    <Button data-review="basket" disabled={disabled || readOnly || inBasket || !!reason} aria-describedby={note} onClick={add}>
      <Icon size={15} aria-hidden="true" />{inBasket ? '已在清理籃' : '加入清理籃'}
    </Button>
    {inBasket && <ArrowLink to={href('cleanup')}>檢視清理籃</ArrowLink>}
  </section>;
}
