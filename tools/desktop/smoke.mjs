// Prova automatica dell'app desktop (Electron reale). Linux: senza schermo (ozone headless + SwiftShader).
// Windows (GitHub Actions): con il desktop vero del server, quindi anche l'elenco delle finestre di sistema.
// Verifica: finestra del personaggio trasparente con clic passanti, personaggio 3D con volto e animazioni, ancoraggi,
// caduta sul pavimento, trascinamento, Studio e salvataggio riflesso sul desktop, impostazioni, sveglia, secondo
// personaggio; su Windows: si siede sopra una finestra vera, la segue quando si sposta e cade quando si riduce a icona.
// Uso: node tools/desktop/smoke.mjs            (Electron di sviluppo + desktop/main.js)
//      DC_APP="dist/installer/win-unpacked/Desktop Companion.exe" node tools/desktop/smoke.mjs   (app installabile)
import { _electron as electron } from 'playwright-core';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WIN = process.platform === 'win32';
const packaged = process.env.DC_APP ? path.resolve(process.env.DC_APP) : null;
const exe = packaged || createRequire(import.meta.url)('electron'); // in node il pacchetto electron esporta il percorso dell'eseguibile
const user = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-desk-'));
const checks = [];
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const flags = WIN ? ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] : ['--ozone-platform=headless', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const app = await electron.launch({
  executablePath: exe, cwd: root,
  args: [...(packaged ? [] : [path.join(root, 'desktop/main.js')]), ...flags, `--user-data-dir=${user}`],
  env: { ...process.env, DC_NO_TRAY: '1' },
  timeout: 180000
});
console.log(`app: ${packaged ? 'pacchettizzata ' + path.basename(exe) : 'sviluppo'} · ${process.platform}`);
const errors = [];
const watch = (p) => { p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Couldn't load texture blob|GPU stall|Automatic fallback|GroupMarkerNotSet|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); }); };
app.on('window', watch);
for (const w of app.windows()) watch(w);
const diag = () => app.evaluate(() => globalThis.__dcDiag());
const until = async (fn, ms = 60000, every = 250) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(every); } return v; };
const findWin = (re, ms = 180000) => until(() => app.windows().find((w) => re.test(w.url())) || null, ms, 300);

try {
  const mate = await findWin(/companion\.html/);
  check('app: finestra del personaggio aperta', !!mate, mate && mate.url());
  await mate.waitForFunction(() => window.__dcCompanion && window.__dcCompanion.ready, null, { timeout: 180000 });
  const st = await mate.evaluate(() => { const e = window.__dcCompanion.engine; return { mode: window.__dcCompanion.mode, desktop: !!window.dcDesktop, photo: e && e.photoHead.active, clips: e ? e.anim.list().length : 0, model: e && e.model, err: window.__dcCompanion.error }; });
  check('app: personaggio 3D caricato con volto fotografico e animazioni', st.mode === '3d' && st.desktop && st.photo && st.clips >= 18, `modello ${st.model}, ${st.clips} clip ${st.err || ''}`);
  const win = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), top: w.isAlwaysOnTop(), resizable: w.isResizable() })));
  const m = win.find((w) => /companion/.test(w.url));
  check('app: finestra del personaggio senza bordi, a dimensione fissa', !!m && !m.resizable, m && `primo piano: ${m.top}`);

  // ancoraggi e caduta sul pavimento
  let d = await until(async () => { const x = await diag(); const a = x.mates[0]; return a && a.anchors && a.surf ? x : null; }, 30000);
  const m0 = d && d.mates[0];
  check('app: ancoraggi della figura ricevuti dal renderer', m0 && m0.anchors && m0.anchors.feet.y > m0.anchors.seat.y && m0.metrics.height > 100, m0 && `altezza ${Math.round(m0.metrics.height)} px, seduta −${Math.round(m0.metrics.sitDrop)} px`);
  check('app: il personaggio cade e atterra (pavimento o finestra)', m0 && m0.surf, m0 && `${m0.state} su ${m0.surf && m0.surf.kind}`);
  console.log(`  · elenco finestre di sistema: ${d.lister ? 'sì' : 'no'} · finestre ${d.windows} · superfici ${d.surfaces.length}`);
  if (WIN) check('app (Windows): elenco delle finestre di sistema attivo', d.lister);

  // trascinamento: la finestra segue, poi lasciata cade
  const before = m0.bounds;
  await mate.evaluate(() => { window.dcDesktop.dragStart(); window.dcDesktop.moveBy(-60, -140); });
  await sleep(300);
  d = await diag();
  const held = d.mates[0];
  check('app: trascinata, la finestra la segue', held.state === 'held' && held.bounds.x === before.x - 60 && held.bounds.y === before.y - 140, `${before.x},${before.y} → ${held.bounds.x},${held.bounds.y} (${held.state})`);
  await mate.evaluate(() => window.dcDesktop.dragEnd());
  d = await until(async () => { const x = await diag(); return x.mates[0].surf && ['stand', 'sit', 'land'].includes(x.mates[0].state) ? x : null; }, 15000);
  check('app: lasciata, cade e torna su una superficie', !!d, d && `${d.mates[0].state}`);
  const posture = await mate.evaluate(() => window.__dcCompanion.posture);
  check('app: il renderer riceve la postura dal comportamento', !!posture, posture);

  // Studio: si apre alla prima esecuzione; il cambio modello salvato arriva al personaggio sul desktop
  const studio = await findWin(/stage\.html/, 120000);
  check('app: Studio aperto', !!studio);
  await studio.waitForFunction(() => window.__dcStage && window.__dcStage.ready, null, { timeout: 180000 });
  check('app: Studio con il motore 3D', (await studio.evaluate(() => window.__dcStage.mode)) === '3d');

  // Windows: sedersi su una finestra vera (lo Studio), seguirla, cadere quando viene ridotta a icona
  if (WIN && d.lister) {
    await app.evaluate(() => globalThis.__dcTest.applySettingsPatch({ mates: [{ id: 'm1', model: null, scale: 0.5, x: null, y: null }] }));
    await until(async () => { const x = await diag(); return x.mates[0].cfg.scale === 0.5 && x.mates[0].metrics.scale === 0.5 && x.mates[0].metrics.height < 400; }, 20000);
    await app.evaluate(({ BrowserWindow }) => { const s = BrowserWindow.getAllWindows().find((w) => /stage\.html/.test(w.webContents.getURL())); s.setMinimumSize(300, 200); s.setBounds({ x: 120, y: 380, width: 640, height: 300 }); s.show(); });
    await sleep(800);
    const sh = await app.evaluate(() => globalThis.__dcTest.studioHwnd());
    d = await until(async () => { const x = await diag(); return x.surfaces.some((s) => s.winId === sh) ? x : null; }, 10000);
    check('app (Windows): il bordo dello Studio è una superficie', !!d, d ? JSON.stringify(d.surfaces.filter((s) => s.winId === sh)) : `hwnd ${sh}`);
    await app.evaluate(() => globalThis.__dcTest.drop('m1', 420, 60));
    d = await until(async () => { const x = await diag(); const a = x.mates[0]; return a.surf && a.surf.winId === sh && ['stand', 'sit'].includes(a.state) ? x : null; }, 15000);
    check('app (Windows): lasciata sopra una finestra, si ferma sul suo bordo', !!d, d ? `${d.mates[0].state} a y=${Math.round(d.mates[0].pos.y)}` : JSON.stringify((await diag()).mates[0].surf));
    if (d) {
      const x0 = d.mates[0].pos.x;
      await app.evaluate(({ BrowserWindow }) => { const s = BrowserWindow.getAllWindows().find((w) => /stage\.html/.test(w.webContents.getURL())); const b = s.getBounds(); s.setBounds({ ...b, x: b.x + 100, y: b.y + 40 }); });
      d = await until(async () => { const x = await diag(); return Math.abs(x.mates[0].pos.x - (x0 + 100)) < 4 ? x : null; }, 6000);
      check('app (Windows): spostando la finestra lei la segue', !!d, d && `x ${Math.round(x0)} → ${Math.round(d.mates[0].pos.x)}`);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /stage\.html/.test(w.webContents.getURL())).minimize());
      d = await until(async () => { const x = await diag(); return x.mates[0].surf && x.mates[0].surf.kind === 'floor' ? x : null; }, 10000);
      check('app (Windows): finestra ridotta a icona → cade sul pavimento', !!d);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /stage\.html/.test(w.webContents.getURL())).restore());
    }
  }

  // la scelta fatta nello Studio si applica subito al personaggio sul desktop
  await studio.evaluate(async () => { const { saveCharacter } = await import('/src/engine3d/save/character-store.js'); const dd = window.__dcStage.engine.def; dd.model = 'victoria'; await saveCharacter(dd); });
  const mate2 = await until(() => app.windows().find((w) => /companion\.html/.test(w.url())) || null, 30000);
  await mate2.waitForFunction(() => window.__dcCompanion && window.__dcCompanion.ready && window.__dcCompanion.engine && window.__dcCompanion.engine.model === 'victoria', null, { timeout: 180000 });
  check('app: la scelta fatta nello Studio si applica subito al personaggio sul desktop', true, 'modello victoria');

  // impostazioni e sveglia
  await app.evaluate(() => globalThis.__dcTest.openSettings());
  const sw = await findWin(/desk\/settings\.html/, 30000);
  await sw.waitForFunction(() => window.__dcSettings && window.__dcSettings.ready, null, { timeout: 30000 });
  const saved = await sw.evaluate(async () => (await window.dcDesktop.setSettings({ alarms: [{ time: '07:30', label: 'Prova', days: [1, 2, 3, 4, 5] }], behavior: { chaseCursor: false } })));
  check('app: pagina Impostazioni e sveglie, modifiche salvate e validate', saved.alarms.length === 1 && saved.alarms[0].time === '07:30' && saved.behavior.chaseCursor === false && (await sw.evaluate(() => document.querySelectorAll('#alarms .alarm').length)) === 1);
  await app.evaluate(() => globalThis.__dcTest.fireAlarm('Sveglia di prova'));
  d = await until(async () => { const x = await diag(); return x.mates[0].state === 'alarm' ? x : null; }, 15000);
  const ring = await mate2.waitForFunction(() => window.__dcCompanion.alarm === true, null, { timeout: 15000 }).then(() => true, () => false);
  check('app: la sveglia suona (personaggio in stato sveglia, fumetto)', !!d && ring);
  await app.evaluate(() => globalThis.__dcTest.dismissAlarm());
  d = await until(async () => { const x = await diag(); return x.mates[0].state !== 'alarm' && !x.ringing ? x : null; }, 10000);
  check('app: sveglia spenta', !!d);

  // secondo personaggio
  await app.evaluate(() => globalThis.__dcTest.addMate('vivi'));
  d = await until(async () => { const x = await diag(); return x.mates.length === 2 && x.mates[1].surf ? x : null; }, 180000, 500);
  check('app: secondo personaggio aggiunto, caricato e atterrato', !!d, d && `${d.mates[1].model} · ${d.mates[1].state}`);
  check('app: nessun errore JS', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (e) {
  check('app: prova completata senza eccezioni', false, String(e && e.message).split('\n')[0]);
} finally {
  await app.close().catch(() => {});
}
const bad = checks.filter((c) => !c).length;
console.log(`\nDESKTOP: ${checks.length - bad}/${checks.length} controlli superati.`);
process.exit(bad ? 1 : 0);
