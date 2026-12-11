import { t } from '../i18n';
import { useEffect, useState } from 'react';
import type { MermaidConfig } from 'mermaid';

const maxTextSize = 16_000;
const maxLines = 200;
const maxEdges = 150;
let rendering = Promise.resolve();
let nextId = 0;

const diagramThemes = ['paper', 'stone'] as const;
type Diagram = { url: string; alt: string; width: number };

function exceedsLimit(source: string) {
  if (source.length > maxTextSize) return true;
  let newline = source.indexOf('\n');
  for (let line = 1; newline !== -1; line++, newline = source.indexOf('\n', newline + 1)) {
    if (line >= maxLines) return true;
  }
  return false;
}

function diagramConfig(root: HTMLElement): MermaidConfig {
  const style = getComputedStyle(root);
  const color = (token: string) => style.getPropertyValue(token).trim();
  const ink = color('--ink');
  const surface = color('--surface');
  const accent = color('--accent');
  const wash = color('--wash');
  const config = {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    maxTextSize,
    maxEdges,
    theme: 'base',
    fontFamily: color('--font-ui'),
    themeVariables: {
      darkMode: root.dataset.theme === 'stone',
      background: surface,
      primaryColor: color('--accent-wash'),
      primaryTextColor: ink,
      primaryBorderColor: accent,
      secondaryColor: wash,
      tertiaryColor: surface,
      mainBkg: color('--accent-wash'),
      textColor: ink,
      lineColor: color('--muted'),
      nodeBorder: accent,
      clusterBkg: wash,
      clusterBorder: color('--line-strong'),
      edgeLabelBackground: wash,
    },
  } satisfies MermaidConfig;
  return { ...config, secure: ['secure', 'themeCSS', ...Object.keys(config)] };
}

async function drawDiagrams(source: string, signal: AbortSignal) {
  const { default: mermaid } = await import('mermaid');
  if (signal.aborted) return;
  const staging = document.createElement('div');
  staging.className = 'theme-scope';
  staging.inert = true;
  Object.assign(staging.style, { position: 'fixed', visibility: 'hidden' });
  document.body.append(staging);
  const diagrams: Diagram[] = [];
  try {
    for (const theme of diagramThemes) {
      staging.dataset.theme = theme;
      mermaid.initialize(diagramConfig(staging));
      const { svg } = await mermaid.render(`repograph-mermaid-${++nextId}`, source, staging);
      if (signal.aborted) break;
      const image = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
      const width = Math.ceil(Number(image.getAttribute('viewBox')?.trim().split(/\s+/)[2]));
      if (image.localName !== 'svg' || !Number.isFinite(width) || width <= 0) throw new Error('Invalid SVG');
      const title = image.querySelector('title')?.textContent?.trim();
      const desc = image.querySelector('desc')?.textContent?.trim();
      const alt = t.shared.mermaidPreview.diagramAlt(title || t.shared.mermaidPreview.mermaidDiagram, desc);
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      diagrams.push({ url, width, alt });
    }
    if (!signal.aborted) return diagrams;
  } finally {
    staging.remove();
    if (diagrams.length !== diagramThemes.length) for (const { url } of diagrams) URL.revokeObjectURL(url);
  }
}

export function MermaidPreview({ source }: { source: string }) {
  const oversized = exceedsLimit(source);
  const [result, setResult] = useState<{ source: string; diagrams: Diagram[] | null }>();
  useEffect(() => {
    if (oversized) return;
    const request = new AbortController();
    let diagrams: Diagram[] | undefined;
    rendering = rendering.then(async () => {
      if (request.signal.aborted) return;
      try {
        diagrams = await drawDiagrams(source, request.signal);
        if (diagrams && !request.signal.aborted) setResult({ source, diagrams });
        else if (diagrams) for (const { url } of diagrams) URL.revokeObjectURL(url);
      } catch {
        if (!request.signal.aborted) setResult({ source, diagrams: null });
      }
    });
    return () => {
      request.abort();
      if (diagrams) for (const { url } of diagrams) URL.revokeObjectURL(url);
    };
  }, [source, oversized]);

  const diagrams = result?.source === source ? result.diagrams : undefined;
  if (diagrams) return <figure className="markdown-mermaid markdown-mermaid-scroll" tabIndex={0} role="img"
    aria-label={t.shared.mermaidPreview.scrollableDiagram(diagrams[0].alt)}>
    {diagrams.map(({ url, width }, index) => <img key={url} data-diagram-theme={diagramThemes[index]}
      src={url} width={width} alt="" aria-hidden="true" style={{ maxInlineSize: `max(100%, ${Math.round(width * .8)}px)` }} />)}
  </figure>;
  if (oversized || diagrams === null) return <div className="markdown-mermaid">
    <p className="markdown-mermaid-status" role="status">{oversized ? t.shared.mermaidPreview.mermaidTooLarge : t.shared.mermaidPreview.mermaidRenderFailed}</p>
    <pre tabIndex={0} aria-label={t.shared.mermaidPreview.mermaidSource}><code className="language-mermaid">{source}</code></pre>
  </div>;
  return <p className="markdown-mermaid markdown-mermaid-status" role="status">{t.shared.mermaidPreview.renderingMermaid}</p>;
}
