import type { TaxNode, Taxonomy, Meta } from '@contract';

export const assetNodes: Pick<TaxNode, 'id' | 'label' | 'note'>[] = [
  {"note":"","id":"instrument","label":"Instruments"},
  {"note":"","id":"instrument/station","label":"Survey stations"},
  {"note":"","id":"instrument/station/survey","label":"Receivers and beacons"},
  {"note":"","id":"instrument/marker","label":"Markers"},
  {"note":"","id":"instrument/marker/waypoint","label":"Waypoints"},
  {"note":"","id":"instrument/receiver","label":"Handheld receivers"},
  {"note":"","id":"symbol","label":"Interface symbols"},
  {"note":"","id":"symbol/equipment","label":"Equipment controls"},
  {"note":"","id":"symbol/swatches","label":"Palette swatches"},
  {"note":"","id":"crew","label":"Field crew"},
  {"note":"","id":"crew/hydrographer","label":"Hydrographers"},
  {"note":"","id":"crew/pilot","label":"Pilots"},
  {"note":"","id":"crew/technician","label":"Technicians"},
  {"note":"","id":"crew/inspector","label":"Inspectors"},
  {"note":"","id":"illustration","label":"Illustrations"},
  {"note":"","id":"illustration/key-art","label":"Release covers"},
  {"note":"","id":"illustration/story","label":"Field-story frames"},
  {"note":"","id":"reference","label":"References"},
  {"note":"","id":"environment","label":"Coastal scenes"},
  {"note":"","id":"training","label":"Training media"},
] satisfies Pick<TaxNode, 'id' | 'label' | 'note'>[];

export const docNodes: Pick<TaxNode, 'id' | 'label' | 'note'>[] = [
  {"note":"","id":"decision","label":"Decisions"},
  {"note":"","id":"design","label":"Atlas design"},
  {"note":"","id":"design/overview","label":"Overview"},
  {"note":"","id":"design/operations","label":"Field operations"},
  {"note":"","id":"design/fieldwork","label":"Field checklist"},
  {"note":"","id":"design/instruments","label":"Instrument kit"},
  {"note":"","id":"design/data-feed","label":"Data feeds"},
  {"note":"","id":"art","label":"Visual documentation"},
  {"note":"","id":"schema","label":"Format reference"},
  {"note":"","id":"story","label":"Field notes"},
] satisfies Pick<TaxNode, 'id' | 'label' | 'note'>[];

export const settings: Pick<Taxonomy, 'tags' | 'max_leaf' | 'guide'> = {
  "tags": [{"id":"portrait","label":"Field portrait","count":0},{"id":"equipment","label":"Equipment","count":0},{"id":"pickable","label":"Selectable","count":0},{"id":"model-reference","label":"Model reference","count":0}],
  "max_leaf": 6,
  "guide": true,
} satisfies Pick<Taxonomy, 'tags' | 'max_leaf' | 'guide'>;

export const configuredMeta: Pick<Meta, 'packs' | 'review_fields' | 'reference_patterns'> = {
  "packs": [{"name":"visual-assets","label":"Visual asset production","description":"Choose preview covers by production file names and identify asset set roles and files with the same subject.","recommended_plugins":[]},{"name":"frontend-design-system","label":"Frontend applications and design systems","description":"Resolve TypeScript path aliases and public static assets; identify design tokens, Storybook stories, and build caches.","recommended_plugins":["web-stage-workbench","design-tokens-suite","sarif-hygiene-bridge","code-symbols"]}],
  "review_fields": [{"protects":true,"protect_label":"Included in the release credits.","id":"published_credit","label":"Listed in published credits","type":"bool"}],
  "reference_patterns": [{"id":"atlas_uri","label":"Atlas media URI"}],
} satisfies Pick<Meta, 'packs' | 'review_fields' | 'reference_patterns'>;

export const sidecarTemplates: string[] = [
  "{path}.import",
] satisfies string[];
