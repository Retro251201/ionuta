// Companion 3D incorporabile (pagina trasparente). Usata come overlay nelle pagine web (iframe dal content script),
// come anteprima nel popup e come personaggio dell'app desktop (Electron, una finestra trasparente per personaggio).
// Carica il personaggio salvato (modello, volto, outfit), riproduce un'attesa e ogni tanto una posa; un clic avvia
// una reazione. Comunica con chi la ospita via postMessage (pagine web) o tramite window.dcDesktop (app desktop).
//
// Nell'app desktop il comportamento è deciso dal processo principale (desktop/lib/brain.js): questa pagina riceve
// postura (in piedi, cammina, seduta, cade, in volo, presa in braccio, sbircia…), direzione, gesti e frasi, e segnala
// gli ancoraggi della figura (piedi, seduta, cima della testa), i tocchi, le carezze sulla testa e i trascinamenti.
import { CharacterEngine } from '../engine3d/core/character-engine.js';
import { loadCharacter } from '../engine3d/save/character-store.js';
import { MODEL_BY_ID } from '../engine3d/core/character-def.js';
import { NOT_RANDOM } from '../engine3d/anim/clips.js';
import { THREE } from '../engine3d/lib.js';

const DC = globalThis.DC;
const inExtension = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
const params = new URLSearchParams(location.search);
const $ = (s) => document.querySelector(s);

function resolveHead(h) {
  const e = DC.headById(h.photoId);
  if (!e) return null;
  return { id: e.id, w: e.w, h: e.h, anchorX: e.anchorX, anchorY: e.anchorY, faceW: e.faceW, skin: e.skin, url: inExtension ? DC.headUrl(e) : (e.dataUrl || new URL('../../' + e.file, location.href).href) };
}

let bubbleTimer = null;
function say(text, ms = 4200) {
  const b = $('#bubble');
  if (!b || !text) return;
  b.textContent = text; b.classList.add('show');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => b.classList.remove('show'), ms);
}

/** Posture del comportamento desktop → clip di fondo. Le altre posture sono già id di clip (balli di coppia). */
const POSTURE_CLIP = { stand: 'idle', walk: 'walk', sit: 'sit', fall: 'fall', air: 'air', crouch: 'crouch', held: 'held', peek_l: 'peek_l', peek_r: 'peek_r' };
const QUICK = new Set(['walk', 'fall', 'air', 'crouch', 'held']); // transizioni rapide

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
    stop() { clearInterval(timer); timer = null; },
    get on() { return !!timer; }
  };
}

const state = (window.__dcCompanion = { ready: false, mode: 'loading', engine: null, posture: null, facing: 0, anchors: null, events: [] });

async function boot() {
  const { def } = await loadCharacter();
  // app desktop: un personaggio aggiuntivo può usare un altro modello (stesso volto e vestiti dello Studio)
  const override = params.get('model');
  if (override && MODEL_BY_ID[override]) def.model = override;
  const embed = params.get('embed') === '1';      // overlay trascinabile nelle pagine
  const stat = params.get('static') === '1';       // anteprima statica (popup)
  const quality = params.get('q') || 'medium';
  const D = globalThis.dcDesktop;
  let engine = null;
  try {
    // nelle pagine l'orbita con il mouse è disattivata: il trascinamento sposta il personaggio
    engine = new CharacterEngine($('#view'), { quality, transparent: true, autoPause: !D, interactive: !embed && !stat, resolveHead });
    await engine.load(def);
    state.engine = engine; state.mode = '3d';
    document.body.dataset.mode = '3d';
    engine.camera.frame(params.get('frame') || 'full', { animate: false, lift: engine.groundOffsetValue() });

    // più vita: transizioni morbide e sguardo che segue il cursore anche quando l'orbita è disattivata
    engine.anim.fade = 0.55;
    const cvv = engine.render.canvas;
    addEventListener('pointermove', (e) => { try { engine.look.pointer(e, cvv); } catch (_) {} }, { passive: true });

    const gestures = engine.anim.list().filter((c) => !c.loop && !NOT_RANDOM.has(c.category)).map((c) => c.id);
    let lastGesture = -1;
    const playRandom = () => {
      if (!gestures.length) return;
      let i = Math.floor(Math.random() * gestures.length);
      if (gestures.length > 1 && i === lastGesture) i = (i + 1) % gestures.length; // mai la stessa due volte di fila
      lastGesture = i;
      engine.anim.play(gestures[i]);
    };
    // pianificatore morbido: una posa ogni 7–13 s, non a cadenza fissa (più naturale, meno meccanico)
    const schedule = () => setTimeout(() => { if (!document.hidden) playRandom(); schedule(); }, 7000 + Math.random() * 6000);

    // hit-test della sagoma: la pagina ospite chiede se il cursore è sul personaggio (coordinate normalizzate)
    const ray = new THREE.Raycaster();
    const hitAt = (nx, ny) => { ray.setFromCamera({ x: nx, y: ny }, engine.render.camera); const h = ray.intersectObject(engine.avatar.root, true); return h.length ? h[0] : null; };
    const isOver = (nx, ny) => !!hitAt(nx, ny);
    window.addEventListener('message', (e) => { const m = e.data; if (m && m.type === 'dc-hit') parent.postMessage({ type: 'dc-hit-res', over: isOver(m.nx, m.ny) }, '*'); });

    // chi ospita il personaggio: app desktop (Electron, finestra trasparente) o pagina web (iframe)
    let lastSX = 0, lastSY = 0;
    const host = D ? {
      over: (on) => D.setInteractive(on),
      dragStart: (e) => { lastSX = e.screenX; lastSY = e.screenY; D.setInteractive(true); D.dragStart(); },
      dragMove: (e) => { D.moveBy(e.screenX - lastSX, e.screenY - lastSY); lastSX = e.screenX; lastSY = e.screenY; },
      dragEnd: () => D.dragEnd()
    } : {
      over: (on) => parent.postMessage({ type: 'dc-hit-res', over: on }, '*'),
      dragStart: () => parent.postMessage({ type: 'dc-drag-start' }, '*'),
      dragMove: (e) => parent.postMessage({ type: 'dc-drag-move', dx: e.movementX, dy: e.movementY }, '*'),
      dragEnd: () => parent.postMessage({ type: 'dc-drag-end' }, '*')
    };

    if (D) setupDesktop(engine, D, { playRandom, hitAt });

    if (embed) {
      // trascinamento: cattura il puntatore e invia gli spostamenti a chi ospita; un tocco senza spostamento è una
      // reazione. Il trascinamento comincia solo dopo qualche pixel (così un clic resta un clic).
      const cv = engine.render.canvas;
      let drag = null;
      cv.style.cursor = 'grab';
      const norm = (e) => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)]; };
      // mentre l'overlay è interattivo, segnala a chi ospita quando il cursore esce dalla sagoma (per ridare i clic)
      cv.addEventListener('pointermove', (e) => { if (!drag) host.over(isOver(...norm(e))); });
      cv.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        drag = { id: e.pointerId, x: e.screenX, y: e.screenY, started: false };
        try { cv.setPointerCapture(e.pointerId); } catch (_) {}
        cv.style.cursor = 'grabbing';
      });
      cv.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (!drag.started) {
          if (Math.abs(e.screenX - drag.x) + Math.abs(e.screenY - drag.y) < 4) return;
          drag.started = true;
          host.dragStart({ screenX: drag.x, screenY: drag.y });
        }
        host.dragMove(e);
      });
      const endDrag = () => {
        if (!drag) return;
        try { cv.releasePointerCapture(drag.id); } catch (_) {}
        const started = drag.started;
        drag = null; cv.style.cursor = 'grab';
        if (started) host.dragEnd();
        else if (D) D.input('tap');                                    // il comportamento decide la reazione
        else { playRandom(); if (DC.line) say(DC.line('idle')); }      // tocco senza trascinamento = reazione
      };
      cv.addEventListener('pointerup', endDrag);
      cv.addEventListener('pointercancel', endDrag);
      if (!D) schedule();
    } else if (!stat) {
      engine.render.canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) { playRandom(); if (DC.line) say(DC.line('idle')); } });
      schedule();
    }

    // comandi da chi ospita (content script / popup) e dal service worker
    const onMsg = (msg) => {
      if (!msg) return;
      try {
        if (msg.type === 'summon' || msg.type === 'greet') engine.anim.play('vrma_greet');
        else if (msg.type === 'pose') playRandom();
        if (msg.text) say(msg.text);
      } catch (e) {}
    };
    window.addEventListener('message', (e) => onMsg(e.data));
    if (inExtension && chrome.runtime.onMessage) {
      const MINE = new Set(['summon', 'say', 'speak', 'greet', 'pose']);
      chrome.runtime.onMessage.addListener((msg, _s, send) => { if (msg && MINE.has(msg.type)) { onMsg(msg); send && send({ ok: true }); } return false; });
    }
  } catch (e) {
    console.warn('[DC] companion 3D non disponibile', e);
    state.mode = 'error'; state.error = String((e && e.message) || e);
    document.body.dataset.mode = 'error';
    if (D && D.anchors) D.anchors(null, {}); // la finestra si mostra comunque (con il messaggio)
  }
  state.ready = true;
}

/** App desktop: postura e direzione dal comportamento, ancoraggi, carezze, rotellina, menu, sveglia. */
function setupDesktop(engine, D, { playRandom, hitAt }) {
  const cv = engine.render.canvas, root = engine.avatar.root, cam = engine.render.camera;
  const baseRot = root.rotation.y;
  let facing = 0, facingNow = 0, posture = 'stand';
  const chime = makeChime();

  // ancoraggi della figura nella finestra (pixel CSS): piedi, punto di seduta (sotto il bacino), cima della testa
  const v = new THREE.Vector3();
  const proj = (x, y, z) => { v.set(x, y, z).project(cam); const r = cv.getBoundingClientRect(); return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height }; };
  const measure = () => {
    engine.camera.frame('full', { animate: false, lift: engine.groundOffsetValue() });
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const lift = root.position.y, m = engine.avatar.metrics;
    const top = Math.max(m.height || 0, m.headY + 0.12) + lift;
    const feet = proj(0, 0, 0), seat = proj(0, m.hipsY + lift - 0.07, 0), head = proj(0, top, 0);
    const w = proj(0.26, m.hipsY + lift, 0).x - proj(-0.26, m.hipsY + lift, 0).x;
    const a = { feet, seat, top: head.y, width: Math.abs(w) };
    state.anchors = a;
    D.anchors(a, { model: engine.model });
  };
  measure();
  engine.render.on('resize', () => requestAnimationFrame(measure));

  // direzione: il corpo ruota di tre quarti verso dove va (facing ±1 → 65°), con un giro morbido
  engine.render.onUpdate((dt) => {
    facingNow += (facing - facingNow) * (1 - Math.exp(-7 * dt));
    root.rotation.y = baseRot + facingNow * 65 * Math.PI / 180;
  });

  const setPosture = (p, f) => {
    facing = Number.isFinite(f) ? Math.max(-1, Math.min(1, f)) : 0;
    if (p === posture && state.posture) return;
    posture = p; state.posture = p; state.facing = facing;
    const clip = POSTURE_CLIP[p] || p;
    const fade = QUICK.has(clip) || QUICK.has(engine.anim.base) ? 0.22 : 0.45;
    // tornando in piedi un gesto appena partito (reazione a un tocco) continua; ogni altra postura lo interrompe
    if (clip === 'idle') engine.anim.setBase('idle', { fade });
    else engine.anim.play(clip, { fade });
    // con il busto girato o in volo lo sguardo verso il cursore si attenua
    engine.look.strength = clip === 'idle' || clip === 'sit' ? 1 : 0.45;
  };
  state.setPosture = setPosture;

  let exprTimer = null;
  D.on((m) => {
    if (!m) return;
    state.events.push(m.type); if (state.events.length > 50) state.events.shift();
    if (m.type === 'reload') location.reload();
    else if (m.type === 'posture') setPosture(m.posture, m.facing);
    else if (m.type === 'gesture') { if (posture === 'stand') { if (m.clip === 'random') playRandom(); else engine.anim.play(m.clip); } }
    else if (m.type === 'say') say(m.text);
    else if (m.type === 'react') { engine.anim.setExpression(m.expr || 'happy', 0.9); clearTimeout(exprTimer); exprTimer = setTimeout(() => engine.anim.setExpression(null), 1800); }
    else if (m.type === 'alarm') { if (m.on) { if (m.sound !== false) chime.start(); say(m.label ? '⏰ ' + m.label : '⏰ Sveglia!', 6000); } else chime.stop(); state.alarm = !!m.on; }
    else if (m.type === 'cursor') { const r = cv.getBoundingClientRect(); engine.look.lookAt((m.x / r.width) * 2 - 1, -((m.y / r.height) * 2 - 1) + 0.45); }
  });

  // carezza: il cursore che passa avanti e indietro sulla testa (senza premere) per un po'
  const neck = new THREE.Vector3();
  let pat = { dist: 0, since: 0, cool: 0, lx: null, ly: null };
  cv.addEventListener('pointermove', (e) => {
    if (e.buttons) { pat.lx = null; return; }
    const now = performance.now();
    const r = cv.getBoundingClientRect();
    const hit = hitAt(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    engine.avatar.bones.neck.getWorldPosition(neck);
    if (!hit || hit.point.y < neck.y) { pat.lx = null; pat.dist = 0; return; }
    if (pat.lx !== null) {
      if (now - pat.since > 1600) { pat.dist = 0; pat.since = now; }
      pat.dist += Math.hypot(e.clientX - pat.lx, e.clientY - pat.ly);
    } else pat.since = now;
    pat.lx = e.clientX; pat.ly = e.clientY;
    if (pat.dist > 150 && now > pat.cool) { pat.cool = now + 3500; pat.dist = 0; D.input('pat'); }
  });
  cv.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); D.input('wheel', e.deltaY); } }, { passive: false });
  // doppio clic: Studio · tasto destro: menu del personaggio
  cv.addEventListener('dblclick', () => D.openStudio());
  cv.addEventListener('contextmenu', (e) => { e.preventDefault(); D.menu(); });
  setPosture('stand', 0);
}

boot().catch((e) => { console.error('[DC] avvio companion', e); state.mode = 'error'; state.ready = true; document.body.dataset.mode = 'error'; });
