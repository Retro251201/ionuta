// Clip di animazione native (dati puri, nessuna dipendenza: testabili in node).
// Ogni clip è una funzione del tempo che restituisce una POSA dell'intero scheletro umanoide in SPAZIO CANONICO
// (personaggio rivolto a +Z, lato sinistro a +X, Y in alto, T-pose a riposo, nomi delle ossa VRM 1.0).
// `bakeClip` la campiona a passo fisso in tracce di quaternioni: è lo stesso formato in cui arriveranno le clip
// retargetizzate da file, quindi l'Animation Controller le tratta allo stesso modo (AnimationMixer + dissolvenze).
//
// Angoli in gradi, come terne [x, y, z] nell'ordine di Eulero della famiglia dell'osso:
//   braccia, mani, dita  'ZYX'  x = torsione lungo l'arto · y = avanti/indietro · z = alza/abbassa
//   gambe, piedi         'ZXY'  x = flessione (avanti −) · y = torsione · z = abduzione
//   busto, collo, testa  'YXZ'  x = inclina avanti (+) · y = gira (a sinistra +) · z = piega di lato
// Specchiare sinistra → destra significa [x, −y, −z].

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
const SEGMENTS = ['Proximal', 'Intermediate', 'Distal'];

/** Tutte le ossa animate dalle clip native (le altre restano a riposo). */
export const ANIMATED_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  ...['left', 'right'].flatMap((s) => [
    s + 'Shoulder', s + 'UpperArm', s + 'LowerArm', s + 'Hand', s + 'UpperLeg', s + 'LowerLeg', s + 'Foot',
    s + 'ThumbMetacarpal', s + 'ThumbProximal', s + 'ThumbDistal',
    ...FINGERS.flatMap((f) => SEGMENTS.map((g) => s + f + g))
  ])
];

export const eulerOrder = (bone) => (/Leg|Foot|Toes/.test(bone) ? 'ZXY' : /Shoulder|Arm|Hand|Thumb|Index|Middle|Ring|Little/.test(bone) ? 'ZYX' : 'YXZ');

// ---------- quaternioni [x, y, z, w] ----------
export function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
  ];
}
const AXIS = { X: 0, Y: 1, Z: 2 };
/** Eulero in gradi → quaternione; 'ZYX' = matrice Rz·Ry·Rx (stessa convenzione di three.js). */
export function eulerToQuat(x, y, z, order = 'XYZ') {
  const deg = [x, y, z];
  let q = [0, 0, 0, 1];
  for (const ch of order) {
    const h = deg[AXIS[ch]] * RAD * 0.5, r = [0, 0, 0, Math.cos(h)];
    r[AXIS[ch]] = Math.sin(h);
    q = qmul(q, r);
  }
  return q;
}
export function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = d < 0 ? -1 : 1;
  d = Math.abs(d);
  let ka = 1 - t, kb = t;
  if (d < 0.9995) { const th = Math.acos(d), sn = Math.sin(th); ka = Math.sin((1 - t) * th) / sn; kb = Math.sin(t * th) / sn; }
  const q = [a[0] * ka + b[0] * kb * s, a[1] * ka + b[1] * kb * s, a[2] * ka + b[2] * kb * s, a[3] * ka + b[3] * kb * s];
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------- pose ----------
/** Posa simmetrica: chiavi senza lato ("UpperArm") scritte per il lato sinistro e specchiate a destra. */
function sym(side) {
  const p = {};
  for (const [k, v] of Object.entries(side)) { p['left' + k] = v.slice(); p['right' + k] = [v[0], -v[1], -v[2]]; }
  return p;
}
function fingers(curl, spread = 0) {
  const p = {};
  FINGERS.forEach((f, i) => {
    p[f + 'Proximal'] = [0, spread * (1.5 - i), -curl];
    p[f + 'Intermediate'] = [0, 0, -curl * 1.15];
    p[f + 'Distal'] = [0, 0, -curl * 0.7];
  });
  p.ThumbMetacarpal = [0, 10 + curl * 0.3, 0]; p.ThumbProximal = [0, 6 + curl * 0.2, 0]; p.ThumbDistal = [0, 4, 0];
  return p;
}
const add = (pose, bone, x, y, z) => { const v = pose[bone] || (pose[bone] = [0, 0, 0]); v[0] += x; v[1] += y; v[2] += z; };

/** In piedi, rilassata: braccia lungo i fianchi, gomiti appena flessi, dita morbide, piedi leggermente divaricati. */
const STAND = {
  hips: [0, 0, 0], spine: [-1, 0, 0], chest: [1.5, 0, 0], upperChest: [0, 0, 0], neck: [2, 0, 0], head: [-1.5, 0, 0],
  ...sym({
    Shoulder: [0, 0, -3], UpperArm: [6, -5, -71], LowerArm: [0, -15, 0], Hand: [0, -4, -2],
    UpperLeg: [0, 5, 2.4], LowerLeg: [0.6, 0, 0], Foot: [0, 0, -2.4],
    ...fingers(15, 2)
  })
};

const LEG_LENGTH = 0.72; // metri (anca → caviglia), per tenere i piedi fermi quando il bacino si sposta

/** Respirazione, spostamento del peso e piccoli movimenti della testa: tutte le frequenze sono multiple di 1/periodo. */
function idlePose(t, period = 8) {
  const w = TAU / period;
  const breath = Math.sin(2 * w * t - 0.4);            // un respiro ogni metà periodo
  const sway = Math.sin(w * t);                        // peso da una gamba all'altra
  const p = {};
  for (const [k, v] of Object.entries(STAND)) p[k] = v.slice();
  // respirazione: il torace si apre, le spalle salgono, testa e braccia compensano
  add(p, 'spine', 0.35 * breath, 0, 0); add(p, 'chest', -1.0 * breath, 0, 0); add(p, 'upperChest', -0.8 * breath, 0, 0);
  add(p, 'neck', 0.6 * breath, 0, 0); add(p, 'head', 0.7 * breath, 0, 0);
  add(p, 'leftShoulder', 0, 0, 1.0 * breath); add(p, 'rightShoulder', 0, 0, -1.0 * breath);
  add(p, 'leftUpperArm', 0, 0, -0.7 * breath); add(p, 'rightUpperArm', 0, 0, 0.7 * breath);
  // spostamento del peso: il bacino trasla e ruota, le gambe compensano perché i piedi restino a terra
  const shift = 0.011 * sway, roll = 1.3 * sway, lean = (Math.asin(shift / LEG_LENGTH) / RAD);
  p.hipsOffset = [shift, -0.0025 * (0.5 - 0.5 * Math.cos(2 * w * t)), 0.002 * Math.sin(2 * w * t + 0.8)];
  add(p, 'hips', 0, 0.8 * sway, roll);
  add(p, 'spine', 0, -0.5 * sway, -0.75 * roll); add(p, 'chest', 0, -0.3 * sway, -0.45 * roll);
  for (const s of ['left', 'right']) { add(p, s + 'UpperLeg', 0, -0.8 * sway, -lean - roll); add(p, s + 'Foot', 0, 0, lean); }
  // testa e collo: sguardo che vaga lentamente
  const turn = 4.2 * Math.sin(w * t + 1.3) + 1.3 * Math.sin(2 * w * t + 0.2), nod = 1.4 * Math.sin(2 * w * t + 2.0), tilt = 1.2 * Math.sin(w * t + 2.6);
  add(p, 'neck', 0.35 * nod, 0.35 * turn, 0.3 * tilt + 0.2 * roll); add(p, 'head', 0.65 * nod, 0.65 * turn, 0.7 * tilt + 0.25 * roll);
  // braccia: oscillazione minima e asimmetrica
  add(p, 'leftUpperArm', 0, 1.2 * Math.sin(w * t + 0.6), 0); add(p, 'rightUpperArm', 0, 1.0 * Math.sin(w * t + 2.2), 0);
  add(p, 'leftLowerArm', 0, -1.5 * Math.sin(2 * w * t + 1.0), 0); add(p, 'rightLowerArm', 0, 1.3 * Math.sin(2 * w * t + 2.9), 0);
  return p;
}

const WAVE_LENGTH = 3.0;
/** Saluto: il braccio destro si alza con il palmo in avanti e l'avambraccio oscilla; il corpo continua a respirare. */
function wavePose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.5, t) * (1 - smooth(WAVE_LENGTH - 0.6, WAVE_LENGTH, t));
  const swing = Math.sin(TAU * 2.1 * Math.max(0, t - 0.4)) * smooth(0.35, 0.7, t) * (1 - smooth(WAVE_LENGTH - 0.75, WAVE_LENGTH - 0.35, t));
  const target = {
    rightShoulder: [0, 0, -9], rightUpperArm: [-88, 6, -24], rightLowerArm: [0, 68 + 20 * swing, 0], rightHand: [0, 0, -9 * swing],
    ...Object.fromEntries(Object.entries(fingers(2, 5)).map(([k, v]) => ['right' + k, [v[0], -v[1], -v[2]]]))
  };
  p._blend = { weight: e, pose: target };
  add(p, 'head', -1.5 * e, -5 * e, -4 * e); add(p, 'neck', 0, -2 * e, -1.5 * e);
  add(p, 'chest', 0, -2 * e, 1.5 * e); add(p, 'spine', 0, -1 * e, 1.0 * e);
  return p;
}

// ---------- clip della vita sul desktop (camminata, seduta sul bordo delle finestre, salti, cadute, reazioni) ----------

const copyPose = (src) => { const p = {}; for (const [k, v] of Object.entries(src)) p[k] = Array.isArray(v) ? v.slice() : v; return p; };

/** Respiro leggero su una posa statica: torace, collo, spalle e braccia (frequenza multipla di 1/periodo). */
function breathe(p, t, period, amp = 1) {
  const b = Math.sin((TAU * 2 * t) / period - 0.4) * amp;
  add(p, 'spine', 0.4 * b, 0, 0); add(p, 'chest', -1.0 * b, 0, 0); add(p, 'upperChest', -0.8 * b, 0, 0);
  add(p, 'neck', 0.6 * b, 0, 0); add(p, 'head', 0.8 * b, 0, 0);
  add(p, 'leftShoulder', 0, 0, 1.1 * b); add(p, 'rightShoulder', 0, 0, -1.1 * b);
  add(p, 'leftUpperArm', 0, 0, -0.8 * b); add(p, 'rightUpperArm', 0, 0, 0.8 * b);
  return p;
}

/** Specchia una posa (sinistra ↔ destra): ossa laterali scambiate, y e z negati, bacino specchiato in x. */
export function mirrorPose(src) {
  const p = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === '_blend' || k === 'hipsOffset') continue;
    const m = k.startsWith('left') ? 'right' + k.slice(4) : k.startsWith('right') ? 'left' + k.slice(5) : k;
    p[m] = [v[0], -v[1], -v[2]];
  }
  if (src.hipsOffset) p.hipsOffset = [-src.hipsOffset[0], src.hipsOffset[1], src.hipsOffset[2]];
  if (src._blend) p._blend = { weight: src._blend.weight, pose: mirrorPose(src._blend.pose) };
  return p;
}

const WALK_PERIOD = 1.0;
/** Camminata sul posto (la finestra si sposta): gambe e braccia in controfase, ginocchio piegato in fase di volo. */
function walkPose(t) {
  const ph = (TAU * t) / WALK_PERIOD, s = Math.sin(ph), c = Math.cos(ph);
  const p = copyPose(STAND);
  const legs = [['left', s, c], ['right', -s, -c]];
  for (const [side, ls, lc] of legs) {
    const thigh = -18 * ls;                                 // avanti con ls > 0
    const knee = 7 + 34 * Math.pow(Math.max(0, lc), 1.5);   // si piega mentre la gamba viene avanti
    add(p, side + 'UpperLeg', thigh, 0, 0);
    add(p, side + 'LowerLeg', knee, 0, 0);
    add(p, side + 'Foot', -0.45 * (thigh + knee) + 4, 0, 0); // pianta quasi parallela al suolo
  }
  // le braccia oscillano al contrario delle gambe (y negativo = avanti per il braccio sinistro)
  add(p, 'leftUpperArm', 0, 17 * s, 3); add(p, 'rightUpperArm', 0, 17 * s, -3);
  add(p, 'leftLowerArm', 0, -8 - 6 * Math.max(0, -s), 0); add(p, 'rightLowerArm', 0, 8 + 6 * Math.max(0, s), 0);
  add(p, 'hips', 0, 5 * s, 2 * Math.cos(2 * ph));
  add(p, 'spine', 3, -3 * s, -1.2 * Math.cos(2 * ph)); add(p, 'chest', 1, -2.5 * s, 0);
  add(p, 'neck', -1, 2 * s, 0); add(p, 'head', -2, 2.5 * s, 0.8 * Math.cos(2 * ph));
  // il bacino scende quando le gambe sono divaricate e risale a metà passo
  p.hipsOffset = [0.006 * Math.cos(ph), -0.012 * (1 - Math.cos(2 * ph)), 0];
  return p;
}

const SIT_PERIOD = 6;
/** Seduta sul bordo: cosce in orizzontale, gambe a penzoloni che dondolano, mani giunte in grembo. */
function sitPose(t) {
  const w = TAU / SIT_PERIOD;
  const p = copyPose(STAND);
  // cosce in orizzontale sul bordo, ginocchia unite, tibie a penzoloni, mani giunte in grembo sopra la gonna
  // (nell'app desktop la camera guarda un po' dall'alto: si vede il grembo, come in Desktop Mate)
  Object.assign(p, sym({
    UpperLeg: [-86, -3, -2], LowerLeg: [86, 0, 0], Foot: [10, 0, 0],
    Shoulder: [0, 0, -2], UpperArm: [40, -25, -80], LowerArm: [0, -45, 0], Hand: [0, -4, 10], ...fingers(14, 1)
  }));
  // le gambe dondolano alternate (4 oscillazioni per ciclo)
  add(p, 'leftLowerLeg', 13 * Math.sin(4 * w * t), 0, 0); add(p, 'rightLowerLeg', 13 * Math.sin(4 * w * t + Math.PI), 0, 0);
  add(p, 'leftFoot', 5 * Math.sin(4 * w * t + 0.6), 0, 0); add(p, 'rightFoot', 5 * Math.sin(4 * w * t + Math.PI + 0.6), 0, 0);
  add(p, 'spine', -3, 0, 0); add(p, 'chest', 2, 0, 0); add(p, 'neck', 2, 0, 0);
  // testa che si guarda intorno, lentamente
  add(p, 'head', 3 + 1.5 * Math.sin(w * t + 1), 7 * Math.sin(w * t), 4 * Math.sin(w * t + 2.2));
  breathe(p, t, SIT_PERIOD);
  return p;
}

const FALL_PERIOD = 1.2;
/** Caduta: braccia in alto che si agitano, gambe che scalciano. */
function fallPose(t) {
  const ph = (TAU * t) / (FALL_PERIOD / 2), s = Math.sin(ph);
  const p = copyPose(STAND);
  Object.assign(p, sym({ Shoulder: [0, 0, 6], UpperArm: [0, -8, 28], LowerArm: [0, -32, 0], Hand: [0, 0, 10], ...fingers(5, 8) }));
  add(p, 'leftUpperArm', 0, 0, 14 * s); add(p, 'rightUpperArm', 0, 0, 14 * s);
  add(p, 'leftLowerArm', 0, -10 * s, 0); add(p, 'rightLowerArm', 0, -10 * s, 0);
  p.leftUpperLeg = [-28 - 10 * s, 4, 6]; p.rightUpperLeg = [-8 + 10 * s, -4, -6];
  p.leftLowerLeg = [40 + 8 * s, 0, 0]; p.rightLowerLeg = [30 - 8 * s, 0, 0];
  p.leftFoot = [15, 0, 0]; p.rightFoot = [15, 0, 0];
  add(p, 'spine', -6, 0, 0); add(p, 'chest', -3, 0, 0); add(p, 'neck', -3, 0, 0); add(p, 'head', -6, 0, 2 * s);
  return p;
}

const HELD_PERIOD = 2;
/** Presa dal cursore: spalle su, braccia un po' aperte, gambe a penzoloni che oscillano. */
function heldPose(t) {
  const ph = (TAU * t) / HELD_PERIOD, s = Math.sin(ph);
  const p = copyPose(STAND);
  Object.assign(p, sym({ Shoulder: [0, 0, 7], UpperArm: [0, -14, -56], LowerArm: [0, -34, 0], Hand: [0, 0, 6], ...fingers(12, 6) }));
  add(p, 'leftUpperArm', 0, 0, 6 * s); add(p, 'rightUpperArm', 0, 0, 6 * s);
  p.leftUpperLeg = [-10 + 7 * s, 3, 3]; p.rightUpperLeg = [-4 - 7 * s, -3, -3];
  p.leftLowerLeg = [18 + 6 * s, 0, 0]; p.rightLowerLeg = [12 - 6 * s, 0, 0];
  p.leftFoot = [22, 0, 0]; p.rightFoot = [22, 0, 0];
  add(p, 'spine', 4, 0, 1.5 * s); add(p, 'head', 6, 5 * Math.sin(ph + 1), 3 * s);
  breathe(p, t, HELD_PERIOD, 0.6);
  return p;
}

const AIR_PERIOD = 0.8;
/** In volo durante un salto: ginocchia raccolte, braccia in alto. */
function airPose(t) {
  const s = Math.sin((TAU * t) / AIR_PERIOD);
  const p = copyPose(STAND);
  Object.assign(p, sym({ UpperLeg: [-30, 3, 3], LowerLeg: [55, 0, 0], Foot: [18, 0, 0], Shoulder: [0, 0, 5], UpperArm: [0, -22, 18], LowerArm: [0, -30, 0], ...fingers(8, 6) }));
  add(p, 'leftUpperArm', 0, 0, 5 * s); add(p, 'rightUpperArm', 0, 0, 5 * s);
  add(p, 'leftLowerLeg', 4 * s, 0, 0); add(p, 'rightLowerLeg', -4 * s, 0, 0);
  add(p, 'spine', 6, 0, 0); add(p, 'neck', -2, 0, 0); add(p, 'head', -4, 0, 0);
  breathe(p, t, AIR_PERIOD, 0.5);
  return p;
}

const CROUCH = { thigh: -40, knee: 75, shin: 0.36, thighLen: 0.36 };
/** Accovacciata (preparazione del salto e atterraggio): il bacino scende e i piedi restano piatti a terra. */
function crouchPose(t, period = 2) {
  const p = copyPose(STAND);
  const { thigh, knee } = CROUCH;
  Object.assign(p, sym({ UpperLeg: [thigh, 4, 5], LowerLeg: [knee, 0, 0], Foot: [-(thigh + knee), 0, -2], UpperArm: [4, -32, -62], LowerArm: [0, -28, 0] }));
  const a = -thigh * RAD, b = (knee + thigh) * RAD; // angolo della coscia (avanti) e della tibia (indietro) rispetto alla verticale
  const drop = CROUCH.thighLen * (1 - Math.cos(a)) + CROUCH.shin * (1 - Math.cos(b));
  const fwd = CROUCH.thighLen * Math.sin(a) - CROUCH.shin * Math.sin(b);
  p.hipsOffset = [0, -drop, -fwd];
  add(p, 'spine', 16, 0, 0); add(p, 'chest', 6, 0, 0); add(p, 'neck', -8, 0, 0); add(p, 'head', -10, 0, 0);
  breathe(p, t, period, 0.7);
  return p;
}

const PEEK_PERIOD = 4;
/** Ritirata al bordo dello schermo: si sporge con il busto e saluta piano con la mano (versione dal bordo sinistro). */
function peekPose(t) {
  const w = TAU / PEEK_PERIOD;
  const p = idlePose(t, PEEK_PERIOD);
  // si piega verso la sua sinistra (a destra sullo schermo, cioè verso l'interno quando sta al bordo sinistro)
  add(p, 'spine', 0, 0, -9); add(p, 'chest', 0, 0, -7); add(p, 'neck', 0, 0, -4); add(p, 'head', 2, 6, -10 + 2 * Math.sin(w * t));
  p.leftUpperArm = [-80, -14, -10]; p.leftLowerArm = [0, -105 - 10 * Math.sin(2 * w * t), 0]; p.leftHand = [0, 0, 8 * Math.sin(2 * w * t)];
  Object.assign(p, Object.fromEntries(Object.entries(fingers(4, 6)).map(([k, v]) => ['left' + k, v])));
  return p;
}

const REACH_LENGTH = 2.2;
/** Gioca con il cursore: sulle punte, braccio destro teso verso l'alto che prova ad afferrarlo. */
function reachPose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.6, t) * (1 - smooth(REACH_LENGTH - 0.65, REACH_LENGTH, t));
  const grab = 0.5 + 0.5 * Math.sin(TAU * 1.3 * t);
  const target = {
    rightShoulder: [0, 0, -12], rightUpperArm: [-10, 22, -55], rightLowerArm: [0, 12, 0], rightHand: [0, 0, -10],
    ...Object.fromEntries(Object.entries(fingers(8 + 45 * grab, 4)).map(([k, v]) => ['right' + k, [v[0], -v[1], -v[2]]])),
    leftUpperArm: [4, -18, -58], leftLowerArm: [0, -40, 0],
    leftFoot: [26, 0, -2], rightFoot: [26, 0, 2]
  };
  p._blend = { weight: e, pose: target };
  p.hipsOffset = [p.hipsOffset[0], p.hipsOffset[1] + 0.035 * e, p.hipsOffset[2]];
  add(p, 'spine', -4 * e, -4 * e, 3 * e); add(p, 'neck', -6 * e, -3 * e, 0); add(p, 'head', -12 * e, -6 * e, 3 * e);
  return p;
}

const PAT_LENGTH = 2.6;
/** Carezza sulla testa: occhi chiusi felici, spalle che si stringono, mani giunte, testa inclinata. */
function patPose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.4, t) * (1 - smooth(PAT_LENGTH - 0.55, PAT_LENGTH, t));
  const wob = Math.sin(TAU * 1.4 * t);
  const target = {
    ...sym({ Shoulder: [0, 0, 6], UpperArm: [10, -38, -66], LowerArm: [-20, -78, 0], Hand: [0, -10, 0], ...fingers(30, 2) })
  };
  p._blend = { weight: e, pose: target };
  add(p, 'head', 6 * e, 0, (8 + 3 * wob) * e); add(p, 'neck', 3 * e, 0, 3 * e); add(p, 'spine', 2 * e, 0, -1.5 * wob * e);
  return p;
}

const ALARM_LENGTH = 3.2;
/** Sveglia: braccia alzate che salutano sopra la testa, saltelli leggeri. */
function alarmPose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.65, t) * (1 - smooth(ALARM_LENGTH - 0.7, ALARM_LENGTH, t));
  const sw = Math.sin(TAU * 1.8 * t);
  const target = sym({ Shoulder: [0, 0, 10], UpperArm: [-30, -6, 62], LowerArm: [0, -22, 0], Hand: [0, 0, 0], ...fingers(3, 8) });
  target.leftUpperArm[2] += 14 * sw; target.rightUpperArm[2] += 14 * sw;
  target.leftLowerArm[1] -= 14 * sw; target.rightLowerArm[1] -= 14 * sw;
  p._blend = { weight: e, pose: target };
  p.hipsOffset = [p.hipsOffset[0], p.hipsOffset[1] + 0.02 * e * Math.abs(Math.sin(TAU * 1.8 * t)), p.hipsOffset[2]];
  add(p, 'head', -6 * e, 0, 4 * sw * e);
  return p;
}

const LIE_PERIOD = 6;
/**
 * Sdraiata sul fianco lungo il bordo (testa verso la sua destra, cioè a sinistra sullo schermo), di fronte a chi
 * guarda: il braccio di sotto fa da cuscino, l'altro poggia sul fianco, ginocchia un po' piegate e il piede di sopra
 * che dondola piano. `sleep`: stessa posa, respiro più lento e profondo, testa abbandonata sul braccio.
 */
function liePose(t, { sleep = false } = {}) {
  const w = TAU / LIE_PERIOD;
  const p = copyPose(STAND);
  // tutto il corpo ruota attorno al bacino: busto verso −X canonico, gambe verso +X; il bacino scende quasi a terra
  p.hips = [0, 0, 90];
  p.hipsOffset = [-0.03, -0.71, 0];
  Object.assign(p, {
    spine: [2, 0, -4], chest: [2, 0, -3], upperChest: [0, 0, 0], neck: [0, 0, -6], head: [4, sleep ? -8 : 6, sleep ? -14 : -8],
    // braccio di sotto (destro) piegato sotto la testa come un cuscino
    rightShoulder: [0, 0, -6], rightUpperArm: [-20, 30, -70], rightLowerArm: [0, 120, 0], rightHand: [0, 10, 10],
    // braccio di sopra (sinistro) lungo il corpo, la mano sul fianco
    leftShoulder: [0, 0, -2], leftUpperArm: [10, -18, -78], leftLowerArm: [0, -22, 0], leftHand: [0, -6, -4],
    // gambe raccolte: quella di sopra più avanti
    leftUpperLeg: [-38, -4, -4], leftLowerLeg: [62, 0, 0], leftFoot: [18, 0, 0],
    rightUpperLeg: [-22, 4, 4], rightLowerLeg: [48, 0, 0], rightFoot: [16, 0, 0]
  });
  Object.assign(p, Object.fromEntries(Object.entries(fingers(sleep ? 30 : 18, 3)).flatMap(([k, v]) => [['left' + k, v.slice()], ['right' + k, [v[0], -v[1], -v[2]]]])));
  if (!sleep) {
    // il piede di sopra dondola e la testa si muove appena (sveglia e rilassata)
    add(p, 'leftLowerLeg', 14 * Math.sin(2 * w * t), 0, 0); add(p, 'leftFoot', 6 * Math.sin(2 * w * t + 0.7), 0, 0);
    add(p, 'head', 1.5 * Math.sin(w * t), 4 * Math.sin(w * t + 1), 0);
  }
  breathe(p, t, sleep ? LIE_PERIOD : LIE_PERIOD / 2, sleep ? 1.6 : 0.9);
  return p;
}

const STRETCH_LENGTH = 3.4;
/** Stiracchiata con sbadiglio: braccia tese sopra la testa, busto all'indietro, sulle punte. */
function stretchPose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.9, t) * (1 - smooth(STRETCH_LENGTH - 0.9, STRETCH_LENGTH, t));
  const target = sym({ Shoulder: [0, 0, 12], UpperArm: [-60, -4, 78], LowerArm: [0, -6, 0], Hand: [0, 0, -12], ...fingers(-4, 10) });
  p._blend = { weight: e, pose: target };
  p.hipsOffset = [p.hipsOffset[0], p.hipsOffset[1] + 0.02 * e, p.hipsOffset[2]];
  add(p, 'spine', -6 * e, 0, 0); add(p, 'chest', -5 * e, 0, 0); add(p, 'neck', -4 * e, 0, 0); add(p, 'head', -10 * e, 0, 3 * e);
  add(p, 'leftFoot', 14 * e, 0, 0); add(p, 'rightFoot', 14 * e, 0, 0);
  return p;
}

const DIZZY_LENGTH = 3.6;
/** Capogiro dopo essere stata scossa: la testa gira in tondo, il corpo ondeggia, braccia un po' larghe. */
function dizzyPose(t) {
  const p = idlePose(t);
  const e = smooth(0, 0.5, t) * (1 - smooth(DIZZY_LENGTH - 0.7, DIZZY_LENGTH, t));
  const a = TAU * 0.9 * t;
  const target = sym({ Shoulder: [0, 0, 3], UpperArm: [0, -12, -52], LowerArm: [0, -26, 0], ...fingers(6, 8) });
  p._blend = { weight: e, pose: target };
  add(p, 'head', 8 * Math.sin(a) * e, 12 * Math.cos(a) * e, 8 * Math.sin(a) * e); add(p, 'neck', 4 * Math.sin(a) * e, 5 * Math.cos(a) * e, 0);
  add(p, 'spine', 2 * Math.sin(a + 1) * e, 0, 4 * Math.sin(a) * e); add(p, 'hips', 0, 0, 3 * Math.sin(a + 0.5) * e);
  p.hipsOffset = [p.hipsOffset[0] + 0.015 * Math.sin(a + 0.5) * e, p.hipsOffset[1], p.hipsOffset[2]];
  return p;
}

const env = (t, len, a = 0.35, b = 0.5) => smooth(0, a, t) * (1 - smooth(len - b, len, t));

export const CLIPS = [
  { id: 'idle', name: 'In attesa', category: 'base', loop: true, duration: 8, fps: 15, pose: (t) => idlePose(t) },
  { id: 'wave', name: 'Saluto', category: 'gesto', loop: false, duration: WAVE_LENGTH, fps: 30, pose: wavePose,
    // sorriso morbido per tutta la durata del gesto
    expressions: (t) => { const e = smooth(0.1, 0.5, t) * (1 - smooth(WAVE_LENGTH - 0.6, WAVE_LENGTH - 0.1, t)); return { relaxed: 0.85 * e, aa: 0.18 * e }; } },
  // vita sul desktop: le clip «movimento» si vedono anche nello Studio, quelle «sistema» le usa solo il comportamento
  { id: 'walk', name: 'Camminata', category: 'movimento', loop: true, duration: WALK_PERIOD, fps: 30, pose: walkPose },
  { id: 'sit', name: 'Seduta sul bordo', category: 'movimento', loop: true, duration: SIT_PERIOD, fps: 15, pose: sitPose,
    expressions: () => ({ relaxed: 0.35 }) },
  { id: 'fall', name: 'Caduta', category: 'sistema', loop: true, duration: FALL_PERIOD, fps: 30, pose: fallPose,
    expressions: () => ({ surprised: 0.7, aa: 0.45 }) },
  { id: 'held', name: 'Presa in braccio', category: 'sistema', loop: true, duration: HELD_PERIOD, fps: 20, pose: heldPose,
    expressions: () => ({ surprised: 0.35, aa: 0.15 }) },
  { id: 'air', name: 'In volo', category: 'sistema', loop: true, duration: AIR_PERIOD, fps: 30, pose: airPose,
    expressions: () => ({ happy: 0.45 }) },
  { id: 'crouch', name: 'Accovacciata', category: 'sistema', loop: true, duration: 2, fps: 15, pose: (t) => crouchPose(t, 2), maxHips: 0.2 },
  { id: 'peek_l', name: 'Sbircia (bordo sinistro)', category: 'sistema', loop: true, duration: PEEK_PERIOD, fps: 15, pose: peekPose,
    expressions: () => ({ relaxed: 0.5 }) },
  { id: 'peek_r', name: 'Sbircia (bordo destro)', category: 'sistema', loop: true, duration: PEEK_PERIOD, fps: 15, pose: (t) => mirrorPose(peekPose(t)),
    expressions: () => ({ relaxed: 0.5 }) },
  { id: 'reach', name: 'Gioca con il cursore', category: 'reazione', loop: false, duration: REACH_LENGTH, fps: 30, pose: reachPose,
    expressions: (t) => ({ happy: 0.7 * env(t, REACH_LENGTH), aa: 0.25 * env(t, REACH_LENGTH) }) },
  { id: 'pat', name: 'Carezza', category: 'reazione', loop: false, duration: PAT_LENGTH, fps: 30, pose: patPose,
    expressions: (t) => ({ happy: env(t, PAT_LENGTH, 0.3, 0.5) }) },
  { id: 'lie', name: 'Sdraiata', category: 'movimento', loop: true, duration: LIE_PERIOD, fps: 15, pose: (t) => liePose(t), maxHips: 0.9,
    expressions: () => ({ relaxed: 0.55 }) },
  { id: 'sleep', name: 'Dorme', category: 'movimento', loop: true, duration: LIE_PERIOD, fps: 15, pose: (t) => liePose(t, { sleep: true }), maxHips: 0.9,
    expressions: () => ({ blink: 1, relaxed: 0.3 }) },
  { id: 'stretch', name: 'Stiracchiata', category: 'reazione', loop: false, duration: STRETCH_LENGTH, fps: 30, pose: stretchPose,
    expressions: (t) => { const e = env(t, STRETCH_LENGTH, 0.6, 0.8); const y = Math.max(0, Math.sin(Math.PI * Math.min(1, t / (STRETCH_LENGTH * 0.75)))); return { aa: 0.75 * y * e, blink: 0.85 * y * e }; } },
  { id: 'dizzy', name: 'Capogiro', category: 'reazione', loop: false, duration: DIZZY_LENGTH, fps: 30, pose: dizzyPose,
    expressions: (t) => ({ surprised: 0.4 * env(t, DIZZY_LENGTH), ou: 0.3 * env(t, DIZZY_LENGTH), blink: 0.35 * env(t, DIZZY_LENGTH) }) },
  { id: 'alarm', name: 'Sveglia!', category: 'reazione', loop: false, duration: ALARM_LENGTH, fps: 30, pose: alarmPose,
    expressions: (t) => ({ surprised: 0.5 * env(t, ALARM_LENGTH), aa: 0.6 * env(t, ALARM_LENGTH) }) }
];

/** Categorie che non vanno nelle pose casuali (comportamento e reazioni hanno un momento preciso). */
export const NOT_RANDOM = new Set(['base', 'movimento', 'sistema', 'reazione']);
export const CLIP_BY_ID = Object.fromEntries(CLIPS.map((c) => [c.id, c]));

/** Posa (gradi) → quaternioni per osso, applicando l'eventuale miscela verso una posa bersaglio. */
export function poseToQuats(pose) {
  const out = {};
  for (const bone of ANIMATED_BONES) {
    const v = pose[bone] || [0, 0, 0];
    out[bone] = eulerToQuat(v[0], v[1], v[2], eulerOrder(bone));
  }
  const b = pose._blend;
  if (b && b.weight > 0) for (const [bone, v] of Object.entries(b.pose)) out[bone] = slerp(out[bone], eulerToQuat(v[0], v[1], v[2], eulerOrder(bone)), b.weight);
  return out;
}

/**
 * Campiona una clip a passo fisso.
 * @returns {{id, duration, loop, times:Float32Array, rotations:Object<string,Float32Array>, hips:Float32Array}}
 *   rotations[bone] = quaternioni xyzw consecutivi; hips = spostamenti xyz (metri) rispetto alla posizione di riposo.
 */
export function bakeClip(clip) {
  const n = Math.round(clip.duration * clip.fps) + 1;
  const times = new Float32Array(n), hips = new Float32Array(n * 3), rotations = {};
  for (const bone of ANIMATED_BONES) rotations[bone] = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * clip.duration;
    times[i] = t;
    // l'ultimo fotogramma di una clip ciclica coincide con il primo: nessuno scatto alla ripetizione
    const pose = clip.pose(clip.loop && i === n - 1 ? 0 : t);
    const q = poseToQuats(pose);
    for (const bone of ANIMATED_BONES) {
      const a = rotations[bone], v = q[bone];
      // continuità di segno tra fotogrammi consecutivi (q e −q sono la stessa rotazione)
      if (i > 0 && a[(i - 1) * 4] * v[0] + a[(i - 1) * 4 + 1] * v[1] + a[(i - 1) * 4 + 2] * v[2] + a[(i - 1) * 4 + 3] * v[3] < 0) { v[0] = -v[0]; v[1] = -v[1]; v[2] = -v[2]; v[3] = -v[3]; }
      a.set(v, i * 4);
    }
    hips.set(pose.hipsOffset || [0, 0, 0], i * 3);
  }
  return { id: clip.id, duration: clip.duration, loop: clip.loop, times, rotations, hips };
}
