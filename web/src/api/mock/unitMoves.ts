import type { UnitSummary } from '@contract';
import { unitTypes } from '../../../mock/snapshot/units';
import { RequestError } from '../client';
import { scanAfterMove } from './jobs';
import { changed } from './revision';
import { scenario } from './scenario';
import { registerUndoSource, runUndoable } from './undo';

let destinations = new Map<string, { group: string; status: string; status_label: string }>();
if (scenario === 'units-writable') {
  registerUndoSource({
    capture: () => destinations,
    restore: snapshot => {
      if (snapshot === destinations) return;
      destinations = snapshot as typeof destinations;
      scanAfterMove();
    },
  });
}

export function acceptsMockUnitMoves(type: string, group: string) {
  return scenario === 'units-writable' && type === 'task' && group !== 'other';
}

export function mockUnitStatus(unit: UnitSummary): UnitSummary {
  const destination = destinations.get(unit.id);
  return destination ? { ...unit, ...destination } : unit;
}

export function moveMockUnit(unit: Pick<UnitSummary, 'type' | 'id' | 'group'>, group: string) {
  const destination = unitTypes.find(type => type.id === unit.type)?.groups.find(candidate => candidate.id === group);
  if (!destination || !acceptsMockUnitMoves(unit.type, group)) {
    throw new RequestError(400, 'bad_request', '這一組未設定搬移規則');
  }
  if ((destinations.get(unit.id)?.group ?? unit.group) === group) {
    throw new RequestError(400, 'bad_request', '任務已在這個分組');
  }
  return runUndoable(() => {
    destinations = new Map(destinations).set(unit.id, { group, status: group, status_label: destination.label });
    const revision = changed();
    scanAfterMove();
    return { revision, item: { id: unit.id } };
  }, false, 'unit');
}
