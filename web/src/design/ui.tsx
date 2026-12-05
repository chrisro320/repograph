import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { ArrowRight, LoaderCircle, X } from 'lucide-react';

export function Button({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={`button ${className}`} {...props} />;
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

export function PageHeading({ name, title, tools }: { name: string; title: ReactNode; tools?: ReactNode }) {
  return <header className="page-heading"><div className="page-heading-title">
    <h1>{title}</h1>
    {name !== title && <span className="page-collection">{name}</span>}
  </div>{tools && <div className="heading-tools">{tools}</div>}</header>;
}

type PanelResize = Pick<Parameters<typeof ResizeHandle>[0], 'property' | 'storageKey' | 'min' | 'max' | 'reserve' | 'scope' | 'label'>;

const defaultPanelResize: PanelResize = { property: '--drawer-user', storageKey: 'repograph.drawer-width',
  min: 280, max: 720, reserve: 560, scope: 'root', label: '調整右側面板寬度' };

export function Panel({ children, className = '', label, resize = defaultPanelResize }: {
  children: ReactNode; className?: string; label: string; resize?: PanelResize;
}) {
  return <aside className={`panel ${className}`} aria-label={label}>
    <ResizeHandle key={resize.storageKey} edge="start" {...resize} />
    <div className="panel-content">{children}</div>
  </aside>;
}

export function PanelHeading({ children, kicker, onClose }: { children: ReactNode; kicker?: string; onClose?: () => void }) {
  return <div className="panel-heading"><div>{kicker && <div className="kicker">{kicker}</div>}<h2>{children}</h2></div>
    {onClose && <button type="button" className="icon-button" aria-label="關閉面板" onClick={onClose}><X size={18} /></button>}
  </div>;
}

export function Loading({ children = '讀取中…' }: { children?: ReactNode }) {
  return <div className="message loading" role="status"><LoaderCircle aria-hidden="true" size={17} />{children}</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="message empty"><b>{title}</b>{children && <div>{children}</div>}</div>;
}

export function VolumeBar({ size, max }: { size: number; max: number }) {
  return <span className="volume-bar" aria-hidden="true" title="相對最大項目的體積（平方根刻度）">
    <span style={{ '--volume': `${max > 0 ? Math.sqrt(size / max) * 100 : 0}%` } as CSSProperties} />
  </span>;
}

export function ArrowLink({ to, children }: { to: string; children: ReactNode }) {
  return <a href={to} className="arrow-link">{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

export function ResizeHandle({ label, property, storageKey, min, max = Infinity, reserve, edge = 'end', scope = 'parent', className = '' }: {
  label: string; property: `--${string}`; storageKey: string; min: number; max?: number;
  reserve: number; edge?: 'start' | 'end'; scope?: 'parent' | 'root'; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastTap = useRef(-Infinity);
  const [saved, setSaved] = useState<number | null>(() => {
    try {
      const value = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(value) && value >= min && value <= max) return value;
    } catch {}
    return null;
  });
  const [measured, setMeasured] = useState<number | null>(null);
  const [available, setAvailable] = useState(min);
  const target = () => scope === 'root' ? document.documentElement : ref.current?.parentElement?.parentElement ?? null;
  const panelWidth = () => Math.round(ref.current?.parentElement?.getBoundingClientRect().width ?? 0);
  const limit = () => Math.round(Math.max(min, Math.min(max, (scope === 'root' ? window.innerWidth : target()?.clientWidth ?? min + reserve) - reserve)));
  useLayoutEffect(() => {
    const element = target();
    if (saved === null) element?.style.removeProperty(property);
    else element?.style.setProperty(property, `${saved}px`);
    const measure = () => {
      setMeasured(panelWidth());
      if (max === Infinity) setAvailable(limit());
    };
    measure();
    if (max !== Infinity || !element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [property, saved, scope, min, max, reserve]);
  const clamp = (value: number) => Math.round(Math.max(min, Math.min(value, limit())));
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
  const width = (max === Infinity ? measured : saved ?? measured) ?? min;
  const maximum = max === Infinity ? available : max;
  const key = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = (event.shiftKey ? 48 : 16) * sign;
    const keys: Record<string, number | null> = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: maximum, Enter: null };
    if (!(event.key in keys)) return;
    event.preventDefault();
    commit(keys[event.key]);
  };
  return <div ref={ref} className={`resize-handle ${className}`} data-edge={edge} role="separator" aria-orientation="vertical" aria-label={label}
    aria-valuenow={width} aria-valuemin={min} aria-valuemax={maximum} tabIndex={0} title={`${label}：拖曳調整，雙擊還原`}
    onPointerDown={drag} onKeyDown={key} />;
}

function onDialogBackdrop(event: ReactMouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export function Dialog({ title, open, onClose, onKeyDown, children }: { title: string; open: boolean; onClose: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDialogElement>) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPressed = useRef(false);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  return <dialog className="dialog" ref={ref} aria-labelledby={id} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); onClose(); }}
    onPointerDownCapture={event => { backdropPressed.current = event.isPrimary && event.button === 0 && onDialogBackdrop(event); }}
    onClick={event => {
      const dismiss = backdropPressed.current && onDialogBackdrop(event);
      backdropPressed.current = false;
      if (dismiss) onClose();
    }}><div className="dialog-inner"><div className="dialog-title"><h2 id={id}>{title}</h2>
    <button type="button" className="icon-button" aria-label="關閉" onClick={onClose}><X size={19} /></button>
  </div>{children}</div></dialog>;
}
