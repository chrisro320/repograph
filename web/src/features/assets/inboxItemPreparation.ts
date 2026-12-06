import { loadRead } from '../../api';
import { prepareMarkdownImages } from '../../shared/MarkdownPreview';
import { prepareFileDetail, prepareSetDetail } from './galleryPreparation';
import type { Queue } from './inboxItems';

export function prepareInboxItem(queue: Queue, { path, set, expanded }: { path?: string; set?: string; expanded?: boolean },
  members: boolean, repoRoot: string, signal: AbortSignal) {
  if (signal.aborted) return;
  if (queue === 'docs') {
    return path ? Promise.allSettled([loadRead('doc', [path]).then(doc =>
      prepareMarkdownImages(doc.markdown, doc.path, signal))]) : undefined;
  }
  if (path) return prepareFileDetail(path, repoRoot, signal, expanded);
  if (set) return prepareSetDetail(set, members, repoRoot, signal).then(() => {
    if (!expanded || signal.aborted) return;
    return loadRead('set', [set]).then(detail => detail.cover_path && !signal.aborted
      ? prepareFileDetail(detail.cover_path, repoRoot, signal, true) : undefined, () => undefined);
  });
}
