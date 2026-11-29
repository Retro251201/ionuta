// Ponte minimo e sicuro tra le pagine dell'app e il processo principale (solo i messaggi necessari).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dcDesktop', {
  isDesktop: true,
  // livello dei personaggi (src/companion/overlay.js): ogni messaggio porta l'id del personaggio
  overlayReady: () => ipcRenderer.send('dc:overlayReady'),
  setInteractive: (on) => ipcRenderer.send('dc:interactive', !!on),
  anchors: (id, a, info) => ipcRenderer.send('dc:anchors', String(id), a, info),
  dragStart: (id) => ipcRenderer.send('dc:dragStart', String(id)),
  moveBy: (id, dx, dy) => ipcRenderer.send('dc:moveBy', String(id), Number(dx) || 0, Number(dy) || 0),
  dragEnd: (id) => ipcRenderer.send('dc:dragEnd', String(id)),
  input: (id, kind, data) => ipcRenderer.send('dc:input', String(id), String(kind), Number(data) || 0),
  menu: (id) => ipcRenderer.send('dc:menu', String(id)),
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
