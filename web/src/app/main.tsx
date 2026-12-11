import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../i18n';
import '../design/fonts.css';
import '../design/tokens.css';
import '../design/primitives.css';
import '../shared/taxonomy.css';
import '../shared/contextMenu.css';
import '../shared/slidingSelection.css';
import '../design/skins.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
