// Comportamento di un personaggio sul desktop (logica pura, testabile in node, nessuna dipendenza da Electron).
// Il processo principale chiama tick(dt, world) e legge pos/posture/facing; gli eventi per il renderer
// (gesti, frasi, espressioni) si raccolgono con drain().
//
// pos = punto dei PIEDI nello schermo virtuale (DIP, y verso il basso). Da seduta i piedi stanno sotto il bordo di
// metrics.sitDrop pixel (le gambe penzolano), in piedi stanno sul bordo.
'use strict';

const { surfaceAt, findLanding, displayAt, desktopSpan, outerEdges } = require('./geometry');
const L = require('./lines');

const G = 2600;              // gravità, px/s²
const MAX_THROW = 2600;      // velocità massima di un lancio, px/s
const PREP = 0.22, LAND = 0.28;
const ALARM_TIMEOUT = 120;   // s: la sveglia smette da sola

const DEFAULT_BEHAVIOR = {
  sitOnWindows: true, followNewWindows: true, wander: true, chaseCursor: true, tuckAway: true, tuckMinutes: 10,
  sleepWhenAway: true, sleepMinutes: 3,
  clockOnClick: true, hourly: true, pairs: true, alarmSound: true
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (a, b, k, dt) => b + (a - b) * Math.exp(-k * dt);

class MateBrain {
  /**
   * @param {{id?:string, random?:()=>number, metrics?:object, behavior?:object}} o
   *   metrics: {height, width, sitDrop, scale} in px (altezza e larghezza della figura, già in scala)
   */
  constructor({ id = 'm1', random = Math.random, metrics = {}, behavior = {} } = {}) {
    this.id = id;
    this.random = random;
    this.metrics = { height: 560, width: 120, sitDrop: 230, sitHeight: 300, scale: 1, ...metrics };
    this.clips = [];            // clip disponibili nel renderer [{id, loop, category, duration}] (balli, gesti)
    this.behavior = { ...DEFAULT_BEHAVIOR, ...behavior };
    this.pos = { x: 0, y: 0 };
    this.vel = { x: 0, y: 0 };
    this.state = 'fall';
    this.t = 0;                 // tempo nello stato corrente
    this.surf = null;           // superficie su cui si trova
    this.facing = 0;            // -1 sinistra · 0 di fronte · 1 destra (valori intermedi = tre quarti)
    this.events = [];
    this.lastInteraction = 0;   // ms
    this.now = 0;
    this._next = 4 + random() * 6;  // prossima decisione
    this._gestureIn = 9 + random() * 7;
    this._chaseCool = 0; this._playCool = 0; this._chaseCheck = 1;
    this._pendingAlarm = null;
    this._sayCool = 0;
  }

  setMetrics(m) { Object.assign(this.metrics, m); }
  setBehavior(b) { Object.assign(this.behavior, b); }
  setClips(list) { this.clips = Array.isArray(list) ? list : []; }

  /** In piedi ci sta solo se sopra il bordo c'è posto per tutta la figura; altrimenti resta seduta. */
  canStand(s = this.surf) { return !!s && (s.kind === 'floor' || s.room === undefined || s.room >= this.metrics.height * 0.95); }

  get posture() {
    switch (this.state) {
      case 'stand': return 'stand';
      case 'alarm': return this.alarmSit ? 'sit' : 'stand';
      case 'walk': return 'walk';
      case 'sit': return 'sit';
      case 'fall': return 'fall';
      case 'jump': return 'air';
      case 'prep': case 'land': return 'crouch';
      case 'held': return 'held';
      case 'peek': return this.peek && this.peek.side > 0 ? 'peek_r' : 'peek_l';
      case 'perform': return (this.perf && this.perf.base) || 'stand';
      case 'lie': return 'lie';
      case 'sleep': return 'sleep';
      default: return 'stand';
    }
  }

  /** Stati in cui è "libera" (può ricevere un'azione di coppia, un annuncio dell'ora…). */
  get idle() { return this.state === 'stand' || this.state === 'sit'; }

  _emit(e) { this.events.push(e); }
  drain() { const e = this.events; this.events = []; return e; }
  _say(key, text) { this._emit({ type: 'say', text: text || L.pick(key, this.random) }); }

  _set(state) { this.state = state; this.t = 0; }

  /** Posiziona il personaggio e lo lascia cadere fino alla prima superficie sotto di sé. */
  place(x, y) { this.pos = { x, y }; this.vel = { x: 0, y: 0 }; this.surf = null; this._set('fall'); }

  // ------------------------------------------------------------------ input dall'utente
  dragStart() {
    if (this.state === 'alarm') this._stopAlarm();
    this._shake = null; this._shaken = false;
    this.surf = null; this.vel = { x: 0, y: 0 }; this.facing = 0;
    this._set('held');
    this._touch();
    if (this.random() < 0.5) this._say('held');
  }
  dragMove(dx, dy) {
    if (this.state !== 'held') return;
    this.pos.x += dx; this.pos.y += dy;
    // scossa: tanti cambi di direzione veloci in poco tempo → all'atterraggio le gira la testa
    const sh = this._shake || (this._shake = { dir: 0, flips: [], t: 0 });
    if (Math.abs(dx) > 6) {
      const d = Math.sign(dx);
      if (sh.dir && d !== sh.dir) sh.flips.push(this.now);
      sh.dir = d;
      sh.flips = sh.flips.filter((t) => this.now - t < 1600);
      if (sh.flips.length >= 5) this._shaken = true;
    }
  }
  dragEnd(vx = 0, vy = 0) {
    if (this.state !== 'held') return;
    const s = Math.hypot(vx, vy), k = s > MAX_THROW ? MAX_THROW / s : 1;
    this.vel = { x: vx * k, y: vy * k };
    this._dropped = true; // lasciata dall'utente: dove atterra si siede (come in Desktop Mate)
    this._set('fall');
    this._touch();
  }

  tap() {
    this._touch();
    if (this.state === 'alarm') { this._stopAlarm(); this._say(null, 'Sveglia spenta! 👍'); return; }
    if (this.state === 'peek') { this._unpeek(); return; }
    if (this.state === 'sleep') { this._wake('tap'); return; }
    if (this.state === 'lie') { this._emit({ type: 'react', expr: 'happy' }); this._say('tap'); return; }
    const text = this.behavior.clockOnClick && this.random() < 0.6 ? L.timeLine(new Date(this.now || Date.now())) : null;
    if (this.state === 'sit') { this._emit({ type: 'react', expr: 'happy' }); this._say('tap', text); return; }
    if (this.state === 'walk') { this.facing = 0; this._set('stand'); }
    if (this.state === 'stand') { this._emit({ type: 'gesture', clip: 'random' }); this._say('tap', text); }
  }

  pat() {
    this._touch();
    if (this.state === 'sleep') { this._emit({ type: 'react', expr: 'happy' }); this._say(null, 'Mmh… 💕'); return; }
    if (this.state === 'lie') { this._emit({ type: 'react', expr: 'happy' }); this._say('pat'); return; }
    if (this.state === 'stand' || this.state === 'walk') { this.facing = 0; this._set('stand'); this._emit({ type: 'gesture', clip: 'pat' }); this._say('pat'); }
    else if (this.state === 'sit') { this._emit({ type: 'react', expr: 'happy' }); this._say('pat'); }
  }

  /** Suona una sveglia: il personaggio si fa vedere e la annuncia finché non la tocchi (o per 2 minuti). */
  alarm(label) {
    this._pendingAlarm = { label: label || '' };
    if (this.state === 'peek') this._unpeek();
    if (this.state === 'sleep' || this.state === 'lie') { this.pos.y = this.surf ? this.surf.y : this.pos.y; this._set('stand'); }
    if (this.state === 'stand' || this.state === 'sit' || this.state === 'walk' || this.state === 'perform') this._startAlarm();
  }
  dismissAlarm() { this._pendingAlarm = null; if (this.state === 'alarm') this._stopAlarm(); }
  get ringing() { return this.state === 'alarm' || !!this._pendingAlarm; }

  _startAlarm() {
    const a = this._pendingAlarm; this._pendingAlarm = null;
    // senza posto per stare in piedi resta seduta (fumetto e suono comunque)
    this.alarmSit = this.state === 'sit' && !this.canStand();
    if (this.state === 'sit' && this.surf && !this.alarmSit) this.pos.y = this.surf.y;
    this.facing = 0;
    this._set('alarm');
    this.alarmInfo = { label: a.label, repeat: 0, say: 0 };
    this._emit({ type: 'alarm', on: true, label: a.label });
  }
  _stopAlarm() {
    const sit = this.alarmSit; this.alarmSit = false;
    this._emit({ type: 'alarm', on: false });
    if (sit) this._sit(20 + this.random() * 40); else this._set('stand');
    this._next = 6 + this.random() * 6;
  }

  /**
   * Azione su comando (coppie, annunci): {gesture?, base?, duration, facing?, say?}. Solo se è libera.
   * @returns {boolean}
   */
  perform(p) {
    if (!this.idle || !this.canStand()) return false;
    if (this.state === 'sit' && this.surf) this.pos.y = this.surf.y;
    this.perf = { duration: 3, ...p };
    this.facing = p.facing || 0;
    this._set('perform');
    if (p.gesture) this._emit({ type: 'gesture', clip: p.gesture });
    if (p.say) this._say(null, p.say);
    return true;
  }

  /**
   * Una finestra appena aperta: ci salta sopra e si siede sul bordo (se è libera e c'è posto).
   * @returns {boolean} true se è partita
   */
  goToWindow(winId, world = this.world) {
    const b = this.behavior;
    if (!b.followNewWindows || !b.sitOnWindows || !world) return false;
    if (!['stand', 'sit', 'walk', 'peek', 'perform', 'lie'].includes(this.state)) return false; // in braccio, in volo, sveglia, dorme: no
    if (this.surf && this.surf.winId === winId) return false;
    const m = this.metrics, margin = m.width * 0.6;
    let best = null;
    for (const o of world.surfaces) {
      if (o.winId !== winId || o.x2 - o.x1 < margin * 2 + 10 || o.room < m.sitHeight * 0.9) continue;
      // il punto del bordo più vicino a lei, un po' verso il centro della finestra
      const x = clamp(this.pos.x + (((o.x1 + o.x2) / 2 - this.pos.x) * 0.35), o.x1 + margin, o.x2 - margin);
      const d = Math.abs(x - this.pos.x) + Math.abs(o.y - this.pos.y);
      if (!best || d < best.d) best = { x, y: o.y, surf: o, d };
    }
    if (!best) return false;
    if (this.state === 'sit' && this.surf) this.pos.y = this.surf.y;
    this.perf = null; this.peek = null;
    this._touch();
    this._jumpTo(best, 'sit');
    if (this.random() < 0.7) this._say('newWindow');
    return true;
  }

  /** Comandi del menu. */
  command(c) {
    this._touch();
    if (c === 'sit' && (this.state === 'stand' || this.state === 'walk') && this.surf) this._sit(60 + this.random() * 60);
    else if (c === 'stand' && this.state === 'sit') { if (this.canStand()) this._standUp(); else this._leaveSeat(); }
    // (anche durante un gesto o un ballo: il comando dell'utente ha la precedenza)
    else if (c === 'lie' && ['stand', 'walk', 'sit', 'perform'].includes(this.state) && this.surf) { this.perf = null; this.pos.y = this.surf.y; this._lieDown(60 + this.random() * 60, false); }
    else if (c === 'sleep' && ['stand', 'walk', 'sit', 'lie', 'perform'].includes(this.state) && this.surf) { this.perf = null; this.pos.y = this.surf.y; this._lieDown(240, true); }
    else if (c === 'wake' && (this.state === 'sleep' || this.state === 'lie')) this._wake('tap');
    else if (c === 'tuck') this._wantTuck = true;
    else if (c === 'untuck' && this.state === 'peek') this._unpeek();
  }

  _touch() { this.lastInteraction = this.now; }

  // ------------------------------------------------------------------ simulazione
  /**
   * @param {number} dt secondi
   * @param {{surfaces:Array, windows:Map<string,{x,y,w,h}>, displays:Array, cursor?:{x,y,idle:number}, now:number}} world
   */
  tick(dt, world) {
    dt = Math.min(dt, 0.1);
    this.now = world.now;
    if (!this.lastInteraction) this.lastInteraction = world.now;
    this.t += dt;
    this.world = world;
    switch (this.state) {
      case 'fall': this._fall(dt, world); break;
      case 'held': break;
      case 'prep': if (this.t >= PREP) this._set('jump'); break;
      case 'jump': this._jumpStep(dt, world); break;
      case 'land': if (this.t >= LAND) this._afterLanding(); break;
      case 'stand': if (this._ride(world)) this._standLogic(dt, world); break;
      case 'walk': if (this._ride(world)) this._walkStep(dt, world); break;
      case 'sit': if (this._ride(world)) this._sitStep(dt, world); break;
      case 'peek': this._peekStep(dt, world); break;
      case 'perform': if (this._ride(world) && this.t >= this.perf.duration) { this.facing = 0; this.perf = null; this._set('stand'); } break;
      case 'alarm': if (this._ride(world)) this._alarmStep(dt); break;
      case 'lie': case 'sleep': if (this._ride(world)) this._lieStep(dt, world); break;
    }
    if (this._pendingAlarm && (this.state === 'stand' || this.state === 'sit')) this._startAlarm();
  }

  /** Segue la finestra su cui si trova; se il bordo sotto i piedi sparisce (finestra chiusa, ridotta, coperta) cade. */
  _ride(world) {
    const s = this.surf;
    if (!s) { this._set('fall'); return false; }
    let found;
    if (s.kind === 'window') {
      const r = world.windows.get(s.winId);
      if (!r) { this._drop(); return false; }
      if (s.rect) { this.pos.x += r.x - s.rect.x; this.pos.y += r.y - s.rect.y; }
      s.rect = { x: r.x, y: r.y };
      found = surfaceAt(world.surfaces, this.pos.x, r.y, 2, (o) => o.winId === s.winId);
    } else {
      // pavimento: resta quello del suo schermo (anche quando sporge oltre il bordo per sbirciare)
      found = world.surfaces.find((o) => o.kind === 'floor' && o.display === s.display);
    }
    if (!found) { this._drop(); return false; }
    Object.assign(s, { id: found.id, x1: found.x1, x2: found.x2, y: found.y, room: found.room });
    return true;
  }

  _drop() {
    if (this.state === 'sit' && this.surf) this.pos.y = this.surf.y; // i piedi tornano sotto il bacino
    this.surf = null; this.vel = { x: 0, y: 0 };
    if (this.state === 'alarm') this._pendingAlarm = { label: this.alarmInfo ? this.alarmInfo.label : '' };
    this._set('fall');
    if (this.random() < 0.4) this._say('fall');
  }

  _fall(dt, world) {
    const span = desktopSpan(world.displays);
    const w2 = this.metrics.width * 0.5;
    this.vel.y = Math.min(this.vel.y + G * dt, 3200);
    this.vel.x *= Math.exp(-0.6 * dt);
    const y0 = this.pos.y;
    let x = this.pos.x + this.vel.x * dt, y = y0 + this.vel.y * dt;
    // pareti dello schermo virtuale: rimbalzo morbido
    if (x < span.x1 + w2) { x = span.x1 + w2; this.vel.x = Math.abs(this.vel.x) * 0.4; }
    if (x > span.x2 - w2) { x = span.x2 - w2; this.vel.x = -Math.abs(this.vel.x) * 0.4; }
    // verso l'alto non oltre il bordo superiore (con un lancio forte)
    const top = span.y1 + this.metrics.height;
    if (y < top && this.vel.y < 0) { y = top; this.vel.y = 0; }
    this.facing = Math.abs(this.vel.x) > 250 ? Math.sign(this.vel.x) * 0.6 : 0;
    const hit = findLanding(world.surfaces, x, y0, y);
    if (hit) { this.pos = { x, y: hit.y }; this._land(hit, Math.abs(this.vel.y)); return; }
    // nessuna superficie (x tra due schermi): si porta sopra il pavimento dello schermo più vicino
    const d = displayAt(world.displays, x, y);
    if (d && y > d.workArea.y + d.workArea.height + 400) { x = clamp(x, d.workArea.x + w2, d.workArea.x + d.workArea.width - w2); y = d.workArea.y + d.workArea.height - 1; this.vel.y = 1; }
    this.pos = { x, y };
  }

  _land(s, speed) {
    this.surf = { id: s.id, kind: s.kind, winId: s.winId, display: s.display, x1: s.x1, x2: s.x2, y: s.y, room: s.room };
    if (s.kind === 'window' && this.world && this.world.windows.get(s.winId)) { const r = this.world.windows.get(s.winId); this.surf.rect = { x: r.x, y: r.y }; }
    this.vel = { x: 0, y: 0 };
    this._landSpeed = speed;
    this._set('land');
    if (speed > 1300 && this.random() < 0.6) this._say('land');
  }

  _afterLanding() {
    const then = this._then; this._then = null;
    const dropped = this._dropped; this._dropped = false;
    this.facing = 0;
    const s = this.surf;
    if (!s) { this._set('fall'); return; }
    if (s.kind === 'window' && !this.behavior.sitOnWindows) { this._jumpTo(this._floorBelow(this.world), 'stand'); return; }
    // scossa forte (o lancio violento) e c'è posto: prima le gira la testa
    if ((this._shaken || this._landSpeed > 2300) && this.canStand(s)) {
      this._shaken = false;
      this._set('stand');
      this.perform({ gesture: 'dizzy', duration: 3.8, say: L.pick('dizzy', this.random) });
      return;
    }
    // lasciata dall'utente, arrivata con un salto "per sedersi", o senza posto per stare in piedi: si siede sul bordo
    if (dropped || then === 'sit' || !this.canStand(s) || (s.kind === 'window' && this.random() < 0.65)) { this._sit(dropped ? 60 + this.random() * 90 : 25 + this.random() * 60); return; }
    this._set('stand');
    this._next = 3 + this.random() * 5;
  }

  _sit(seconds) {
    this.facing = (this.random() - 0.5) * 0.3; // quasi di fronte, con una leggera variazione

    this._set('sit');
    this.sitFor = seconds;
    if (this.random() < 0.35) this._say('sit');
  }
  _standUp() { this._set('stand'); this._next = 3 + this.random() * 6; }

  /** Finita la seduta su un bordo senza posto per stare in piedi: salta altrove (o resta ancora un po'). */
  _leaveSeat() {
    const target = this.behavior.wander ? this._pickJump(this.world) : null;
    if (target) { this.pos.y = this.surf.y; this._jumpTo(target, 'sit'); }
    else this._sit(40 + this.random() * 60);
  }

  _sitStep(dt) {
    this.pos.y = damp(this.pos.y, this.surf.y + this.metrics.sitDrop, 10, dt);
    if (this.t < this.sitFor) return;
    if (this.canStand()) { this.pos.y = this.surf.y; this._standUp(); } else this._leaveSeat();
  }

  _standLogic(dt, world) {
    if (!this.canStand()) { this._sit(30 + this.random() * 60); return; }
    this.pos.y = damp(this.pos.y, this.surf.y, 14, dt);
    const c = world.cursor, b = this.behavior, m = this.metrics;
    this._chaseCool -= dt; this._playCool -= dt; this._chaseCheck -= dt;
    if (c && c.idle < 1.5 && Math.hypot(c.x - this.pos.x, c.y - (this.pos.y - m.height / 2)) < m.height * 0.9) this._touch();

    // gioca con il cursore sopra la testa: prova ad afferrarlo (a volte con un saltello)
    if (c && c.idle < 0.6 && this._playCool <= 0) {
      const headTop = this.pos.y - m.height;
      if (Math.abs(c.x - this.pos.x) < m.width * 0.9 && c.y > headTop - 170 * m.scale && c.y < headTop + m.height * 0.12) {
        this._playCool = 4 + this.random() * 3;
        this.facing = clamp((c.x - this.pos.x) / (m.width * 2), -0.5, 0.5);
        if (this.random() < 0.3) { this._hop(80 * m.scale); return; }
        this._emit({ type: 'gesture', clip: 'reach' });
        if (this.random() < 0.4) this._say('reach');
        this._set('perform'); this.perf = { duration: 2.2 };
        return;
      }
    }
    // insegue il cursore che si muove alla sua altezza
    if (b.chaseCursor && c && c.idle < 0.5 && this._chaseCool <= 0 && this._chaseCheck <= 0) {
      this._chaseCheck = 1;
      const dx = c.x - this.pos.x;
      if (Math.abs(dx) > m.width * 0.9 && Math.abs(dx) < 700 && c.y > this.pos.y - m.height - 250 && c.y < this.pos.y + 40 && this.random() < 0.55) {
        this._walkTo(c.x, { chase: true });
        if (this.random() < 0.4) this._say('chase');
        return;
      }
    }
    // utente lontano dal PC (cursore fermo da minuti): si sdraia e si addormenta
    if (b.sleepWhenAway && c && c.idle > b.sleepMinutes * 60 && this._canLieHere()) { this._lieDown(600, true); return; }
    // si ritira al bordo dello schermo dopo un po' che non la usi
    if ((this._wantTuck || (b.tuckAway && this.now - this.lastInteraction > b.tuckMinutes * 60000)) && this._tuck(world)) return;

    if ((this._gestureIn -= dt) <= 0) { this._gestureIn = 9 + this.random() * 8; this._emit({ type: 'gesture', clip: 'random' }); }
    if (!b.wander) return;
    if ((this._next -= dt) > 0) return;
    this._next = 8 + this.random() * 14;
    this._decide(world);
  }

  _decide(world) {
    const s = this.surf, b = this.behavior, r = this.random();
    if (s.kind === 'window' && !b.sitOnWindows) { this._jumpTo(this._floorBelow(world), 'stand'); return; }
    if (r < 0.36) {
      const margin = this.metrics.width * 0.6;
      if (s.x2 - s.x1 > margin * 2 + 40) this._walkTo(s.x1 + margin + this.random() * (s.x2 - s.x1 - 2 * margin));
    } else if (r < 0.5) {
      this._sit(30 + this.random() * 70);
    } else if (r < 0.58 && this._canLieHere()) {
      this._lieDown(25 + this.random() * 50, false); // si sdraia un po' a guardarsi intorno
    } else if (r < 0.62) {
      this.perform({ gesture: 'stretch', duration: 3.6, say: this.random() < 0.4 ? 'Fuaah~ 🥱' : null });
    } else if (r < 0.7 && this._dances().length) {
      // ogni tanto balla da sola (tutti i balli della libreria)
      const d = this._dances(), c = d[Math.floor(this.random() * d.length) % d.length];
      this.perform({ base: c.id, duration: Math.min(18, Math.max(8, (c.duration || 6) * 2)) });
    } else if (r < 0.92 && b.sitOnWindows) {
      const target = this._pickJump(world);
      if (target) this._jumpTo(target, this.random() < 0.7 ? 'sit' : 'stand');
    }
  }

  /** C'è abbastanza bordo per sdraiarsi (la figura sdraiata è lunga circa quanto è alta)? */
  _canLieHere() {
    const s = this.surf, L2 = this.metrics.height * 0.52;
    return !!s && this.pos.x - L2 >= s.x1 - 4 && this.pos.x + L2 <= s.x2 + 4;
  }

  _lieDown(seconds, sleep) {
    this.facing = 0;
    this._set(sleep ? 'sleep' : 'lie');
    this.lieFor = seconds;
    this._zzz = 2;
    if (!sleep && this.random() < 0.3) this._say(null, 'Mi sdraio un attimo… ☁️');
  }

  _wake(why) {
    const was = this.state;
    this._set('stand');
    this._next = 6 + this.random() * 6;
    this._touch();
    if (was === 'sleep') { this._emit({ type: 'gesture', clip: 'stretch' }); this._say(null, why === 'back' ? L.pick('back', this.random) : L.pick('wake', this.random)); this._set('perform'); this.perf = { duration: 3.6 }; }
  }

  _lieStep(dt, world) {
    this.pos.y = damp(this.pos.y, this.surf.y, 12, dt);
    const c = world.cursor, b = this.behavior;
    if (this.state === 'sleep') {
      if ((this._zzz -= dt) <= 0) { this._zzz = 7 + this.random() * 4; this._emit({ type: 'say', text: '💤' }); }
      // l'utente torna (il cursore si muove di nuovo): si sveglia, si stiracchia e saluta
      if (c && c.idle < 0.4 && this.t > 2) { this._wake('back'); return; }
      // dorme da tanto senza che nessuno la cerchi: va a ritirarsi al bordo
      if (b.tuckAway && this.now - this.lastInteraction > b.tuckMinutes * 60000 && this.t > this.lieFor) { this._set('stand'); this._wantTuck = true; return; }
    } else if (this.t > this.lieFor) {
      if (b.sleepWhenAway && c && c.idle > 60 && this.random() < 0.5) { this._set('sleep'); this.lieFor = 600; return; }
      this._set('stand'); this._next = 4 + this.random() * 6;
    }
    if (!this._canLieHere()) { this._set('stand'); }
  }

  _dances() { return this.clips.filter((c) => c.loop && /^dance/.test(c.id)); }

  _floorBelow(world) {
    const d = displayAt(world.displays, this.pos.x, this.pos.y);
    const fl = world.surfaces.find((o) => o.kind === 'floor' && o.display === d.id) || world.surfaces.find((o) => o.kind === 'floor');
    return { x: clamp(this.pos.x, fl.x1 + this.metrics.width, fl.x2 - this.metrics.width), y: fl.y, surf: fl };
  }

  _pickJump(world) {
    const m = this.metrics, cur = this.surf;
    const options = [];
    for (const o of world.surfaces) {
      if (o.kind !== 'window' || (cur && o.winId === cur.winId)) continue;
      const margin = m.width * 0.6;
      if (o.x2 - o.x1 < margin * 2 + 10) continue;
      const tx = clamp(this.pos.x, o.x1 + margin, o.x2 - margin) + (this.random() - 0.5) * Math.min(160, o.x2 - o.x1 - margin * 2);
      const x = clamp(tx, o.x1 + margin, o.x2 - margin);
      const dx = x - this.pos.x, dy = o.y - this.pos.y;
      if (Math.abs(dx) > 900 || dy < -560 || dy > 750) continue;
      options.push({ x, y: o.y, surf: o });
    }
    if (cur && cur.kind === 'window' && this.random() < 0.35) options.push(this._floorBelow(world));
    return options.length ? options[Math.floor(this.random() * options.length) % options.length] : null;
  }

  _walkTo(x, { chase = false, then = null } = {}) {
    this.walk = { tx: x, chase, then, maxT: chase ? 9 : 30 };
    this._set('walk');
  }

  _walkStep(dt, world) {
    const w = this.walk, s = this.surf, m = this.metrics, c = world.cursor;
    this.pos.y = damp(this.pos.y, s.y, 14, dt);
    if (w.chase) {
      if (!c || c.idle > 1.2 || this.t > w.maxT) { this._chaseCool = 10 + this.random() * 10; this.facing = 0; this._set('stand'); return; }
      w.tx = c.x;
    }
    const margin = m.width * 0.5;
    const tx = clamp(w.tx, s.x1 + margin, s.x2 - margin);
    const dx = tx - this.pos.x, speed = (w.chase ? 125 : 72) * m.scale;
    const stop = w.chase ? m.width * 0.35 : 2;
    if (Math.abs(dx) <= stop || this.t > w.maxT) {
      this.facing = 0;
      if (w.chase) {
        this._chaseCool = 8 + this.random() * 8;
        this._playCool = 0; // arrivata sotto il cursore: prova subito ad afferrarlo
        this._set('stand');
      } else if (w.then === 'peek') this._enterPeek(w.edge);
      else if (w.then === 'alarm') { this._set('stand'); }
      else this._set('stand');
      return;
    }
    this.facing = Math.sign(dx);
    this.pos.x += Math.sign(dx) * Math.min(Math.abs(dx), speed * dt);
  }

  _hop(height) {
    const T = Math.sqrt((8 * height) / G);
    this.jump = { x0: this.pos.x, y0: this.pos.y, vx: 0, vy: -0.5 * G * T, T, target: { x: this.pos.x, y: this.pos.y, surf: this.surf } };
    this._then = 'stand';
    this._set('prep');
  }

  _jumpTo(target, then = 'stand') {
    if (!target) return;
    const dx = target.x - this.pos.x, dy = target.y - this.pos.y;
    const T = clamp(0.5 + Math.hypot(dx, dy) / 1600, 0.55, 1.05);
    this.jump = { x0: this.pos.x, y0: this.pos.y, vx: dx / T, vy: dy / T - 0.5 * G * T, T, target };
    this._then = then;
    this.facing = Math.abs(dx) > 30 ? Math.sign(dx) * 0.8 : 0;
    this._set('prep');
  }

  _jumpStep(dt, world) {
    const j = this.jump, t = Math.min(this.t, j.T);
    this.pos = { x: j.x0 + j.vx * t, y: j.y0 + j.vy * t + 0.5 * G * t * t };
    if (this.t < j.T) return;
    // all'arrivo la superficie potrebbe essere cambiata (finestra spostata o chiusa durante il salto)
    const tg = j.target.surf;
    const s = tg.kind === 'window'
      ? world.surfaces.find((o) => o.winId === tg.winId && this.pos.x >= o.x1 && this.pos.x <= o.x2 && Math.abs(o.y - this.pos.y) < 60)
      : surfaceAt(world.surfaces, this.pos.x, this.pos.y, 2, (o) => o.kind === 'floor');
    if (s) { this.pos.y = s.y; this._land(s, 600); }
    else { this.vel = { x: j.vx * 0.3, y: 0 }; this._then = null; this._set('fall'); }
  }

  // --------------------------------------------------- ritirata al bordo dello schermo
  _tuck(world) {
    this._wantTuck = false;
    if (this.surf.kind !== 'floor') { this._jumpTo(this._floorBelow(world), 'stand'); this._wantTuck = true; return true; }
    const d = world.displays.find((o) => o.id === this.surf.display) || displayAt(world.displays, this.pos.x, this.pos.y);
    const edges = outerEdges(world.displays, d);
    if (!edges.length) return false;
    edges.sort((a, b) => Math.abs(a.x - this.pos.x) - Math.abs(b.x - this.pos.x));
    const e = edges[0];
    this._walkTo(e.x - e.side * this.metrics.width * 0.5, { then: 'peek' });
    this.walk.edge = e;
    this.walk.tx = e.x - e.side * this.metrics.width * 0.5;
    if (this.random() < 0.6) this._say('tuck');
    return true;
  }

  _enterPeek(edge) {
    this.peek = { side: edge.side, edgeX: edge.x, x: edge.x + edge.side * this.metrics.width * 0.15 };
    this.facing = -edge.side * 0.35;
    this._set('peek');
  }

  _peekStep(dt, world) {
    const p = this.peek, c = world.cursor, m = this.metrics;
    this.pos.x = damp(this.pos.x, p.x, 3, dt);
    if (this.surf) this.pos.y = this.surf.y;
    // il cursore che si avvicina la fa tornare
    if (c && c.idle < 0.8 && Math.abs(c.x - p.edgeX) < m.width * 1.4 && c.y > this.pos.y - m.height * 1.1 && c.y < this.pos.y + 30 && this.t > 1.5) this._unpeek();
  }

  _unpeek() {
    const p = this.peek;
    this.lastInteraction = this.now;
    this._walkTo(p.edgeX - p.side * this.metrics.width * 1.6);
    this._say('wake');
  }

  _alarmStep(dt) {
    const a = this.alarmInfo;
    this.pos.y = damp(this.pos.y, this.surf.y, 14, dt);
    a.repeat -= dt; a.say -= dt;
    if (a.repeat <= 0) { a.repeat = 3.4; this._emit({ type: 'gesture', clip: 'alarm' }); }
    if (a.say <= 0) { a.say = 7; this._say(null, L.alarmLine(a.label, new Date(this.now))); }
    if (this.t > ALARM_TIMEOUT) this._stopAlarm();
  }

  /** Stato da salvare (posizione dei piedi). */
  snapshot() { return { x: Math.round(this.pos.x), y: Math.round(this.state === 'sit' && this.surf ? this.surf.y : this.pos.y) }; }
}

module.exports = { MateBrain, DEFAULT_BEHAVIOR, G };
