import type { JobState, Meta } from '@contract';
import type { Client } from './client';

interface ScanSnapshot {
  meta: Meta | null;
  generation: number;
  error: unknown;
  rescanning: boolean;
  rescanError: unknown;
}

const busy = (state: JobState) => state === 'pending' || state === 'running';

/** All readers share one metadata request, one timer and the result of the rescan POST. */
export class ScanStore {
  private snapshot: ScanSnapshot = { meta: null, generation: 0, error: null, rescanning: false, rescanError: null };
  private listeners = new Set<() => void>();
  private readers = 0;
  private request: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  // The server rescanned before acknowledging a move. Start new reads after its first
  // fresh meta sample, so a fast hygiene completion cannot slip between pages and meta.
  moveMeta: Promise<void> | null = null;

  constructor(private transport: Pick<Client, 'meta' | 'rescan'>, private changed: (scope: 'scan' | 'hygiene') => void) {}

  getSnapshot = () => this.snapshot;

  retain = () => {
    if (++this.readers === 1) this.refresh();
    return () => { if (--this.readers === 0) this.stopPolling(); };
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const release = this.retain();
    return () => { this.listeners.delete(listener); release(); };
  };

  private notify() { this.listeners.forEach(listener => listener()); }

  private stopPolling() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = null;
    this.moveMeta = null;
  }

  private schedule() {
    const { meta, error, rescanning } = this.snapshot;
    clearTimeout(this.timer);
    if (this.readers && !rescanning && (error != null || !meta || busy(meta.scan.state) ||
      (meta.scan.state === 'ready' && busy(meta.hygiene.state)))) {
      this.timer = setTimeout(this.refresh, 1000);
    }
  }

  private publish(meta: Meta, rescan: boolean, alreadyReset = false) {
    const previous = this.snapshot.meta;
    // A whole external scan can finish between meta reads; its terminal counters
    // may be our only evidence that a previously ready index was replaced.
    const newRun = previous && !busy(previous.scan.state) && (previous.scan.state !== meta.scan.state ||
      previous.scan.files !== meta.scan.files || previous.scan.bytes !== meta.scan.bytes ||
      previous.scan.duration_ms !== meta.scan.duration_ms);
    const scanBoundary = !previous || rescan || newRun || (busy(previous.scan.state) && !busy(meta.scan.state));
    this.snapshot = { ...this.snapshot, meta, error: null, rescanning: false,
      generation: this.snapshot.generation + (rescan || (!alreadyReset && newRun) ? 1 : 0) };
    if (!alreadyReset) {
      if (scanBoundary) this.changed('scan');
      else if (previous.hygiene.state !== meta.hygiene.state) this.changed('hygiene');
    }
    this.notify();
  }

  private acquireMeta(afterMove = false) {
    if (this.request || this.snapshot.rescanning) return;
    clearTimeout(this.timer);
    const controller = this.request = new AbortController();
    const read = this.transport.meta(controller.signal).then(meta => {
      if (!controller.signal.aborted) this.publish(meta, false, afterMove);
    }, error => {
      if (controller.signal.aborted) return;
      // We have no metadata for the replacement index. Recover like an initial read.
      this.snapshot = { ...this.snapshot, meta: afterMove ? null : this.snapshot.meta, error };
      this.notify();
    }).finally(() => {
      if (this.request !== controller) return;
      this.request = null;
      this.moveMeta = null;
      this.schedule();
    });
    if (afterMove) this.moveMeta = read;
  }

  refresh = () => this.acquireMeta();

  filesChanged() {
    this.stopPolling();
    this.snapshot = { ...this.snapshot, generation: this.snapshot.generation + 1,
      rescanning: false, rescanError: null, error: null };
    this.acquireMeta(true);
    this.changed('scan');
    this.notify();
  }

  rescan = () => {
    if (this.snapshot.rescanning) return;
    this.stopPolling();
    const { generation } = this.snapshot;
    this.snapshot = { ...this.snapshot, rescanning: true, rescanError: null };
    this.notify();
    void this.transport.rescan().then(meta => {
      if (generation === this.snapshot.generation) this.publish(meta, true);
    }, rescanError => {
      if (generation !== this.snapshot.generation) return;
      this.snapshot = { ...this.snapshot, rescanning: false, rescanError };
      this.notify();
    }).finally(() => this.schedule());
  };
}
