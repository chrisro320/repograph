import { useEffect, useId, useRef } from 'react';
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { ArrowRight, LoaderCircle, X } from 'lucide-react';

export function Button({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={`button ${className}`} {...props} />;
}

export function Tag({ className = '', children }: { className?: string; children: ReactNode }) {
  return <span className={`tag ${className}`}><i />{children}</span>;
}

export function Stamp({ label, positive = false }: { label: string; positive?: boolean }) {
  return <span className={`review-stamp${positive ? ' positive' : ''}`} aria-hidden="true">{label}</span>;
}

export function PageHeading({ index, name, title, tools }: { index: string; name: string; title: ReactNode; tools?: ReactNode }) {
  return <header className="page-heading"><div>
    <div className="kicker"><span>{index} /</span> {name}</div>
    <h1>{title}</h1>
  </div>{tools && <div className="heading-tools">{tools}</div>}</header>;
}

export function Panel({ children, className = '', label }: { children: ReactNode; className?: string; label: string }) {
  return <aside className={`panel ${className}`} aria-label={label}>{children}</aside>;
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

export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    // Callers usually unmount the dialog instead of closing it, which skips the browser's own focus return.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  return <dialog className="dialog" ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}><div className="dialog-inner"><div className="dialog-title"><h2 id={id}>{title}</h2>
    <button type="button" className="icon-button" aria-label="關閉" onClick={onClose}><X size={19} /></button>
  </div>{children}</div></dialog>;
}
