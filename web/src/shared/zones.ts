import { t } from '../i18n';
import type { ZoneSummary } from '@contract';

export const UNZONED = '_unzoned';

export const zoneLabel = (zone: Pick<ZoneSummary, 'id' | 'label'>) => zone.id === UNZONED ? t.shared.zones.unzoned : zone.label;
export const inferredZoneLabel = t.shared.zones.inferred;

export const zoneLabels = (zones: readonly ZoneSummary[]): ReadonlyMap<string, string> => new Map(zones.map(zone => [zone.id, zoneLabel(zone)]));

export const zoneName = (labels: ReadonlyMap<string, string>, zone: string | null | undefined) => zone ? labels.get(zone) ?? zone : t.shared.zones.unzoned;
