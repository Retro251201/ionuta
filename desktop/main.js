// Desktop Companion – app desktop (Electron). I personaggi 3D vivono direttamente sul desktop: ognuno ha una finestra
// trasparente, senza bordi, sempre in primo piano e fuori dalla barra delle applicazioni. I clic passano attraverso
// tutto tranne la loro sagoma (hit-test nel renderer → setIgnoreMouseEvents).
//
// Il comportamento (camminare, sedersi sui bordi delle finestre, saltare, cadere, inseguire il cursore, ritirarsi al
// bordo, sveglie, azioni di coppia) è deciso qui, nel processo principale, da MateBrain (desktop/lib/brain.js): qui
// si conoscono le finestre aperte, il cursore e gli altri personaggi. Il renderer (src/companion/) è il "corpo":
// riceve postura, direzione, gesti e frasi, e segnala tocchi, carezze e trascinamenti.
// Il motore 3D è lo stesso dell'estensione: le pagine sono servite dal protocollo app:// dalla cartella extension/;
// le pagine proprie dell'app (impostazioni e sveglie) da desktop/ui/ sotto app://dc/desk/.
const { app, BrowserWindow, protocol, net, ipcMain, screen, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const { MateBrain } = require('./lib/brain');
const geo = require('./lib/geometry');
const S = require('./lib/settings');
const AL = require('./lib/alarms');
const PAIRS = require('./lib/pairs');
const L = require('./lib/lines');
const { createWindowLister, hwndOf } = require('./lib/winenum');

// in sviluppo: ../extension; nell'app pacchettizzata: ./extension (copiata dallo script di build)
const ROOT = fs.existsSync(path.join(__dirname, 'extension')) ? path.join(__dirname, 'extension') : path.join(__dirname, '..', 'extension');
const UI = path.join(__dirname, 'ui');
const BASE_W = 340, BASE_H = 600;
const APP_ID = 'com.retro251201.desktopcompanion';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let studio = null, settingsWin = null, tray = null, lister = null;
let settings = null, firstRun = false, hidden = false;
const mates = new Map(); // id → Mate

// ------------------------------------------------------------------ impostazioni
const settingsFile = () => path.join(app.getPath('userData'), 'desktop-settings.json');
const MODELS = (() => {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/avatar/models/index.json'), 'utf8')).map((m) => ({ id: m.id, name: m.name, desc: m.desc || '' }));
    return [...list, { id: 'female', name: 'Corpo personalizzabile', desc: 'Il corpo che vesti nello Studio' }];
  } catch (e) { return [{ id: 'nyan', name: 'Nyan' }]; }
})();
const MODEL_IDS = MODELS.map((m) => m.id);

function loadSettings() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { /* prima apertura o file corrotto */ }
  if (!raw) {
    raw = S.defaults();
    // dalla 1.0.x: posizione della vecchia finestra unica → piedi del personaggio
    try {
      const old = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'window-state.json'), 'utf8'));
      if (Number.isFinite(old.x) && Number.isFinite(old.y)) { raw.mates[0].x = old.x + BASE_W / 2; raw.mates[0].y = old.y + BASE_H * 0.97; }
      else firstRun = true;
    } catch (e) { firstRun = true; }
  }
  settings = S.normalize(raw, MODEL_IDS);
}
let saveTimer = null;
function saveSettings(now = false) {
  clearTimeout(saveTimer);
  const write = () => { try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 1)); } catch (e) { console.warn('[DC] impostazioni non salvate', e.message); } };
  if (now) write(); else saveTimer = setTimeout(write, 800);
}
function rememberPositions() {
  for (const m of mates.values()) if (m.placed) Object.assign(m.cfg, m.brain.snapshot());
  saveSettings();
}

// ------------------------------------------------------------------ mondo (schermi, finestre, cursore)
const world = { displays: [], windows: new Map(), list: [], surfaces: [], cursor: { x: 0, y: 0, idle: 99 }, now: Date.now(), _winAt: 0, _cur: null, _curAt: 0 };

function refreshDisplays() {
  world.displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor }));
}

function refreshWorld(now) {
  world.now = now;
  const c = screen.getCursorScreenPoint();
  if (!world._cur || c.x !== world._cur.x || c.y !== world._cur.y) { world._cur = c; world._curAt = now; }
  world.cursor = { x: c.x, y: c.y, idle: (now - world._curAt) / 1000 };
  if (now - world._winAt < 150) return;
  world._winAt = now;
  let list = [];
  if (lister && settings.behavior.sitOnWindows) {
    const exclude = new Set([...mates.values()].map((m) => m.hwnd).filter(Boolean));
    try {
      list = lister.list(exclude).map((w) => {
        const r = process.platform === 'win32' && screen.screenToDipRect ? screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.w, height: w.h }) : { x: w.x, y: w.y, width: w.w, height: w.h };
        return { id: w.id, x: r.x, y: r.y, w: r.width, h: r.height };
      });
    } catch (e) { list = []; }
  }
  world.list = list;
  world.windows = new Map(list.map((w) => [w.id, w]));
  let headroom = 0;
  for (const m of mates.values()) headroom = Math.max(headroom, m.brain.metrics.height * 0.85);
  world.surfaces = geo.computeSurfaces(list, world.displays, { headroom });
}

// ------------------------------------------------------------------ un personaggio sul desktop
class Mate {
  constructor(cfg, index) {
    this.cfg = cfg;
    this.index = index;
    this.brain = new MateBrain({ id: cfg.id, behavior: settings.behavior });
    this.anchors = null;
    this.placed = false;
    this.posture = null; this.facing = null;
    this.drag = [];
    this.create();
  }

  size() { return { w: Math.round(BASE_W * this.cfg.scale), h: Math.round(BASE_H * this.cfg.scale) }; }

  url() {
    const q = new URLSearchParams({ desktop: '1', embed: '1', q: 'ultra', mate: this.cfg.id });
    if (this.cfg.model) q.set('model', this.cfg.model);
    return 'app://dc/src/companion/companion.html?' + q.toString();
  }

  create() {
    const { w, h } = this.size();
    const area = screen.getPrimaryDisplay().workArea;
    const win = (this.win = new BrowserWindow({
      width: w, height: h, x: area.x + area.width - w, y: area.y + area.height - h,
      transparent: true, frame: false, resizable: false, hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
      backgroundColor: '#00000000', focusable: true, show: false, title: 'Desktop Companion – ' + this.cfg.id,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
    }));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true }); // clic al desktop; i movimenti arrivano comunque al renderer
    win.loadURL(this.url());
    this.hwnd = hwndOf(win);
    // spostandosi tra schermi con scaling diverso Windows ridimensiona la finestra: si ripristina la dimensione
    let lastScale = screen.getDisplayMatching(win.getBounds()).scaleFactor;
    win.on('move', () => { try { const sf = screen.getDisplayMatching(win.getBounds()).scaleFactor; if (sf !== lastScale) { lastScale = sf; const s = this.size(); win.setContentSize(s.w, s.h); } } catch (e) {} });
    win.on('closed', () => { if (this.win === win) this.win = null; });
    // se il 3D non parte (nessun ancoraggio dal renderer) la finestra si mostra comunque
    this._showTimer = setTimeout(() => this.onAnchors(null, {}), 15000);
  }

  /** Ancoraggi della figura nella finestra (piedi, seduta, cima della testa) misurati dal renderer. */
  onAnchors(a, info) {
    clearTimeout(this._showTimer);
    const { w, h } = this.size();
    this.anchors = a && a.feet ? a : { feet: { x: w / 2, y: h * 0.97 }, seat: { x: w / 2, y: h * 0.55 }, top: h * 0.04, width: w * 0.36 };
    if (info && info.model) this.model = info.model;
    const an = this.anchors;
    this.brain.setMetrics({ height: Math.max(40, an.feet.y - an.top), width: Math.max(20, an.width || w * 0.36), sitDrop: Math.max(0, an.feet.y - an.seat.y), scale: this.cfg.scale });
    this.posture = null; this.facing = null; // dopo un ricaricamento la postura va reinviata
    if (!this.placed) {
      this.placed = true;
      const area = screen.getPrimaryDisplay().workArea;
      if (this.cfg.x !== null && this.cfg.y !== null && geo.displayAt(world.displays, this.cfg.x, this.cfg.y)) this.brain.place(this.cfg.x, this.cfg.y - 2);
      else this.brain.place(area.x + area.width - this.brain.metrics.width * (1.2 + this.index * 1.6), area.y + area.height - this.brain.metrics.height * 0.6);
      this.syncWindow(true);
      if (!hidden && this.win) this.win.showInactive();
    }
  }

  send(msg) { if (this.win && !this.win.isDestroyed()) this.win.webContents.send('dc', msg); }

  /** Porta la finestra dove stanno i piedi del personaggio. */
  syncWindow(force = false) {
    if (!this.win || !this.anchors) return;
    const f = this.anchors.feet, p = this.brain.pos;
    const x = Math.round(p.x - f.x), y = Math.round(p.y - f.y);
    if (force || x !== this._wx || y !== this._wy) { this._wx = x; this._wy = y; try { this.win.setPosition(x, y); } catch (e) {} }
  }

  flush() {
    // prima la postura, poi gli eventi: un gesto arriva quando il renderer sa già che lei è in piedi
    const posture = this.brain.posture, facing = Math.round(this.brain.facing * 100) / 100;
    if (posture !== this.posture || facing !== this.facing) { this.posture = posture; this.facing = facing; this.send({ type: 'posture', posture, facing }); }
    for (const e of this.brain.drain()) {
      if (e.type === 'alarm') this.send({ ...e, sound: settings.behavior.alarmSound });
      else this.send(e);
    }
    this.syncWindow();
    // sguardo: posizione del cursore rispetto alla finestra (anche quando il cursore non è sopra di lei)
    const c = world.cursor;
    if (c.idle < 0.25 && this.win && this._wx !== undefined) this.send({ type: 'cursor', x: c.x - this._wx, y: c.y - this._wy });
  }

  setScale(s) {
    this.cfg.scale = Math.max(0.5, Math.min(2, Math.round(s * 100) / 100));
    const { w, h } = this.size();
    if (this.win) this.win.setContentSize(w, h);
    // gli ancoraggi arrivano di nuovo dal renderer quando il canvas si ridimensiona
    saveSettings();
  }

  reload() { if (this.win) this.win.loadURL(this.url()); }
  destroy() { clearTimeout(this._showTimer); if (this.win && !this.win.isDestroyed()) this.win.destroy(); this.win = null; }
}

function mateOf(sender) { for (const m of mates.values()) if (m.win && !m.win.isDestroyed() && m.win.webContents === sender) return m; return null; }
const primary = () => mates.values().next().value || null;

function syncMates() {
  const want = new Map(settings.mates.map((c) => [c.id, c]));
  for (const [id, m] of mates) if (!want.has(id)) { m.destroy(); mates.delete(id); }
  settings.mates.forEach((c, i) => {
    const m = mates.get(c.id);
    if (!m) { mates.set(c.id, new Mate(c, i)); return; }
    const modelChanged = m.cfg.model !== c.model, scaleChanged = m.cfg.scale !== c.scale;
    const keep = { x: m.cfg.x, y: m.cfg.y };
    m.cfg = Object.assign(c, m.placed ? m.brain.snapshot() : keep);
    m.index = i;
    if (scaleChanged) m.setScale(c.scale);
    if (modelChanged) m.reload();
  });
  for (const m of mates.values()) m.brain.setBehavior(settings.behavior);
}

// ------------------------------------------------------------------ ciclo del comportamento
let lastTick = Date.now(), lastMinute = '', pairCheck = 0;
const pairCooldown = new Map();
const MOVING = new Set(['fall', 'jump', 'prep', 'land', 'walk', 'held', 'peek']);

function loop() {
  const now = Date.now(), dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  let busy = false;
  try {
    refreshWorld(now);
    if (!hidden) for (const m of mates.values()) {
      if (!m.placed || !m.win) continue;
      m.brain.tick(dt, world);
      m.flush();
      if (MOVING.has(m.brain.state)) busy = true;
    }
    minuteChecks(new Date(now));
    if (!hidden && settings.behavior.pairs && mates.size > 1 && now - pairCheck > 12000) { pairCheck = now; checkPairs(now); }
  } catch (e) { console.error('[DC] ciclo', e); }
  setTimeout(loop, busy ? 16 : 40);
}

function minuteChecks(d) {
  const key = AL.minuteKey(d);
  if (key === lastMinute) return;
  const first = !lastMinute;
  lastMinute = key;
  const { due, alarms } = AL.dueAlarms(settings.alarms, d);
  if (due.length) { settings.alarms = alarms; saveSettings(); fireAlarm(due.map((a) => a.label).filter(Boolean).join(' · ')); return; }
  if (!first && d.getMinutes() === 0 && settings.behavior.hourly && !hidden) {
    const p = primary();
    if (p && !p.brain.perform({ gesture: 'wave', duration: 3.2, say: L.hourlyLine(d) })) p.send({ type: 'say', text: L.hourlyLine(d) });
  }
}

function checkPairs(now) {
  const list = [...mates.values()].filter((m) => m.placed && m.model).map((m) => ({ id: m.cfg.id, brain: m.brain, model: m.model, mate: m }));
  for (const [a, b] of PAIRS.findPairs(list)) {
    const key = [a.id, b.id].sort().join('|');
    if (now - (pairCooldown.get(key) || 0) < 90000 || Math.random() < 0.4) continue;
    pairCooldown.set(key, now);
    const act = PAIRS.chooseAction(a.model, b.model);
    const dir = Math.sign(b.brain.pos.x - a.brain.pos.x) || 1;
    const base = { gesture: act.gesture, base: act.base, duration: act.duration };
    a.brain.perform({ ...base, facing: dir * 0.7, say: act.say[0] });
    b.brain.perform({ ...base, facing: -dir * 0.7 });
    setTimeout(() => b.mate.send({ type: 'say', text: act.say[1] || act.say[0] }), 1300);
  }
}

// ------------------------------------------------------------------ sveglie
let ringing = null, snoozeTimer = null;
function fireAlarm(label) {
  if (hidden) setHidden(false);
  ringing = { label, at: Date.now() };
  for (const m of mates.values()) m.brain.alarm(label);
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title: '⏰ Desktop Companion', body: label || ('Sveglia delle ' + L.hhmm(new Date())), silent: !settings.behavior.alarmSound });
      n.on('click', dismissAlarm);
      n.show();
    }
  } catch (e) {}
  refreshTray();
}
function dismissAlarm() {
  ringing = null;
  for (const m of mates.values()) m.brain.dismissAlarm();
  refreshTray();
}
function snoozeAlarm() {
  const label = ringing ? ringing.label : '';
  dismissAlarm();
  clearTimeout(snoozeTimer);
  snoozeTimer = setTimeout(() => fireAlarm(label), 5 * 60000);
}

// ------------------------------------------------------------------ finestre normali (Studio, impostazioni)
function openStudio() {
  if (studio) { studio.show(); studio.focus(); return; }
  studio = new BrowserWindow({ width: 1280, height: 860, minWidth: 900, minHeight: 640, title: 'Desktop Companion – Studio', backgroundColor: '#14121f', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false } });
  studio.loadURL('app://dc/src/stage/stage.html?q=high');
  studio.on('closed', () => { studio = null; for (const m of mates.values()) m.send({ type: 'reload' }); });
}

function openSettings(tab) {
  if (settingsWin) { settingsWin.show(); settingsWin.focus(); if (tab) settingsWin.webContents.send('dc', { type: 'tab', tab }); return; }
  settingsWin = new BrowserWindow({ width: 760, height: 820, minWidth: 560, minHeight: 560, title: 'Desktop Companion – Impostazioni e sveglie', backgroundColor: '#14121f', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false } });
  settingsWin.loadURL('app://dc/desk/settings.html' + (tab ? '#' + tab : ''));
  settingsWin.on('closed', () => { settingsWin = null; });
}

function setHidden(on) {
  hidden = on;
  for (const m of mates.values()) if (m.win) { if (on) m.win.hide(); else if (m.placed) m.win.showInactive(); }
  refreshTray();
}

function resetPositions() {
  const area = screen.getPrimaryDisplay().workArea;
  [...mates.values()].forEach((m, i) => { m.brain.place(area.x + area.width - m.brain.metrics.width * (1.2 + i * 1.6), area.y + area.height - m.brain.metrics.height * 0.6); m.brain.lastInteraction = Date.now(); });
  if (hidden) setHidden(false);
}

function applySettingsPatch(patch) {
  const next = { ...settings, ...(patch && typeof patch === 'object' ? patch : {}) };
  if (patch && patch.behavior) next.behavior = { ...settings.behavior, ...patch.behavior };
  settings = S.normalize(next, MODEL_IDS);
  syncMates();
  saveSettings();
  refreshTray();
  if (settingsWin) settingsWin.webContents.send('dc', { type: 'settings', settings });
  return settings;
}

function addMate(model) {
  if (settings.mates.length >= S.MAX_MATES) return;
  const used = new Set([...mates.values()].map((m) => m.model || m.cfg.model));
  const pick = model || (MODEL_IDS.find((id) => id !== 'female' && !used.has(id)) || 'nyan');
  applySettingsPatch({ mates: [...settings.mates, { id: S.nextMateId(settings.mates), model: pick, scale: 1, x: null, y: null }] });
}
function removeMate(id) {
  if (settings.mates.length <= 1) return;
  applySettingsPatch({ mates: settings.mates.filter((m) => m.id !== id) });
}

// ------------------------------------------------------------------ menu
function scaleMenu(m) {
  return S.SCALES.map((s) => ({ label: Math.round(s * 100) + '%', type: 'radio', checked: Math.abs(m.cfg.scale - s) < 0.01, click: () => applySettingsPatch({ mates: settings.mates.map((c) => (c.id === m.cfg.id ? { ...c, scale: s } : c)) }) }));
}
function addMenu() {
  return MODELS.map((md) => ({ label: md.name, click: () => addMate(md.id) }));
}
function mateMenu(m) {
  const b = m.brain, items = [];
  if (ringing) items.push({ label: '⏰ Spegni la sveglia', click: dismissAlarm }, { label: '😴 Posticipa di 5 minuti', click: snoozeAlarm }, { type: 'separator' });
  items.push(
    { label: 'Studio (personaggio, vestiti, pose)…', click: openStudio },
    { label: 'Impostazioni e sveglie…', click: () => openSettings() },
    { type: 'separator' },
    b.state === 'sit' ? { label: 'Alzati', click: () => b.command('stand') } : { label: 'Siediti qui', enabled: b.state === 'stand' || b.state === 'walk', click: () => b.command('sit') },
    b.state === 'peek' ? { label: 'Torna qui', click: () => b.command('untuck') } : { label: 'Riposa al bordo dello schermo', click: () => b.command('tuck') },
    { label: 'Dimmi l\'ora', click: () => m.send({ type: 'say', text: L.timeLine(new Date()) }) },
    { label: 'Grandezza', submenu: scaleMenu(m) },
    { type: 'separator' },
    { label: 'Aggiungi un personaggio', enabled: settings.mates.length < S.MAX_MATES, submenu: addMenu() },
    { label: 'Togli questo personaggio', enabled: settings.mates.length > 1, click: () => removeMate(m.cfg.id) },
    { label: 'Nascondi tutti', click: () => setHidden(true) }
  );
  return Menu.buildFromTemplate(items);
}

function trayMenu() {
  const items = [];
  if (ringing) items.push({ label: '⏰ Spegni la sveglia', click: dismissAlarm }, { label: '😴 Posticipa di 5 minuti', click: snoozeAlarm }, { type: 'separator' });
  items.push(
    { label: 'Studio (personaggio, vestiti, pose)…', click: openStudio },
    { label: 'Impostazioni e sveglie…', click: () => openSettings() },
    { label: hidden ? 'Mostra' : 'Nascondi', click: () => setHidden(!hidden) },
    { label: 'Aggiungi un personaggio', enabled: settings.mates.length < S.MAX_MATES, submenu: addMenu() },
    { label: 'Riporta in basso a destra', click: resetPositions },
    { type: 'separator' },
    { label: 'Avvia con il computer', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }) },
    { type: 'separator' },
    { label: 'Esci', click: () => app.quit() }
  );
  return Menu.buildFromTemplate(items);
}
function refreshTray() { if (tray) tray.setContextMenu(trayMenu()); }

function buildTray() {
  const icon = nativeImage.createFromPath(path.join(ROOT, 'assets/icons/icon32.png'));
  tray = new Tray(icon);
  tray.setToolTip('Desktop Companion');
  refreshTray();
  tray.on('click', openStudio);
}

// ------------------------------------------------------------------ IPC dal renderer
const fromMate = (fn) => (e, ...args) => { const m = mateOf(e.sender); if (m) fn(m, ...args); };
ipcMain.on('dc:interactive', fromMate((m, on) => m.win.setIgnoreMouseEvents(!on, { forward: true })));
ipcMain.on('dc:anchors', fromMate((m, a, info) => {
  const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  m.onAnchors(a && ok(a.feet) && ok(a.seat) && Number.isFinite(a.top) ? a : null, { model: info && typeof info.model === 'string' ? info.model.slice(0, 32) : null });
}));
ipcMain.on('dc:dragStart', fromMate((m) => { m.drag = [{ t: Date.now(), x: m.brain.pos.x, y: m.brain.pos.y }]; m.brain.dragStart(); m.flush(); }));
ipcMain.on('dc:moveBy', fromMate((m, dx, dy) => {
  dx = Number(dx) || 0; dy = Number(dy) || 0;
  if (m.brain.state !== 'held') m.brain.dragStart();
  m.brain.dragMove(dx, dy);
  const now = Date.now();
  m.drag.push({ t: now, x: m.brain.pos.x, y: m.brain.pos.y });
  while (m.drag.length > 2 && now - m.drag[0].t > 120) m.drag.shift();
  m.syncWindow();
}));
ipcMain.on('dc:dragEnd', fromMate((m) => {
  const s = m.drag, a = s[0], b = s[s.length - 1];
  const dt = a && b ? (b.t - a.t) / 1000 : 0;
  m.brain.dragEnd(dt > 0.01 ? (b.x - a.x) / dt : 0, dt > 0.01 ? (b.y - a.y) / dt : 0);
  m.drag = [];
  rememberPositions();
}));
ipcMain.on('dc:input', fromMate((m, kind, data) => {
  if (kind === 'tap') { if (ringing) { dismissAlarm(); m.send({ type: 'say', text: 'Sveglia spenta! 👍' }); return; } m.brain.tap(); }
  else if (kind === 'pat') m.brain.pat();
  else if (kind === 'wheel') { const d = Number(data) || 0; const i = S.SCALES.findIndex((s) => s >= m.cfg.scale - 0.001); const j = Math.max(0, Math.min(S.SCALES.length - 1, (i < 0 ? 4 : i) + (d < 0 ? 1 : -1))); applySettingsPatch({ mates: settings.mates.map((c) => (c.id === m.cfg.id ? { ...c, scale: S.SCALES[j] } : c)) }); }
}));
ipcMain.on('dc:menu', fromMate((m) => mateMenu(m).popup({ window: m.win })));
ipcMain.on('dc:openStudio', openStudio);
ipcMain.on('dc:openSettings', (e, tab) => openSettings(typeof tab === 'string' ? tab.slice(0, 20) : undefined));
ipcMain.on('dc:changed', () => { for (const m of mates.values()) m.send({ type: 'reload' }); });
ipcMain.handle('dc:settings:get', () => ({ settings, models: MODELS, platform: process.platform, windowsSupported: !!lister, maxMates: S.MAX_MATES, scales: S.SCALES, pairs: PAIRS.SPECIAL.map((p) => ({ a: p.a, b: p.b, name: p.name })) }));
ipcMain.handle('dc:settings:set', (_e, patch) => applySettingsPatch(patch));
ipcMain.handle('dc:alarm:test', () => { fireAlarm('Prova della sveglia'); return true; });
ipcMain.handle('dc:alarm:dismiss', () => { dismissAlarm(); return true; });

// diagnostica per le prove automatiche (tools/desktop/smoke.mjs)
globalThis.__dcDiag = () => ({
  lister: !!lister, windows: world.list.length, surfaces: world.surfaces.map((s) => ({ kind: s.kind, winId: s.winId, x1: s.x1, x2: s.x2, y: s.y })),
  ringing: !!ringing, hidden,
  mates: [...mates.values()].map((m) => ({ id: m.cfg.id, model: m.model, cfg: m.cfg, state: m.brain.state, posture: m.brain.posture, facing: m.brain.facing, pos: m.brain.pos, surf: m.brain.surf && { kind: m.brain.surf.kind, winId: m.brain.surf.winId, y: m.brain.surf.y }, metrics: m.brain.metrics, hwnd: m.hwnd, bounds: m.win && m.win.getBounds(), anchors: m.anchors }))
});
globalThis.__dcTest = {
  drop: (id, x, y) => { const m = mates.get(id); if (m) m.brain.place(x, y); },
  hwnd: (win) => hwndOf(win),
  fireAlarm, dismissAlarm, applySettingsPatch, addMate, removeMate, openSettings, openStudio,
  studioHwnd: () => (studio ? hwndOf(studio) : ''),
  command: (id, c) => { const m = mates.get(id); if (m) m.brain.command(c); },
  input: (id, kind) => { const m = mates.get(id); if (m) { if (kind === 'tap') m.brain.tap(); else if (kind === 'pat') m.brain.pat(); } }
};

// ------------------------------------------------------------------ avvio
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
else {
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID); // notifiche delle sveglie
  app.on('second-instance', openStudio);
  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const u = new URL(req.url);
      const rel = decodeURIComponent(u.pathname);
      const base = rel.startsWith('/desk/') ? UI : ROOT;
      const p = path.normalize(path.join(base, rel.startsWith('/desk/') ? rel.slice(5) : rel));
      if (!p.startsWith(base)) return new Response('forbidden', { status: 403 });
      return net.fetch(pathToFileURL(p).toString());
    });
    loadSettings();
    refreshDisplays();
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, refreshDisplays);
    lister = process.env.DC_NO_WINDOWS ? null : createWindowLister();
    syncMates();
    loop();
    setInterval(rememberPositions, 20000);
    if (!process.env.DC_NO_TRAY) buildTray(); // DC_NO_TRAY: prove automatiche senza area di notifica
    // alla prima apertura lo Studio, per scegliere personaggio e volto
    if (firstRun) openStudio();
    saveSettings();
  });
  app.on('before-quit', () => { for (const m of mates.values()) if (m.placed) Object.assign(m.cfg, m.brain.snapshot()); saveSettings(true); });
  app.on('window-all-closed', () => { /* resta nella tray */ });
}
