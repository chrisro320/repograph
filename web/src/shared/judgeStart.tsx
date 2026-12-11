import { t } from '../i18n';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { JudgePlanInput } from '@contract';
import { api, RequestError } from '../api';
import { errorMessage } from '../api/hooks';
import { ArrowLink } from '../design/ui';
import { href } from '../routes';

export const judgeKinds = { assets: t.shared.judgeStart.asset, docs: t.shared.judgeStart.document } as const;

export function useJudgeStart(onStarted: () => void) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const inFlight = useRef(false);

  async function start(input: JudgePlanInput): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setError(null);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const plan = await api.planJudge(input);
        if (plan.items.assets + plan.items.docs === 0) {
          onStarted();
          return;
        }
        if (!plan.free_models.length && plan.paid === null) {
          setError(<>{input.kinds.length === 1 && input.kinds[0] === 'assets' ? t.shared.judgeStart.noImageModel : t.shared.judgeStart.noAvailableModel}{' '}<ArrowLink to={href('settings', { section: 'models' })}>{t.shared.judgeStart.adjustModel}</ArrowLink></>);
          return;
        }
        try {
          await api.startJudgeBatch({ token: plan.token, allow_paid: plan.paid !== null });
        } catch (failure) {
          if (attempt === 0 && failure instanceof RequestError && failure.status === 409) continue;
          throw failure;
        }
        onStarted();
        return;
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }

  return { start, starting, error };
}
