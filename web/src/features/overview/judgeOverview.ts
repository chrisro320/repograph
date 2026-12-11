import { t } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { JudgeBatch, Meta, Taxonomy } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { inboxCounts, reviewCountArgs, useInboxCounts } from '../../shared/inboxCounts';

interface Coverage { taxonomy: Taxonomy; reviews: number }
interface BatchSnapshot { key: string; coverage: Coverage }

const active = (batch: JudgeBatch | null) => !!batch && ['organizing', 'running', 'applying', 'cancelling', 'paused'].includes(batch.state);
const expired = t.overview.undoExpired;

export function useJudgeOverview(meta: Meta) {
  const reads = useInboxCounts();
  const enabled = !meta.read_only && meta.judging.classify;
  const read = useRead('judgeBatch', enabled ? [] : null);
  const [snapshot, setSnapshot] = useState<BatchSnapshot | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undone, setUndone] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, retryCoverage] = useState(0);
  const previous = useRef<{ batch: JudgeBatch | null; coverage: Coverage | null }>({ batch: null, coverage: null });
  const presented = useRef<string | null>(null);
  const fetched = read.resource.state === 'ready' ? read.resource.data : previous.current.batch;
  const key = enabled && fetched && !active(fetched) ? `${fetched.id}:${fetched.state}` : null;
  const waiting = key !== null && key !== snapshot?.key;
  const running = enabled && active(fetched) && fetched?.state !== 'paused';
  useBackgroundRead(running, read.retry);

  const live = reads.taxonomy.resource.state === 'ready' && reads.review.resource.state === 'ready'
    ? { taxonomy: reads.taxonomy.resource.data, reviews: reads.review.resource.data.total } : null;
  const settled = snapshot?.key === key;
  const hold = enabled && (active(fetched) || waiting || undoing);
  const coverage = hold ? previous.current.coverage ?? live : live ?? (settled ? snapshot?.coverage : null) ?? previous.current.coverage;
  const batch = enabled ? (waiting ? previous.current.batch : fetched) : null;

  const batchReady = read.resource.state === 'error' ||
    (!read.fetching && read.resource.state === 'ready' && (!waiting || !!error));
  const sectionReady = enabled && (presented.current === meta.project_session || (!!coverage && batchReady));

  useLayoutEffect(() => {
    previous.current = { batch, coverage };
    presented.current = sectionReady ? meta.project_session : null;
  });
  useEffect(() => {
    if (!waiting || key === null) return;
    const abort = new AbortController();
    void api.refreshJudgeCoverage(reviewCountArgs[0], abort.signal).then(coverage => {
      if (!abort.signal.aborted) { setError(''); setSnapshot({ key, coverage }); }
    }, failure => { if (!abort.signal.aborted) setError(errorMessage(failure)); });
    return () => abort.abort();
  }, [key, waiting, attempt]);

  async function undo(batch: JudgeBatch) {
    if (undoing || waiting) return;
    setUndoing(true); setError('');
    try {
      const { revision } = await api.planned();
      const current = await api.judgeBatch();
      if (current?.id !== batch.id || !current.undoable) throw new RequestError(409, 'conflict', expired);
      await api.undo(revision);
    } catch (failure) {
      setError(errorMessage(failure)); setUndoing(false); read.retry();
      return;
    }
    setUndone(batch.id);
    await refreshUndo();
  }

  async function refreshUndo() {
    try {
      await Promise.all([api.refreshJudgeCoverage(reviewCountArgs[0]), api.judgeBatch()]);
      setUndoing(false); setError('');
    } catch (failure) { setError(errorMessage(failure)); }
  }

  function retry() {
    if (undoing && undone) void refreshUndo();
    else if (waiting) { setError(''); retryCoverage(value => value + 1); }
    else read.retry();
  }

  return {
    sectionReady,
    batch, taxonomy: coverage?.taxonomy ?? null, counts: coverage ? inboxCounts(coverage.taxonomy, coverage.reviews) : null,
    taxonomyRead: reads.taxonomy, reviewRead: reads.review, batchError: error || (read.resource.state === 'error' ? errorMessage(read.resource.error) : ''),
    canUndo: enabled && !waiting && !undoing && !read.fetching && read.resource.state === 'ready' && !!batch?.undoable,
    undone: !undoing ? undone : null, retry, undo,
  };
}
