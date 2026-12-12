import type { ButtonHTMLAttributes } from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from '../design/ui';

export function AssistantAction({ children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <Button {...props} className={`quiet assistant-action ${className}`}>
    <Sparkles size={16} aria-hidden="true" />{children}
  </Button>;
}
