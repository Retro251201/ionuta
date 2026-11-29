// Sveglie (logica pura): validazione e calcolo di quelle che devono suonare in un dato minuto.
// Sveglia: {id, time:'HH:MM', label, days:[0..6] (0 = domenica; vuoto = una volta sola), enabled, lastFired}
'use strict';

const MAX_ALARMS = 20;
const pad = (n) => String(n).padStart(2, '0');
/** Chiave del minuto locale (impedisce che una sveglia suoni due volte nello stesso minuto). */
const minuteKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function normalizeAlarm(a, i = 0) {
  if (!a || typeof a !== 'object') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(a.time || ''));
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  const days = Array.isArray(a.days) ? [...new Set(a.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
  return {
    id: /^[\w-]{1,40}$/.test(String(a.id || '')) ? String(a.id) : 'a' + Date.now().toString(36) + i,
    time: `${pad(+m[1])}:${m[2]}`,
    label: String(a.label || '').replace(/[\u0000-\u001f]/g, '').slice(0, 60),
    days,
    enabled: a.enabled !== false,
    lastFired: typeof a.lastFired === 'string' && a.lastFired.length < 32 ? a.lastFired : null
  };
}

function normalizeAlarms(list) {
  return (Array.isArray(list) ? list : []).map(normalizeAlarm).filter(Boolean).slice(0, MAX_ALARMS);
}

/**
 * Sveglie che suonano adesso. Restituisce {due, alarms}: `alarms` è la lista aggiornata (lastFired impostato,
 * sveglie singole disattivate dopo aver suonato).
 */
function dueAlarms(list, now) {
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`, key = minuteKey(now), day = now.getDay();
  const due = [];
  const alarms = list.map((a) => {
    if (!a.enabled || a.time !== hm || a.lastFired === key) return a;
    if (a.days.length && !a.days.includes(day)) return a;
    due.push(a);
    return { ...a, lastFired: key, enabled: a.days.length ? true : false };
  });
  return { due, alarms };
}

/** Prossima volta in cui suonerà (per l'interfaccia), o null se disattivata. */
function nextFire(a, now) {
  if (!a.enabled) return null;
  const [h, m] = a.time.split(':').map(Number);
  for (let k = 0; k < 8; k++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k, h, m, 0, 0);
    const sameMinute = minuteKey(d) === minuteKey(now);
    if (d < now && !sameMinute) continue;                 // già passata
    if (sameMinute && a.lastFired === minuteKey(now)) continue; // ha appena suonato
    if (!a.days.length || a.days.includes(d.getDay())) return d;
  }
  return null;
}

module.exports = { normalizeAlarm, normalizeAlarms, dueAlarms, nextFire, minuteKey, MAX_ALARMS };
