// Desktop Companion – app desktop (Electron). I personaggi 3D vivono direttamente sul desktop.
//
// Disegno: per ogni schermo c'è UN livello trasparente (finestra senza bordi, sempre in primo piano, fuori dalla barra
// delle applicazioni, clic passanti tranne sopra le sagome) grande quanto lo schermo. Dentro, ogni personaggio ha il
// proprio motore 3D in un riquadro spostato con un transform CSS a ogni fotogramma: nessuna finestra viene mossa,
// quindi camminate, salti, cadute e trascinamenti restano fluidi (src/companion/overlay.js).
//
// Comportamento: deciso qui da MateBrain (desktop/lib/brain.js): qui si conoscono le finestre aperte (elencate in un
// thread separato, desktop/lib/winenum-worker.js), il cursore e gli altri personaggi. Il livello riceve a ogni passo
// posizione dei piedi, postura e direzione (e li interpola), più gesti, frasi e sveglie; segnala ancoraggi della
// figura, tocchi, carezze, trascinamenti e menu.
// Il motore 3D è lo stesso dell'estensione: le pagine sono servite dal protocollo app:// dalla cartella extension/;
// le pagine proprie dell'app (impostazioni e sveglie) da desktop/ui/ sotto app://dc/desk/.
const { app, BrowserWindow, protocol, net, ipcMain, screen, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const { Worker } = require('worker_threads');
const { MateBrain } = require('./lib/brain');
const geo = require('./lib/geometry');
const S = require('./lib/settings');
const AL = require('./lib/alarms');
const PAIRS = require('./lib/pairs');
const L = require('./lib/lines');
const { createWindowLister, hwndOf } = require('./lib/winenum');
const { NewWindowWatcher } = require('./lib/new-windows');

// in sviluppo: ../extension; nell'app pacchettizzata: ./extension (copiata dallo script di build)
const ROOT = fs.existsSync(path.join(__dirname, 'extension')) ? path.join(__dirname, 'extension') : path.join(__dirname, '..', 'extension');
const UI = path.join(__dirname, 'ui');
const BASE_W = 480, BASE_H = 600; // riquadro di un personaggio a grandezza 100 % (largo: ci sta anche sdraiata)
const APP_ID = 'com.retro251201.desktopcompanion';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let studio = null, settingsWin = null, tray = null;
let settings = null, firstRun = false, hidden = false;
const mates = new Map();    // id → Mate
const overlays = new Map(); // id dello schermo → Overlay

// ------------------------------------------------------------------ impostazioni
const settingsFile = () => path.join(app.getPath('userData'), 'desktop-settings.json');
const MODELS = (() => {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/avatar/models/index.json'), 'utf8')).map((m) => ({ id: m.id, name: m.name, desc: m.desc || '' }));
    return [...list, { id: 'female', name: 'Corpo personalizzabile', desc: 'Il corpo che vesti nello Studio' }];
  } catch (e) { return [{ id: 'nyan', name: 'Nyan' }]; }
})();
const MODEL_IDS = MODELS.map((m) => m.id);

/** Grandezza iniziale: la figura in piedi alta circa il 30 % dell'area di lavoro (come in Desktop Mate). */
function autoScale() {
  const h = screen.getPrimaryDisplay().workArea.height;
  return Math.max(0.5, Math.min(1.2, Math.round(((0.3 * h) / (BASE_H * 0.78)) * 20) / 20));
}

function loadSettings() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { /* prima apertura o file corrotto */ }
  if (!raw) {
    raw = S.defaults();
    raw.mates[0].scale = autoScale();
    // dalla 1.0.x: posizione della vecchia finestra unica → piedi del personaggio
    try {
      const old = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'window-state.json'), 'utf8'));
      if (Number.isFinite(old.x) && Number.isFinite(old.y)) { raw.mates[0].x = old.x + BASE_W / 2; raw.mates[0].y = old.y + BASE_H * 0.97; }
      else firstRun = true;
    } catch (e) { firstRun = true; }
  } else if (!(raw.version >= 2) && Array.isArray(raw.mates)) {
    // 1.1.0 → 1.1.1: la grandezza 100 % era troppo grande per molti schermi (e impediva di sedersi sulle finestre)
    for (const m of raw.mates) if (m && (m.scale === 1 || m.scale === undefined)) m.scale = autoScale();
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
const world = { displays: [], windows: new Map(), list: [], surfaces: [], cursor: { x: 0, y: 0, idle: 99 }, now: Date.now(), _cur: null, _curAt: 0, listMs: 0, listAt: 0 };

function refreshDisplays() {
  world.displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor }));
  syncOverlays();
  updateSurfaces();
}

function toDip(w) {
  const r = process.platform === 'win32' && screen.screenToDipRect ? screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.w, height: w.h }) : { x: w.x, y: w.y, width: w.w, height: w.h };
  return { id: w.id, x: r.x, y: r.y, w: r.width, h: r.height };
}
function updateSurfaces() {
  let headroom = 0;
  for (const m of mates.values()) headroom = Math.max(headroom, m.brain.metrics.sitHeight * 0.9);
  world.surfaces = geo.computeSurfaces(world.list, world.displays, { headroom });
}
const newWindows = new NewWindowWatcher();
function setWindowList(raw) {
  world.list = settings.behavior.sitOnWindows ? raw.map(toDip) : [];
  world.windows = new Map(world.list.map((w) => [w.id, w]));
  updateSurfaces();
  // finestra appena aperta: il personaggio libero più vicino ci salta sopra e si siede sul bordo
  const fresh = newWindows.update(world.list, Date.now());
  if (hidden || !settings.behavior.followNewWindows) return;
  for (const id of fresh) goToNewWindow(id);
}
function goToNewWindow(id) {
  const w = world.windows.get(id);
  if (!w) return false;
  const cx = w.x + w.w / 2;
  const order = [...mates.values()].filter((m) => m.placed).sort((a, b) => Math.abs(a.brain.pos.x - cx) - Math.abs(b.brain.pos.x - cx));
  for (const m of order) if (m.brain.goToWindow(id, world)) { lastNewWindow = { id, mate: m.cfg.id, at: Date.now() }; return true; }
  return false;
}
let lastNewWindow = null;

// elenco delle finestre di Windows in un thread separato (fallback: nello stesso thread)
let lister = null, listWorker = null, listPending = false, listSeq = 0, listerOk = false;
function startLister() {
  if (process.platform !== 'win32' || process.env.DC_NO_WINDOWS) return;
  try {
    listWorker = new Worker(path.join(__dirname, 'lib/winenum-worker.js'));
    listWorker.on('message', (m) => {
      if (m.type === 'ready') { listerOk = m.ok; if (!m.ok) fallbackLister(); }
      else if (m.type === 'list') { listPending = false; world.listMs = m.ms; setWindowList(m.list); }
    });
    listWorker.on('error', (e) => { console.warn('[DC] thread delle finestre', e.message); listWorker = null; fallbackLister(); });
  } catch (e) { fallbackLister(); }
}
function fallbackLister() { if (!lister) lister = createWindowLister(); listerOk = !!lister; }
const excludeHwnds = () => [...overlays.values()].map((o) => o.hwnd).filter(Boolean);
function requestWindowList(now) {
  if (now - world.listAt < 150) return;
  if (listWorker && listerOk) {
    if (listPending && now - world.listAt < 2000) return;
    world.listAt = now; listPending = true;
    listWorker.postMessage({ type: 'list', seq: ++listSeq, exclude: excludeHwnds() });
  } else if (lister) {
    world.listAt = now;
    const t0 = Date.now();
    try { setWindowList(lister.list(new Set(excludeHwnds()))); } catch (e) {}
    world.listMs = Date.now() - t0;
  }
}

function refreshCursor(now) {
  world.now = now;
  const c = screen.getCursorScreenPoint();
  if (!world._cur || c.x !== world._cur.x || c.y !== world._cur.y) { world._cur = c; world._curAt = now; }
  world.cursor = { x: c.x, y: c.y, idle: (now - world._curAt) / 1000 };
}

// ------------------------------------------------------------------ livelli trasparenti (uno per schermo)
class Overlay {
  constructor(d) {
    this.display = d;
    this.members = new Map(); // id → firma {model, scale} inviata
    this.ready = false;
    const b = d.bounds;
    // 1 px più basso dello schermo: Windows non lo scambia per un'app a schermo intero (barra e notifiche restano)
    const win = (this.win = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height - 1,
      transparent: true, frame: false, resizable: false, movable: false, hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
      backgroundColor: '#00000000', focusable: true, show: false, enableLargerThanScreen: true, title: 'Desktop Companion',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
    }));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true }); // clic al desktop; i movimenti arrivano comunque al livello
    win.loadURL(`app://dc/src/companion/overlay.html?display=${d.id}&q=ultra`);
    this.hwnd = hwndOf(win);
    win.once('ready-to-show', () => { if (!hidden) win.showInactive(); });
    win.on('closed', () => { if (this.win === win) this.win = null; });
  }
  get bounds() { return this.display.bounds; }
  send(msg) { if (this.win && !this.win.isDestroyed() && this.ready) this.win.webContents.send('dc', msg); }
  setDisplay(d) {
    this.display = d;
    const b = d.bounds;
    if (this.win) this.win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height - 1 });
  }
  destroy() { if (this.win && !this.win.isDestroyed()) this.win.destroy(); this.win = null; }
}

function syncOverlays() {
  const ids = new Set(world.displays.map((d) => d.id));
  for (const [id, o] of overlays) if (!ids.has(id)) { o.destroy(); overlays.delete(id); }
  for (const d of world.displays) { const o = overlays.get(d.id); if (o) o.setDisplay(d); else overlays.set(d.id, new Overlay(d)); }
}
const overlayOf = (sender) => { for (const o of overlays.values()) if (o.win && !o.win.isDestroyed() && o.win.webContents === sender) return o; return null; };

// ------------------------------------------------------------------ un personaggio sul desktop
class Mate {
  constructor(cfg, index) {
    this.cfg = cfg;
    this.index = index;
    this.brain = new MateBrain({ id: cfg.id, behavior: settings.behavior });
    this.anchors = null;
    this.placed = false;
    this.model = cfg.model;
    this.drag = [];
    // posizione iniziale (serve per scegliere il livello che lo carica); comincia a muoversi quando arrivano gli ancoraggi
    const area = screen.getPrimaryDisplay().workArea;
    const saved = cfg.x !== null && cfg.y !== null && geo.displayAt(world.displays, cfg.x, cfg.y) && cfg;
    this.start = saved ? { x: cfg.x, y: cfg.y - 2 } : { x: area.x + area.width - 120 - index * 160 * cfg.scale, y: area.y + area.height * 0.5 };
    this.brain.pos = { ...this.start };
    this._showTimer = setTimeout(() => this.onAnchors(null, {}), 20000);
  }

  size() { return { w: Math.round(BASE_W * this.cfg.scale), h: Math.round(BASE_H * this.cfg.scale) }; }

  /** Rettangolo del riquadro sullo schermo (DIP). */
  rect() {
    const { w, h } = this.size(), f = this.anchors ? this.anchors.feet : { x: w / 2, y: h * 0.9 }, p = this.brain.pos;
    return { x: p.x - f.x, y: p.y - f.y, w, h };
  }

  /** Ancoraggi della figura nel riquadro (piedi, seduta, cima della testa) misurati dal livello. */
  onAnchors(a, info) {
    clearTimeout(this._showTimer);
    const { w, h } = this.size();
    this.anchors = a && a.feet ? a : (this.anchors || { feet: { x: w / 2, y: h * 0.9 }, seat: { x: w / 2, y: h * 0.5 }, top: h * 0.12, width: w * 0.4 });
    if (info && info.model) this.model = info.model;
    if (info && Array.isArray(info.clips)) this.brain.setClips(info.clips.slice(0, 80));
    if (info && Array.isArray(info.clips)) this.clips = info.clips.slice(0, 80);
    const an = this.anchors;
    this.brain.setMetrics({ height: Math.max(40, an.feet.y - an.top), width: Math.max(20, an.width || w * 0.4), sitDrop: Math.max(0, an.feet.y - an.seat.y), sitHeight: Math.max(30, an.seat.y - an.top), scale: this.cfg.scale });
    updateSurfaces();
    if (!this.placed) { this.placed = true; this.brain.place(this.start.x, this.start.y); }
  }

  setScale(s) {
    this.cfg.scale = Math.max(0.5, Math.min(2, Math.round(s * 100) / 100));
    saveSettings();
  }
}

const primary = () => mates.values().next().value || null;

function syncMates() {
  const want = new Map(settings.mates.map((c) => [c.id, c]));
  for (const [id, m] of mates) if (!want.has(id)) { clearTimeout(m._showTimer); mates.delete(id); }
  settings.mates.forEach((c, i) => {
    const m = mates.get(c.id);
    if (!m) { mates.set(c.id, new Mate(c, i)); return; }
    const keep = m.placed ? m.brain.snapshot() : { x: m.cfg.x, y: m.cfg.y };
    if (m.cfg.model !== c.model) { m.model = c.model; m.anchors = null; }
    m.cfg = Object.assign(c, keep);
    m.index = i;
  });
  for (const m of mates.values()) m.brain.setBehavior(settings.behavior);
}

// ------------------------------------------------------------------ ciclo del comportamento
let lastTick = Date.now(), lastMinute = '', pairCheck = 0;
const pairCooldown = new Map();
const MOVING = new Set(['fall', 'jump', 'prep', 'land', 'walk', 'held', 'peek']); // (sdraiata e addormentata: ciclo lento, risparmio)
const MARGIN = 420; // un personaggio vicino al bordo di uno schermo viene già caricato anche nel livello accanto

const sig = (m) => `${m.cfg.model || ''}|${m.cfg.scale}`;
function sendFrames(now) {
  const c = world.cursor;
  for (const o of overlays.values()) {
    if (!o.ready) continue;
    const b = o.bounds;
    // chi appartiene a questo livello: personaggi che lo toccano (o ci sono vicini); una volta caricati ci restano
    let changed = false;
    for (const m of mates.values()) {
      const r = m.rect(), near = r.x < b.x + b.width + MARGIN && r.x + r.w > b.x - MARGIN && r.y < b.y + b.height + MARGIN && r.y + r.h > b.y - MARGIN;
      if ((near || o.members.has(m.cfg.id)) && o.members.get(m.cfg.id) !== sig(m)) { o.members.set(m.cfg.id, sig(m)); changed = true; }
    }
    for (const id of [...o.members.keys()]) if (!mates.has(id)) { o.members.delete(id); changed = true; }
    if (changed) o.send({ type: 'mates', list: [...o.members.keys()].map((id) => { const m = mates.get(id); return { id, model: m.cfg.model, scale: m.cfg.scale }; }) });
    const list = [];
    for (const id of o.members.keys()) {
      const m = mates.get(id);
      if (!m.placed) continue;
      list.push({ id, x: Math.round((m.brain.pos.x - b.x) * 10) / 10, y: Math.round((m.brain.pos.y - b.y) * 10) / 10, p: m.brain.posture, f: Math.round(m.brain.facing * 100) / 100 });
    }
    o.send({ type: 'frame', t: now, mates: list, cursor: c.idle < 0.3 ? { x: c.x - b.x, y: c.y - b.y } : null });
  }
}
function sendEvent(m, msg) { for (const o of overlays.values()) if (o.members.has(m.cfg.id)) o.send({ type: 'mate', id: m.cfg.id, msg }); }

function loop() {
  const now = Date.now(), dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  let busy = false;
  try {
    refreshCursor(now);
    requestWindowList(now);
    if (!hidden) {
      for (const m of mates.values()) {
        if (!m.placed) continue;
        m.brain.tick(dt, world);
        if (MOVING.has(m.brain.state)) busy = true;
      }
      // prima posizioni e posture, poi gesti e frasi: un gesto arriva quando il livello sa già che lei è in piedi
      sendFrames(now);
      for (const m of mates.values()) for (const e of m.brain.drain()) sendEvent(m, e.type === 'alarm' ? { ...e, sound: settings.behavior.alarmSound } : e);
    }
    minuteChecks(new Date(now));
    if (!hidden && settings.behavior.pairs && mates.size > 1 && now - pairCheck > 12000) { pairCheck = now; checkPairs(now); }
  } catch (e) { console.error('[DC] ciclo', e); }
  setTimeout(loop, busy || world.cursor.idle < 0.3 ? 16 : 33);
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
    if (p && !p.brain.perform({ gesture: 'wave', duration: 3.2, say: L.hourlyLine(d) })) sendEvent(p, { type: 'say', text: L.hourlyLine(d) });
  }
}

function checkPairs(now) {
  const list = [...mates.values()].filter((m) => m.placed && m.model).map((m) => ({ id: m.cfg.id, brain: m.brain, model: m.model, mate: m }));
  for (const [a, b] of PAIRS.findPairs(list)) {
    const key = [a.id, b.id].sort().join('|');
    if (now - (pairCooldown.get(key) || 0) < 90000 || Math.random() < 0.4) continue;
    if (!a.brain.canStand() || !b.brain.canStand()) continue;
    pairCooldown.set(key, now);
    const act = PAIRS.chooseAction(a.model, b.model);
    const dir = Math.sign(b.brain.pos.x - a.brain.pos.x) || 1;
    const base = { gesture: act.gesture, base: act.base, duration: act.duration };
    a.brain.perform({ ...base, facing: dir * 0.7, say: act.say[0] });
    b.brain.perform({ ...base, facing: -dir * 0.7 });
    setTimeout(() => sendEvent(b.mate, { type: 'say', text: act.say[1] || act.say[0] }), 1300);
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
  studio.on('closed', () => { studio = null; reloadOverlays(); });
}
function reloadOverlays() { for (const o of overlays.values()) { o.members.clear(); o.ready = false; if (o.win) o.win.webContents.reload(); } }

function openSettings(tab) {
  if (settingsWin) { settingsWin.show(); settingsWin.focus(); if (tab) settingsWin.webContents.send('dc', { type: 'tab', tab }); return; }
  settingsWin = new BrowserWindow({ width: 760, height: 820, minWidth: 560, minHeight: 560, title: 'Desktop Companion – Impostazioni e sveglie', backgroundColor: '#14121f', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false } });
  settingsWin.loadURL('app://dc/desk/settings.html' + (tab ? '#' + tab : ''));
  settingsWin.on('closed', () => { settingsWin = null; });
}

function setHidden(on) {
  hidden = on;
  for (const o of overlays.values()) if (o.win) { if (on) o.win.hide(); else o.win.showInactive(); }
  refreshTray();
}

function resetPositions() {
  const area = screen.getPrimaryDisplay().workArea;
  [...mates.values()].forEach((m, i) => { m.brain.place(area.x + area.width - m.brain.metrics.width * (1.2 + i * 1.6), area.y + area.height * 0.4); m.brain.lastInteraction = Date.now(); });
  if (hidden) setHidden(false);
}

function applySettingsPatch(patch) {
  const next = { ...settings, ...(patch && typeof patch === 'object' ? patch : {}) };
  if (patch && patch.behavior) next.behavior = { ...settings.behavior, ...patch.behavior };
  settings = S.normalize(next, MODEL_IDS);
  syncMates();
  saveSettings();
  refreshTray();
  if (patch && patch.behavior && 'sitOnWindows' in patch.behavior && !settings.behavior.sitOnWindows) setWindowList([]);
  if (settingsWin) settingsWin.webContents.send('dc', { type: 'settings', settings });
  return settings;
}

function addMate(model) {
  if (settings.mates.length >= S.MAX_MATES) return;
  const used = new Set([...mates.values()].map((m) => m.model || m.cfg.model));
  const pick = model || (MODEL_IDS.find((id) => id !== 'female' && !used.has(id)) || 'nyan');
  const scale = primary() ? primary().cfg.scale : autoScale();
  applySettingsPatch({ mates: [...settings.mates, { id: S.nextMateId(settings.mates), model: pick, scale, x: null, y: null }] });
}
function removeMate(id) {
  if (settings.mates.length <= 1) return;
  applySettingsPatch({ mates: settings.mates.filter((m) => m.id !== id) });
}
function setMateScale(m, s) { applySettingsPatch({ mates: settings.mates.map((c) => (c.id === m.cfg.id ? { ...c, scale: s } : c)) }); }

// ------------------------------------------------------------------ menu
function scaleMenu(m) {
  return S.SCALES.map((s) => ({ label: Math.round(s * 100) + '%', type: 'radio', checked: Math.abs(m.cfg.scale - s) < 0.01, click: () => setMateScale(m, s) }));
}
function addMenu() { return MODELS.map((md) => ({ label: md.name, click: () => addMate(md.id) })); }
/** Tutte le animazioni del personaggio (pose, gesti e balli della libreria) da far partire a comando. */
function animMenu(m) {
  const clips = (m.clips || []).filter((c) => !['sistema', 'base'].includes(c.category));
  const item = (c) => ({ label: c.name || c.id, click: () => {
    m.brain.lastInteraction = Date.now();
    if (m.brain.state === 'sit' && m.brain.canStand()) m.brain.command('stand');
    if (!m.brain.perform(c.loop ? { base: c.id, duration: Math.max(10, (c.duration || 6) * 2) } : { gesture: c.id, duration: (c.duration || 3) + 0.3 })) sendEvent(m, { type: 'say', text: 'Qui non ho spazio per farlo… 😅' });
  } });
  const dances = clips.filter((c) => c.loop), moves = clips.filter((c) => !c.loop);
  return [...dances.map(item), ...(dances.length && moves.length ? [{ type: 'separator' }] : []), ...moves.map(item)];
}
function mateMenu(m) {
  const b = m.brain, items = [];
  if (ringing) items.push({ label: '⏰ Spegni la sveglia', click: dismissAlarm }, { label: '😴 Posticipa di 5 minuti', click: snoozeAlarm }, { type: 'separator' });
  const anims = animMenu(m);
  items.push(
    { label: 'Studio (personaggio, vestiti, pose)…', click: openStudio },
    { label: 'Impostazioni e sveglie…', click: () => openSettings() },
    { type: 'separator' },
    b.state === 'sit' ? { label: 'Alzati', click: () => b.command('stand') } : { label: 'Siediti qui', enabled: b.state === 'stand' || b.state === 'walk', click: () => b.command('sit') },
    { label: 'Balli e pose', enabled: anims.length > 0, submenu: anims.length ? anims : [{ label: '—', enabled: false }] },
    b.state === 'sleep' || b.state === 'lie' ? { label: 'Svegliati', click: () => b.command('wake') } : { label: 'Sdraiati', enabled: ['stand', 'walk', 'sit', 'perform'].includes(b.state), click: () => b.command('lie') },
    { label: 'Fai un pisolino 💤', enabled: ['stand', 'walk', 'sit', 'lie', 'perform'].includes(b.state), click: () => b.command('sleep') },
    b.state === 'peek' ? { label: 'Torna qui', click: () => b.command('untuck') } : { label: 'Riposa al bordo dello schermo', click: () => b.command('tuck') },
    { label: 'Dimmi l\'ora', click: () => sendEvent(m, { type: 'say', text: L.timeLine(new Date()) }) },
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

// ------------------------------------------------------------------ IPC dai livelli e dalle pagine
const mateById = (id) => mates.get(String(id));
const fromOverlay = (fn) => (e, id, ...args) => { const o = overlayOf(e.sender), m = mateById(id); if (o && m) fn(m, o, ...args); };
ipcMain.on('dc:overlayReady', (e) => { const o = overlayOf(e.sender); if (o) { o.ready = true; o.members.clear(); } });
ipcMain.on('dc:interactive', (e, on) => { const o = overlayOf(e.sender); if (o && o.win) o.win.setIgnoreMouseEvents(!on, { forward: true }); });
ipcMain.on('dc:anchors', fromOverlay((m, _o, a, info) => {
  const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  m.onAnchors(a && ok(a.feet) && ok(a.seat) && Number.isFinite(a.top) && Number.isFinite(a.width) ? a : null, info && typeof info === 'object' ? { model: typeof info.model === 'string' ? info.model.slice(0, 32) : null, clips: Array.isArray(info.clips) ? info.clips.filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id.slice(0, 40), name: String(c.name || c.id).slice(0, 40), loop: !!c.loop, category: String(c.category || '').slice(0, 20), duration: Number(c.duration) || 0 })) : null } : {});
}));
ipcMain.on('dc:dragStart', fromOverlay((m) => { m.drag = [{ t: Date.now(), x: m.brain.pos.x, y: m.brain.pos.y }]; m.brain.dragStart(); }));
ipcMain.on('dc:moveBy', fromOverlay((m, _o, dx, dy) => {
  dx = Number(dx) || 0; dy = Number(dy) || 0;
  if (m.brain.state !== 'held') m.brain.dragStart();
  m.brain.dragMove(dx, dy);
  const now = Date.now();
  m.drag.push({ t: now, x: m.brain.pos.x, y: m.brain.pos.y });
  while (m.drag.length > 2 && now - m.drag[0].t > 120) m.drag.shift();
}));
ipcMain.on('dc:dragEnd', fromOverlay((m) => {
  const s = m.drag, a = s[0], b = s[s.length - 1];
  const dt = a && b ? (b.t - a.t) / 1000 : 0;
  m.brain.dragEnd(dt > 0.01 ? (b.x - a.x) / dt : 0, dt > 0.01 ? (b.y - a.y) / dt : 0);
  m.drag = [];
  rememberPositions();
}));
ipcMain.on('dc:input', fromOverlay((m, _o, kind, data) => {
  if (kind === 'tap') { if (ringing) { dismissAlarm(); sendEvent(m, { type: 'say', text: 'Sveglia spenta! 👍' }); return; } m.brain.tap(); }
  else if (kind === 'pat') m.brain.pat();
  else if (kind === 'wheel') { const d = Number(data) || 0; const i = S.SCALES.findIndex((s) => s >= m.cfg.scale - 0.001); const j = Math.max(0, Math.min(S.SCALES.length - 1, (i < 0 ? S.SCALES.length - 1 : i) + (d < 0 ? 1 : -1))); setMateScale(m, S.SCALES[j]); }
}));
ipcMain.on('dc:menu', fromOverlay((m, o) => mateMenu(m).popup({ window: o.win })));
ipcMain.on('dc:openStudio', openStudio);
ipcMain.on('dc:openSettings', (e, tab) => openSettings(typeof tab === 'string' ? tab.slice(0, 20) : undefined));
ipcMain.on('dc:changed', () => { if (!studio) reloadOverlays(); else for (const o of overlays.values()) o.send({ type: 'reload' }); });
ipcMain.handle('dc:settings:get', () => ({ settings, models: MODELS, platform: process.platform, windowsSupported: listerOk, maxMates: S.MAX_MATES, scales: S.SCALES, pairs: PAIRS.SPECIAL.map((p) => ({ a: p.a, b: p.b, name: p.name })) }));
ipcMain.handle('dc:settings:set', (_e, patch) => applySettingsPatch(patch));
ipcMain.handle('dc:alarm:test', () => { fireAlarm('Prova della sveglia'); return true; });
ipcMain.handle('dc:alarm:dismiss', () => { dismissAlarm(); return true; });

// diagnostica per le prove automatiche (tools/desktop/smoke.mjs)
globalThis.__dcDiag = () => ({
  lister: listerOk, worker: !!listWorker, lastNewWindow, listMs: world.listMs, windows: world.list.length, surfaces: world.surfaces.map((s) => ({ kind: s.kind, winId: s.winId, x1: s.x1, x2: s.x2, y: s.y, room: s.room })),
  ringing: !!ringing, hidden,
  overlays: [...overlays.values()].map((o) => ({ display: o.display.id, ready: o.ready, members: [...o.members.keys()], bounds: o.win && o.win.getBounds(), hwnd: o.hwnd })),
  mates: [...mates.values()].map((m) => ({ id: m.cfg.id, model: m.model, cfg: m.cfg, placed: m.placed, state: m.brain.state, posture: m.brain.posture, facing: m.brain.facing, pos: m.brain.pos, surf: m.brain.surf && { kind: m.brain.surf.kind, winId: m.brain.surf.winId, y: m.brain.surf.y, room: m.brain.surf.room }, metrics: m.brain.metrics, rect: m.rect(), anchors: m.anchors, clips: (m.clips || []).length }))
});
globalThis.__dcTest = {
  drop: (id, x, y) => { const m = mates.get(id); if (m) m.brain.place(x, y); },
  hwnd: (win) => hwndOf(win),
  release: (id, x, y) => { const m = mates.get(id); if (m) { m.brain.place(x, y); m.brain.dragStart(); m.brain.dragEnd(0, 0); } },
  fireAlarm, dismissAlarm, applySettingsPatch, addMate, removeMate, openSettings, openStudio,
  studioHwnd: () => (studio ? hwndOf(studio) : ''),
  command: (id, c) => { const m = mates.get(id); if (m) m.brain.command(c); },
  perform: (id, p) => { const m = mates.get(id); return m ? m.brain.perform(p) : false; },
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
    let dispTimer = null;
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => { clearTimeout(dispTimer); dispTimer = setTimeout(refreshDisplays, 300); });
    startLister();
    syncMates();
    loop();
    setInterval(rememberPositions, 20000);
    if (!process.env.DC_NO_TRAY) buildTray(); // DC_NO_TRAY: prove automatiche senza area di notifica
    // alla prima apertura lo Studio, per scegliere personaggio e volto
    if (firstRun) openStudio();
    saveSettings();
  });
  app.on('before-quit', () => { for (const m of mates.values()) if (m.placed) Object.assign(m.cfg, m.brain.snapshot()); saveSettings(true); if (listWorker) listWorker.terminate(); });
  app.on('window-all-closed', () => { /* resta nella tray */ });
}
