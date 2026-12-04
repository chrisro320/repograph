import type { ZoneSummary } from '@contract';

export const UNZONED = '_unzoned';

/** The backend names the bucket for files outside every zone with an English placeholder. */
export const zoneLabel = (zone: Pick<ZoneSummary, 'id' | 'label'>) => zone.id === UNZONED ? '未分區' : zone.label;
export const inferredZoneLabel = '自動推斷';

export const zoneLabels = (zones: readonly ZoneSummary[]): ReadonlyMap<string, string> => new Map(zones.map(zone => [zone.id, zoneLabel(zone)]));

/** Name for a zone id found on files, refs and hygiene rows; an id missing from `labels` shows as-is. */
export const zoneName = (labels: ReadonlyMap<string, string>, zone: string | null | undefined) => zone ? labels.get(zone) ?? zone : '未分區';
