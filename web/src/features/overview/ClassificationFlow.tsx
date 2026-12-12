import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Box, Files, FileText, Film, Image, Music, Tags } from 'lucide-react';
import type { MediaKind, Taxonomy } from '@contract';
import { locale, number, t } from '../../i18n';
import { href } from '../../routes';
import { useCategoryPreviewLayer } from '../../shared/CategoryPreviewPopover';
import { previewFilename } from '../../shared/categoryPreview';
import { ClassificationIcon } from '../../shared/ClassificationIcon';
import { kinds } from '../../shared/format';
import { ContactImage } from '../../shared/previews';
import './classificationFlow.css';

type Samples = NonNullable<Taxonomy['unjudged_previews']>;
type PreviewKind = MediaKind | 'doc' | 'assets';
const icons = { image: Image, video: Film, audio: Music, model: Box, doc: FileText, assets: Files };
const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumSignificantDigits: 3 });

function pendingGroups({ counts, unjudged_previews }: Taxonomy) {
  const media = unjudged_previews?.asset_counts ?? { assets: counts.assets.unjudged };
  const totals: Partial<Record<PreviewKind, number>> = { ...media, doc: counts.docs.unjudged };
  return (Object.keys(totals) as PreviewKind[])
    .map(kind => ({ kind, count: totals[kind]! }))
    .filter(group => group.count > 0)
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

function SampleLinks({ kind, samples, close }: { kind: PreviewKind; samples: Samples; close: () => void }) {
  if (kind === 'doc') return <div className="ov-sample-docs">
    {samples.docs.slice(0, 4).map(doc => {
      const excerpt = doc.excerpt.trim();
      return <a key={doc.path} href={href('docs', { path: doc.path })} onClick={close} title={doc.path}>
        <strong>{doc.title || previewFilename(doc.path)}</strong>
        <small>{excerpt && excerpt !== doc.title.trim() ? excerpt : doc.path}</small>
      </a>;
    })}
  </div>;
  const files = samples.assets.filter(file => kind === 'assets' || file.kind === kind).slice(0, 4);
  return <div className="ov-sample-files">
    {files.map(({ path, kind: mediaKind, mtime }) => {
      const thumbnail = mediaKind === 'image' || mediaKind === 'video'
        ? <span className="category-preview-frame"><ContactImage path={path} mtime={mtime} kind={mediaKind} w={160} /></span>
        : null;
      const named = !thumbnail || files.length === 1;
      return <a key={path} href={href('assets', { path, preview: 1 })} title={path} onClick={close}
        className={named ? 'ov-sample-name' : undefined} aria-label={path}>
        {thumbnail}
        {named && <span>{previewFilename(path)}</span>}
      </a>;
    })}
  </div>;
}

function PendingStack({ taxonomy, total }: { taxonomy: Taxonomy; total: number }) {
  const [active, setActive] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  const samples = taxonomy.unjudged_previews;
  const groups = pendingGroups(taxonomy);
  const available = samples && (samples.assets.length > 0 || samples.docs.length > 0);
  const visible = available && active;
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  const close = useCallback(() => { cancel(); setActive(false); }, [cancel]);
  const popup = useCategoryPreviewLayer(visible ? trigger.current : null, close, undefined, 'vertical');
  const open = () => { cancel(); setActive(true); };
  const leave = () => {
    cancel();
    if (visible && !popup.current?.contains(document.activeElement)) timer.current = window.setTimeout(close, 220);
  };

  useEffect(() => {
    if (!visible) return cancel;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (popup.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      close();
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !popup.current?.contains(event.target)) close();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    return () => {
      cancel();
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
    };
  }, [cancel, close, popup, visible]);

  const Icon = icons[groups[0]?.kind] ?? Files;
  const label = `${t.overview.unjudgedPreview} · ${number.format(total)}`;
  const abbreviated = total > 99_999;
  const content = <span className="ov-stack-face">
    <Icon size={24} aria-hidden="true" />
    <b>{abbreviated ? compact.format(total) : number.format(total)}</b>
  </span>;
  if (!available) return <span className="ov-flow-input" role="img" aria-label={label}>{content}</span>;
  return <>
    <button type="button" ref={trigger} className="ov-flow-input" aria-controls={id} aria-expanded={visible}
      aria-label={t.shared.categoryPreviewPopover.namedPreview(label)}
      onPointerEnter={event => {
        if (event.pointerType === 'touch' || event.buttons) return;
        cancel();
        if (!visible) timer.current = window.setTimeout(open, 260);
      }}
      onPointerLeave={event => { if (event.pointerType !== 'touch') leave(); }}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) open(); }} onClick={open}>
      {content}
    </button>
    <div id={id} ref={popup} popover="manual" className="category-preview-popover ov-samples" role="region" aria-label={label}
      onPointerEnter={cancel} onPointerLeave={event => { if (event.pointerType !== 'touch') leave(); }} onFocus={cancel}>
      {visible && abbreviated && <strong>{label}</strong>}
      {visible && groups.map(({ kind, count }) => {
        const GroupIcon = icons[kind] ?? Files;
        const name = kind === 'assets' ? t.overview.asset : kinds[kind];
        return <div key={kind} className="ov-sample-group" data-kind={kind} role="group" aria-label={`${name} · ${number.format(count)}`}>
          <div className="ov-sample-count" aria-hidden="true"><GroupIcon size={20} />{number.format(count)}</div>
          <SampleLinks kind={kind} samples={samples} close={close} />
        </div>;
      })}
    </div>
  </>;
}

export function ClassificationFlow({ taxonomy, total, actionable, starting, onStart }: {
  taxonomy: Taxonomy; total: number; actionable: number; starting: boolean; onStart: () => void;
}) {
  return <div className="ov-flow ov-classify">
    <div className="ov-flow-inputs">
      <PendingStack taxonomy={taxonomy} total={total} />
    </div>
    {actionable > 0 ? <button type="button" className="ov-judge-cta" disabled={starting} aria-busy={starting} onClick={onStart}>
      <ClassificationIcon size={24} />
      {starting ? t.overview.classifying : t.shared.judgeEntryButton.classifyWithAI}
      {!starting && actionable !== total && ` · ${number.format(actionable)}`}
    </button> : <ClassificationIcon size={24} />}
    <span className="ov-flow-output" aria-hidden="true"><Tags size={20} />{t.overview.classificationResult}</span>
  </div>;
}
