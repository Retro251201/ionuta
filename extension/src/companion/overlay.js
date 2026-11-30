// App desktop: livello trasparente grande quanto uno schermo, sopra tutte le finestre. Ospita i personaggi di quello
// schermo: ognuno ha il proprio motore 3D in un riquadro che si sposta con un transform CSS a ogni fotogramma
// (compositor), interpolando le posizioni decise dal processo principale (desktop/lib/brain.js). Nessuna finestra
// viene mossa: il movimento resta fluido anche a 60 fps con più personaggi.
//
// Dal processo principale: {type:'mates', list}, {type:'frame', t, mates:[{id,x,y,p,f}], cursor}, {type:'mate', id, msg}
// (gesto, frase, reazione, sveglia), {type:'reload'}. Verso il processo principale: ancoraggi della figura, area
// interattiva (clic passanti fuori dalle sagome), trascinamento, tocco, carezza, rotellina, menu.
import { CharacterEngine } from '../engine3d/core/character-engine.js';
import { loadCharacter } from '../engine3d/save/character-store.js';
import { MODEL_BY_ID } from '../engine3d/core/character-def.js';
import { NOT_RANDOM } from '../engine3d/anim/clips.js';
import { THREE } from '../engine3d/lib.js';

const DC = globalThis.DC;
const D = globalThis.dcDesktop;
const params = new URLSearchParams(location.search);
const QUALITY = params.get('q') || 'ultra';
const BASE_W = 480, BASE_H = 600; // largo abbastanza per la figura sdraiata
const DELAY = 45; // ms di ritardo dell'interpolazione: assorbe la cadenza irregolare dei campioni

/** Posture del comportamento → clip di fondo (le altre posture sono già id di clip: balli). */
const POSTURE_CLIP = { stand: 'idle', walk: 'walk', sit: 'sit', fall: 'fall', air: 'air', crouch: 'crouch', held: 'held', peek_l: 'peek_l', peek_r: 'peek_r', lie: 'lie', sleep: 'sleep' };
const QUICK = new Set(['walk', 'fall', 'air', 'crouch', 'held']);
const GROUNDED = new Set(['idle', 'walk', 'crouch', 'peek_l', 'peek_r', 'lie', 'sleep']); // posture con i piedi a terra (ombra a terra)

function resolveHead(h) {
  const e = DC.headById(h.photoId);
  if (!e) return null;
  return { id: e.id, w: e.w, h: e.h, anchorX: e.anchorX, anchorY: e.anchorY, faceW: e.faceW, skin: e.skin, url: e.dataUrl || new URL('../../' + e.file, location.href).href };
}

/** Suono della sveglia generato al momento (nessun file audio): due note morbide ripetute. */
function makeChime() {
  let ctx = null, timer = null;
  const note = (f, t0, d) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.22, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t0 + d);
    o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + d + 0.05);
  };
  const ring = () => { const t = ctx.currentTime; note(1046.5, t, 0.5); note(784, t + 0.28, 0.7); note(1046.5, t + 0.9, 0.5); note(784, t + 1.18, 0.8); };
  return {
    start() { try { ctx = ctx || new AudioContext(); ctx.resume(); this.stop(); ring(); timer = setInterval(ring, 2600); } catch (e) {} },
    stop() { clearInterval(timer); timer = null; }
  };
}
const chime = makeChime();

const views = new Map();
const state = (window.__dcOverlay = { ready: false, views, events: [] });
let baseDef = null;

class MateView {
  constructor(cfg) {
    this.id = cfg.id;
    this.cfg = { ...cfg };
    this.samples = [];
    this.local = null;      // posizione dei piedi durante un trascinamento (applicata subito, senza ritardo)
    this.pos = null;        // ultima posizione disegnata (piedi, coordinate del livello)
    this.posture = null; this.facing = 0; this.facingNow = 0;
    this.el = document.createElement('div');
    this.el.className = 'mate away';
    this.el.innerHTML = '<div class="view"></div><div class="bubble"></div>';
    this.bubble = this.el.querySelector('.bubble');
    document.body.appendChild(this.el);
    this.size();
    this.ready = this.load().catch((e) => { console.warn('[DC] personaggio non caricato', this.id, e); this.error = String(e && e.message || e); D.anchors(this.id, null, {}); });
  }

  size() {
    this.w = Math.round(BASE_W * this.cfg.scale); this.h = Math.round(BASE_H * this.cfg.scale);
    this.el.style.width = this.w + 'px'; this.el.style.height = this.h + 'px';
  }

  async load() {
    const def = JSON.parse(JSON.stringify(baseDef));
    if (this.cfg.model && MODEL_BY_ID[this.cfg.model]) def.model = this.cfg.model;
    const e = (this.engine = new CharacterEngine(this.el.querySelector('.view'), { quality: QUALITY, transparent: true, autoPause: false, interactive: false, resolveHead }));
    await e.load(def);
    e.anim.fade = 0.5;
    this.root = e.avatar.root;
    this.baseRot = this.root.rotation.y;
    this.ray = new THREE.Raycaster();
    this.gestures = e.anim.list().filter((c) => !c.loop && !NOT_RANDOM.has(c.category)).map((c) => c.id);
    this.lastGesture = -1;
    // direzione: il corpo ruota di tre quarti verso dove va (facing ±1 → 65°) con un giro morbido
    e.render.onUpdate((dt) => {
      this.facingNow += (this.facing - this.facingNow) * (1 - Math.exp(-7 * dt));
      this.root.rotation.y = this.baseRot + this.facingNow * 65 * Math.PI / 180;
    });
    e.render.on('resize', () => requestAnimationFrame(() => this.measure()));
    this.setPosture(this.posture || 'stand', this.facing);
    this.measure();
    this.loaded = true;
  }

  /** Ancoraggi della figura nel riquadro (px CSS): piedi, seduta (sotto il bacino), cima della testa, larghezza. */
  measure() {
    const e = this.engine;
    if (!e || !e.ready) return;
    e.camera.frame('desk', { animate: false, lift: e.groundOffsetValue() });
    const cam = e.render.camera;
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const v = new THREE.Vector3();
    const proj = (x, y, z) => { v.set(x, y, z).project(cam); return { x: ((v.x + 1) / 2) * this.w, y: ((1 - v.y) / 2) * this.h }; };
    const lift = this.root.position.y, m = e.avatar.metrics;
    const top = Math.max(m.height || 0, m.headY + 0.12) + lift;
    const feet = proj(0, 0, 0), seat = proj(0, m.hipsY + lift - 0.07, 0), head = proj(0, top, 0);
    const w = Math.abs(proj(0.26, m.hipsY + lift, 0).x - proj(-0.26, m.hipsY + lift, 0).x);
    this.anchors = { feet, seat, top: head.y, width: w };
    const clips = e.anim.list().map((c) => ({ id: c.id, name: c.name, loop: !!c.loop, category: c.category, duration: c.duration }));
    D.anchors(this.id, this.anchors, { model: e.model, clips });
  }

  setScale(s) { if (s === this.cfg.scale) return; this.cfg.scale = s; this.size(); }

  setPosture(p, f) {
    this.facing = Number.isFinite(f) ? Math.max(-1, Math.min(1, f)) : 0;
    const e = this.engine;
    if (!e || !e.ready) { this.posture = p; return; }
    if (p === this.posture && this._applied) return;
    this.posture = p; this._applied = true;
    const clip = POSTURE_CLIP[p] || p;
    const fade = QUICK.has(clip) || QUICK.has(e.anim.base) ? 0.22 : 0.45;
    // tornando in piedi un gesto appena partito (reazione a un tocco) continua; ogni altra postura lo interrompe
    if (clip === 'idle') e.anim.setBase('idle', { fade }); else e.anim.play(clip, { fade });
    e.look.strength = clip === 'idle' || clip === 'sit' ? 1 : clip === 'sleep' ? 0 : clip === 'lie' ? 0.3 : 0.45;
    // l'ombra a terra solo quando i piedi poggiano (da seduta o in aria starebbe sospesa nel vuoto)
    e.render.setShadowCatcher(GROUNDED.has(clip) || !POSTURE_CLIP[p]);
  }

  playRandom() {
    const g = this.gestures;
    if (!g || !g.length) return;
    let i = Math.floor(Math.random() * g.length);
    if (g.length > 1 && i === this.lastGesture) i = (i + 1) % g.length;
    this.lastGesture = i;
    this.engine.anim.play(g[i]);
  }

  say(text, ms = 4200) {
    if (!text) return;
    this.bubble.textContent = text; this.bubble.classList.add('show');
    clearTimeout(this._bt);
    this._bt = setTimeout(() => this.bubble.classList.remove('show'), ms);
  }

  handle(m) {
    const e = this.engine;
    state.events.push(m.type); if (state.events.length > 60) state.events.shift();
    if (m.type === 'say') this.say(m.text);
    if (!e || !e.ready) return;
    if (m.type === 'gesture') { if (this.posture === 'stand') { if (m.clip === 'random') this.playRandom(); else e.anim.play(m.clip); } }
    else if (m.type === 'react') { e.anim.setExpression(m.expr || 'happy', 0.9); clearTimeout(this._et); this._et = setTimeout(() => e.anim.setExpression(null), 1800); }
    else if (m.type === 'alarm') { if (m.on) { if (m.sound !== false) chime.start(); this.say(m.label ? '⏰ ' + m.label : '⏰ Sveglia!', 6000); } else chime.stop(); this.alarm = !!m.on; }
  }

  push(s) {
    const a = this.samples;
    a.push(s);
    while (a.length > 12) a.shift();
    if (s.p !== this.posture || s.f !== this.facing) this.setPosture(s.p, s.f);
  }

  /** Posizione dei piedi all'istante t (interpolazione tra i campioni ricevuti). */
  sample(t) {
    const a = this.samples;
    if (!a.length) return null;
    if (t <= a[0].t) return a[0];
    for (let i = a.length - 1; i > 0; i--) {
      const p = a[i - 1], q = a[i];
      if (t >= p.t && t <= q.t) { const k = (t - p.t) / Math.max(1, q.t - p.t); return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }; }
    }
    return a[a.length - 1];
  }

  place(now) {
    const p = this.local || this.sample(now - DELAY);
    if (!p || !this.anchors) return;
    this.pos = { x: p.x, y: p.y };
    const x = p.x - this.anchors.feet.x, y = p.y - this.anchors.feet.y;
    this.rect = { x, y, w: this.w, h: this.h };
    this.el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
    // fuori dallo schermo di questo livello: non si disegna (risparmio di GPU), riprende appena rientra
    const away = x > innerWidth || y > innerHeight || x + this.w < 0 || y + this.h < 0;
    if (away !== this.away) {
      this.away = away;
      this.el.classList.toggle('away', away);
      if (this.engine && this.engine.render) away ? this.engine.render.suspend('away') : this.engine.render.resume('away');
    }
  }

  /** Il punto (coordinate del livello) è sulla sagoma? Restituisce l'intersezione o null. */
  hit(cx, cy) {
    const r = this.rect, e = this.engine;
    if (!r || !e || !e.ready || this.away || cx < r.x || cy < r.y || cx > r.x + r.w || cy > r.y + r.h) return null;
    this.ray.setFromCamera({ x: ((cx - r.x) / r.w) * 2 - 1, y: -(((cy - r.y) / r.h) * 2 - 1) }, e.render.camera);
    const h = this.ray.intersectObject(this.root, true);
    return h.length ? h[0] : null;
  }

  lookAt(cx, cy) {
    const r = this.rect, e = this.engine;
    if (!r || !e || !e.ready) return;
    e.look.lookAt(((cx - r.x) / r.w) * 2 - 1, -(((cy - r.y) / r.h) * 2 - 1) + 0.45);
  }

  dispose() { try { this.engine && this.engine.dispose(); } catch (e) {} this.el.remove(); }
}

// ------------------------------------------------------------------ messaggi dal processo principale
function syncViews(list) {
  const want = new Map(list.map((c) => [c.id, c]));
  for (const [id, v] of views) if (!want.has(id)) { v.dispose(); views.delete(id); }
  for (const c of list) {
    const v = views.get(c.id);
    if (!v) { views.set(c.id, new MateView(c)); continue; }
    if ((v.cfg.model || null) !== (c.model || null)) { const keep = { samples: v.samples, posture: v.posture, facing: v.facing }; v.dispose(); const n = new MateView(c); Object.assign(n, keep); n._applied = false; views.set(c.id, n); continue; }
    v.setScale(c.scale);
  }
}

let cursor = null;
D.on((m) => {
  if (!m) return;
  if (m.type === 'reload') location.reload();
  else if (m.type === 'mates') syncViews(m.list || []);
  else if (m.type === 'frame') { for (const s of m.mates) { const v = views.get(s.id); if (v) v.push({ t: m.t, x: s.x, y: s.y, p: s.p, f: s.f }); } if (m.cursor) cursor = m.cursor; }
  else if (m.type === 'mate') { const v = views.get(m.id); if (v) v.handle(m.msg); }
});

// ------------------------------------------------------------------ disegno: posizioni e sguardo a ogni fotogramma
function frame() {
  const now = Date.now();
  for (const v of views.values()) {
    v.place(now);
    if (cursor) v.lookAt(cursor.x, cursor.y);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ------------------------------------------------------------------ input: sagome interattive, trascinamento, tocco, carezza
let interactive = false, over = null, drag = null;
const setInteractive = (on) => { if (on !== interactive) { interactive = on; D.setInteractive(on); } };
const pick = (x, y) => { for (const v of [...views.values()].reverse()) { const h = v.hit(x, y); if (h) return { v, h }; } return null; };
const neck = new THREE.Vector3();

addEventListener('pointermove', (e) => {
  if (drag) {
    if (!drag.started) {
      if (Math.abs(e.screenX - drag.sx) + Math.abs(e.screenY - drag.sy) < 4) return;
      drag.started = true;
      drag.v.local = { ...drag.v.pos };
      D.dragStart(drag.v.id);
      document.body.className = 'grabbing';
    }
    const dx = e.screenX - drag.lx, dy = e.screenY - drag.ly;
    drag.lx = e.screenX; drag.ly = e.screenY;
    drag.v.local.x += dx; drag.v.local.y += dy;
    D.moveBy(drag.v.id, dx, dy);
    return;
  }
  const p = pick(e.clientX, e.clientY);
  over = p ? p.v : null;
  setInteractive(!!p);
  document.body.className = p ? 'grab' : '';
  if (!p) return;
  // carezza: il cursore avanti e indietro sulla testa (senza premere) per un po'
  const v = p.v, now = performance.now(), pat = v.pat || (v.pat = { dist: 0, since: 0, cool: 0, lx: null, ly: null });
  v.engine.avatar.bones.neck.getWorldPosition(neck);
  if (e.buttons || p.h.point.y < neck.y) { pat.lx = null; pat.dist = 0; return; }
  if (pat.lx !== null) { if (now - pat.since > 1600) { pat.dist = 0; pat.since = now; } pat.dist += Math.hypot(e.clientX - pat.lx, e.clientY - pat.ly); } else pat.since = now;
  pat.lx = e.clientX; pat.ly = e.clientY;
  if (pat.dist > 150 * Math.max(0.6, v.cfg.scale) && now > pat.cool) { pat.cool = now + 3500; pat.dist = 0; D.input(v.id, 'pat', 0); }
}, { passive: true });

addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const p = pick(e.clientX, e.clientY);
  if (!p) { setInteractive(false); return; }
  drag = { v: p.v, sx: e.screenX, sy: e.screenY, lx: e.screenX, ly: e.screenY, started: false, id: e.pointerId };
  try { document.body.setPointerCapture(e.pointerId); } catch (_) {}
});
const endDrag = () => {
  if (!drag) return;
  const d = drag; drag = null;
  try { document.body.releasePointerCapture(d.id); } catch (_) {}
  document.body.className = 'grab';
  if (d.started) {
    // da qui si torna a seguire il comportamento: il primo campione riparte dal punto in cui è stata lasciata
    const v = d.v, p = v.local;
    v.samples = [{ t: Date.now() - DELAY, x: p.x, y: p.y, p: v.posture, f: v.facing }];
    v.local = null;
    D.dragEnd(v.id);
  } else D.input(d.v.id, 'tap', 0);
};
addEventListener('pointerup', endDrag);
addEventListener('pointercancel', endDrag);
addEventListener('contextmenu', (e) => { e.preventDefault(); const p = pick(e.clientX, e.clientY); if (p) D.menu(p.v.id); });
addEventListener('dblclick', (e) => { if (pick(e.clientX, e.clientY)) D.openStudio(); });
addEventListener('wheel', (e) => { if (!e.ctrlKey) return; const p = pick(e.clientX, e.clientY); if (p) { e.preventDefault(); D.input(p.v.id, 'wheel', e.deltaY); } }, { passive: false });
// il cursore esce dal livello (verso un altro schermo): i clic tornano alle finestre
document.addEventListener('pointerleave', () => { if (!drag) setInteractive(false); });

loadCharacter().then(({ def }) => { baseDef = def; state.ready = true; D.overlayReady(); });
