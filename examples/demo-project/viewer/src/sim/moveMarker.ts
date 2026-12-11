import type { Position } from '../types';

export const moveMarker = ({ x, y }: Position): Position => ({ x: x + 1, y });
