// Ponte minimo e sicuro tra le pagine dell'app e il processo principale (solo i messaggi necessari).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dcDesktop', {
  isDesktop: true,
  // personaggio sul desktop
  setInteractive: (on) => ipcRenderer.send('dc:interactive', !!on),
  anchors: (a, info) => ipcRenderer.send('dc:anchors', a, info),
  dragStart: () => ipcRenderer.send('dc:dragStart'),
  moveBy: (dx, dy) => ipcRenderer.send('dc:moveBy', Number(dx) || 0, Number(dy) || 0),
  dragEnd: () => ipcRenderer.send('dc:dragEnd'),
  input: (kind, data) => ipcRenderer.send('dc:input', String(kind), Number(data) || 0),
  menu: () => ipcRenderer.send('dc:menu'),
  // finestre dell'app
  openStudio: () => ipcRenderer.send('dc:openStudio'),
  openSettings: (tab) => ipcRenderer.send('dc:openSettings', tab ? String(tab) : ''),
  changed: () => ipcRenderer.send('dc:changed'),
  // impostazioni e sveglie (pagina desktop/ui/settings.html)
  getSettings: () => ipcRenderer.invoke('dc:settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('dc:settings:set', patch),
  testAlarm: () => ipcRenderer.invoke('dc:alarm:test'),
  dismissAlarm: () => ipcRenderer.invoke('dc:alarm:dismiss'),
  on: (fn) => ipcRenderer.on('dc', (_e, msg) => fn(msg))
});
