import { currentMeta, loadRead, thumbUrl } from '../../api';
import { prepareImage } from '../../shared/imagePreparation';
import { cleanupLock, cleanupPageSize, cleanupTab, groupPlan, riskOrder } from './model';

export async function prepareCleanup(params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  if (cleanupTab(params) === 'trash') {
    await Promise.allSettled([loadRead('trash', [])]);
    return;
  }
  const meta = currentMeta();
  if (!meta || !cleanupLock(meta)) await Promise.allSettled([loadRead('planned', [])]);
  if (signal.aborted) return;
  const [plan] = await Promise.allSettled([loadRead('cleanupPlan', [])]);
  if (signal.aborted || plan.status !== 'fulfilled' || !plan.value.items.length) return;
  const { groups } = groupPlan(plan.value);
  const images = [];
  for (const risk of riskOrder) {
    const items = groups[risk];
    for (let i = 0; i < items.length && i < cleanupPageSize; i++) {
      const item = items[i];
      if (item.kind === 'image' || item.kind === 'video') images.push(prepareImage(thumbUrl(item.path, 160, item.sha256)));
    }
  }
  await Promise.allSettled(images);
}
