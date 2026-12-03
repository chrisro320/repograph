import { api as transport } from '@implementation';
import { createApiState } from './cache';

export const state = createApiState(transport);
