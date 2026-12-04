import { replaceEqualDeep } from '@tanstack/query-core';
import type { JobState, Meta } from '@contract';
import type { Client } from './client';

interface ScanSnapshot {
  meta: Meta | null;
  error: unknown;
  rescanning: boolean;
  rescanError: unknown;
}

const busy = (state: JobState) => state === 'pending' || state === 'running';

/** All readers share one metadata request, one timer and the result of the rescan POST. */
export class ScanStore {
  private snapshot: ScanSnapshot = { meta: null, error: null, rescanning: false, rescanError: null };
  private listeners = new Set<() => void>();
  private readers = 0;
  private request: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private transport: Pick<Client, 'meta' | 'rescan'>, private changed: (scope: 'scan' | 'hygiene') => void) {}

  getSnapshot = () => this.snapshot;

  retain = () => {
    if (++this.readers === 1) this.refresh();
    return () => { if (--this.readers === 0 && !this.snapshot.rescanning) this.stopPolling(); };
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
  }

  private schedule() {
    const { meta, error, rescanning } = this.snapshot;
    clearTimeout(this.timer);
    if (!this.readers || rescanning) return;
    const active = error != null || !meta || busy(meta.scan.state) || busy(meta.hygiene.state);
    this.timer = setTimeout(this.refresh, active ? 1000 : 2000);
  }

  private publish(meta: Meta) {
    const previous = this.snapshot.meta;
    if (!this.snapshot.rescanning && this.snapshot.error === null && replaceEqualDeep(previous, meta) === previous) return;
    this.snapshot = { ...this.snapshot, meta, error: null, rescanning: false };
    if (meta.scan.version !== (previous?.scan.version ?? 0)) this.changed('scan');
    else if (previous && previous.hygiene.state !== meta.hygiene.state) this.changed('hygiene');
    this.notify();
  }

  private async sample(rescan = false) {
    clearTimeout(this.timer);
    const controller = this.request = new AbortController();
    if (rescan) {
      this.snapshot = { ...this.snapshot, rescanning: true, rescanError: null };
      this.notify();
    }
    try {
      const meta = await (rescan ? this.transport.rescan() : this.transport.meta(controller.signal));
      if (!controller.signal.aborted) this.publish(meta);
    } catch (error) {
      if (controller.signal.aborted) return;
      this.snapshot = rescan ? { ...this.snapshot, rescanning: false, rescanError: error } : { ...this.snapshot, error };
      this.notify();
    } finally {
      if (this.request === controller) {
        this.request = null;
        this.schedule();
      }
    }
  }

  refresh = () => { if (!this.request) void this.sample(); };

  filesChanged() {
    this.stopPolling();
    // The move already waited for its scan. Sample its version rather than
    // invalidating twice if a poll saw the swap before the POST returned.
    if (this.snapshot.rescanning || this.snapshot.rescanError !== null) {
      this.snapshot = { ...this.snapshot, rescanning: false, rescanError: null };
      this.notify();
    }
    return this.sample();
  }

  rescan = () => {
    if (this.snapshot.rescanning) return;
    this.stopPolling();
    void this.sample(true);
  };
}
