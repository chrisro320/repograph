import { t } from '../i18n';
import type { Maturity } from '@contract';

export const maturityLabels = { discussing: t.shared.documentMaturity.discussing, settled: t.shared.documentMaturity.finalized, archived: t.shared.documentMaturity.archived, none: t.shared.documentMaturity.undetermined } satisfies Record<Maturity | 'none', string>;
export type MaturityKey = keyof typeof maturityLabels;
export const maturityKeys = Object.keys(maturityLabels) as MaturityKey[];
