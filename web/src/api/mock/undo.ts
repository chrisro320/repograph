import type { UndoResult } from '@contract';
import { RequestError } from '../client';
import { requireWritable } from './jobs';
import { restoreRevision, revision } from './revision';

type FileOperation = 'discard' | 'unit' | 'rename';

export interface UndoSource {
  capture(): unknown;
  validate?(snapshot: unknown, operation?: FileOperation): void;
  restore(snapshot: unknown, operation?: FileOperation): void;
}

interface UndoEntry {
  beforeRev: string;
  afterRev: string;
  snapshots: unknown[];
  operation?: FileOperation;
}

const MAX_UNDO = 50;
const sources: UndoSource[] = [];
const stack: UndoEntry[] = [];

export function registerUndoSource(source: UndoSource) {
  sources.push(source);
}

export function runUndoable<T>(mutate: () => T, projectEdit = false, operation?: FileOperation): T {
  const beforeRev = revision();
  const snapshots = sources.map(source => source.capture());
  const result = mutate();
  const afterRev = revision();
  if (projectEdit || afterRev !== beforeRev) {
    stack.push({ beforeRev, afterRev, snapshots, operation });
    if (stack.length > MAX_UNDO) stack.shift();
  }
  return result;
}

export function applyUndo(expected?: string): UndoResult {
  requireWritable();
  if (expected !== undefined && expected !== revision()) throw new RequestError(409, 'conflict', '這個復原已過期，其他變更已在之後寫入。');
  const top = stack.at(-1);
  if (!top) throw new RequestError(409, 'conflict', '沒有可復原的步驟。');
  if (top.afterRev !== revision()) {
    throw new RequestError(409, 'conflict', '清冊或設定檔已由其他操作變更，無法復原。');
  }
  for (let i = 0; i < sources.length; i++) sources[i].validate?.(top.snapshots[i], top.operation);
  stack.pop();
  for (let i = 0; i < sources.length; i++) sources[i].restore(top.snapshots[i], top.operation);
  return { revision: restoreRevision(top.beforeRev), files: !!top.operation };
}

export function clearUndoStack() {
  stack.length = 0;
}
