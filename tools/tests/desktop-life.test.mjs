// App desktop: comportamento dei personaggi (logica pura del processo principale, senza Electron).
// Geometria delle superfici, fisica (cadute, lanci, salti), sedersi sulle finestre e seguirle, inseguire il cursore,
// ritirarsi al bordo, sveglie, impostazioni e azioni di coppia.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const geo = require('../../desktop/lib/geometry.js');
const { MateBrain } = require('../../desktop/lib/brain.js');
const AL = require('../../desktop/lib/alarms.js');
const S = require('../../desktop/lib/settings.js');
const P = require('../../desktop/lib/pairs.js');

/** Generatore pseudo-casuale riproducibile. */
function rng(seed = 1) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const DISPLAYS = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
const METRICS = { height: 300, width: 70, sitDrop: 130, scale: 0.5 };

function makeWorld(windows = [], cursor = { x: -999, y: -999, idle: 99 }) {
  const w = { displays: DISPLAYS, windows: new Map(), surfaces: [], cursor, now: 1_000_000 };
  w.set = (list) => { w.list = list; w.windows = new Map(list.map((o) => [o.id, o])); w.surfaces = geo.computeSurfaces(list, DISPLAYS, { headroom: METRICS.height * 0.85 }); };
  w.set(windows);
  return w;
}
function run(brain, world, seconds, dt = 1 / 60, each) {
  for (let t = 0; t < seconds; t += dt) { world.now += dt * 1000; brain.tick(dt, world); if (each) each(t); }
}
const quiet = (extra = {}) => ({ wander: false, chaseCursor: false, tuckAway: false, sitOnWindows: true, ...extra });

// ------------------------------------------------------------------ geometria
test('geometria: sottrazione di intervalli', () => {
  assert.deepEqual(geo.subtractInterval([[0, 100]], 20, 40), [[0, 20], [40, 100]]);
  assert.deepEqual(geo.subtractInterval([[0, 100]], -10, 200), []);
  assert.deepEqual(geo.subtractInterval([[0, 50], [60, 100]], 40, 70), [[0, 40], [70, 100]]);
});

test('geometria: pavimenti, bordi visibili, finestre coperte e senza spazio sopra', () => {
  const wins = [
    { id: 'A', x: 300, y: 380, w: 300, h: 400 },   // sopra: copre una parte del bordo di B
    { id: 'B', x: 100, y: 500, w: 900, h: 300 },
    { id: 'C', x: 1200, y: 100, w: 500, h: 500 },  // troppo in alto per un personaggio alto 300 (headroom 255 > 100)
    { id: 'D', x: 1200, y: 1050, w: 300, h: 20 }   // sotto la barra delle applicazioni
  ];
  const s = geo.computeSurfaces(wins, DISPLAYS, { headroom: 255 });
  const floor = s.find((o) => o.kind === 'floor');
  assert.deepEqual([floor.x1, floor.x2, floor.y], [0, 1920, 1040]);
  const b = s.filter((o) => o.winId === 'B').map((o) => [o.x1, o.x2]);
  assert.deepEqual(b, [[100, 300], [600, 1000]], 'il bordo di B coperto da A va diviso in due');
  assert.ok(s.some((o) => o.winId === 'A' && o.y === 380));
  assert.ok(!s.some((o) => o.winId === 'C'), 'C non lascia spazio sopra il bordo');
  assert.ok(!s.some((o) => o.winId === 'D'));
  // la prima superficie attraversata cadendo
  assert.equal(geo.findLanding(s, 400, 0, 2000).winId, 'A');
  assert.equal(geo.findLanding(s, 200, 0, 2000).winId, 'B');
  assert.equal(geo.findLanding(s, 1500, 0, 2000).kind, 'floor');
  assert.equal(geo.findLanding(s, 200, 600, 700), null, 'sotto il bordo non si atterra');
});

test('geometria: bordi esterni con due schermi affiancati', () => {
  const two = [DISPLAYS[0], { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, workArea: { x: 1920, y: 0, width: 1280, height: 984 } }];
  assert.deepEqual(geo.outerEdges(two, two[0]).map((e) => e.side), [-1]);
  assert.deepEqual(geo.outerEdges(two, two[1]).map((e) => [e.side, e.x]), [[1, 3200]]);
  assert.deepEqual(geo.desktopSpan(two), { x1: 0, x2: 3200, y1: 0, y2: 1080 });
});

// ------------------------------------------------------------------ fisica e superfici
test('cade dall\'alto e atterra sul pavimento, poi sta in piedi', () => {
  const b = new MateBrain({ random: rng(1), metrics: METRICS, behavior: quiet() });
  const w = makeWorld();
  b.place(900, 200);
  assert.equal(b.posture, 'fall');
  run(b, w, 2);
  assert.equal(b.state, 'stand');
  assert.equal(b.surf.kind, 'floor');
  assert.ok(Math.abs(b.pos.y - 1040) < 0.5, 'piedi sul bordo della barra delle applicazioni: ' + b.pos.y);
});

test('lasciata sopra una finestra ci atterra, la segue quando si sposta e cade quando si chiude', () => {
  const b = new MateBrain({ random: rng(2), metrics: METRICS, behavior: quiet({ sitOnWindows: true }) });
  const win = { id: 'W', x: 400, y: 600, w: 700, h: 300 };
  const w = makeWorld([win]);
  b.place(700, 300);
  run(b, w, 1.5);
  assert.ok(['stand', 'sit'].includes(b.state), b.state);
  assert.equal(b.surf.winId, 'W');
  const y0 = b.surf.y;
  assert.equal(y0, 600);
  // la finestra si sposta di (+50, -80): lei la segue
  const x0 = b.pos.x;
  w.set([{ ...win, x: 450, y: 520 }]);
  run(b, w, 0.2);
  assert.ok(Math.abs(b.pos.x - (x0 + 50)) < 1, 'segue in x');
  assert.equal(b.surf.y, 520);
  // finestra chiusa: cade sul pavimento
  w.set([]);
  run(b, w, 0.05);
  assert.equal(b.state, 'fall');
  run(b, w, 2);
  assert.equal(b.surf.kind, 'floor');
});

test('seduta sul bordo: i piedi scendono di sitDrop e la postura è "sit"', () => {
  const b = new MateBrain({ random: rng(3), metrics: METRICS, behavior: quiet() });
  const w = makeWorld([{ id: 'W', x: 400, y: 600, w: 700, h: 300 }]);
  b.place(700, 300);
  run(b, w, 1.2);
  if (b.state !== 'sit') b.command('sit');
  run(b, w, 1.5);
  assert.equal(b.posture, 'sit');
  assert.ok(Math.abs(b.pos.y - (600 + METRICS.sitDrop)) < 2, 'piedi a penzoloni sotto il bordo: ' + b.pos.y);
  assert.equal(b.snapshot().y, 600, 'si salva la quota del bordo');
  b.command('stand');
  run(b, w, 1);
  assert.equal(b.state, 'stand');
  assert.ok(Math.abs(b.pos.y - 600) < 1);
});

test('una finestra che copre il punto in cui sta la fa cadere', () => {
  const b = new MateBrain({ random: rng(4), metrics: METRICS, behavior: quiet() });
  const low = { id: 'L', x: 200, y: 700, w: 900, h: 300 };
  const w = makeWorld([low]);
  b.place(600, 300);
  run(b, w, 1.5);
  assert.equal(b.surf.winId, 'L');
  w.set([{ id: 'T', x: 500, y: 450, w: 300, h: 500 }, low]); // nuova finestra in primo piano sopra di lei
  run(b, w, 0.05);
  assert.equal(b.state, 'fall');
});

test('trascinata e lanciata: vola con la velocità del lancio, rimbalza sulla parete e atterra', () => {
  const b = new MateBrain({ random: rng(5), metrics: METRICS, behavior: quiet() });
  const w = makeWorld();
  b.place(900, 1000); run(b, w, 1);
  b.dragStart();
  assert.equal(b.posture, 'held');
  b.dragMove(100, -400);
  assert.deepEqual([Math.round(b.pos.x), Math.round(b.pos.y)], [1000, 640]);
  b.dragEnd(-5000, -800); // lancio fortissimo verso sinistra (limitato)
  assert.ok(Math.hypot(b.vel.x, b.vel.y) <= 2600 + 1e-6);
  let minX = Infinity;
  run(b, w, 3, 1 / 60, () => { minX = Math.min(minX, b.pos.x); });
  assert.ok(minX >= METRICS.width / 2 - 1e-6, 'resta dentro lo schermo: ' + minX);
  assert.equal(b.surf.kind, 'floor');
  assert.equal(b.state, 'sit', 'lasciata dall\'utente si siede dove atterra (anche sulla barra delle applicazioni)');
});

test('lasciata sopra una finestra si siede sempre; bordo senza posto per stare in piedi: resta seduta o salta via', () => {
  const b = new MateBrain({ random: () => 0.99, metrics: { ...METRICS, sitHeight: 150 }, behavior: quiet() });
  const w = makeWorld([{ id: 'W', x: 400, y: 600, w: 700, h: 300 }]);
  b.place(700, 300); b.dragStart(); b.dragEnd(0, 0);
  run(b, w, 1.5);
  assert.equal(b.state, 'sit');
  assert.equal(b.surf.winId, 'W');
  // finestra vicina alla cima: c'è posto solo da seduta
  const b2 = new MateBrain({ random: rng(21), metrics: { ...METRICS, sitHeight: 150 }, behavior: quiet() });
  const w2 = makeWorld([{ id: 'T', x: 400, y: 200, w: 700, h: 300 }]);
  w2.surfaces = geo.computeSurfaces(w2.list, DISPLAYS, { headroom: 150 });
  assert.ok(w2.surfaces.some((s) => s.winId === 'T' && s.room === 200));
  b2.place(700, 20);
  run(b2, w2, 1.5);
  assert.equal(b2.surf.winId, 'T');
  assert.equal(b2.state, 'sit', 'sotto la cima dello schermo non si alza in piedi');
  assert.equal(b2.canStand(), false);
  b2.command('stand');
  assert.notEqual(b2.state, 'stand');
  assert.equal(b2.perform({ gesture: 'wave', duration: 2 }), false, 'nessun gesto in piedi dove non c\'è posto');
});

test('balla da sola con i balli della libreria', () => {
  const b = new MateBrain({ random: rng(30), metrics: METRICS, behavior: { ...quiet(), wander: true } });
  b.setClips([{ id: 'dance_club', loop: true, duration: 6 }, { id: 'dance_bodyroll', loop: true, duration: 5 }, { id: 'idle', loop: true }]);
  const w = makeWorld();
  b.place(900, 1000);
  const seen = new Set();
  run(b, w, 900, 1 / 30, () => { if (b.state === 'perform') seen.add(b.posture); });
  assert.ok(seen.has('dance_club') || seen.has('dance_bodyroll'), [...seen].join(','));
});

test('salto verso un\'altra finestra: parabola e atterraggio sul bordo', () => {
  const b = new MateBrain({ random: rng(6), metrics: METRICS, behavior: quiet() });
  const w = makeWorld([{ id: 'J', x: 1100, y: 650, w: 500, h: 300 }]);
  b.place(600, 900); run(b, w, 1.5);
  assert.equal(b.surf.kind, 'floor');
  b._jumpTo({ x: 1300, y: 650, surf: w.surfaces.find((s) => s.winId === 'J') }, 'sit');
  assert.equal(b.posture, 'crouch');
  let minY = Infinity, sawAir = false;
  run(b, w, 2.5, 1 / 60, () => { minY = Math.min(minY, b.pos.y); if (b.posture === 'air') sawAir = true; });
  assert.ok(sawAir, 'in volo');
  assert.ok(minY < 650, 'la parabola passa sopra il bordo');
  assert.equal(b.surf.winId, 'J');
  assert.equal(b.state, 'sit');
});

test('cammina fino al punto scelto e si ferma', () => {
  const b = new MateBrain({ random: rng(7), metrics: METRICS, behavior: quiet() });
  const w = makeWorld();
  b.place(500, 1000); run(b, w, 1);
  b._walkTo(800);
  assert.equal(b.posture, 'walk');
  run(b, w, 0.5);
  assert.ok(b.facing > 0, 'guarda verso destra');
  run(b, w, 15);
  assert.equal(b.state, 'stand');
  assert.ok(Math.abs(b.pos.x - 800) < 3, '' + b.pos.x);
});

test('insegue il cursore che si muove alla sua altezza e prova ad afferrarlo', () => {
  const b = new MateBrain({ random: rng(8), metrics: METRICS, behavior: quiet({ chaseCursor: true }) });
  const cursor = { x: 1300, y: 950, idle: 0.1 };
  const w = makeWorld([], cursor);
  b.place(800, 1000); run(b, w, 1);
  let chased = false;
  run(b, w, 12, 1 / 60, () => { cursor.idle = 0.1; if (b.walk && b.walk.chase && b.state === 'walk') chased = true; });
  assert.ok(chased, 'nessun inseguimento');
  assert.ok(Math.abs(b.pos.x - 1300) < 120, 'arrivata vicino al cursore: ' + b.pos.x);
  // cursore appena sopra la testa: gesto "reach"
  const b2 = new MateBrain({ random: rng(9), metrics: METRICS, behavior: quiet() });
  const c2 = { x: 900, y: 1040 - METRICS.height - 40, idle: 0.1 };
  const w2 = makeWorld([], c2);
  b2.place(900, 1000); run(b2, w2, 1, 1 / 60, () => { c2.idle = 0.1; });
  const ev = b2.drain();
  assert.ok(ev.some((e) => e.type === 'gesture' && e.clip === 'reach') || b2.state === 'prep' || b2.state === 'jump' || b2.state === 'land', 'non gioca con il cursore');
});

test('dopo un po\' senza interazioni si ritira al bordo e sbircia; il cursore vicino la fa tornare', () => {
  const b = new MateBrain({ random: rng(10), metrics: METRICS, behavior: quiet({ tuckAway: true, tuckMinutes: 1 }) });
  const cursor = { x: 1000, y: 200, idle: 99 };
  const w = makeWorld([], cursor);
  b.place(400, 1000); run(b, w, 1);
  run(b, w, 61);
  run(b, w, 15);
  assert.equal(b.state, 'peek');
  assert.equal(b.posture, 'peek_l', 'bordo sinistro (il più vicino)');
  assert.ok(b.pos.x < 30, 'quasi fuori dallo schermo: ' + b.pos.x);
  cursor.x = 40; cursor.y = 900; cursor.idle = 0.1;
  run(b, w, 0.5, 1 / 60, () => { cursor.idle = 0.1; });
  assert.equal(b.state, 'walk', 'torna dentro');
  assert.ok(b.drain().some((e) => e.type === 'say'));
});

test('sveglia: si fa vedere, gesto e frase ripetuti; un tocco la spegne', () => {
  const b = new MateBrain({ random: rng(11), metrics: METRICS, behavior: quiet() });
  const w = makeWorld();
  b.place(900, 1000); run(b, w, 1); b.drain();
  b.alarm('Riunione');
  assert.equal(b.state, 'alarm');
  run(b, w, 4);
  const ev = b.drain();
  assert.ok(ev.some((e) => e.type === 'alarm' && e.on && e.label === 'Riunione'));
  assert.ok(ev.filter((e) => e.type === 'gesture' && e.clip === 'alarm').length >= 2);
  assert.ok(ev.some((e) => e.type === 'say' && /Riunione/.test(e.text)));
  b.tap();
  assert.equal(b.state, 'stand');
  assert.ok(b.drain().some((e) => e.type === 'alarm' && e.on === false));
  // durante una caduta la sveglia aspetta l'atterraggio
  b.place(900, 300); b.alarm('');
  assert.equal(b.state, 'fall');
  run(b, w, 2.5);
  assert.equal(b.state, 'alarm');
});

test('tocco e carezza: reazioni, ora detta al tocco', () => {
  const b = new MateBrain({ random: () => 0.1, metrics: METRICS, behavior: quiet({ clockOnClick: true }) });
  const w = makeWorld();
  b.place(900, 1000); run(b, w, 1); b.drain();
  b.tap();
  const ev = b.drain();
  assert.ok(ev.some((e) => e.type === 'gesture' && e.clip === 'random'));
  assert.ok(ev.some((e) => e.type === 'say' && /Sono le \d\d:\d\d/.test(e.text)), JSON.stringify(ev));
  b.pat();
  assert.ok(b.drain().some((e) => e.type === 'gesture' && e.clip === 'pat'));
});

test('senza "si siede sulle finestre" scende dalla finestra', () => {
  const b = new MateBrain({ random: rng(12), metrics: METRICS, behavior: quiet({ wander: true, sitOnWindows: false }) });
  const w = makeWorld([{ id: 'W', x: 400, y: 600, w: 700, h: 300 }]);
  b.place(700, 300);
  run(b, w, 40);
  assert.equal(b.surf.kind, 'floor');
});

test('vita autonoma: in 15 minuti cammina, si siede, salta e resta sempre dentro lo schermo', () => {
  const b = new MateBrain({ random: rng(13), metrics: METRICS, behavior: { ...quiet(), wander: true } });
  const w = makeWorld([{ id: 'A', x: 200, y: 500, w: 600, h: 400 }, { id: 'B', x: 1000, y: 650, w: 700, h: 300 }]);
  b.place(900, 900);
  const seen = new Set();
  run(b, w, 900, 1 / 30, () => {
    seen.add(b.state);
    assert.ok(Number.isFinite(b.pos.x) && Number.isFinite(b.pos.y));
    assert.ok(b.pos.x > -50 && b.pos.x < 1970 && b.pos.y < 1040 + METRICS.sitDrop + 2, `fuori schermo: ${b.pos.x},${b.pos.y} (${b.state})`);
  });
  for (const s of ['walk', 'sit', 'jump', 'stand']) assert.ok(seen.has(s), 'mai nello stato ' + s + ': ' + [...seen]);
});

// ------------------------------------------------------------------ sveglie
test('sveglie: validazione, ripetizione nei giorni scelti, una volta sola, mai due volte nello stesso minuto', () => {
  assert.equal(AL.normalizeAlarm({ time: '25:00' }), null);
  assert.equal(AL.normalizeAlarm({ time: 'x' }), null);
  const a = AL.normalizeAlarm({ id: 'x1', time: '7:05', label: 'Sveglia\u0007 ' + 'a'.repeat(100), days: [1, 1, 9, 3] });
  assert.equal(a.time, '07:05'); assert.deepEqual(a.days, [1, 3]); assert.equal(a.label.length, 60); assert.ok(!/\u0007/.test(a.label));
  const mon = new Date(2026, 10, 30, 7, 5, 10); // lunedì 30/11/2026
  let list = [a, AL.normalizeAlarm({ id: 'once', time: '07:05' }), AL.normalizeAlarm({ id: 'sun', time: '07:05', days: [0] })];
  let r = AL.dueAlarms(list, mon);
  assert.deepEqual(r.due.map((x) => x.id), ['x1', 'once']);
  assert.equal(r.alarms.find((x) => x.id === 'once').enabled, false, 'la sveglia singola si disattiva');
  assert.equal(r.alarms.find((x) => x.id === 'x1').enabled, true);
  r = AL.dueAlarms(r.alarms, new Date(2026, 10, 30, 7, 5, 40));
  assert.equal(r.due.length, 0, 'stesso minuto: non suona di nuovo');
  const next = AL.nextFire(a, new Date(2026, 10, 30, 8, 0));
  assert.equal(next.getDay(), 3, 'prossima: mercoledì');
  assert.equal(AL.normalizeAlarms(new Array(40).fill({ time: '10:00' })).length, AL.MAX_ALARMS);
});

// ------------------------------------------------------------------ impostazioni
test('impostazioni: valori non fidati normalizzati', () => {
  const s = S.normalize({ mates: [{ id: 'm1', model: 'nyan', scale: 9 }, { id: 'm1', model: 'x' }, { id: 'bad', model: '../evil', scale: 0.1 }, {}, {}, {}], behavior: { wander: 'yes', chaseCursor: false, tuckMinutes: 9999 }, alarms: [{ time: '12:00' }, { time: 'no' }] }, ['nyan', 'vivi']);
  assert.equal(s.mates.length, 4);
  assert.equal(s.mates[0].scale, 2);
  assert.equal(s.mates[0].model, 'nyan');
  assert.equal(s.mates[1].model, null, 'modello sconosciuto o con caratteri non validi → personaggio dello Studio');
  assert.equal(s.mates[1].scale, 0.5);
  assert.equal(new Set(s.mates.map((m) => m.id)).size, s.mates.length);
  assert.equal(s.behavior.wander, true, 'solo booleani veri');
  assert.equal(s.behavior.chaseCursor, false);
  assert.equal(s.behavior.tuckMinutes, 120);
  assert.equal(s.alarms.length, 1);
  assert.equal(S.normalize(null).mates.length, 1);
  assert.equal(S.nextMateId([{ id: 'm1' }, { id: 'm2' }]), 'm3');
});

// ------------------------------------------------------------------ coppie
test('coppie: vicine sullo stesso bordo e libere; azione speciale per le coppie previste', () => {
  const mk = (id, x, kind = 'floor') => { const b = new MateBrain({ id, metrics: METRICS }); b.state = 'stand'; b.pos = { x, y: 1040 }; b.surf = { kind, display: 1, winId: kind === 'window' ? 'W' : undefined }; return { id, brain: b, model: id }; };
  const a = mk('nyan', 500), b = mk('shino', 700), c = mk('vivi', 1600);
  assert.deepEqual(P.findPairs([a, b, c]).map(([x, y]) => [x.id, y.id]), [['nyan', 'shino']]);
  b.brain.state = 'walk';
  assert.equal(P.findPairs([a, b, c]).length, 0, 'solo personaggi liberi');
  assert.equal(P.specialFor('shino', 'nyan').name, 'Gattine in sincrono');
  assert.equal(P.chooseAction('nyan', 'shino', () => 0.1).name, 'Gattine in sincrono');
  assert.ok(P.GENERIC.includes(P.chooseAction('nyan', 'vivi', () => 0.1)));
  for (const act of [...P.SPECIAL, ...P.GENERIC]) assert.ok((act.gesture || act.base) && act.duration > 0 && act.say.length, act.name);
  // perform: entrambi si girano l'uno verso l'altra
  assert.ok(a.brain.perform({ base: 'dance_club', duration: 2, facing: 0.7 }));
  assert.equal(a.brain.posture, 'dance_club');
  assert.equal(a.brain.facing, 0.7);
});

// ------------------------------------------------------------------ finestre appena aperte
const { NewWindowWatcher } = require('../../desktop/lib/new-windows.js');

test('finestre nuove: ignorate quelle già aperte all\'avvio, riconosciute quando sono ferme, una sola volta', () => {
  const nw = new NewWindowWatcher({ settle: 700 });
  const A = { id: 'A', x: 0, y: 300, w: 500, h: 300 }, B = { id: 'B', x: 600, y: 400, w: 500, h: 300 };
  assert.deepEqual(nw.update([A], 0), [], 'il primo elenco non conta');
  assert.deepEqual(nw.update([A, B], 150), []);
  assert.deepEqual(nw.update([A, { ...B, x: 620 }], 500), [], 'si sta ancora spostando (animazione di apertura)');
  assert.deepEqual(nw.update([A, { ...B, x: 620 }], 1000), []);
  assert.deepEqual(nw.update([A, { ...B, x: 620 }], 1250), ['B']);
  assert.deepEqual(nw.update([A, { ...B, x: 620 }], 3000), [], 'una sola volta');
  // ridotta a icona e poi ripristinata: conta di nuovo come aperta
  nw.update([A], 3200);
  nw.update([A, B], 3400);
  assert.deepEqual(nw.update([A, B], 4200), ['B']);
  // aperta e chiusa subito: niente
  nw.update([A, B, { id: 'C', x: 0, y: 500, w: 300, h: 200 }], 5000);
  assert.deepEqual(nw.update([A, B], 6000), []);
});

test('finestra appena aperta: ci salta sopra e si siede sul bordo (se è libera e c\'è posto)', () => {
  const b = new MateBrain({ random: rng(40), metrics: { ...METRICS, sitHeight: 150 }, behavior: quiet({ followNewWindows: true }) });
  const w = makeWorld();
  b.place(300, 1000); run(b, w, 1.5);
  assert.equal(b.surf.kind, 'floor');
  w.set([{ id: 'N', x: 1000, y: 500, w: 600, h: 400 }]);
  assert.equal(b.goToWindow('N', w), true);
  assert.equal(b.posture, 'crouch', 'si prepara al salto');
  run(b, w, 3);
  assert.equal(b.surf.winId, 'N');
  assert.equal(b.state, 'sit');
  assert.ok(b.pos.x > 1000 && b.pos.x < 1600);
  // già sopra: non riparte; presa in braccio: non va; opzione spenta: non va
  assert.equal(b.goToWindow('N', w), false);
  w.set([{ id: 'N', x: 1000, y: 500, w: 600, h: 400 }, { id: 'M', x: 100, y: 600, w: 500, h: 300 }]);
  b.dragStart();
  assert.equal(b.goToWindow('M', w), false);
  b.dragEnd(0, 0); run(b, w, 3);
  b.setBehavior({ followNewWindows: false });
  assert.equal(b.goToWindow('M', w), false);
  // finestra senza posto sopra (massimizzata): non va
  b.setBehavior({ followNewWindows: true });
  w.set([{ id: 'MAX', x: 0, y: 0, w: 1920, h: 1040 }]);
  assert.equal(b.goToWindow('MAX', w), false);
});

// ------------------------------------------------------------------ sdraiata, pisolino, capogiro
test('quando non ci sei si sdraia e si addormenta; quando torni si sveglia, si stiracchia e ti saluta', () => {
  const b = new MateBrain({ random: rng(50), metrics: METRICS, behavior: quiet({ sleepWhenAway: true, sleepMinutes: 1 }) });
  const cursor = { x: 1500, y: 200, idle: 0 };
  const w = makeWorld([], cursor);
  b.place(900, 1000); run(b, w, 1);
  run(b, w, 70, 1 / 30, () => { cursor.idle += 1 / 30; });
  assert.equal(b.state, 'sleep');
  assert.equal(b.posture, 'sleep');
  assert.ok(Math.abs(b.pos.y - 1040) < 1, 'sdraiata sul bordo');
  b.drain();
  run(b, w, 10, 1 / 30, () => { cursor.idle += 1 / 30; });
  assert.ok(b.drain().some((e) => e.type === 'say' && e.text === '💤'), 'zzz');
  cursor.idle = 0.1;
  run(b, w, 0.2, 1 / 30, () => { cursor.idle = 0.1; });
  const ev = b.drain();
  assert.ok(ev.some((e) => e.type === 'gesture' && e.clip === 'stretch'), 'si stiracchia');
  assert.ok(ev.some((e) => e.type === 'say' && /Bentornat|Eccoti/.test(e.text)), JSON.stringify(ev));
  assert.equal(b.posture, 'stand');
});

test('sdraiata a comando solo dove il bordo è abbastanza lungo; un tocco la sveglia', () => {
  const b = new MateBrain({ random: rng(51), metrics: METRICS, behavior: quiet() });
  const w = makeWorld([{ id: 'S', x: 800, y: 600, w: 120, h: 300 }]); // bordo corto: 120 px < figura sdraiata (~300 px)
  b.place(860, 300); run(b, w, 2);
  assert.equal(b.surf.winId, 'S');
  assert.equal(b._canLieHere(), false);
  const w2 = makeWorld();
  const c = new MateBrain({ random: rng(52), metrics: METRICS, behavior: quiet() });
  c.place(900, 1000); run(c, w2, 1);
  c.command('lie');
  assert.equal(c.posture, 'lie');
  c.command('sleep');
  assert.equal(c.posture, 'sleep');
  c.tap();
  assert.ok(['stand', 'perform'].includes(c.state));
  assert.ok(c.drain().some((e) => e.type === 'gesture' && e.clip === 'stretch'));
});

test('scossa mentre la trascini: atterrando le gira la testa', () => {
  const b = new MateBrain({ random: rng(53), metrics: METRICS, behavior: quiet() });
  const w = makeWorld();
  b.place(900, 1000); run(b, w, 1);
  b.dragStart();
  for (let i = 0; i < 12; i++) { w.now += 60; b.now = w.now; b.dragMove(i % 2 ? 40 : -40, 0); }
  b.dragEnd(0, 0);
  b.drain();
  run(b, w, 2);
  const ev = b.drain();
  assert.ok(ev.some((e) => e.type === 'gesture' && e.clip === 'dizzy'), JSON.stringify(ev));
  assert.ok(ev.some((e) => e.type === 'say' && /gira|scuot/.test(e.text)));
});
