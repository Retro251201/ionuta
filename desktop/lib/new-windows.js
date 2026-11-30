// Riconosce le finestre appena aperte (o tornate visibili dopo essere state ridotte a icona) nell'elenco delle
// finestre di Windows. Logica pura. Una finestra è "nuova" quando compare dopo il primo elenco e resta ferma per
// `settle` ms (le finestre si aprono con un'animazione e a volte si spostano subito dopo).
'use strict';

class NewWindowWatcher {
  constructor({ settle = 700, maxAge = 5000 } = {}) {
    this.settle = settle; this.maxAge = maxAge;
    this.known = null;          // id visti finora (null = nessun elenco ancora)
    this.pending = new Map();   // id → {since, x, y, w, h}
  }

  /**
   * @param {Array<{id,x,y,w,h}>} list  elenco attuale (finestre visibili)
   * @param {number} now ms
   * @returns {string[]} id delle finestre nuove e ormai ferme (ciascuna una sola volta)
   */
  update(list, now) {
    const ids = new Set(list.map((w) => w.id));
    if (!this.known) { this.known = ids; return []; }
    for (const w of list) {
      if (this.known.has(w.id)) continue;
      const p = this.pending.get(w.id);
      if (!p) this.pending.set(w.id, { since: now, x: w.x, y: w.y, w: w.w, h: w.h });
      else if (p.x !== w.x || p.y !== w.y || p.w !== w.w || p.h !== w.h) Object.assign(p, { since: now, x: w.x, y: w.y, w: w.w, h: w.h }); // si muove ancora
    }
    const ready = [];
    for (const [id, p] of this.pending) {
      if (!ids.has(id) || now - p.since > this.maxAge) { this.pending.delete(id); continue; }
      if (now - p.since >= this.settle) { ready.push(id); this.pending.delete(id); }
    }
    // chi sparisce (chiusa o ridotta a icona) torna "sconosciuta": se riappare conta di nuovo come nuova
    for (const id of [...this.known]) if (!ids.has(id)) this.known.delete(id);
    for (const id of ready) this.known.add(id);
    // le finestre in attesa non sono ancora note
    for (const id of ids) if (!this.pending.has(id) && !ready.includes(id)) this.known.add(id);
    return ready;
  }
}

module.exports = { NewWindowWatcher };
