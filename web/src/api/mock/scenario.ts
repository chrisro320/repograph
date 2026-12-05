const params = new URLSearchParams(globalThis.location?.search);
export const scenario = params.get('mockScenario');
export const readOnlyFlag = params.get('mockReadOnly');
export const cleanupRace = scenario === 'cleanup' ? params.get('mockRace') : null;
export const previewRefreshFailure = params.get('mockPreviewRefreshFailure') === '1';
export const previewFailedCandidate = params.get('mockPreviewFailedCandidate');
