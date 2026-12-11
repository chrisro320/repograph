import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { t } from '../../i18n';
import { toggleAssistant, useAssistant } from '../../shared/assistantStore';
import { onAssistantMove } from './assistantPlacement';
import type { AssistantSpot } from './assistantPlacement';
import './assistant.css';

type Drag = { id: number; x: number; y: number; from: AssistantSpot; at: AssistantSpot | null };

const storageKey = 'repograph.assistant.bubble';
const size = 48;
const margin = 12;
const travel = 4;
const restDelay = 2_500;
const home: AssistantSpot = { right: 28, bottom: 104 };

function clamp(spot: AssistantSpot): AssistantSpot {
  const limit = (value: number, extent: number) => Math.min(Math.max(value, margin), Math.max(margin, extent - size - margin));
  return { right: limit(spot.right, window.innerWidth), bottom: limit(spot.bottom, window.innerHeight) };
}

function savedSpot(): AssistantSpot {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved === 'object' && 'right' in saved && 'bottom' in saved
      && Number.isFinite(saved.right) && Number.isFinite(saved.bottom)) return { right: Number(saved.right), bottom: Number(saved.bottom) };
  } catch {}
  return home;
}

export function AssistantBubble({ onPositionChange }: { onPositionChange: (spot: AssistantSpot) => void }) {
  const assistant = useAssistant();
  const [spot, setSpot] = useState(savedSpot);
  const [live, setLive] = useState<AssistantSpot | null>(null);
  const [idle, setIdle] = useState(false);
  const [wake, setWake] = useState(0);
  const [, setViewport] = useState(0);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const hovered = useRef(false);
  const keyboard = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => { if (!hovered.current && !keyboard.current && !drag.current) setIdle(true); }, restDelay);
    return () => clearTimeout(timer);
  }, [wake]);
  useEffect(() => {
    const resized = () => setViewport(n => n + 1);
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  useEffect(() => onAssistantMove(next => {
    const at = clamp(next);
    setSpot(at);
    try { localStorage.setItem(storageKey, JSON.stringify(at)); } catch {}
  }), []);
  const shown = live ?? clamp(spot);
  useLayoutEffect(() => { onPositionChange(shown); }, [shown.right, shown.bottom, onPositionChange]);
  function nudge() {
    setIdle(false);
    setWake(n => n + 1);
  }
  function down(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    dragged.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: shown, at: null };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!current.at && Math.hypot(dx, dy) < travel) return;
    current.at = clamp({ right: current.from.right - dx, bottom: current.from.bottom - dy });
    setLive(current.at);
  }
  function up(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (!current.at) return;
    dragged.current = true;
    setSpot(current.at);
    setLive(null);
    nudge();
    try { localStorage.setItem(storageKey, JSON.stringify(current.at)); } catch {}
  }
  function click(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail !== 0 && dragged.current) return;
    toggleAssistant();
  }
  return <button type="button" id="assistant-trigger" className="assistant-bubble" aria-expanded={assistant.open} aria-controls="assistant-drawer"
    aria-label={assistant.busy ? t.assistant.answering : t.assistant.title} title={t.assistant.draggable} inert={assistant.open}
    data-idle={idle || undefined} data-dragging={live ? '' : undefined} data-busy={assistant.busy || undefined} data-hidden={assistant.open || undefined}
    style={{ right: shown.right, bottom: shown.bottom }}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
    onPointerEnter={() => { hovered.current = true; setIdle(false); }}
    onPointerLeave={() => { hovered.current = false; if (!drag.current) nudge(); }} onClick={click}
    onFocus={event => { keyboard.current = event.currentTarget.matches(':focus-visible'); if (keyboard.current) setIdle(false); }}
    onBlur={() => { if (!keyboard.current) return; keyboard.current = false; nudge(); }}>
    {assistant.busy ? <LoaderCircle size={24} className="spinning" aria-hidden="true" /> : <Sparkles size={24} aria-hidden="true" />}
  </button>;
}
