import { useSyncExternalStore } from 'react';
import { ArrowLeft, ArrowRight, Maximize2, Minimize2, Minus, X } from 'lucide-react';
import { t } from '../i18n';
import './windowBar.css';

type WindowAction = 'minimize' | 'maximize' | 'close';
interface WindowState { maximized: boolean; platform?: string }
interface DesktopWindow { readonly state: WindowState; control(action: WindowAction): void; onState(listener: (state: WindowState) => void): void }
interface HistoryNavigation extends EventTarget { readonly canGoBack: boolean; readonly canGoForward: boolean }

declare global { interface Window { repographWindow?: DesktopWindow } }

const desktopWindow = window.repographWindow;
const navigationApi = (window as Window & { navigation?: HistoryNavigation }).navigation;
let windowState: WindowState = desktopWindow?.state ?? { maximized: false };
const windowListeners = new Set<() => void>();

const nativeControls = desktopWindow?.state.platform === 'darwin';

if (desktopWindow) {
  document.documentElement.toggleAttribute('data-window-bar', true);
  document.documentElement.toggleAttribute('data-native-controls', nativeControls);
  desktopWindow.onState(next => {
    windowState = next;
    windowListeners.forEach(listener => listener());
  });
}

function subscribeWindow(listener: () => void) {
  windowListeners.add(listener);
  return () => { windowListeners.delete(listener); };
}
function subscribeHistory(listener: () => void) {
  navigationApi?.addEventListener('currententrychange', listener);
  return () => navigationApi?.removeEventListener('currententrychange', listener);
}
const reach = () => (navigationApi?.canGoBack ? 1 : 0) | (navigationApi?.canGoForward ? 2 : 0);

function Bar({ control }: { control: DesktopWindow['control'] }) {
  const { maximized } = useSyncExternalStore(subscribeWindow, () => windowState);
  const steps = useSyncExternalStore(subscribeHistory, reach);
  const Resize = maximized ? Minimize2 : Maximize2;
  return <div className="window-bar">
    <div className="window-history">
      <button type="button" className="icon-button" onClick={() => window.history.back()} disabled={!(steps & 1)} aria-label={t.common.previous} title={t.common.previous}>
        <ArrowLeft size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" onClick={() => window.history.forward()} disabled={!(steps & 2)} aria-label={t.common.next} title={t.common.next}>
        <ArrowRight size={16} aria-hidden="true" /></button>
    </div>
    {!nativeControls && <div className="window-controls">
      <button type="button" className="icon-button" onClick={() => control('minimize')} aria-label={t.app.window.minimize} title={t.app.window.minimize}>
        <Minus size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" onClick={() => control('maximize')} aria-label={maximized ? t.app.window.restore : t.app.window.maximize} title={maximized ? t.app.window.restore : t.app.window.maximize}>
        <Resize size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button window-close" onClick={() => control('close')} aria-label={t.common.close} title={t.common.close}>
        <X size={16} aria-hidden="true" /></button>
    </div>}
  </div>;
}

export function WindowBar() {
  return desktopWindow ? <Bar control={action => desktopWindow.control(action)} /> : null;
}
