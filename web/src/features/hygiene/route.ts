import { href } from '../../routes';
import { t } from '../../i18n';

export const sections = {
  hotspots: t.hygiene.text.largeFolders, duplicates: t.hygiene.text.duplicateFiles, orphans: t.hygiene.text.referencesMissing, broken: t.hygiene.text.brokenLinks, formats: t.hygiene.text.formatMismatch, naming: t.hygiene.text.namingIssues, plugins: t.hygiene.text.pluginHealth,
  boundaries: t.hygiene.text.moduleBoundaries, drift: t.hygiene.text.documentDrift,
} as const;
export type Section = keyof typeof sections;
export type OrphanFilter = 'silent' | 'indirect';
export type DriftFilter = 'all' | 'confirmed' | 'possible';
export interface RadarRoute {
  section: Section;
  noise: boolean;
  orphan: OrphanFilter;
  drift: DriftFilter;
  dir: string;
  page: number;
  rows?: number;
  selected: string | null;
  detailPage: number;
}

const firstPage = { page: 1, selected: null, detailPage: 1 };
const noiseSections: Partial<Record<Section, true>> = { hotspots: true, duplicates: true, orphans: true, broken: true, formats: true };
function positivePage(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

export function readRoute(params: URLSearchParams, fallback: Section = 'broken'): RadarRoute {
  const key = params.get('section');
  const section = (key && Object.hasOwn(sections, key) ? key : fallback) as Section;
  const drift = section === 'drift' ? params.get('drift') : null;
  const selected = params.get('selected') || null;
  return {
    section, noise: noiseSections[section] === true && params.get('noise') === '1',
    orphan: section === 'orphans' && params.get('orphan') === 'indirect' ? 'indirect' : 'silent',
    drift: drift === 'confirmed' || drift === 'possible' ? drift : 'all',
    dir: section === 'hotspots' ? params.get('dir') ?? selected?.slice(0, Math.max(0, selected.lastIndexOf('/'))) ?? '' : '',
    page: positivePage(params.get('page')), selected, detailPage: positivePage(params.get('detailPage')),
    ...(params.has('rows') && { rows: positivePage(params.get('rows')) }),
  };
}

type Destination = { section: Section } | { noise: boolean } | { orphan: OrphanFilter } | { drift: DriftFilter } | { dir: string }
  | { page: number } | { selected: string | null } | { detailPage: number };

export function radarHref(current: RadarRoute, to: Destination) {
  const next = { ...current, ...to };
  if ('section' in to && to.section !== current.section) return href('hygiene', { section: to.section });
  if ('noise' in to || 'orphan' in to || 'drift' in to || 'dir' in to) Object.assign(next, firstPage);
  else if ('page' in to) { next.selected = null; next.detailPage = 1; }
  else if ('selected' in to) next.detailPage = 1;
  return href('hygiene', {
    section: next.section, noise: noiseSections[next.section] && next.noise ? 1 : null,
    orphan: next.section === 'orphans' ? next.orphan : null,
    drift: next.section === 'drift' && next.drift !== 'all' ? next.drift : null,
    dir: next.section === 'hotspots' && next.dir ? next.dir : null,
    page: next.page > 1 ? next.page : null, rows: next.page > 1 ? next.rows : null,
    selected: next.selected, detailPage: next.detailPage > 1 ? next.detailPage : null,
  });
}
