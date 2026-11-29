// Geometria del desktop (logica pura, testabile in node): dalle finestre aperte e dagli schermi ricava le
// "superfici" su cui il personaggio può stare in piedi o sedersi.
//   - pavimento: il bordo superiore della barra delle applicazioni (fondo dell'area di lavoro) di ogni schermo;
//   - finestre: il tratto VISIBILE del bordo superiore di ogni finestra (le finestre sopra di lei nello z-order lo coprono).
// Coordinate in pixel indipendenti dalla densità (DIP) dello schermo virtuale, y verso il basso.
'use strict';

const MIN_SEGMENT = 70; // px: un tratto di bordo più corto non basta per starci sopra

/** Toglie l'intervallo [a, b] da una lista di intervalli [x1, x2] ordinati. */
function subtractInterval(segs, a, b) {
  const out = [];
  for (const [x1, x2] of segs) {
    if (b <= x1 || a >= x2) { out.push([x1, x2]); continue; }
    if (a > x1) out.push([x1, a]);
    if (b < x2) out.push([b, x2]);
  }
  return out;
}

const inRect = (r, x, y) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

/** Schermo che contiene il punto (o il più vicino). */
function displayAt(displays, x, y) {
  let best = null, bd = Infinity;
  for (const d of displays) {
    const b = d.bounds;
    if (inRect(b, x, y)) return d;
    const dx = Math.max(b.x - x, 0, x - (b.x + b.width)), dy = Math.max(b.y - y, 0, y - (b.y + b.height));
    const dist = dx * dx + dy * dy;
    if (dist < bd) { bd = dist; best = d; }
  }
  return best;
}

/**
 * @param {Array<{id:string,x:number,y:number,w:number,h:number}>} windows  in z-order, dalla più in alto
 * @param {Array<{id:any,bounds:object,workArea:object}>} displays
 * @param {{headroom?:number, minSegment?:number}} opts  headroom: spazio libero minimo sopra il bordo (personaggio seduto)
 * @returns {Array<{id:string, kind:'floor'|'window', winId?:string, display:any, x1:number, x2:number, y:number}>}
 */
function computeSurfaces(windows, displays, { headroom = 0, minSegment = MIN_SEGMENT } = {}) {
  const out = [];
  for (const d of displays) {
    const wa = d.workArea;
    out.push({ id: 'floor:' + d.id, kind: 'floor', display: d.id, x1: wa.x, x2: wa.x + wa.width, y: wa.y + wa.height, room: wa.y + wa.height - d.bounds.y });
  }
  windows.forEach((w, i) => {
    const y = w.y;
    const d = displayAt(displays, w.x + w.w / 2, y);
    if (!d) return;
    const wa = d.workArea;
    // bordo troppo vicino alla cima dello schermo (non c'è posto per il personaggio) o sotto la barra delle applicazioni
    if (y - headroom < d.bounds.y || y >= wa.y + wa.height - 8 || y < wa.y) return;
    let segs = [[Math.max(w.x, wa.x), Math.min(w.x + w.w, wa.x + wa.width)]];
    for (let j = 0; j < i && segs.length; j++) {
      const o = windows[j];
      if (o.y <= y && o.y + o.h > y) segs = subtractInterval(segs, o.x, o.x + o.w);
    }
    // room: spazio libero sopra il bordo (fino alla cima dello schermo): decide se ci si può stare in piedi o solo seduti
    segs.filter(([a, b]) => b - a >= minSegment).forEach(([a, b], k) => out.push({ id: `win:${w.id}:${k}`, kind: 'window', winId: w.id, display: d.id, x1: a, x2: b, y, room: y - d.bounds.y }));
  });
  return out;
}

/** Superficie sotto i piedi: stessa quota (± tol) e x dentro il tratto. */
function surfaceAt(surfaces, x, y, tol = 3, filter = null) {
  let best = null;
  for (const s of surfaces) {
    if (filter && !filter(s)) continue;
    if (x >= s.x1 && x <= s.x2 && Math.abs(s.y - y) <= tol && (!best || Math.abs(s.y - y) < Math.abs(best.y - y))) best = s;
  }
  return best;
}

/** Prima superficie attraversata cadendo da yPrev a yNext (i piedi passano sopra il bordo e poi sotto). */
function findLanding(surfaces, x, yPrev, yNext) {
  let best = null;
  for (const s of surfaces) {
    if (x < s.x1 || x > s.x2) continue;
    if (yPrev <= s.y + 0.5 && yNext >= s.y && (!best || s.y < best.y)) best = s;
  }
  return best;
}

/** Estensione orizzontale complessiva degli schermi (pareti per i lanci). */
function desktopSpan(displays) {
  let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
  for (const d of displays) { const b = d.bounds; x1 = Math.min(x1, b.x); x2 = Math.max(x2, b.x + b.width); y1 = Math.min(y1, b.y); y2 = Math.max(y2, b.y + b.height); }
  return { x1, x2, y1, y2 };
}

/** Bordi "esterni" dello schermo (senza un altro schermo accanto) dove ci si può ritirare. */
function outerEdges(displays, d) {
  const b = d.bounds, cy = b.y + b.height / 2, edges = [];
  const covered = (x) => displays.some((o) => o !== d && inRect(o.bounds, x, cy));
  if (!covered(b.x - 2)) edges.push({ side: -1, x: d.workArea.x });
  if (!covered(b.x + b.width + 1)) edges.push({ side: 1, x: d.workArea.x + d.workArea.width });
  return edges;
}

module.exports = { subtractInterval, computeSurfaces, surfaceAt, findLanding, displayAt, desktopSpan, outerEdges, MIN_SEGMENT };
