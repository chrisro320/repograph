import type { BulkAssetResult, CleanupApplyResult, RestoreResult } from '@contract';

export type Outcome =
  | { kind: 'apply'; result: CleanupApplyResult }
  | { kind: 'remove'; result: BulkAssetResult }
  | { kind: 'restore'; batch: string; result: RestoreResult }
  | { kind: 'purge'; batch: string };
export type Action = Outcome['kind'];
export type Receipt = Outcome | { kind: 'failure'; action: Action; error: unknown };
export interface OperationState { pending: Action | null; consumed: string | null; receipt: Receipt | null }

// A re-read requires a new confirmation, even if its content happens to be equal.
// Assign observation IDs without retaining plan/trash GET bodies in the session store.
const readIds = new WeakMap<object, number>();
let nextReadId = 0;
export function readVersion(data: object, generation: number, revision = '') {
  let id = readIds.get(data);
  if (id === undefined) { id = ++nextReadId; readIds.set(data, id); }
  return `${id}:${generation}:${revision}`;
}

export class CleanupSession {
  private state: OperationState = { pending: null, consumed: null, receipt: null };
  private listeners = new Set<() => void>();
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: OperationState) {
    this.state = state;
    this.listeners.forEach(listener => listener());
  }
  canStart(version: string | null) {
    return version !== null && !this.state.pending && version !== this.state.consumed;
  }
  async run(action: Action, version: string, perform: () => Promise<Outcome>) {
    if (!this.canStart(version)) return;
    this.publish({ pending: action, consumed: version, receipt: this.state.receipt });
    let receipt: Receipt;
    try { receipt = await perform(); }
    catch (error) { receipt = { kind: 'failure', action, error }; }
    this.publish({ pending: null, consumed: version, receipt });
  }
}

// A rescan can unmount the entire view before a write resolves. Keep only this session's
// in-flight lock and last receipt per repo, never a request to replay on remount.
const sessions = new Map<string, CleanupSession>();
export function sessionFor(repo: string) {
  let session = sessions.get(repo);
  if (!session) { session = new CleanupSession(); sessions.set(repo, session); }
  return session;
}
