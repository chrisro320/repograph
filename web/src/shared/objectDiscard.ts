import { t } from '../i18n';
import type { CleanupApplyResult, DiscardInput } from '@contract';
import type { api } from '../api';
import { href } from '../routes';
import type { ManageNotice } from './manageNotice';

export function discardNotice(result: CleanupApplyResult): ManageNotice {
  const batch = result.batch;
  return {
    message: t.shared.objectDiscard.discarded(batch?.items.length ?? 0, result.skipped.length),
    undoable: !!batch,
    queueHref: batch ? href('cleanup', { batch: batch.id }) : undefined,
    queueLabel: batch ? t.shared.objectDiscard.viewTrash : undefined,
  };
}

export async function discardObjects(client: Pick<typeof api, 'discard'>, input: DiscardInput): Promise<ManageNotice> {
  return discardNotice(await client.discard(input));
}
