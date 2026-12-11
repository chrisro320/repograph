import { t } from '../i18n';
import type { AssetItem, BulkAssetResult, ReviewField } from '@contract';
import type { api } from '../api';
import { href } from '../routes';
import type { ManageNotice } from './manageNotice';

export type BasketItem = Pick<AssetItem, 'path' | 'cleanup' | 'protect'>;

export function basketCount(items: readonly BasketItem[]) {
  return items.reduce((count, item) => count + Number(item.cleanup === 'to_clean'), 0);
}

export function basketChoices(items: readonly BasketItem[]) {
  let marked = false, available = false;
  for (const item of items) {
    if (item.cleanup === 'to_clean') marked = true;
    else available = true;
    if (marked && available) break;
  }
  return { removeFirst: marked && !available, both: marked && available };
}

export function changeBasket(client: Pick<typeof api, 'patchAssets'>, items: readonly BasketItem[], remove: boolean, revision: string) {
  const paths: string[] = [];
  for (const item of items) if ((item.cleanup === 'to_clean') === remove) paths.push(item.path);
  return client.patchAssets({ paths, patch: { cleanup: remove ? null : 'to_clean' } }, revision);
}

export function basketNotice(item: BulkAssetResult, remove: boolean, changed: boolean, fields: ReviewField[], admit?: (paths: string[]) => Promise<unknown>): ManageNotice {
  const message = t.shared.objectBasket.basketNotice(remove, item.updated.length, item.rejected.length);
  return { message, undoable: changed, queueHref: href('cleanup'), queueLabel: t.shared.objectBasket.viewBasket, basket: item.rejected.length ? { rejected: item.rejected, fields, admit } : undefined };
}
