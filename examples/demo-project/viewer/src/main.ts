import { mountChart } from './render/chartView';
import { createSurvey } from './sim/survey';
import { mountSandboxPanel } from './ui/sandboxPanel';
import { runAutopilot } from './sim/autopilot';
import { moveMarker } from './sim/moveMarker';
import { CELL_SIZE } from './constants';
import type { Position } from './types';
import './theme.css';

export const boot = (position: Position) => ({ chart: mountChart(), survey: createSurvey(),
  sandbox: mountSandboxPanel(), trial: runAutopilot(), pin: moveMarker(position), cellSize: CELL_SIZE });
