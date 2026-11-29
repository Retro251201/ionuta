// Azioni di coppia: due personaggi vicini sullo stesso bordo si girano l'uno verso l'altra e fanno qualcosa
// insieme, in sincrono. Alcune coppie di personaggi hanno un'azione speciale tutta loro. Logica pura.
'use strict';

/** Coppie speciali (ordine indifferente). clip loop → `base` per tutta la durata; clip singola → `gesture`. */
const SPECIAL = [
  { a: 'nyan', b: 'shino', name: 'Gattine in sincrono', base: 'dance_club', duration: 10, say: ['Nya~ balliamo!', 'Un, due, tre… nya!'] },
  { a: 'vivi', b: 'victoria', name: 'Amiche del cuore', gesture: 'vrma_peace', duration: 4, say: ['Foto ricordo! ✌️', 'Sorridi! ✌️'] },
  { a: 'vita', b: 'darkness', name: 'Duo cyber-gotico', gesture: 'vrma_shoot', duration: 4, say: ['Bersaglio agganciato.', 'Missione compiuta 😎'] },
  { a: 'fumi', b: 'sendagaya', name: 'Ritmo lento', base: 'dance_bodyroll', duration: 10, say: ['Seguimi!', 'Così, piano piano~'] }
];

/** Azioni per qualunque coppia. */
const GENERIC = [
  { name: 'Saluto', gesture: 'wave', duration: 3.2, say: ['Ciao! 👋', 'Ehilà!'] },
  { name: 'Peace insieme', gesture: 'vrma_peace', duration: 4, say: ['Yay! ✌️', 'Insieme! ✌️'] },
  { name: 'Ballo insieme', base: 'dance_club', duration: 8, say: ['Balliamo! 💃', 'Musica! 🎶'] },
  { name: 'Inchino', gesture: 'vrma_greet', duration: 4, say: ['Piacere!', 'Molto lieta!'] }
];

function specialFor(m1, m2) {
  return SPECIAL.find((p) => (p.a === m1 && p.b === m2) || (p.a === m2 && p.b === m1)) || null;
}

/** Sceglie l'azione per due modelli: quella speciale se esiste (quasi sempre), altrimenti una generica. */
function chooseAction(m1, m2, random = Math.random) {
  const sp = specialFor(m1, m2);
  if (sp && random() < 0.75) return sp;
  return GENERIC[Math.floor(random() * GENERIC.length) % GENERIC.length];
}

/**
 * Trova le coppie pronte: entrambi liberi, sullo stesso bordo, a distanza tra minGap e maxGap.
 * @param {Array<{id, brain, model}>} mates
 */
function findPairs(mates, { minGap = 60, maxGap = 420 } = {}) {
  const out = [], used = new Set();
  for (let i = 0; i < mates.length; i++) for (let j = i + 1; j < mates.length; j++) {
    const a = mates[i], b = mates[j];
    if (used.has(a.id) || used.has(b.id)) continue;
    const A = a.brain, B = b.brain;
    if (!A.idle || !B.idle || !A.surf || !B.surf) continue;
    const same = A.surf.kind === B.surf.kind && (A.surf.kind === 'floor' ? A.surf.display === B.surf.display : A.surf.winId === B.surf.winId);
    const gap = Math.abs(A.pos.x - B.pos.x);
    if (!same || gap < minGap || gap > maxGap) continue;
    used.add(a.id); used.add(b.id);
    out.push([a, b]);
  }
  return out;
}

module.exports = { SPECIAL, GENERIC, specialFor, chooseAction, findPairs };
