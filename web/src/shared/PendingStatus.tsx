import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import './pendingStatus.css';

export function useDelayedPending(active: boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = window.setTimeout(() => setShown(true), 350);
    return () => window.clearTimeout(timer);
  }, [active]);
  return active && shown;
}

export function PendingStatus({ label, show }: { label: string; show: boolean }) {
  return <div className="pending-status" role="status">{show && <><LoaderCircle className="spinning" size={14} aria-hidden="true" />{label}</>}</div>;
}
