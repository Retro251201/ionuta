// Impostazioni dell'app desktop (personaggi sul desktop, comportamento, sveglie): schema e validazione.
// Il file vive nella cartella dati dell'utente; ogni lettura e ogni modifica passa da normalize (input non fidato).
'use strict';

const { DEFAULT_BEHAVIOR } = require('./brain');
const { normalizeAlarms } = require('./alarms');

const MAX_MATES = 4;
const SCALES = [0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2];
const MODEL_RE = /^[a-z0-9_-]{1,32}$/;

function defaults() {
  return { version: 1, mates: [{ id: 'm1', model: null, scale: 1, x: null, y: null }], behavior: { ...DEFAULT_BEHAVIOR }, alarms: [] };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function normalizeMate(m, i, models) {
  if (!m || typeof m !== 'object') return null;
  const model = typeof m.model === 'string' && MODEL_RE.test(m.model) && (!models || models.includes(m.model)) ? m.model : null;
  const scale = Math.max(0.5, Math.min(2, num(m.scale) || 1));
  const x = num(m.x), y = num(m.y);
  return { id: /^m[0-9]{1,3}$/.test(String(m.id)) ? String(m.id) : 'm' + (i + 1), model, scale: Math.round(scale * 100) / 100, x: x === null ? null : Math.round(x), y: y === null ? null : Math.round(y) };
}

/** @param {string[]=} models  id dei modelli validi (se noti) */
function normalize(input, models) {
  const d = defaults();
  const s = input && typeof input === 'object' ? input : {};
  let mates = (Array.isArray(s.mates) ? s.mates : []).map((m, i) => normalizeMate(m, i, models)).filter(Boolean);
  // id unici, al massimo MAX_MATES, almeno uno
  const seen = new Set();
  mates = mates.filter((m) => !seen.has(m.id) && seen.add(m.id)).slice(0, MAX_MATES);
  if (!mates.length) mates = d.mates;
  const b = { ...d.behavior };
  const ib = s.behavior && typeof s.behavior === 'object' ? s.behavior : {};
  for (const k of Object.keys(b)) {
    if (typeof b[k] === 'boolean' && typeof ib[k] === 'boolean') b[k] = ib[k];
    if (k === 'tuckMinutes' && num(ib[k]) !== null) b[k] = Math.max(1, Math.min(120, Math.round(ib[k])));
  }
  return { version: 1, mates, behavior: b, alarms: normalizeAlarms(s.alarms) };
}

/** Nuovo id libero per un personaggio aggiunto. */
function nextMateId(mates) {
  for (let i = 1; i < 1000; i++) if (!mates.some((m) => m.id === 'm' + i)) return 'm' + i;
  return 'm999';
}

module.exports = { defaults, normalize, normalizeMate, nextMateId, MAX_MATES, SCALES };
