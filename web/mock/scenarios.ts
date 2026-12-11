import type { AssetSet, Meta } from '@contract';

export const paths: Pick<Meta, 'repo_root' | 'config_path' | 'catalog_path' | 'cache_dir'> = {
  repo_root: '/projects/examples/demo-project', config_path: '/projects/examples/demo-project/repograph.toml',
  catalog_path: '/data/repograph/ternline-atlas/catalog.json', cache_dir: '/cache/repograph/ternline-atlas',
};

export const cleanupSample = {
  map: 'reference/pier-chart.png',
  study: 'design/studies/previews/receiver-front.jpg',
  fog: 'scratch/shots/rain-overlay.png',
  approved: 'design/palette/estuary-dusk.jpg',
  oldMap: 'reference/pier-chart-markup.png',
  oldBeacon: 'design/studies/previews/beacon-side.jpg',
  oldStudy: 'design/studies/previews/receiver-side.jpg',
};

const at = '2026-12-02T09:35:00Z';
const keyArt = 'design/covers/';
const studyPreviews = 'design/studies/previews/';
export const archivedSetScenarioAsset = 'design/storyboards/sequence-02-launch.jpg';
export const setSamples: AssetSet[] = [
  {
    id: 'set-00000001', title: 'Survey receiver', state: 'proposed', category: 'instrument/station/survey',
    members: [`${studyPreviews}receiver-front.jpg`, `${studyPreviews}receiver-side.jpg`, 'design/widgets/widget-receiver.png'],
    cover: `${studyPreviews}receiver-front.jpg`, roles: {
      [`${studyPreviews}receiver-front.jpg`]: 'render', [`${studyPreviews}receiver-side.jpg`]: 'reference', 'design/widgets/widget-receiver.png': 'concept',
    },
    note: '', reason: 'The front, side and interface glyph share the same receiver housing.', confidence: .94, by: 'Atlas review', created_at: at, updated_at: at,
  },
  {
    id: 'set-00000002', title: 'Estuary release cover', state: 'confirmed', category: 'illustration/key-art',
    members: [`${keyArt}cover-a-dusk.jpg`, `${keyArt}cover-b-mist.jpg`, `${keyArt}cover-c-crossing.jpg`, `${keyArt}cover-final.jpg`],
    cover: `${keyArt}cover-final.jpg`, roles: { [`${keyArt}cover-final.jpg`]: 'render', [`${keyArt}cover-a-dusk.jpg`]: 'concept' },
    note: '', reason: 'Compare four compositions for the atlas release cover.', confidence: .90, by: 'Atlas review', created_at: at, updated_at: at,
  },
  {
    id: 'set-00000003', title: 'Channel beacon', state: 'proposed', category: 'instrument/station/survey',
    members: [`${studyPreviews}beacon-front.jpg`, `${studyPreviews}beacon-side.jpg`, 'viewer/public/controls/marker-beacon.png'],
    cover: `${studyPreviews}beacon-front.jpg`, roles: { [`${studyPreviews}beacon-side.jpg`]: 'reference' },
    note: '', reason: 'The chart marker uses the same silhouette as the surveyed beacon.', confidence: .86, by: 'Atlas review', created_at: at, updated_at: at,
  },
];

export const similarSetSamples = [
  { path: `${keyArt}cover-export-check.jpg`, match: `${keyArt}cover-final.jpg`, distance: 2 },
  { path: `${keyArt}cover-mark-preview.jpg`, match: `${keyArt}cover-final.jpg`, distance: 5 },
  { path: `${keyArt}cover-crop-check.jpg`, match: `${keyArt}cover-a-dusk.jpg`, distance: 9 },
];
