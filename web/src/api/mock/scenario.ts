const params = new URLSearchParams(globalThis.location?.search);
export const scenario = params.get('mockScenario');
export const readOnlyFlag = params.get('mockReadOnly');
export const cleanupRace = scenario === 'cleanup' ? params.get('mockRace') : null;
export const judgeDemo = scenario === 'judge' || scenario === 'judge-paused' || scenario === 'judge-paid-only';
