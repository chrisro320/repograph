import { t } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { SetCandidateGroup, SetCandidateReview as Review } from '@contract';
import { api, RequestError } from '../../api';
import { useRead } from '../../api/hooks';
import { Dialog, Empty } from '../../design/ui';
import { SetThumb } from '../../shared/SetThumb';
import type { ManageNotice } from '../../shared/manageNotice';
import { Failure } from '../../shared/ui';

export function SetCandidateReview({ onClose, onNotice, onSkipped, receipt }: {
  onClose: () => void; onNotice: (notice: ManageNotice) => void; onSkipped: (key: string, title: string) => void; receipt: ReactNode;
}) {
  const { resource, retry } = useRead('setCandidates', []);
  const review = resource.state === 'ready' ? resource.data : null;
  const region = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [handled, setHandled] = useState<{ review: Review; key: string } | null>(null);
  const [error, setError] = useState<{ error: unknown } | null>(null);
  useLayoutEffect(() => { region.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (review?.ready !== false) return;
    const timer = window.setTimeout(retry, 500);
    return () => window.clearTimeout(timer);
  }, [review, retry]);

  async function decide(group: SetCandidateGroup, accept: boolean) {
    if (pending.current || !review?.ready) return;
    pending.current = true;
    setBusy(group.key);
    setError(null);
    try {
      if (accept) {
        const { item } = await api.createSet({ title: group.title, paths: group.members.map(({ path }) => path) }, review.revision, true);
        onNotice({ message: t.assets.sets.created(item.title), undoable: true });
      } else {
        await api.setCandidateDismissal({ key: group.key, dismissed: true }, review.revision);
        onSkipped(group.key, group.title);
      }
      setHandled({ review, key: group.key });
      if (region.current?.contains(document.activeElement)) region.current.focus({ preventScroll: true });
    } catch (error) {
      setError({ error });
      if (error instanceof RequestError && error.status === 409) retry();
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  const items = handled && handled.review === review ? review.items.filter(group => group.key !== handled.key) : review?.items;
  return <Dialog title={t.assets.sets.assetSetCandidates} open onClose={() => { if (!pending.current) onClose(); }}>
    <div className="set-candidate-review" ref={region} tabIndex={-1}>
      {resource.state === 'error' ? <Failure error={resource.error} retry={retry} />
        : !review?.ready ? <p className="muted" role="status">{t.assets.sets.comparingAssets}</p> : <>
          {error && <Failure error={error.error} />}
          {items?.length ? <div className="set-candidate-groups" aria-busy={busy !== null}>{items.map(group => <section key={group.key} className="set-role">
            <h3>{group.title}</h3>
            <p className="muted">{group.clues.join('；')}</p>
            <ul>{group.members.map(member => <li className="set-member" key={member.path} data-file-path={member.path}>
              <SetThumb item={member} kind={member.kind} />
              <span className="set-member-name">{member.path}</span>
            </li>)}</ul>
            <div className="set-candidate-actions">
              <button type="button" className="button primary" disabled={busy !== null} onClick={() => void decide(group, true)}>{t.assets.sets.createAssetSet}</button>
              <button type="button" className="button" disabled={busy !== null} onClick={() => void decide(group, false)}>{t.assets.sets.skip}</button>
            </div>
          </section>)}</div> : <div className="panel-section" role="status"><Empty title={t.assets.sets.noNewCandidatesFound} /></div>}
        </>}
    </div>
    {receipt}
  </Dialog>;
}
