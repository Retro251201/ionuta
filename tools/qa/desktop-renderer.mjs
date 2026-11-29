// QA del "corpo" del personaggio dell'app desktop (src/companion/ in modalità desktop) in Chrome headless, con un
// finto window.dcDesktop al posto del processo principale di Electron. Verifica ancoraggi, posture e clip, direzione,
// tocco / trascinamento / carezza / menu, sveglia, ridimensionamento; salva un foglio con le posture da guardare.
// Uso: node tools/qa/desktop-renderer.mjs [--sheet docs/screenshots/60_desktop_postures.jpg]
import { chromium } from 'playwright-core';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';
import { serve, ROOT } from '../dev/serve.mjs';
import { CHROME, GL_ARGS } from '../dev/shot.mjs';

const sheetOut = (() => { const i = process.argv.indexOf('--sheet'); return i > 0 ? process.argv[i + 1] : null; })();
const checks = [];
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail !== '' ? ' — ' + detail : '')); };

// finto ponte verso il processo principale: registra le chiamate e permette di inviare messaggi alla pagina
const MOCK = `
  window.__calls = [];
  window.__send = null;
  const rec = (name) => (...a) => window.__calls.push({ name, a: JSON.parse(JSON.stringify(a)) });
  window.dcDesktop = { isDesktop: true, setInteractive: rec('setInteractive'), anchors: rec('anchors'), dragStart: rec('dragStart'), moveBy: rec('moveBy'),
    dragEnd: rec('dragEnd'), input: rec('input'), menu: rec('menu'), openStudio: rec('openStudio'), openSettings: rec('openSettings'), changed: rec('changed'),
    on: (fn) => { window.__send = fn; } };
`;

const s = await serve(0);
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: GL_ARGS });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 340, height: 600 } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/GPU stall|Automatic fallback|GroupMarkerNotSet|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico/.test(r.url())) errors.push('http ' + r.status() + ': ' + r.url()); });
  await page.addInitScript({ content: MOCK });
  await page.goto(`${s.url}/extension/src/companion/companion.html?desktop=1&embed=1&q=medium&mate=m1`);
  await page.waitForFunction(() => window.__dcCompanion && window.__dcCompanion.ready, null, { timeout: 180000 });
  const st = await page.evaluate(() => ({ mode: window.__dcCompanion.mode, err: window.__dcCompanion.error }));
  check('personaggio 3D caricato in modalità desktop', st.mode === '3d', st.err || '');

  const send = (m) => page.evaluate((msg) => window.__send(msg), m);
  const calls = (name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
  const step = (n = 30) => page.evaluate((k) => window.__dcCompanion.engine.step(k), n);

  // ancoraggi
  const an = (await calls('anchors')).pop();
  const a = an && an.a[0];
  check('ancoraggi inviati: piedi in basso, seduta sopra i piedi, testa in cima', a && a.feet.y > 480 && a.feet.y <= 600 && a.seat.y < a.feet.y - 100 && a.top < a.seat.y && a.top >= 0 && a.width > 30 && Math.abs(a.feet.x - 170) < 20,
    a ? `piedi ${a.feet.x.toFixed(0)},${a.feet.y.toFixed(0)} · seduta ${a.seat.y.toFixed(0)} · testa ${a.top.toFixed(0)} · larghezza ${a.width.toFixed(0)} · modello ${an.a[1].model}` : 'nessuno');

  // posture → clip di fondo
  const probe = () => page.evaluate(() => {
    const e = window.__dcCompanion.engine, v = (b) => e.avatar.bones[b].getWorldPosition(new e.avatar.root.position.constructor());
    const hips = v('hips'), knee = v('leftLowerLeg'), foot = v('leftFoot'), rf = v('rightFoot');
    return { base: e.anim.base, current: e.anim.current, rot: e.avatar.root.rotation.y, hipsY: hips.y, kneeY: knee.y, kneeZ: knee.z, footY: foot.y, lf: foot.z, rf: rf.z };
  });
  const rot0 = (await probe()).rot;
  const postures = {};
  for (const p of ['walk', 'sit', 'fall', 'held', 'air', 'crouch', 'peek_l', 'peek_r', 'stand']) {
    await send({ type: 'posture', posture: p, facing: 0 });
    await step(45);
    postures[p] = await probe();
  }
  const expect = { walk: 'walk', sit: 'sit', fall: 'fall', held: 'held', air: 'air', crouch: 'crouch', peek_l: 'peek_l', peek_r: 'peek_r', stand: 'idle' };
  check('ogni postura attiva la sua clip di fondo', Object.entries(expect).every(([p, c]) => postures[p].base === c), Object.entries(postures).map(([p, v]) => `${p}→${v.base}`).join(' '));
  const st0 = postures.stand, sit = postures.sit, cr = postures.crouch;
  check('seduta: cosce in avanti (ginocchio sotto il bacino ma sopra la posizione in piedi) e piedi sollevati', sit.kneeY < sit.hipsY - 0.1 && sit.kneeY > sit.hipsY - 0.32 && sit.footY > st0.footY + 0.1, `bacino ${sit.hipsY.toFixed(2)} · ginocchio ${sit.kneeY.toFixed(2)} · piede ${sit.footY.toFixed(2)} (in piedi ${st0.footY.toFixed(2)})`);
  check('accovacciata: il bacino scende e i piedi restano a terra', cr.hipsY < st0.hipsY - 0.08 && Math.abs(cr.footY - st0.footY) < 0.05, `bacino ${st0.hipsY.toFixed(2)} → ${cr.hipsY.toFixed(2)} · piede ${cr.footY.toFixed(2)}`);
  // camminata: piedi in controfase
  await send({ type: 'posture', posture: 'walk', facing: 0 });
  await step(40);
  let maxGap = 0, signs = new Set();
  for (let i = 0; i < 16; i++) { await step(2); const p = await probe(); const g = p.lf - p.rf; maxGap = Math.max(maxGap, Math.abs(g)); if (Math.abs(g) > 0.08) signs.add(Math.sign(g)); }
  check('camminata: un piede avanti e poi l\'altro', maxGap > 0.15 && signs.size === 2, `distanza massima tra i piedi ${maxGap.toFixed(2)} m`);
  // direzione
  await send({ type: 'posture', posture: 'walk', facing: 1 });
  await step(60);
  const r1 = (await probe()).rot;
  await send({ type: 'posture', posture: 'walk', facing: -1 });
  await step(60);
  const r2 = (await probe()).rot;
  const deg = (x) => (x * 180) / Math.PI;
  check('direzione: il corpo ruota di tre quarti verso dove cammina', Math.abs(deg(r1 - rot0) - 65) < 4 && Math.abs(deg(r2 - rot0) + 65) < 4, `${deg(r1 - rot0).toFixed(0)}° / ${deg(r2 - rot0).toFixed(0)}°`);
  await send({ type: 'posture', posture: 'stand', facing: 0 });
  await step(60);

  // gesti dal comportamento
  await send({ type: 'gesture', clip: 'pat' });
  await step(10);
  check('gesto "carezza" riprodotto in piedi', (await probe()).current === 'pat');
  await step(120);
  await send({ type: 'gesture', clip: 'random' });
  await step(5);
  const rnd = (await probe()).current;
  check('gesto casuale: una posa (non una clip di sistema)', rnd && !['idle', 'pat', 'reach', 'alarm', 'walk', 'sit', 'fall', 'held', 'air', 'crouch'].includes(rnd), rnd);
  await send({ type: 'posture', posture: 'walk', facing: 0 });
  await step(5);
  check('una nuova postura interrompe il gesto', (await probe()).current === 'walk');
  await send({ type: 'posture', posture: 'sit', facing: 0 });
  await send({ type: 'gesture', clip: 'wave' });
  await step(5);
  check('da seduta i gesti in piedi vengono ignorati', (await probe()).current === 'sit');
  await send({ type: 'posture', posture: 'stand', facing: 0 });
  await step(30);

  // input: tocco, trascinamento, carezza, menu, rotellina
  const box = await page.evaluate(() => { const a = window.__dcCompanion.anchors; return { x: a.feet.x, chest: a.seat.y - (a.seat.y - a.top) * 0.35, head: a.top + (a.seat.y - a.top) * 0.12 }; });
  await page.mouse.move(box.x, box.chest);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(100);
  check('tocco: segnalato come "tap" senza trascinamento', (await calls('input')).some((c) => c.a[0] === 'tap') && (await calls('dragStart')).length === 0);
  await page.mouse.move(box.x, box.chest);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + i * 6, box.chest - i * 4);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const mv = await calls('moveBy');
  check('trascinamento: dragStart, spostamenti e dragEnd', (await calls('dragStart')).length === 1 && mv.length >= 4 && (await calls('dragEnd')).length === 1, `${mv.length} spostamenti`);
  for (let i = 0; i < 16; i++) await page.mouse.move(box.x + (i % 2 ? 22 : -22), box.head + (i % 3));
  await page.waitForTimeout(100);
  check('carezza: il cursore avanti e indietro sulla testa', (await calls('input')).some((c) => c.a[0] === 'pat'));
  await page.mouse.click(box.x, box.chest, { button: 'right' });
  await page.waitForTimeout(100);
  check('tasto destro: menu del personaggio', (await calls('menu')).length === 1);
  await page.mouse.move(box.x, box.chest);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -120); await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  check('Ctrl + rotellina: cambio di grandezza richiesto', (await calls('input')).some((c) => c.a[0] === 'wheel' && c.a[1] < 0));

  // sveglia e frasi
  await send({ type: 'alarm', on: true, label: 'Riunione', sound: false });
  const bub = await page.evaluate(() => ({ on: document.querySelector('#bubble').classList.contains('show'), text: document.querySelector('#bubble').textContent, alarm: window.__dcCompanion.alarm }));
  check('sveglia: fumetto con il promemoria', bub.on && /Riunione/.test(bub.text) && bub.alarm, bub.text);
  await send({ type: 'alarm', on: false });
  await send({ type: 'say', text: 'Sono le 10:00 🕒' });
  check('frase del comportamento nel fumetto', await page.evaluate(() => document.querySelector('#bubble').textContent === 'Sono le 10:00 🕒'));

  // grandezza: la finestra raddoppia → ancoraggi in scala
  const before = (await calls('anchors')).length;
  await page.setViewportSize({ width: 680, height: 1200 });
  await page.waitForFunction((n) => window.__calls.filter((c) => c.name === 'anchors').length > n, before, { timeout: 20000 }).catch(() => {});
  const a2 = (await calls('anchors')).pop().a[0];
  check('grandezza 200%: ancoraggi raddoppiati', Math.abs(a2.feet.y / a.feet.y - 2) < 0.05 && Math.abs(a2.width / a.width - 2) < 0.08, `piedi ${a2.feet.y.toFixed(0)} · larghezza ${a2.width.toFixed(0)}`);
  await page.setViewportSize({ width: 340, height: 600 });
  await page.waitForTimeout(400);

  // foglio delle posture (da guardare)
  if (sheetOut) {
    const tiles = [];
    const shots = [['stand', 'In piedi'], ['walk', 'Cammina', 1], ['sit', 'Seduta sul bordo'], ['held', 'Presa in braccio'], ['fall', 'Cade'], ['air', 'Salta'], ['crouch', 'Atterra'], ['peek_l', 'Sbircia dal bordo'], ['g:reach', 'Gioca col cursore'], ['g:pat', 'Carezza'], ['g:alarm', 'Sveglia!']];
    for (const [p, label, f] of shots) {
      if (p.startsWith('g:')) { await send({ type: 'posture', posture: 'stand', facing: 0 }); await step(40); await send({ type: 'gesture', clip: p.slice(2) }); await step(p === 'g:alarm' ? 40 : 36); }
      else { await send({ type: 'posture', posture: p, facing: f || 0 }); await step(70); }
      await page.evaluate(() => { document.querySelector('#bubble').classList.remove('show'); });
      const buf = await page.screenshot({ omitBackground: true });
      const lab = Buffer.from(`<svg width="340" height="40"><text x="170" y="27" font-family="sans-serif" font-size="19" fill="#eceaf6" text-anchor="middle">${label}</text></svg>`);
      tiles.push(await sharp({ create: { width: 340, height: 640, channels: 4, background: '#1a1730' } }).composite([{ input: buf, top: 0, left: 0 }, { input: lab, top: 600, left: 0 }]).png().toBuffer());
    }
    const cols = 6, rows = Math.ceil(tiles.length / cols);
    fs.mkdirSync(path.dirname(path.resolve(ROOT, sheetOut)), { recursive: true });
    const full = await sharp({ create: { width: cols * 340, height: rows * 640, channels: 4, background: '#1a1730' } })
      .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * 340, top: Math.floor(i / cols) * 640 }))).png().toBuffer();
    await sharp(full).resize(Math.round(cols * 340 * 0.6)).jpeg({ quality: 82 }).toFile(path.resolve(ROOT, sheetOut));
    console.log('  foglio delle posture:', sheetOut);
  }
  check('nessun errore JS', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('QA completata senza eccezioni', false, String(e && e.stack).split('\n').slice(0, 3).join(' '));
} finally {
  await browser.close(); s.srv.close();
}
const bad = checks.filter((c) => !c).length;
console.log(`\nDESKTOP (renderer): ${checks.length - bad}/${checks.length} controlli superati.`);
process.exit(bad ? 1 : 0);
