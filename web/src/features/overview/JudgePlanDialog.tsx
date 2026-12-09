import { useEffect, useEffectEvent, useState } from 'react';
import type { JudgePlan, JudgePlanInput } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { spring } from '../../design/motion';
import { Button, Dialog } from '../../design/ui';
import { number } from '../../shared/format';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';

const usd = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
export const judgeMoney = (amount: number) => `US$${usd.format(amount)}`;
export const judgeKinds = { assets: '素材', docs: '文件' } as const;

export function JudgePlanDialog({ input, done, close }: { input: JudgePlanInput; done: (draftId?: string) => void; close: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [plan, setPlan] = useState<JudgePlan | null>(null);
  const [paid, setPaid] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [planning, setPlanning] = useState(true);
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState<{ saved: boolean; id?: string } | null>(null);
  const closed = useEffectEvent((outcome: { saved: boolean; id?: string }) => {
    if (outcome.saved) done(outcome.id);
    else close();
  });
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closed(closing), spring('smooth').duration);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const pending = useDelayedPending(planning || starting);
  const draft = input.work === 'draft';
  const kind = judgeKinds[input.kinds[0]];
  const count = (plan?.items.assets ?? 0) + (plan?.items.docs ?? 0);

  useEffect(() => {
    let current = true;
    void api.planJudge(input).then(next => {
      if (current) { setPlan(next); setPlanning(false); }
    }, failure => {
      if (current) { setError(errorMessage(failure)); setPlanning(false); }
    });
    return () => { current = false; };
  }, [input, attempt]);

  function replan() {
    setPaid(false); setStale(false); setError(''); setPlanning(true); setAttempt(attempt + 1);
  }

  async function start() {
    if (!plan || starting || planning || stale || !count) return;
    setStarting(true); setError('');
    try {
      const request = { token: plan.token, allow_paid: paid && plan.paid !== null };
      if (draft) setClosing({ saved: true, id: (await api.startTaxonomyDraft(request)).id });
      else { await api.startJudgeBatch(request); setClosing({ saved: true }); }
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof RequestError && failure.status === 409) { setStale(true); setPaid(false); }
    } finally {
      setStarting(false);
    }
  }

  const dismiss = () => { if (!starting && !closing) setClosing({ saved: false }); };
  return <Dialog title={draft ? `產生${kind}分類草稿` : '確認送去判讀'} open={!closing} onClose={dismiss}>
    <div className="judge-confirm">
      <p>{draft ? '模型會查看樣本，提出分類樹草稿。不會直接改動分類。' : '兩個模型各自判讀。類別一致且把握度皆達 80% 才會自動放入；其餘有回答的檔案由你決定。'}</p>
      <div className="judge-confirm-estimate" aria-busy={planning}>
        {plan && <>
          <p><strong>{number.format(count)} {draft ? '個樣本' : '個檔案'}</strong> · {plan.kinds.map(scope => `${judgeKinds[scope]} ${number.format(plan.items[scope])}`).join('、')}</p>
          <div><strong>免費模型（依序嘗試）</strong>
            {plan.free_models.length ? <ol>{plan.free_models.map(model => <li key={model}>{model}</li>)}</ol> : <p>沒有可用的免費模型。</p>}
          </div>
          {!plan.distinct_free && <p className="judge-warning">沒有兩個不同的免費模型。{draft ? '草稿由一個模型產生；' : ''}只用免費模型判讀時，每個有回答的檔案最多只有一份意見，會送到「需要你決定」。</p>}
          {plan.paid ? <label className="judge-paid"><input type="checkbox" checked={paid} disabled={planning || starting || stale} onChange={event => setPaid(event.currentTarget.checked)} />
            <span><strong>同意使用付費備援：{plan.paid.label}，最多 {judgeMoney(plan.paid.max_usd)}</strong><small>{draft ? '所有免費模型都無法產生草稿時才使用。' : '只有當這個檔案的免費模型都未能回答時才會使用。'}總花費不會超過上限。</small></span>
          </label> : <p>未設定付費備援。</p>}
        </>}
      </div>
      <PendingStatus label={starting ? '正在啟動工作…' : '正在估算檔案與花費…'} show={pending} />
      <div className="judge-feedback" aria-live="polite">{error && <p className="judge-warning">{error}{stale && ' 請重新估算後再開始。'}</p>}</div>
      <div className="judge-actions">
        <Button className="quiet" onClick={dismiss} disabled={starting || !!closing}>返回</Button>
        {stale || (!planning && !plan) ? <Button className="primary" onClick={replan}>重新估算</Button> :
          <Button className="primary" disabled={!plan || !count || planning || starting} onClick={() => void start()}>
            {draft ? '產生草稿' : '送去判讀'}（{paid ? '允許付費備援' : '只用免費模型'}）
          </Button>}
      </div>
    </div>
  </Dialog>;
}
