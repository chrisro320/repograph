import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { t } from '../i18n';
import '../design/fonts.css';
import '../design/tokens.css';
import '../design/primitives.css';
import '../shared/taxonomy.css';
import '../shared/contextMenu.css';
import '../shared/slidingSelection.css';
import '../design/skins.css';
import { App } from './App';
import { HoverTrial } from '../shared/HoverTrial';

document.title = t.app.documentTitle;
document.querySelector('meta[name="description"]')?.setAttribute('content', t.app.metaDescription);

createRoot(document.getElementById('root')!).render(<StrictMode><HoverTrial><App /></HoverTrial></StrictMode>);
