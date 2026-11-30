// Prova automatica dell'app desktop (Electron reale). Linux: senza schermo (ozone headless + SwiftShader).
// Windows (GitHub Actions): con il desktop vero del server, quindi anche l'elenco delle finestre di sistema.
// Verifica: livello trasparente per schermo, personaggio 3D con volto e tutte le animazioni, ancoraggi, caduta fluida,
// trascinamento (si siede dove atterra), balli, Studio e salvataggio riflesso sul desktop, impostazioni, sveglia, secondo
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
  const ov = await findWin(/companion\/overlay\.html/);
  check('app: livello trasparente dei personaggi aperto', !!ov, ov && ov.url());
  await ov.waitForFunction(() => window.__dcOverlay && window.__dcOverlay.ready && window.__dcOverlay.views.get('m1') && window.__dcOverlay.views.get('m1').loaded, null, { timeout: 180000 });
  const st = await ov.evaluate(() => { const v = window.__dcOverlay.views.get('m1'), e = v.engine; return { desktop: !!window.dcDesktop, photo: e && e.photoHead.active, clips: e ? e.anim.list().map((c) => c.id) : [], model: e && e.model, err: v.error }; });
  check('app: personaggio 3D caricato con volto fotografico e tutta la libreria di animazioni', st.desktop && st.photo && st.clips.length >= 20 && ['dance_club', 'dance_bodyroll', 'vrma_greet', 'walk', 'sit'].every((c) => st.clips.includes(c)), `modello ${st.model}, ${st.clips.length} clip ${st.err || ''}`);
  const wins = await app.evaluate(({ BrowserWindow, screen }) => ({ n: screen.getAllDisplays().length, list: BrowserWindow.getAllWindows().filter((w) => /overlay\.html/.test(w.webContents.getURL())).map((w) => ({ top: w.isAlwaysOnTop(), resizable: w.isResizable(), bounds: w.getBounds() })) }));
  check('app: un livello per schermo, sempre in primo piano, senza bordi', wins.list.length === wins.n && wins.list.every((w) => !w.resizable), `${wins.list.length} livelli · primo piano ${wins.list.map((w) => w.top)}`);

  // ancoraggi e caduta sul pavimento
  let d = await until(async () => { const x = await diag(); const a = x.mates[0]; return a && a.anchors && a.surf ? x : null; }, 30000);
  const m0 = d && d.mates[0];
  check('app: ancoraggi della figura ricevuti dal livello', m0 && m0.anchors && m0.anchors.feet.y > m0.anchors.seat.y && m0.metrics.height > 100 && m0.clips >= 20, m0 && `altezza ${Math.round(m0.metrics.height)} px (grandezza ${m0.cfg.scale}), seduta −${Math.round(m0.metrics.sitDrop)} px, ${m0.clips} clip`);
  check('app: il personaggio cade e atterra (pavimento o finestra)', m0 && m0.surf, m0 && `${m0.state} su ${m0.surf && m0.surf.kind}`);
  console.log(`  · elenco finestre di sistema: ${d.lister ? 'sì' : 'no'} (thread separato: ${d.worker}) · finestre ${d.windows} · superfici ${d.surfaces.length} · enumerazione ${d.listMs} ms`);
  if (WIN) check('app (Windows): elenco delle finestre di sistema attivo in un thread separato', d.lister && d.worker);

  // caduta fluida: posizione disegnata a ogni fotogramma, sempre verso il basso, nessuna finestra mossa
  const ovB = wins.list[0].bounds;
  await ov.evaluate(() => { window.__ys = []; const v = window.__dcOverlay.views.get('m1'); const f = () => { if (v.pos) window.__ys.push(v.pos.y); if (window.__ys.length < 600) requestAnimationFrame(f); }; requestAnimationFrame(f); });
  await app.evaluate(() => globalThis.__dcTest.drop('m1', 300, 80));
  await until(async () => { const x = await diag(); return x.mates[0].surf ? x : null; }, 10000);
  await sleep(400);
  const ys = await ov.evaluate(() => window.__ys);
  // (il primo salto verso l'alto è il riposizionamento della prova: si conta dal punto più alto in poi)
  const top = ys.indexOf(Math.min(...ys));
  let up = 0, fallFrames = 0;
  for (let i = top + 1; i < ys.length; i++) { if (ys[i] < ys[i - 1] - 0.5) up++; if (ys[i] > ys[i - 1] + 0.5) fallFrames++; }
  const ovB2 = (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /overlay\.html/.test(w.webContents.getURL())).getBounds()));
  check('app: caduta disegnata fotogramma per fotogramma (nessun ritorno, nessuna finestra mossa)', fallFrames >= 5 && up === 0 && ovB2.x === ovB.x && ovB2.y === ovB.y, `${fallFrames} fotogrammi in caduta, ${up} all'indietro, livello ${ovB2.x},${ovB2.y}`);

  // trascinamento: il personaggio segue, poi lasciato si siede dove atterra
  const before = (await diag()).mates[0].pos;
  await ov.evaluate(() => { window.dcDesktop.dragStart('m1'); window.dcDesktop.moveBy('m1', -60, -140); });
  await sleep(300);
  d = await diag();
  const held = d.mates[0];
  check('app: trascinata, il personaggio segue il cursore', held.state === 'held' && Math.abs(held.pos.x - before.x + 60) < 1 && Math.abs(held.pos.y - before.y + 140) < 1, `${Math.round(before.x)},${Math.round(before.y)} → ${Math.round(held.pos.x)},${Math.round(held.pos.y)} (${held.state})`);
  await ov.evaluate(() => window.dcDesktop.dragEnd('m1'));
  d = await until(async () => { const x = await diag(); return x.mates[0].state === 'sit' ? x : null; }, 15000);
  check('app: lasciata, cade e si siede dove atterra', !!d, d && `${d.mates[0].state} su ${d.mates[0].surf.kind}`);
  const posture = await ov.evaluate(() => window.__dcOverlay.views.get('m1').posture);
  check('app: il livello riceve la postura dal comportamento', posture === 'sit', posture);

  // tutti i balli e le pose restano disponibili (a comando e da soli)
  await app.evaluate(() => globalThis.__dcTest.command('m1', 'stand'));
  await sleep(600);
  const ok = await app.evaluate(() => globalThis.__dcTest.perform('m1', { base: 'dance_club', duration: 3 }));
  const danced = ok && await ov.waitForFunction(() => window.__dcOverlay.views.get('m1').engine.anim.base === 'dance_club', null, { timeout: 8000 }).then(() => true, () => false);
  check('app: balla (balli della libreria)', danced);
  await sleep(3500);
  // il comando vale quando è ferma su un bordo (non in volo o in caduta): si ripete finché non lo accetta
  await until(async () => { await app.evaluate(() => globalThis.__dcTest.command('m1', 'sleep')); return (await diag()).mates[0].state === 'sleep'; }, 15000, 500);
  const slept = await ov.waitForFunction(() => { const v = window.__dcOverlay.views.get('m1'); return v.posture === 'sleep' && v.engine.anim.base === 'sleep'; }, null, { timeout: 8000 }).then(() => true, () => false);
  await app.evaluate(() => globalThis.__dcTest.command('m1', 'wake'));
  const woke = await ov.waitForFunction(() => window.__dcOverlay.views.get('m1').engine.anim.current === 'stretch', null, { timeout: 8000 }).then(() => true, () => false);
  check('app: si sdraia e dorme, svegliata si stiracchia', slept && woke);

  // Studio: si apre alla prima esecuzione; il cambio modello salvato arriva al personaggio sul desktop
  const studio = await findWin(/stage\.html/, 120000);
  check('app: Studio aperto', !!studio);
  await studio.waitForFunction(() => window.__dcStage && window.__dcStage.ready, null, { timeout: 180000 });
  check('app: Studio con il motore 3D', (await studio.evaluate(() => window.__dcStage.mode)) === '3d');

  // Windows: sedersi su una finestra vera (lo Studio), seguirla, cadere quando viene ridotta a icona
  if (WIN && d.lister) {
        await app.evaluate(({ BrowserWindow }) => { const s = BrowserWindow.getAllWindows().find((w) => /stage\.html/.test(w.webContents.getURL())); s.setMinimumSize(300, 200); s.setBounds({ x: 120, y: 380, width: 640, height: 300 }); s.show(); });
    await sleep(800);
    const sh = await app.evaluate(() => globalThis.__dcTest.studioHwnd());
    d = await until(async () => { const x = await diag(); return x.surfaces.some((s) => s.winId === sh) ? x : null; }, 10000);
    check('app (Windows): il bordo dello Studio è una superficie', !!d, d ? JSON.stringify(d.surfaces.filter((s) => s.winId === sh)) : `hwnd ${sh}`);
    await app.evaluate(() => globalThis.__dcTest.release('m1', 420, 60));
    d = await until(async () => { const x = await diag(); const a = x.mates[0]; return a.surf && a.surf.winId === sh && a.state === 'sit' ? x : null; }, 15000);
    check('app (Windows): lasciata sopra una finestra, si siede sul suo bordo', !!d, d ? `${d.mates[0].state} a y=${Math.round(d.mates[0].pos.y)}` : JSON.stringify((await diag()).mates[0].surf));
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
    // una finestra nuova: il personaggio ci salta sopra e si siede sul bordo
    await sleep(2500);
    const nh = await app.evaluate(({ BrowserWindow }) => {
      const w = new BrowserWindow({ x: 300, y: 430, width: 520, height: 260, title: 'Finestra nuova di prova', show: true, backgroundColor: '#ffffff' });
      w.loadURL('data:text/html,<title>Finestra nuova di prova</title><h1>prova</h1>');
      globalThis.__newTestWin = w;
      return globalThis.__dcTest.hwnd ? globalThis.__dcTest.hwnd(w) : '';
    });
    d = await until(async () => { const x = await diag(); const a = x.mates[0]; return x.lastNewWindow && x.lastNewWindow.id === nh && a.surf && a.surf.winId === nh && a.state === 'sit' ? x : null; }, 15000);
    check('app (Windows): apro una finestra nuova → ci salta sopra e si siede', !!d, d ? `y=${Math.round(d.mates[0].pos.y)}` : JSON.stringify({ nh, last: (await diag()).lastNewWindow, surf: (await diag()).mates[0].surf, state: (await diag()).mates[0].state }));
    await app.evaluate(() => { globalThis.__newTestWin.destroy(); });
  }

  // la scelta fatta nello Studio si applica subito al personaggio sul desktop
  await studio.evaluate(async () => { const { saveCharacter } = await import('/src/engine3d/save/character-store.js'); const dd = window.__dcStage.engine.def; dd.model = 'victoria'; await saveCharacter(dd); });
  const ov2 = await until(() => app.windows().find((w) => /overlay\.html/.test(w.url())) || null, 30000);
  const applied = await ov2.waitForFunction(() => { const v = window.__dcOverlay && window.__dcOverlay.views.get('m1'); return v && v.loaded && v.engine.model === 'victoria'; }, null, { timeout: 180000 }).then(() => true, () => false);
  check('app: la scelta fatta nello Studio si applica subito al personaggio sul desktop', applied, 'modello victoria');

  // impostazioni e sveglia
  await app.evaluate(() => globalThis.__dcTest.openSettings());
  const sw = await findWin(/desk\/settings\.html/, 30000);
  await sw.waitForFunction(() => window.__dcSettings && window.__dcSettings.ready, null, { timeout: 30000 });
  const saved = await sw.evaluate(async () => (await window.dcDesktop.setSettings({ alarms: [{ time: '07:30', label: 'Prova', days: [1, 2, 3, 4, 5] }], behavior: { chaseCursor: false } })));
  check('app: pagina Impostazioni e sveglie, modifiche salvate e validate', saved.alarms.length === 1 && saved.alarms[0].time === '07:30' && saved.behavior.chaseCursor === false && (await sw.evaluate(() => document.querySelectorAll('#alarms .alarm').length)) === 1);
  await app.evaluate(() => globalThis.__dcTest.fireAlarm('Sveglia di prova'));
  d = await until(async () => { const x = await diag(); return x.mates[0].state === 'alarm' ? x : null; }, 15000);
  const ring = await ov2.waitForFunction(() => window.__dcOverlay.views.get('m1').alarm === true, null, { timeout: 15000 }).then(() => true, () => false);
  check('app: la sveglia suona (personaggio in stato sveglia, fumetto)', !!d && ring);
  await app.evaluate(() => globalThis.__dcTest.dismissAlarm());
  d = await until(async () => { const x = await diag(); return x.mates[0].state !== 'alarm' && !x.ringing ? x : null; }, 10000);
  check('app: sveglia spenta', !!d);

  // secondo personaggio
  await app.evaluate(() => globalThis.__dcTest.addMate('vivi'));
  d = await until(async () => { const x = await diag(); return x.mates.length === 2 && x.mates[1].surf ? x : null; }, 180000, 500);
  check('app: secondo personaggio aggiunto, caricato e atterrato (stesso livello)', !!d && (await ov2.evaluate(() => window.__dcOverlay.views.size)) === 2, d && `${d.mates[1].model} · ${d.mates[1].state}`);
  check('app: nessun errore JS', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (e) {
  check('app: prova completata senza eccezioni', false, String(e && e.message).split('\n')[0]);
} finally {
  await app.close().catch(() => {});
}
const bad = checks.filter((c) => !c).length;
console.log(`\nDESKTOP: ${checks.length - bad}/${checks.length} controlli superati.`);
process.exit(bad ? 1 : 0);
