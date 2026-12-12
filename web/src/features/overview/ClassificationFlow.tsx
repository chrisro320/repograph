import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Box, FileText, Image, Music, Tags } from 'lucide-react';
import type { ClassifyScope, Taxonomy } from '@contract';
import { number, t } from '../../i18n';
import { href } from '../../routes';
import { useCategoryPreviewLayer } from '../../shared/CategoryPreviewPopover';
import { previewFilename } from '../../shared/categoryPreview';
import { ClassificationIcon } from '../../shared/ClassificationIcon';
import { judgeKinds } from '../../shared/judgeStart';
import { ContactImage } from '../../shared/previews';
import './classificationFlow.css';

type Samples = NonNullable<Taxonomy['unjudged_previews']>;

function SampleLinks({ scope, samples, close }: { scope: ClassifyScope; samples: Samples; close: () => void }) {
  if (scope === 'docs') return <div className="ov-sample-docs">
    {samples.docs.slice(0, 4).map(doc => {
      const excerpt = doc.excerpt.trim();
      return <a key={doc.path} href={href('docs', { path: doc.path })} onClick={close} title={doc.path}>
        <strong>{doc.title || previewFilename(doc.path)}</strong>
        <small>{excerpt && excerpt !== doc.title.trim() ? excerpt : doc.path}</small>
      </a>;
    })}
  </div>;
  return <div className="category-preview-grid" data-kind="leaf" data-count={samples.assets.length}>
    {samples.assets.slice(0, 4).map(({ path, kind, mtime }) => <a key={path} className="category-preview-tile"
      href={href('assets', { path, preview: 1 })} title={path} onClick={close}>
      <span className="category-preview-frame">
        {kind === 'image' || kind === 'video' ? <ContactImage path={path} mtime={mtime} kind={kind} w={160} />
          : kind === 'audio' ? <Music aria-hidden="true" /> : <Box aria-hidden="true" />}
      </span>
      <span className="category-preview-file">{previewFilename(path)}</span>
    </a>)}
  </div>;
}

function SampleInput({ scope, taxonomy, active, select }: {
  scope: ClassifyScope; taxonomy: Taxonomy; active: boolean; select: (scope: ClassifyScope | null) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  const samples = taxonomy.unjudged_previews;
  const count = taxonomy.counts[scope].unjudged;
  const available = !!count && !!samples?.[scope].length;
  const visible = available && active;
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  const close = useCallback(() => { cancel(); select(null); }, [cancel, select]);
  const popup = useCategoryPreviewLayer(visible ? trigger.current : null, close, undefined, 'vertical');
  const open = () => { cancel(); select(scope); };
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

  if (!count) return null;
  const Icon = scope === 'assets' ? Image : FileText;
  const label = t.overview.unjudgedPreview(scope);
  const content = <><Icon size={20} aria-hidden="true" /><span><span className="ov-scope-name">{judgeKinds[scope]} </span><b>{number.format(count)}</b></span></>;
  if (!available) return <span className="ov-flow-input" role="img" aria-label={`${label} · ${number.format(count)}`}>{content}</span>;
  return <>
    <button type="button" ref={trigger} className="ov-flow-input" data-scope={scope} aria-controls={id} aria-expanded={visible}
      aria-label={`${t.shared.categoryPreviewPopover.namedPreview(label)} · ${number.format(count)}`}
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
      {visible && <>
        <div className="category-preview-title-row"><strong>{label}</strong><span className="category-preview-meta">{number.format(count)}</span></div>
        <SampleLinks scope={scope} samples={samples} close={close} />
      </>}
    </div>
  </>;
}

export function ClassificationFlow({ taxonomy, actionable, starting, onStart }: {
  taxonomy: Taxonomy; actionable: number; starting: boolean; onStart: () => void;
}) {
  const [active, select] = useState<ClassifyScope | null>(null);
  const total = taxonomy.counts.assets.unjudged + taxonomy.counts.docs.unjudged;
  return <div className="ov-flow ov-classify">
    <div className="ov-flow-inputs">
      <SampleInput scope="assets" taxonomy={taxonomy} active={active === 'assets'} select={select} />
      <SampleInput scope="docs" taxonomy={taxonomy} active={active === 'docs'} select={select} />
    </div>
    {actionable > 0 ? <button type="button" className="ov-judge-cta" disabled={starting} aria-busy={starting} onClick={onStart}>
      <ClassificationIcon size={24} />
      {starting ? t.overview.classifying : t.shared.judgeEntryButton.classifyWithAI}
      {!starting && actionable !== total && ` · ${number.format(actionable)}`}
    </button> : <ClassificationIcon size={24} />}
    <span className="ov-flow-output" aria-hidden="true"><Tags size={20} />{t.overview.classificationResult}</span>
  </div>;
}
