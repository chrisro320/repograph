import { href } from '../../routes';
import { t } from '../../i18n';

export const sections = {
  hotspots: t.hygiene.text.largeFolders, duplicates: t.hygiene.text.duplicateFiles, orphans: t.hygiene.text.referencesMissing, broken: t.hygiene.text.brokenLinks, formats: t.hygiene.text.formatMismatch, naming: t.hygiene.text.namingIssues, plugins: t.hygiene.text.pluginHealth,
  boundaries: t.hygiene.text.moduleBoundaries, drift: t.hygiene.text.documentDrift,
} as const;
export type Section = keyof typeof sections;
export type OrphanFilter = 'silent' | 'indirect';
export interface RadarRoute {
  section: Section;
  noise: boolean;
  orphan: OrphanFilter;
  page: number;
  selected: string | null;
  detailPage: number;
}

const firstPage = { page: 1, selected: null, detailPage: 1 };
const noiseSections: Partial<Record<Section, true>> = { hotspots: true, duplicates: true, orphans: true, broken: true, formats: true };
function positivePage(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

export function readRoute(params: URLSearchParams): RadarRoute {
  const key = params.get('section');
  const section = (key && Object.hasOwn(sections, key) ? key : 'hotspots') as Section;
  return {
    section, noise: noiseSections[section] === true && params.get('noise') === '1',
    orphan: section === 'orphans' && params.get('orphan') === 'indirect' ? 'indirect' : 'silent',
    page: positivePage(params.get('page')), selected: params.get('selected') || null, detailPage: positivePage(params.get('detailPage')),
  };
}

type Destination = { section: Section } | { noise: boolean } | { orphan: OrphanFilter } | { page: number } | { selected: string | null } | { detailPage: number };

export function radarHref(current: RadarRoute, to: Destination) {
  const next = { ...current, ...to };
  if ('section' in to && to.section !== current.section) return href('hygiene', { section: to.section });
  if ('noise' in to || 'orphan' in to) Object.assign(next, firstPage);
  else if ('page' in to) { next.selected = null; next.detailPage = 1; }
  else if ('selected' in to) next.detailPage = 1;
  return href('hygiene', {
    section: next.section, noise: noiseSections[next.section] && next.noise ? 1 : null,
    orphan: next.section === 'orphans' && next.orphan === 'indirect' ? next.orphan : null,
    page: next.page > 1 ? next.page : null, selected: next.selected, detailPage: next.detailPage > 1 ? next.detailPage : null,
  });
}
