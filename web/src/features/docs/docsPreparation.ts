import type { DocScope } from '@contract';
import { loadRead } from '../../api';
import { prepareMarkdownImages } from '../../shared/MarkdownPreview';
import { docAnnotations } from './annotations';
import { adjacentDocPages, directorySections, docPageQuery, isDocHome, readDocLocation, shelfSection } from './groups';

export async function prepareDocs(params: URLSearchParams, _repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const shelves = loadRead('docShelves', []);
  const units = loadRead('units', []);
  const path = params.get('path') ?? '';
  const location = readDocLocation(params);
  const index = Promise.allSettled([shelves, units]);
  const search = location.q ? loadRead('docs', []) : undefined;
  const detail = path ? loadRead('doc', [path]).then(doc => {
    if (!signal.aborted) return prepareMarkdownImages(doc.markdown, doc.path, signal, docAnnotations(doc));
  }) : undefined;
  const taxonomy = path ? loadRead('taxonomy', []) : undefined;
  if (location.q || (!path && isDocHome(location))) {
    await Promise.allSettled([index, search, detail, taxonomy]);
    return;
  }

  const { shelf } = location;
  const scope: Promise<DocScope | undefined> = !shelf ? Promise.resolve({ scope: 'all' }) : index.then(([shelves, units]) => {
    if (signal.aborted || shelves.status !== 'fulfilled' || units.status !== 'fulfilled') return undefined;
    return shelfSection(directorySections(shelves.value, units.value.types), shelf)?.scope;
  });
  const page = scope.then(async found => {
    if (!found || signal.aborted) return;
    const data = await loadRead('docPage', [docPageQuery(found, location)]);
    if (!path || signal.aborted) return;
    const { earlier, later } = adjacentDocPages(data.docs.length, data.total, data.docs.findIndex(doc => doc.path === path), location.page);
    await Promise.allSettled([earlier, later].flatMap(edge => edge ? [loadRead('docPage', [docPageQuery(found, { ...location, page: edge })])] : []));
  });
  await Promise.allSettled([index, page, detail, taxonomy]);
}
