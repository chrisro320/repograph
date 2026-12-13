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

export class ScanStore {
  private snapshot: ScanSnapshot = { meta: null, error: null, rescanning: false, rescanError: null };
  private listeners = new Set<() => void>();
  private readers = 0;
  private request: AbortController | null = null;
  private polling = false;
  private wakePolling = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idleDelay = 2000;

  constructor(private transport: Pick<Client, 'meta' | 'rescan'>, private changed: (meta: Meta, previous: Meta | null) => void) {}

  getSnapshot = () => this.snapshot;

  retain = () => {
    if (++this.readers === 1) {
      if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.visibilityChanged);
      if (typeof window !== 'undefined') window.addEventListener?.('focus', this.wake);
      if (!this.hidden()) this.refresh();
    }
    return () => {
      if (--this.readers === 0) {
        if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.visibilityChanged);
        if (typeof window !== 'undefined') window.removeEventListener?.('focus', this.wake);
        if (!this.snapshot.rescanning) this.stopPolling();
      }
    };
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const release = this.retain();
    return () => { this.listeners.delete(listener); release(); };
  };

  private notify() { this.listeners.forEach(listener => listener()); }

  private hidden() { return typeof document !== 'undefined' && document.hidden; }

  private wake = () => {
    if (!this.readers || this.hidden()) return;
    this.idleDelay = 2000;
    if (this.polling && !this.wakePolling) {
      this.request?.abort();
      this.request = null;
      this.polling = false;
    }
    this.poll(true);
  };

  private visibilityChanged = () => {
    if (this.hidden()) {
      clearTimeout(this.timer);
      if (this.polling) {
        this.request?.abort();
        this.request = null;
        this.polling = false;
        this.wakePolling = false;
      }
    } else this.wake();
  };

  private stopPolling() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = null;
    this.polling = false;
    this.wakePolling = false;
    this.idleDelay = 2000;
  }

  private schedule() {
    const { meta, error, rescanning } = this.snapshot;
    clearTimeout(this.timer);
    if (!this.readers || rescanning || this.hidden()) return;
    const active = error != null || !meta || meta.watch.state !== 'active' || busy(meta.scan.state) || busy(meta.hygiene.state) || meta.checks.running || meta.extracts.running;
    const delay = active ? 1000 : this.idleDelay;
    this.idleDelay = active ? 2000 : Math.min(this.idleDelay * 2, 15000);
    this.timer = setTimeout(this.poll, delay);
  }

  private publish(meta: Meta) {
    const previous = this.snapshot.meta;
    if (!this.snapshot.rescanning && this.snapshot.error === null && replaceEqualDeep(previous, meta) === previous) return;
    this.snapshot = { ...this.snapshot, meta, error: null, rescanning: false };
    this.changed(meta, previous);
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
        this.polling = false;
        this.wakePolling = false;
        this.schedule();
      }
    }
  }

  private poll = (woken = false) => {
    if (!this.request) {
      this.polling = true;
      this.wakePolling = woken;
      void this.sample();
    }
  };

  refresh = () => {
    this.idleDelay = 2000;
    this.poll();
  };

  filesChanged() {
    this.stopPolling();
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
