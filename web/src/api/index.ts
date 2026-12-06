import { state } from './runtime';

export const api = state.api;
export const { loadRead, loadReview, loadAssetPage, loadPreviewTarget } = state;
export const currentMeta = () => state.scan.getSnapshot().meta;
export { judgeTools, mockControls } from '@implementation';
export const { fileUrl, thumbUrl, blobUrl, fileBlob } = api;
export { RequestError } from './client';
export type { AssetQuery, AssetSuggestionPreview, LogQuery, SetQuery } from './client';
export type { PreviewTarget } from './cache';
