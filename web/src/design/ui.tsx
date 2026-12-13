import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { ArrowRight, Check, PanelLeft, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { t } from '../i18n';
import { usePresenceMotion } from './motion';
import { focusInOverlay, useOutsideDismiss } from './outsideDismiss';
export { Skeleton } from './skeleton';
export type { SkeletonVariant } from './skeleton';
export function Button({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={`button ${className}`} {...props} />;
}

export function Switch({ checked, disabled = false, busy = false, label, motion = 'bouncy', onChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'checked' | 'disabled' | 'onChange'> & {
  checked: boolean; disabled?: boolean; busy?: boolean; label?: ReactNode; motion?: 'snappy' | 'bouncy'; onChange: (checked: boolean) => void;
}) {
  const unavailable = busy || props['aria-disabled'] === true || props['aria-disabled'] === 'true';
  return <label className="switch">{label && <span className="switch-label">{label}</span>}
    <span className="switch-control" data-motion={motion}>
      <input {...props} type="checkbox" role="switch" checked={checked} disabled={disabled} aria-disabled={unavailable || undefined} aria-busy={busy || undefined}
        onChange={event => { if (!unavailable) onChange(event.currentTarget.checked); }} />
      <span className="switch-track" aria-hidden="true" />
      <span className="switch-thumb" aria-hidden="true">{checked && <Check size={14} strokeWidth={2.5} />}</span>
    </span>
  </label>;
}

export function Tag({ className = '', children }: { className?: string; children: ReactNode }) {
  return <span className={`tag ${className}`}><i />{children}</span>;
}

export function StatusDot({ label, tone = 'neutral', quiet = false }: {
  label: string; tone?: 'neutral' | 'good' | 'warm' | 'alert' | 'empty'; quiet?: boolean;
}) {
  return <span className="atlas-status" data-tone={tone} title={label}><span className={quiet ? 'visually-hidden' : undefined}>{label}</span></span>;
}

export function Stamp({ label, positive = false }: { label: string; positive?: boolean }) {
  return <span className={`review-stamp${positive ? ' positive' : ''}`} aria-hidden="true">{label}</span>;
}

export const DirectoryToggle = createContext<{ open: boolean; toggle: () => void; controls: string } | null>(null);

export function PageHeading({ name, title, tools }: { name?: ReactNode; title: ReactNode; tools?: ReactNode }) {
  const directory = useContext(DirectoryToggle);
  return <header className="page-heading">
    {directory && <button type="button" className="icon-button directory-toggle" aria-expanded={directory.open} aria-controls={directory.controls}
      aria-label={directory.open ? t.design.collapseDirectory : t.design.expandDirectory} title={directory.open ? t.design.collapseDirectory : t.design.expandDirectory} onClick={directory.toggle}>
      <PanelLeft size={16} aria-hidden="true" />
    </button>}
    <div className="page-heading-title">
      <h1>{title}</h1>
      {name != null && name !== title && <span className="page-collection">{name}</span>}
    </div>{tools && <div className="heading-tools">{tools}</div>}</header>;
}

export function Panel({ children, className = '', label }: { children: ReactNode; className?: string; label: string }) {
  return <aside className={`panel ${className}`} aria-label={label}>
    <ResizeHandle edge="start" scope="root" property="--drawer-user" storageKey="repograph.drawer-width"
      min={280} max={720} reserve={560} label={t.design.resizePanel} />
    <div className="panel-content">{children}</div>
  </aside>;
}

export function PanelHeading({ children, kicker, onClose }: { children: ReactNode; kicker?: string; onClose?: () => void }) {
  const heading = useRef<HTMLDivElement>(null);
  useOutsideDismiss(heading, onClose);
  return <div ref={heading} className="panel-heading"><div>{kicker && <div className="kicker">{kicker}</div>}<h2>{children}</h2></div>
    {onClose && <button type="button" className="icon-button" aria-label={t.design.closePanel} onClick={onClose}><X size={20} /></button>}
  </div>;
}

export function Empty({ title, children, icon: Icon, action, page = false }: {
  title: string; children?: ReactNode; icon?: LucideIcon; action?: ReactNode; page?: boolean;
}) {
  return <div className={page ? 'message empty empty-page' : 'message empty'}>
    {Icon && <Icon size={24} strokeWidth={1.5} aria-hidden="true" />}
    <b>{title}</b>{children && <div>{children}</div>}
    {action && <div className="empty-action">{action}</div>}
  </div>;
}

export function ArrowLink({ to, children }: { to: string; children: ReactNode }) {
  return <a href={to} className="arrow-link">{children}<ArrowRight size={16} aria-hidden="true" /></a>;
}

export function ResizeHandle({ label, property, storageKey, min, max, reserve, edge = 'end', scope = 'parent', className = '' }: {
  label: string; property: `--${string}`; storageKey: string; min: number; max: number;
  reserve: number; edge?: 'start' | 'end'; scope?: 'parent' | 'root'; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastTap = useRef(-Infinity);
  const [saved, setSaved] = useState<number | null>(() => {
    try {
      const value = Number(localStorage.getItem(storageKey));
      if (value >= min && value <= max) return value;
    } catch {}
    return null;
  });
  const [measured, setMeasured] = useState<number | null>(null);
  const target = () => scope === 'root' ? document.documentElement : ref.current?.parentElement?.parentElement ?? null;
  const panelWidth = () => Math.round(ref.current?.parentElement?.getBoundingClientRect().width ?? 0);
  useLayoutEffect(() => {
    const element = target();
    if (saved === null) element?.style.removeProperty(property);
    else element?.style.setProperty(property, `${saved}px`);
    setMeasured(panelWidth());
  }, [property, saved, scope]);
  const clamp = (value: number) => {
    const room = (scope === 'root' ? window.innerWidth : target()?.clientWidth ?? Infinity) - reserve;
    return Math.round(Math.max(min, Math.min(value, max, room)));
  };
  const commit = (value: number | null) => {
    const next = value === null ? null : clamp(value);
    setSaved(next);
    try {
      if (next === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(next));
    } catch {}
  };
  const sign = edge === 'end' ? 1 : -1;
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const element = target();
    const start = panelWidth();
    const origin = event.clientX;
    let next: number | null = null;
    const move = (e: PointerEvent) => {
      if (next === null && Math.abs(e.clientX - origin) < 3) return;
      next = clamp(start + sign * (e.clientX - origin));
      element?.style.setProperty(property, `${next}px`);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', end);
      document.documentElement.removeAttribute('data-resizing');
      if (next !== null) return commit(next);
      const now = performance.now();
      if (now - lastTap.current < 400) {
        lastTap.current = -Infinity;
        commit(null);
      } else lastTap.current = now;
    };
    handle.setPointerCapture(event.pointerId);
    document.documentElement.setAttribute('data-resizing', '');
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', end);
  };
  const width = saved ?? measured ?? min;
  const key = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = (event.shiftKey ? 48 : 16) * sign;
    const keys: Record<string, number | null> = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max, Enter: null };
    if (!(event.key in keys)) return;
    event.preventDefault();
    commit(keys[event.key]);
  };
  return <div ref={ref} className={`resize-handle ${className}`} data-edge={edge} role="separator" aria-orientation="vertical" aria-label={label}
    aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} tabIndex={0} aria-description={t.design.resizeHint(label)}
    onPointerDown={drag} onKeyDown={key} />;
}

function onDialogBackdrop(event: ReactMouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export function Dialog({ title, titleClassName, open, onClose, onKeyDown, children }: { title: string; titleClassName?: string; open: boolean; onClose: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDialogElement>) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const shown = useRef(open);
  const stillOpen = useCallback(() => shown.current, []);
  const exit = usePresenceMotion(ref, stillOpen);
  const backdropPressed = useRef(false);
  const id = useId();
  useLayoutEffect(() => { shown.current = open; }, [open]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      const kept = focusInOverlay() && !dialog.contains(document.activeElement) ? document.activeElement : null;
      if (dialog.open) dialog.close();
      if (kept instanceof HTMLElement) kept.focus({ preventScroll: true });
      else if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  return <dialog className="dialog" ref={exit} aria-labelledby={id} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); onClose(); }}
    onPointerDownCapture={event => { backdropPressed.current = event.isPrimary && event.button === 0 && onDialogBackdrop(event); }}
    onClick={event => {
      const dismiss = backdropPressed.current && onDialogBackdrop(event);
      backdropPressed.current = false;
      if (dismiss) onClose();
    }}><div className="dialog-inner"><div className="dialog-title"><h2 id={id} className={titleClassName}>{title}</h2>
    <button type="button" className="icon-button" aria-label={t.common.close} onClick={onClose}><X size={20} /></button>
  </div>{children}</div></dialog>;
}
