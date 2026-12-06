import { loadRead } from '../../api';
import { prepareMarkdownImages } from '../../shared/MarkdownPreview';
import { docAnnotations } from './annotations';
import { directorySections, docPageQuery, isDocHome, readDocLocation, shelfSection } from './groups';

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
  const page = !shelf ? loadRead('docPage', [docPageQuery({ scope: 'all' }, location)]) : index.then(([shelves, units]) => {
    if (signal.aborted || shelves.status !== 'fulfilled' || units.status !== 'fulfilled') return;
    const scope = shelfSection(directorySections(shelves.value, units.value.types), shelf)?.scope;
    if (scope) return loadRead('docPage', [docPageQuery(scope, location)]);
  });
  await Promise.allSettled([index, page, detail, taxonomy]);
}
