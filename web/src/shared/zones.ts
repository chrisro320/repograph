import type { ZoneSummary } from '@contract';

export const UNZONED = '_unzoned';

export const zoneLabel = (zone: Pick<ZoneSummary, 'id' | 'label'>) => zone.id === UNZONED ? '未分區' : zone.label;
export const inferredZoneLabel = '自動推斷';

export const zoneLabels = (zones: readonly ZoneSummary[]): ReadonlyMap<string, string> => new Map(zones.map(zone => [zone.id, zoneLabel(zone)]));

export const zoneName = (labels: ReadonlyMap<string, string>, zone: string | null | undefined) => zone ? labels.get(zone) ?? zone : '未分區';
