// QA del livello dei personaggi dell'app desktop (src/companion/overlay.html) in Chrome headless, con un finto
// window.dcDesktop al posto del processo principale di Electron. Verifica: creazione dei personaggi, ancoraggi e
// libreria delle clip, movimento interpolato e fluido (transform CSS, nessuno scatto), posture → clip, seduta,
// camminata, direzione, gesti, tocco / trascinamento immediato / carezza / menu / rotellina, sveglia, grandezza,
// due personaggi insieme, sospensione fuori schermo; salva un foglio con le posture da guardare.
// Uso: node tools/qa/desktop-renderer.mjs [--sheet docs/screenshots/60_desktop_life.jpg]
import { chromium } from 'playwright-core';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';
import { serve, ROOT } from '../dev/serve.mjs';
import { CHROME, GL_ARGS } from '../dev/shot.mjs';

const sheetOut = (() => { const i = process.argv.indexOf('--sheet'); return i > 0 ? process.argv[i + 1] : null; })();
const checks = [];
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail !== '' ? ' — ' + detail : '')); };

const MOCK = `
  window.__calls = [];
  window.__send = null;
  const rec = (name) => (...a) => window.__calls.push({ name, a: JSON.parse(JSON.stringify(a)) });
  window.dcDesktop = { isDesktop: true, overlayReady: rec('overlayReady'), setInteractive: rec('setInteractive'), anchors: rec('anchors'), dragStart: rec('dragStart'), moveBy: rec('moveBy'),
    dragEnd: rec('dragEnd'), input: rec('input'), menu: rec('menu'), openStudio: rec('openStudio'), openSettings: rec('openSettings'), changed: rec('changed'),
    on: (fn) => { window.__send = fn; } };
`;

const W = 1280, H = 800;
const s = await serve(0);
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: GL_ARGS });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/GPU stall|Automatic fallback|GroupMarkerNotSet|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico/.test(r.url())) errors.push('http ' + r.status() + ': ' + r.url()); });
  await page.addInitScript({ content: MOCK });
  await page.goto(`${s.url}/extension/src/companion/overlay.html?display=1&q=medium`);
  await page.waitForFunction(() => window.__dcOverlay && window.__dcOverlay.ready, null, { timeout: 60000 });
  const send = (m) => page.evaluate((msg) => window.__send(msg), m);
  const calls = (name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n), name);
  check('livello pronto e annunciato al processo principale', (await calls('overlayReady')).length === 1);

  // un personaggio, fermo sul "pavimento" a y = 760
  let pos = { x: 640, y: 760 };
  const frame = (list, cursor = null) => send({ type: 'frame', t: Date.now(), mates: list, cursor });
  await send({ type: 'mates', list: [{ id: 'm1', model: null, scale: 0.8 }] });
  await page.waitForFunction(() => window.__calls.some((c) => c.name === 'anchors' && c.a[0] === 'm1'), null, { timeout: 180000 });
  const an = (await calls('anchors')).filter((c) => c.a[0] === 'm1').pop();
  const a = an.a[1], info = an.a[2];
  check('ancoraggi: piedi in basso, seduta sopra i piedi, testa in cima (riquadro 384×480)', a && a.feet.y > 380 && a.feet.y <= 480 && a.seat.y < a.feet.y - 80 && a.top < a.seat.y && a.top >= 0 && a.width > 25,
    a ? `piedi ${a.feet.x.toFixed(0)},${a.feet.y.toFixed(0)} · seduta ${a.seat.y.toFixed(0)} · testa ${a.top.toFixed(0)} · larghezza ${a.width.toFixed(0)}` : 'nessuno');
  const ids = info.clips.map((c) => c.id);
  check('libreria completa inviata: balli e pose VRMA, gesti e clip del desktop', ['dance_club', 'dance_bodyroll', 'vrma_greet', 'vrma_peace', 'vrma_model', 'wave', 'walk', 'sit', 'reach', 'pat', 'alarm'].every((id) => ids.includes(id)), `${ids.length} clip`);

  const tf = () => page.evaluate(() => { const v = window.__dcOverlay.views.get('m1'); const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(v.el.style.transform); return m ? [+m[1], +m[2]] : null; });
  const step = (n = 30) => page.evaluate((k) => { for (const v of window.__dcOverlay.views.values()) if (v.engine) v.engine.step(k); }, n);
  const probe = () => page.evaluate(() => {
    const e = window.__dcOverlay.views.get('m1').engine, v = (b) => e.avatar.bones[b].getWorldPosition(new e.avatar.root.position.constructor());
    const hips = v('hips'), knee = v('leftLowerLeg'), foot = v('leftFoot'), rf = v('rightFoot');
    return { base: e.anim.base, current: e.anim.current, rot: e.avatar.root.rotation.y, hipsY: hips.y, kneeY: knee.y, footY: foot.y, lf: foot.z, rf: rf.z, shadow: e.render.shadowCatcher.visible };
  });
  for (let i = 0; i < 4; i++) { await frame([{ id: 'm1', ...pos, p: 'stand', f: 0 }]); await page.waitForTimeout(30); }
  await page.waitForTimeout(150);
  const t0 = await tf();
  check('il riquadro segue i piedi (transform = piedi − ancoraggio)', t0 && Math.abs(t0[0] - (pos.x - a.feet.x)) < 0.6 && Math.abs(t0[1] - (pos.y - a.feet.y)) < 0.6, JSON.stringify(t0));

  // movimento: campioni irregolari (16/33 ms) → posizione disegnata = funzione continua del tempo (nessun salto,
  // nessun ritorno indietro); con il WebGL software di questa macchina i fotogrammi sono pochi, quindi si confronta
  // ogni posizione disegnata con la traiettoria attesa al suo istante, non la distanza tra due fotogrammi
  await page.evaluate(() => { window.__xs = []; const v = window.__dcOverlay.views.get('m1'); const f = () => { if (v.pos) window.__xs.push([Date.now(), v.pos.x]); if (window.__xs.length < 400) requestAnimationFrame(f); }; requestAnimationFrame(f); });
  const sent = [];
  for (let i = 0; i < 70; i++) { pos = { x: 640 + i * 3, y: 760 }; const t = Date.now(); sent.push([t, pos.x]); await send({ type: 'frame', t, mates: [{ id: 'm1', ...pos, p: 'walk', f: 1 }], cursor: null }); await page.waitForTimeout(i % 3 ? 16 : 33); }
  await page.waitForTimeout(300);
  const xs = await page.evaluate(() => window.__xs);
  const expectAt = (t) => { t -= 45; if (t <= sent[0][0]) return sent[0][1]; for (let i = 1; i < sent.length; i++) if (t <= sent[i][0]) { const [t0, x0] = sent[i - 1], [t1, x1] = sent[i]; return x0 + (x1 - x0) * (t - t0) / Math.max(1, t1 - t0); } return sent[sent.length - 1][1]; };
  let back = 0, dev = 0;
  for (let i = 1; i < xs.length; i++) { if (xs[i][1] < xs[i - 1][1] - 0.01) back++; dev = Math.max(dev, Math.abs(xs[i][1] - expectAt(xs[i][0]))); }
  check('camminata: posizione interpolata, continua, sempre in avanti', xs.length > 10 && back === 0 && dev < 10, `${xs.length} fotogrammi, scarto massimo dalla traiettoria ${dev.toFixed(1)} px`);

  // posture → clip di fondo, ombra solo con i piedi a terra
  const postures = {};
  for (const p of ['lie', 'sleep', 'walk', 'sit', 'fall', 'held', 'air', 'crouch', 'peek_l', 'peek_r', 'dance_club', 'stand']) { await frame([{ id: 'm1', ...pos, p, f: 0 }]); await step(45); postures[p] = await probe(); }
  const expect = { lie: 'lie', sleep: 'sleep', walk: 'walk', sit: 'sit', fall: 'fall', held: 'held', air: 'air', crouch: 'crouch', peek_l: 'peek_l', peek_r: 'peek_r', dance_club: 'dance_club', stand: 'idle' };
  check('ogni postura attiva la sua clip di fondo (anche i balli)', Object.entries(expect).every(([p, c]) => postures[p].base === c), Object.entries(postures).map(([p, v]) => `${p}→${v.base}`).join(' '));
  check('ombra a terra solo quando poggia i piedi', postures.stand.shadow && postures.walk.shadow && !postures.sit.shadow && !postures.fall.shadow && !postures.held.shadow);
  const st0 = postures.stand, sit = postures.sit, cr = postures.crouch;
  check('seduta: cosce in orizzontale (ginocchio all\'altezza del bacino), piedi sollevati', Math.abs(sit.kneeY - sit.hipsY) < 0.12 && sit.footY > st0.footY + 0.2, `bacino ${sit.hipsY.toFixed(2)} · ginocchio ${sit.kneeY.toFixed(2)} · piede ${sit.footY.toFixed(2)}`);
  check('accovacciata: il bacino scende e i piedi restano a terra', cr.hipsY < st0.hipsY - 0.08 && Math.abs(cr.footY - st0.footY) < 0.05);
  await frame([{ id: 'm1', ...pos, p: 'walk', f: 0 }]); await step(40);
  let maxGap = 0; const signs = new Set();
  for (let i = 0; i < 16; i++) { await step(2); const p = await probe(); const g = p.lf - p.rf; maxGap = Math.max(maxGap, Math.abs(g)); if (Math.abs(g) > 0.08) signs.add(Math.sign(g)); }
  check('camminata: un piede avanti e poi l\'altro', maxGap > 0.15 && signs.size === 2, `distanza massima tra i piedi ${maxGap.toFixed(2)} m`);
  const rot0 = st0.rot;
  await frame([{ id: 'm1', ...pos, p: 'walk', f: 1 }]); await step(60); const r1 = (await probe()).rot;
  await frame([{ id: 'm1', ...pos, p: 'walk', f: -1 }]); await step(60); const r2 = (await probe()).rot;
  const deg = (x) => (x * 180) / Math.PI;
  check('direzione: il corpo ruota di tre quarti verso dove cammina', Math.abs(deg(r1 - rot0) - 65) < 4 && Math.abs(deg(r2 - rot0) + 65) < 4, `${deg(r1 - rot0).toFixed(0)}° / ${deg(r2 - rot0).toFixed(0)}°`);
  await frame([{ id: 'm1', ...pos, p: 'stand', f: 0 }]); await step(60);

  // gesti
  await send({ type: 'mate', id: 'm1', msg: { type: 'gesture', clip: 'pat' } }); await step(10);
  check('gesto "carezza" riprodotto in piedi', (await probe()).current === 'pat');
  await step(120);
  await send({ type: 'mate', id: 'm1', msg: { type: 'gesture', clip: 'random' } }); await step(5);
  const rnd = (await probe()).current;
  check('gesto casuale: una posa della libreria', rnd && /^vrma_|^wave$/.test(rnd), rnd);
  await frame([{ id: 'm1', ...pos, p: 'sit', f: 0 }]); await send({ type: 'mate', id: 'm1', msg: { type: 'gesture', clip: 'wave' } }); await step(5);
  check('da seduta i gesti in piedi vengono ignorati', (await probe()).current === 'sit');
  await frame([{ id: 'm1', ...pos, p: 'stand', f: 0 }]); await step(60);
  await page.waitForTimeout(200);

  // input
  const box = await page.evaluate(() => { const v = window.__dcOverlay.views.get('m1'), r = v.rect, a = v.anchors; return { x: r.x + a.feet.x, chest: r.y + a.seat.y - (a.seat.y - a.top) * 0.35, head: r.y + a.top + (a.seat.y - a.top) * 0.12 }; });
  await page.mouse.move(10, 10); await page.mouse.move(box.x, box.chest);
  check('sopra la sagoma il livello diventa interattivo, fuori torna passante', (await calls('setInteractive')).pop().a[0] === true);
  await page.mouse.down(); await page.mouse.up(); await page.waitForTimeout(100);
  check('tocco: segnalato come "tap" senza trascinamento', (await calls('input')).some((c) => c.a[0] === 'm1' && c.a[1] === 'tap') && (await calls('dragStart')).length === 0);
  const before = await tf();
  await page.mouse.move(box.x, box.chest); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + i * 10, box.chest - i * 8);
  const during = await tf();
  await page.mouse.up(); await page.waitForTimeout(100);
  const mv = await calls('moveBy');
  check('trascinamento: dragStart, spostamenti e dragEnd con l\'id del personaggio', (await calls('dragStart')).length === 1 && mv.length >= 4 && mv.every((c) => c.a[0] === 'm1') && (await calls('dragEnd')).length === 1, `${mv.length} spostamenti`);
  check('trascinamento immediato: il riquadro segue il cursore senza aspettare il processo principale', during && Math.abs(during[0] - before[0] - 60) < 8 && Math.abs(during[1] - before[1] + 48) < 8, `${before} → ${during}`);
  await frame([{ id: 'm1', ...pos, p: 'stand', f: 0 }]); await page.waitForTimeout(300);
  for (let i = 0; i < 16; i++) await page.mouse.move(box.x + (i % 2 ? 18 : -18), box.head + (i % 3));
  await page.waitForTimeout(100);
  check('carezza: il cursore avanti e indietro sulla testa', (await calls('input')).some((c) => c.a[1] === 'pat'));
  await page.mouse.click(box.x, box.chest, { button: 'right' }); await page.waitForTimeout(100);
  check('tasto destro: menu del personaggio', (await calls('menu')).some((c) => c.a[0] === 'm1'));
  await page.mouse.move(box.x, box.chest);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -120); await page.keyboard.up('Control'); await page.waitForTimeout(100);
  check('Ctrl + rotellina: cambio di grandezza richiesto', (await calls('input')).some((c) => c.a[1] === 'wheel' && c.a[2] < 0));
  await page.mouse.move(5, 5); await page.waitForTimeout(50);
  check('fuori dalle sagome i clic tornano al desktop', (await calls('setInteractive')).pop().a[0] === false);

  // sveglia e frasi
  await send({ type: 'mate', id: 'm1', msg: { type: 'alarm', on: true, label: 'Riunione', sound: false } });
  const bub = await page.evaluate(() => { const v = window.__dcOverlay.views.get('m1'); return { on: v.bubble.classList.contains('show'), text: v.bubble.textContent, alarm: v.alarm }; });
  check('sveglia: fumetto con il promemoria', bub.on && /Riunione/.test(bub.text) && bub.alarm, bub.text);
  await send({ type: 'mate', id: 'm1', msg: { type: 'alarm', on: false } });

  // grandezza e secondo personaggio
  const nA = (await calls('anchors')).length;
  await send({ type: 'mates', list: [{ id: 'm1', model: null, scale: 1.6 }, { id: 'm2', model: 'vivi', scale: 0.8 }] });
  await page.waitForFunction((n) => window.__calls.filter((c) => c.name === 'anchors').length >= n + 2, nA, { timeout: 180000 }).catch(() => {});
  const all = await calls('anchors');
  const a1 = all.filter((c) => c.a[0] === 'm1').pop().a[1], a2 = all.filter((c) => c.a[0] === 'm2').pop();
  check('grandezza 160 %: ancoraggi in scala', Math.abs(a1.feet.y / a.feet.y - 2) < 0.06, `piedi ${a1.feet.y.toFixed(0)}`);
  check('secondo personaggio (Vivi) caricato nello stesso livello', a2 && a2.a[2].model === 'vivi');
  await frame([{ id: 'm1', x: 400, y: 790, p: 'stand', f: 0.7 }, { id: 'm2', x: 760, y: 790, p: 'stand', f: -0.7 }]);
  await page.waitForTimeout(300);
  // fuori dallo schermo: non si disegna
  await frame([{ id: 'm1', x: 400, y: 790, p: 'stand', f: 0 }, { id: 'm2', x: W + 900, y: 790, p: 'stand', f: 0 }]);
  await page.waitForTimeout(300);
  check('personaggio fuori da questo schermo: sospeso (nessun disegno)', await page.evaluate(() => { const v = window.__dcOverlay.views.get('m2'); return v.away && v.engine.render.suspended; }));
  await send({ type: 'mates', list: [{ id: 'm1', model: null, scale: 1 }] });
  await page.waitForTimeout(500);
  check('personaggio tolto: rimosso dal livello', await page.evaluate(() => !window.__dcOverlay.views.has('m2') && document.querySelectorAll('.mate').length === 1));

  // foglio delle posture (da guardare)
  if (sheetOut) {
    await page.setViewportSize({ width: 480, height: 600 });
    await page.waitForTimeout(400);
    const fx = await page.evaluate(() => window.__dcOverlay.views.get('m1').anchors.feet);
    const at = { x: fx.x, y: fx.y };
    const tiles = [];
    const shots = [['stand', 'In piedi'], ['walk', 'Cammina', 1], ['sit', 'Seduta sul bordo'], ['held', 'Presa in braccio'], ['fall', 'Cade'], ['air', 'Salta'], ['crouch', 'Atterra'], ['peek_l', 'Sbircia dal bordo'], ['g:reach', 'Gioca col cursore'], ['g:pat', 'Carezza'], ['g:alarm', 'Sveglia!'], ['dance_club', 'Balla'], ['lie', 'Sdraiata'], ['sleep', 'Dorme'], ['g:stretch', 'Stiracchiata'], ['g:dizzy', 'Capogiro']];
    for (const [p, label, f] of shots) {
      if (p.startsWith('g:')) { await frame([{ id: 'm1', ...at, p: 'stand', f: 0 }]); await step(40); await send({ type: 'mate', id: 'm1', msg: { type: 'gesture', clip: p.slice(2) } }); await step(p === 'g:alarm' ? 40 : 36); }
      else { await frame([{ id: 'm1', ...at, p, f: f || 0 }]); await step(70); }
      await page.waitForTimeout(120);
      await page.evaluate(() => { for (const b of document.querySelectorAll('.bubble')) b.classList.remove('show'); });
      const buf = await page.screenshot({ omitBackground: true });
      const lab = Buffer.from(`<svg width="480" height="40"><text x="240" y="27" font-family="sans-serif" font-size="19" fill="#eceaf6" text-anchor="middle">${label}</text></svg>`);
      tiles.push(await sharp({ create: { width: 480, height: 640, channels: 4, background: '#1a1730' } }).composite([{ input: buf, top: 0, left: 0 }, { input: lab, top: 600, left: 0 }]).png().toBuffer());
    }
    const cols = 8, rows = Math.ceil(tiles.length / cols);
    fs.mkdirSync(path.dirname(path.resolve(ROOT, sheetOut)), { recursive: true });
    const full = await sharp({ create: { width: cols * 480, height: rows * 640, channels: 4, background: '#1a1730' } })
      .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * 480, top: Math.floor(i / cols) * 640 }))).png().toBuffer();
    await sharp(full).resize(Math.round(cols * 480 * 0.4)).jpeg({ quality: 82 }).toFile(path.resolve(ROOT, sheetOut));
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
