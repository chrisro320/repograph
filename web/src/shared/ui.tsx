import { t } from '../i18n';
import { AlertCircle } from 'lucide-react';
import type { ZoneRole } from '@contract';
import { errorDetails, errorMessage } from '../api/hooks';
import { Button, Tag } from '../design/ui';
import { roles } from './format';

export function Failure({ error, retry, operation }: { error: unknown; retry?: () => void; operation?: string }) {
  const details = errorDetails(error);
  return <div className="message failure">
    <div role="alert"><AlertCircle size={16} aria-hidden="true" /><b>{t.shared.ui.operationFailure(operation, errorMessage(error))}</b></div>
    {retry && <Button onClick={retry}>{t.common.retry}</Button>}
    {details && <details key={details}><summary>{t.shared.ui.technicalDetails}</summary><pre tabIndex={0}>{details}</pre></details>}
  </div>;
}

const roleTones: Partial<Record<ZoneRole, string>> = { canonical: 'tag-accent', production: 'tag-good', experiment: 'tag-warm', code: 'tag-square' };
export function RoleLabel({ role }: { role: ZoneRole }) {
  return <Tag className={`role-label ${roleTones[role] ?? ''}`}>{roles[role]}</Tag>;
}
