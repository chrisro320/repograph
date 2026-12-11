import { t } from '../../i18n';
import { useSyncExternalStore } from 'react';
import type { AssistantPlugin } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';

export interface NoteRun { text: string; status: string; error: string; running: boolean }

const runs = new Map<string, NoteRun>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function put(sha: string, change: Partial<NoteRun>) {
  const current = runs.get(sha);
  if (!current) return;
  runs.set(sha, { ...current, ...change });
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useNoteRun(sha: string) {
  return useSyncExternalStore(subscribe, () => runs.get(sha));
}

export async function explain(sha: string, assistant: AssistantPlugin) {
  if (controllers.has(sha)) return;
  const controller = new AbortController();
  controllers.set(sha, controller);
  runs.set(sha, { text: '', status: '', error: '', running: true });
  notify();
  let ended = false;
  try {
    await api.explainCommit(sha, { plugin: assistant.plugin, revision: assistant.revision }, event => {
      const run = runs.get(sha);
      if (!run) return;
      if (event.event === 'status') put(sha, { status: event.data.text });
      else if (event.event === 'text_delta') put(sha, { text: run.text + event.data.text, status: '' });
      else if (event.event === 'text_rewind') put(sha, { text: run.text.slice(0, event.data.length) });
      else if (event.event === 'error') { ended = true; put(sha, { error: event.data.message }); }
      else if (event.event === 'turn_done') {
        ended = true;
        if (event.data.cancelled) runs.delete(sha);
      }
    }, controller.signal);
    if (!ended) put(sha, { error: t.git.noteDisconnected });
  } catch (failure) {
    if (controller.signal.aborted) runs.delete(sha);
    else put(sha, { error: errorMessage(failure) });
  } finally {
    controllers.delete(sha);
    put(sha, { running: false, status: '' });
    notify();
  }
}

export function stopExplaining(sha: string) {
  controllers.get(sha)?.abort();
}
