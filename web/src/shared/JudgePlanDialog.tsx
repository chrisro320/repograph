import { useEffect, useEffectEvent, useState } from 'react';
import type { JudgePlan, JudgePlanInput } from '@contract';
import { api, RequestError } from '../api';
import { errorMessage } from '../api/hooks';
import { spring } from '../design/motion';
import { ArrowLink, Button, Dialog } from '../design/ui';
import { href } from '../routes';
import { number } from './format';
import { PendingStatus, useDelayedPending } from './PendingStatus';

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
  const paidOnly = !!plan && !plan.free_models.length;
  const ready = !!plan && !!count && !planning && !starting && !stale && (!paidOnly || (paid && !!plan.paid));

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
    setPlan(null); setPaid(false); setStale(false); setError(''); setPlanning(true); setAttempt(attempt + 1);
  }

  async function start() {
    if (!plan || !ready) return;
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
      {!draft && <p>兩個模型分類一致且把握度皆達 80% 時自動歸類，其餘有效結果送至「需要你決定」。</p>}
      <div className="judge-confirm-estimate" aria-busy={planning}>
        {plan ? <>
          <p><strong>{number.format(count)} {draft ? '個樣本' : '個檔案'}</strong> · {plan.kinds.map(scope => `${judgeKinds[scope]} ${number.format(plan.items[scope])}`).join('、')}</p>
          <div><strong>免費模型（依序嘗試）</strong>
            {plan.free_models.length ? <ol>{plan.free_models.map(model => <li key={model}>{model}</li>)}</ol>
              : <p className="judge-missing">{input.kinds.length === 1 && input.kinds[0] === 'assets' ? '沒有能讀圖片的免費模型。' : '沒有可用的免費模型。'}<ArrowLink to={href('settings', { section: 'models' })}>調整模型</ArrowLink></p>}
          </div>
          {!draft && !plan.distinct_free && <p className="judge-warning">免費模型不足兩個；單一判讀結果送至「需要你決定」。</p>}
          {plan.paid ? <label className="judge-paid"><input type="checkbox" checked={paid} disabled={planning || starting || stale} onChange={event => setPaid(event.currentTarget.checked)} />
            <span><strong>{paidOnly ? '同意使用付費模型' : '同意使用付費備援'}：{plan.paid.label}，最多 {judgeMoney(plan.paid.max_usd)}</strong>
              {!paidOnly && <small>{draft ? '免費模型皆未產生草稿時使用。' : '免費模型皆未回覆該檔案時使用。'}</small>}</span>
          </label> : <p>未設定付費備援。</p>}
        </> : <PendingStatus label="估算中…" show={pending && planning} />}
      </div>
      <div className="judge-feedback" aria-live="polite">{error ? <p className="judge-warning">{error}{stale && ' 請重新估算後再開始。'}</p>
        : <PendingStatus label="啟動中…" show={pending && starting} />}</div>
      <div className="judge-actions">
        <Button className="quiet" onClick={dismiss} disabled={starting || !!closing}>返回</Button>
        {stale || (!planning && !plan) ? <Button className="primary" onClick={replan}>重新估算</Button> :
          <Button className="primary" disabled={!ready} onClick={() => void start()}>
            {draft ? '產生草稿' : '送去判讀'}（{paidOnly ? '使用付費模型' : paid ? '允許付費備援' : '只用免費模型'}）
          </Button>}
      </div>
    </div>
  </Dialog>;
}
