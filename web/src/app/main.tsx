import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadActiveCatalog, t } from '../i18n';
import '../design/fonts.css';
import '../design/tokens.css';
import '../design/primitives.css';
import '../shared/taxonomy.css';
import '../shared/contextMenu.css';
import '../shared/slidingSelection.css';
import '../design/skins.css';
void loadActiveCatalog().then(async () => {
  const { App } = await import('./App');
  document.title = t.app.documentTitle;
  document.querySelector('meta[name="description"]')?.setAttribute('content', t.app.metaDescription);
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
});
