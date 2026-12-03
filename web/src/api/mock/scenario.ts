const params = new URLSearchParams(globalThis.location?.search);
export const scenario = params.get('mockScenario');
export const readOnlyFlag = params.get('mockReadOnly');
export const cleanupRace = scenario === 'cleanup' ? params.get('mockRace') : null;
export const cleanupSample = {
  map: 'ref/wc3-zombie-island/map_blp.png',
  study: 'art-lab/buildings-v1/previews/barracks-d1.jpg',
  fog: '.oil-diff/assets/shots/ch1-r2/fog-village-night.png',
  approved: 'docs/art/style-reference/07-night-ford-golden-frame.jpg',
  oldMap: 'ref/wc3-zombie-island/map_blp_annotated.png',
  oldBeacon: 'art-lab/buildings-v1/previews/beacon-d2.jpg',
  oldStudy: 'art-lab/buildings-v1/previews/barracks-d2.jpg',
};
