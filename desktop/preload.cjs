const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  const bootstrap = ipcRenderer.sendSync('desktop:bootstrap');
  if (bootstrap?.launcher) {
    contextBridge.exposeInMainWorld('repographLauncher', {
      theme: bootstrap.theme,
      getState: () => ipcRenderer.invoke('launcher:state'),
      pickPath: (kind, initial) => ipcRenderer.invoke('launcher:pick', kind, initial),
      openProject: (target, relocateId) => ipcRenderer.invoke('launcher:open', target, relocateId),
      openRecent: id => ipcRenderer.invoke('launcher:recent', id),
      removeRecent: id => ipcRenderer.invoke('launcher:remove', id),
      clearOffline: () => ipcRenderer.invoke('launcher:clear-offline'),
      returnToActive: () => ipcRenderer.invoke('launcher:return'),
      setTheme: theme => ipcRenderer.invoke('launcher:theme', theme),
    });
  } else if (bootstrap?.prefs) {
    contextBridge.exposeInMainWorld('repographPreferences', {
      set: (key, value) => ipcRenderer.send('project:pref', key, value),
    });
    contextBridge.exposeInMainWorld('repographPickPluginFolder', () => ipcRenderer.invoke('project:pick-plugin-folder'));
    contextBridge.exposeInMainWorld('repographDesktop', {
      version: bootstrap.version,
      ready: () => ipcRenderer.send('project:ready'),
    });
    contextBridge.exposeInMainWorld('repographProjectViews', {
      read: () => bootstrap.views ?? [],
      refresh: () => ipcRenderer.invoke('project:views:read'),
      mutate: op => ipcRenderer.invoke('project:views:mutate', op),
    });
    contextBridge.executeInMainWorld({ args: [bootstrap.prefs], func: (prefs) => {
      const managed = key => typeof key === 'string' && key.startsWith('repograph.') &&
        !key.startsWith('repograph.views.v1:') && key !== 'repograph.mockReadOnly';
      const storage = window.localStorage;
      for (const key of Object.keys(storage)) if (managed(key) && !(key in prefs)) storage.removeItem(key);
      for (const [key, value] of Object.entries(prefs)) if (managed(key)) storage.setItem(key, value);
      const root = document.documentElement;
      if (root) {
        const theme = prefs['repograph.theme'];
        if (theme === 'paper' || theme === 'stone') root.dataset.theme = theme;
        for (const name of ['navigation', 'drawer']) {
          const width = Number(prefs[`repograph.${name}-width`]);
          if (Number.isFinite(width) && width > 0) root.style.setProperty(`--${name}-user`, `${Math.round(width)}px`);
        }
      }
      const { setItem, removeItem } = Storage.prototype;
      Storage.prototype.setItem = function (key, value) {
        setItem.call(this, key, value);
        if (this === storage && managed(key)) window.repographPreferences.set(key, String(value));
      };
      Storage.prototype.removeItem = function (key) {
        removeItem.call(this, key);
        if (this === storage && managed(key)) window.repographPreferences.set(key, null);
      };
    } });
  }
}
