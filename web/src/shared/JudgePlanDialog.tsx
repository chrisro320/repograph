import { useEffect, useEffectEvent, useState } from 'react';
import type { JudgePlan, JudgePlanInput } from '@contract';
import { api, RequestError } from '../api';
import { errorMessage } from '../api/hooks';
import { spring } from '../design/motion';
import { ArrowLink, Button, Dialog } from '../design/ui';
import { href } from '../routes';
import { number } from './format';
import { PendingStatus, useDelayedPending } from './PendingStatus';

export const judgeMoney = (amount: number) => {
  const digits = amount > 0 && amount < 0.01 ? 1 - Math.floor(Math.log10(amount)) : 2;
  const scale = 10 ** digits;
  return `US$${(Math.ceil(amount * scale - 1e-9) / scale).toFixed(digits)}`;
};
export const judgeKinds = { assets: '素材', docs: '文件' } as const;

export function JudgePlanDialog({ input, done, close }: { input: JudgePlanInput; done: () => void; close: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [plan, setPlan] = useState<JudgePlan | null>(null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [planning, setPlanning] = useState(true);
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState<'started' | 'dismissed' | null>(null);
  const closed = useEffectEvent((outcome: NonNullable<typeof closing>) => {
    if (outcome === 'started') done();
    else close();
  });
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closed(closing), spring('smooth').duration);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const pending = useDelayedPending(planning || starting);
  const count = (plan?.items.assets ?? 0) + (plan?.items.docs ?? 0);
  const models = plan ? [
    ...plan.free_models.map(label => ({ label })),
    ...(plan.paid ? [{ label: plan.paid.label }] : []),
  ] : [];
  const ready = !!plan && count > 0 && models.length > 0 && !planning && !starting && !stale && !closing;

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
    setPlan(null); setStale(false); setError(''); setPlanning(true); setAttempt(attempt + 1);
  }

  async function start() {
    if (!plan || !ready) return;
    setStarting(true); setError('');
    try {
      const request = { token: plan.token, allow_paid: plan.paid !== null };
      await api.startJudgeBatch(request);
      setClosing('started');
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof RequestError && failure.status === 409) setStale(true);
    } finally {
      setStarting(false);
    }
  }

  const dismiss = () => { if (!starting && !closing) setClosing('dismissed'); };
  return <Dialog title="確認送去判讀" open={!closing} onClose={dismiss}>
    <div className="judge-confirm">
      <div className="judge-confirm-estimate" aria-busy={planning}>
        {plan ? <>
          <div>
            {count > 0
              ? <p><strong>{number.format(count)} 個檔案</strong> · {plan.kinds.map(scope => `${judgeKinds[scope]} ${number.format(plan.items[scope])}`).join('、')}</p>
              : <p className="judge-warning">目前沒有待分類檔案。</p>}
            {plan.bootstrap.length > 0 && <p>{plan.bootstrap.map(scope => judgeKinds[scope]).join('、')}還沒有資料夾，會先自動建立。</p>}
          </div>
          {models.length === 1
            ? <p className="judge-model-single"><strong>模型</strong><span>{models[0].label}</span></p>
            : <div><strong>模型</strong>
              {models.length > 1
                ? <ol className="judge-model-list">{models.map((model, index) => <li key={`${index}:${model.label}`}>
                  <span className="judge-model-role">{index === 0 ? '優先' : models.length > 2 ? `備用 ${index}` : '備用'}</span>
                  <span>{model.label}</span>
                </li>)}</ol>
                : <p className="judge-missing">{input.kinds.length === 1 && input.kinds[0] === 'assets' ? '沒有能讀圖片的模型。' : '沒有可用的模型。'}<ArrowLink to={href('settings', { section: 'models' })}>調整模型</ArrowLink></p>}
            </div>}
          {count > 0 && plan.paid && <p>最多 {judgeMoney(plan.paid.max_usd)}</p>}
        </> : <PendingStatus label="估算中…" show={pending && planning} />}
      </div>
      <div className="judge-feedback" aria-live="polite">{error ? <p className="judge-warning">{error}{stale && ' 請重新估算後再開始。'}</p>
        : <PendingStatus label="啟動中…" show={pending && starting} />}</div>
      <div className="judge-actions">
        <Button className="quiet" onClick={dismiss} disabled={starting || !!closing}>返回</Button>
        {stale || (!planning && !plan) ? <Button className="primary" onClick={replan}>重新估算</Button> :
          <Button className="primary" disabled={!ready} onClick={() => void start()}>
            開始判讀
          </Button>}
      </div>
    </div>
  </Dialog>;
}
