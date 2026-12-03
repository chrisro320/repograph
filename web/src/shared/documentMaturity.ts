import type { Maturity } from '@contract';

export const maturityLabels = { discussing: '討論中', settled: '定案', archived: '封存', none: '未判定' } satisfies Record<Maturity | 'none', string>;
export type MaturityKey = keyof typeof maturityLabels;
export const maturityKeys = Object.keys(maturityLabels) as MaturityKey[];
