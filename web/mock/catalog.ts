import type { AssetMeta, CatalogFile, DocMeta, Suggestion } from '@contract';

const stamp = '2026-12-02T09:35:00Z';
const keyArt = 'design/covers/';
const portraits = 'design/portraits/';
const previews = 'design/studies/previews/';

export const assetMeta = (values: Partial<AssetMeta> = {}): AssetMeta => ({ status: 'unreviewed', category: null, category_source: null,
  review_note: '', tags: [], cleanup: null, provenance: null, fields: {}, suggestion: null, sha256: null, status_sha256: null, updated_at: stamp, ...values });
export const docMeta = (values: Partial<DocMeta> = {}): DocMeta => ({ category: null, category_source: null, maturity: null,
  maturity_source: null, note: '', suggestion: null, sha256: null, updated_at: stamp, ...values });
const proposal = (category: string | null, reason: string, confidence: number, extra: Partial<Suggestion> = {}): Suggestion =>
  ({ category, reason, confidence, tags: [], maturity: null, needs_vision: false, by: 'Atlas review', at: stamp, sha256: null, ...extra });

export const sampleCatalog: CatalogFile = {
  version: 3,
  sets: {},
  assets: {
    [`${keyArt}cover-a-dusk.jpg`]: assetMeta({ status: 'in_review', review_note: 'Keep the channel marks, but check the contrast behind the title.',
      fields: { published_credit: true }, provenance: { tool: 'Pillow', model: 'Procedural atlas generator',
        prompt: 'Chart contours through the estuary with a petrol-blue palette and amber survey marks.',
        seed: '', ref_ids: 'palette-alpha, chart-02', human_edit_note: 'Manually checked the crop and label contrast.' } }),
    [`${keyArt}cover-b-mist.jpg`]: assetMeta({ status: 'in_review', review_note: 'Compare how one amber station marker anchors the chart.',
      suggestion: proposal('illustration/key-art', 'The crop proof confirms that this render belongs to the release cover group.', .96) }),
    [`${keyArt}cover-c-crossing.jpg`]: assetMeta({ status: 'rejected', review_note: 'The two transects overlap at thumbnail size.',
      suggestion: proposal(null, 'Inspect the original before deciding whether to keep it as a field-story frame.', .3, { needs_vision: true }) }),
    [`${keyArt}cover-final.jpg`]: assetMeta({ status: 'approved', category: 'illustration/key-art', category_source: 'human' }),
    [`${portraits}portrait-hydrographer.png`]: assetMeta({ status: 'in_review', category: 'crew/hydrographer', category_source: 'human', tags: ['portrait'] }),
    [`${portraits}portrait-pilot.png`]: assetMeta({ status: 'in_review', category: 'crew/pilot', category_source: 'agent', tags: ['portrait'] }),
    [`${portraits}portrait-technician.png`]: assetMeta({ category: 'retired/portrait', category_source: 'human',
      suggestion: proposal('crew/technician', 'This portrait represents the technician on the station roster.', .92, { tags: ['portrait'] }) }),
    [`${portraits}portrait-inspector.png`]: assetMeta({ suggestion: proposal('crew/inspector', 'The shore inspector is responsible for the release checks.', .87, { tags: ['portrait'] }) }),
    [`${portraits}portrait-crew.jpg`]: assetMeta({ suggestion: proposal('crew', 'Check the field roster before assigning the crew sheet a narrower category.', .54, { needs_vision: true }) }),
    [`${previews}receiver-front.jpg`]: assetMeta({ suggestion: proposal('instrument/station/survey', 'Receiver housing dimensions are visible in this front render.', .94, { tags: ['model-reference'] }) }),
    [`${previews}beacon-front.jpg`]: assetMeta({ category: 'instrument/station/survey', category_source: 'human' }),
    'design/models/receiver-closed.jpg': assetMeta({ category: 'instrument/receiver', category_source: 'agent' }),
    'viewer/public/controls/sample-pin.png': assetMeta({ category: 'symbol/equipment', category_source: 'human', tags: ['equipment', 'pickable'] }),
    'design/storyboards/sequence-01-soundings.jpg': assetMeta({ status: 'draft', suggestion: proposal('illustration/story', 'Opening frame of the morning survey sequence.', .95) }),
    'design/palette/estuary-dusk.jpg': assetMeta({ status: 'approved' }),
    'viewer/dist/controls/scale-toggle.png': assetMeta({ status: 'archived', cleanup: 'to_clean' }),
    'scratch/stale-contact-sheet.png': assetMeta({ suggestion: proposal('retired/screens', 'The suggested category was retired in the previous review.', .6) }),
  },
  docs: {
    'docs/decisions.md': docMeta({ category: 'decision', category_source: 'human', maturity: 'settled', maturity_source: 'human' }),
    'docs/design/overview.md': docMeta({ category: 'design/overview', category_source: 'human', maturity: 'settled', maturity_source: 'human' }),
    'docs/design/offline-sync.md': docMeta({ category: 'design/operations', category_source: 'human', maturity: 'discussing', maturity_source: 'human' }),
    'docs/design/field-checklist.md': docMeta({ category: 'design/fieldwork', category_source: 'agent' }),
    'docs/design/instrument-kit.md': docMeta({ category: 'design/instruments', category_source: 'human', maturity: 'settled', maturity_source: 'agent' }),
    'docs/design/tide-feed.md': docMeta({ suggestion: proposal('design/data-feed', 'The feed contract lists polling and observation windows but is not yet a settled reference.', .91) }),
    'docs/visual-language.md': docMeta({ category: 'art', category_source: 'human' }),
    'docs/drafts/layer-picker.md': docMeta({ category: 'art', category_source: 'agent', suggestion: proposal(null, 'The handoff says this revision is ready for review.', .96, { maturity: 'settled' }) }),
    'docs/archive/layer-spec-v1.md': docMeta({ category: 'art', category_source: 'agent', maturity: 'settled', maturity_source: 'human', replaced_by: 'docs/design/overview.md' }),

    'work-items/route-audit/review.md': docMeta({ category: 'schema', category_source: 'agent', maturity: 'discussing', maturity_source: 'human' }),
  },
  planned: [
    { id: 'pl-08e4bf21', title: 'Outer station in morning fog', category: 'environment', target_path: 'design/storyboards/sequence-03-return.jpg',
      used_in_hint: 'Route introduction', prompt_brief: 'Cool low contrast, with one warm marker in the foreground.', priority: 'high', status: 'planned', note: '', created_at: stamp, updated_at: stamp },
    { id: 'pl-83e2f1aa', title: 'Field hydrographer portrait', category: 'crew/hydrographer', target_path: `${portraits}portrait-hydrographer.png`,
      used_in_hint: 'Station team profile', prompt_brief: '', priority: 'normal', status: 'planned', note: 'Existing file found; verify it during the next review.', created_at: stamp, updated_at: stamp },
    { id: 'pl-b1a2047a', title: 'Station signal alternate loop', category: 'environment', target_path: 'design/training/orbit-loop.mp4',
      used_in_hint: 'Instrument training', prompt_brief: '', priority: 'low', status: 'planned', note: '', created_at: stamp, updated_at: stamp },
  ],
};
