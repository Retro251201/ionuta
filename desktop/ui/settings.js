// Pagina Impostazioni e sveglie dell'app desktop. Parla solo con il processo principale (window.dcDesktop):
// legge le impostazioni, invia le modifiche (validate di nuovo dal processo principale) e si aggiorna.
'use strict';
(function () {
  const D = window.dcDesktop;
  const $ = (s) => document.querySelector(s);
  const DAYS = [[1, 'L'], [2, 'M'], [3, 'M'], [4, 'G'], [5, 'V'], [6, 'S'], [0, 'D']];
  const DAY_NAMES = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  let S = null, info = null;
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); }
    for (const k of kids) e.append(k);
    return e;
  };
  const save = async (patch) => { S = await D.setSettings(patch); render(); };

  // ---- schede
  const show = (tab) => {
    document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    document.querySelectorAll('section').forEach((s) => s.classList.toggle('on', s.dataset.pane === tab));
  };
  document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  if (location.hash) show(location.hash.slice(1));

  const modelName = (id) => (id ? ((info.models.find((m) => m.id === id) || {}).name || id) : 'Il tuo personaggio (Studio)');
  const modelOptions = (sel) => [el('option', { value: '', selected: !sel }, 'Il tuo personaggio (Studio)'), ...info.models.map((m) => el('option', { value: m.id, selected: m.id === sel }, m.name + (m.desc ? ' — ' + m.desc : '')))];

  function renderMates() {
    const box = $('#mates');
    box.replaceChildren();
    S.mates.forEach((m, i) => {
      const pct = el('span', {}, Math.round(m.scale * 100) + '%');
      const range = el('input', { type: 'range', min: 50, max: 200, step: 5, value: Math.round(m.scale * 100), 'aria-label': 'Grandezza' });
      range.addEventListener('input', () => { pct.textContent = range.value + '%'; });
      range.addEventListener('change', () => save({ mates: S.mates.map((c) => (c.id === m.id ? { ...c, scale: range.value / 100 } : c)) }));
      const sel = el('select', { 'aria-label': 'Modello' }, ...modelOptions(m.model));
      sel.addEventListener('change', () => save({ mates: S.mates.map((c) => (c.id === m.id ? { ...c, model: sel.value || null } : c)) }));
      const rm = el('button', { class: 'danger', disabled: S.mates.length <= 1, title: 'Togli dal desktop' }, 'Togli');
      rm.addEventListener('click', () => save({ mates: S.mates.filter((c) => c.id !== m.id) }));
      box.append(el('div', { class: 'card mate' },
        el('div', { class: 'name' }, `${i + 1}. ${modelName(m.model)}`), rm,
        el('div', { class: 'ctl' }, sel, el('span', { class: 'hint small' }, 'Grandezza'), range, pct)));
    });
    $('#add').disabled = S.mates.length >= info.maxMates;
  }

  function renderBehavior() {
    document.querySelectorAll('[data-b]').forEach((i) => { if (i.type === 'checkbox') i.checked = !!S.behavior[i.dataset.b]; else if (document.activeElement !== i) i.value = S.behavior[i.dataset.b]; });
    if (!info.windowsSupported) $('#winNote').textContent = 'Su questo sistema le finestre non sono disponibili: si siede sulla barra delle applicazioni.';
  }

  const dayText = (a) => (!a.days.length ? 'una volta' : a.days.length === 7 ? 'tutti i giorni' : [1, 2, 3, 4, 5].every((d) => a.days.includes(d)) && a.days.length === 5 ? 'lun–ven' : a.days.map((d) => DAY_NAMES[d]).join(', '));
  function nextText(a) {
    if (!a.enabled) return 'disattivata';
    const [h, m] = a.time.split(':').map(Number), now = new Date();
    for (let k = 0; k < 8; k++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k, h, m);
      if (d <= now) continue;
      if (!a.days.length || a.days.includes(d.getDay())) return 'prossima: ' + (k === 0 ? 'oggi' : k === 1 ? 'domani' : DAY_NAMES[d.getDay()]) + ' alle ' + a.time;
    }
    return '';
  }

  function renderAlarms() {
    const box = $('#alarms');
    box.replaceChildren();
    if (!S.alarms.length) box.append(el('div', { class: 'empty' }, 'Nessuna sveglia. Aggiungine una qui sotto.'));
    for (const a of S.alarms) {
      const on = el('input', { type: 'checkbox', checked: a.enabled, 'aria-label': 'Attiva' });
      on.addEventListener('change', () => save({ alarms: S.alarms.map((x) => (x.id === a.id ? { ...x, enabled: on.checked, lastFired: null } : x)) }));
      const del = el('button', { class: 'danger' }, 'Elimina');
      del.addEventListener('click', () => save({ alarms: S.alarms.filter((x) => x.id !== a.id) }));
      box.append(el('div', { class: 'card alarm' + (a.enabled ? '' : ' off') }, on, el('span', { class: 'time' }, a.time), el('span', { class: 'label' }, a.label || '—', el('span', { class: 'hint small' }, ' · ' + dayText(a))), del, el('div', { class: 'when' }, nextText(a))));
    }
  }

  function renderPairs() {
    const box = $('#pairsInfo');
    box.replaceChildren(el('b', {}, 'Coppie speciali'), el('br'));
    for (const p of info.pairs || []) box.append(el('div', {}, `${modelName(p.a)} + ${modelName(p.b)}: ${p.name}`));
    box.append(el('div', { class: 'hint small' }, 'Le altre coppie si salutano, fanno «peace» o ballano insieme.'));
  }

  function render() { renderMates(); renderBehavior(); renderAlarms(); }

  // ---- controlli fissi
  document.querySelectorAll('[data-b]').forEach((i) => i.addEventListener('change', () => save({ behavior: { [i.dataset.b]: i.type === 'checkbox' ? i.checked : Number(i.value) } })));
  $('#add').addEventListener('click', () => {
    if (S.mates.length >= info.maxMates) return;
    let n = 1; while (S.mates.some((m) => m.id === 'm' + n)) n++;
    save({ mates: [...S.mates, { id: 'm' + n, model: $('#addModel').value || null, scale: 1, x: null, y: null }] });
  });
  const days = new Set([1, 2, 3, 4, 5]);
  for (const [d, t] of DAYS) {
    const b = el('button', { type: 'button', class: days.has(d) ? 'on' : '', title: DAY_NAMES[d] }, t);
    b.addEventListener('click', () => { if (days.has(d)) days.delete(d); else days.add(d); b.classList.toggle('on', days.has(d)); });
    $('#aDays').append(b);
  }
  $('#aAdd').addEventListener('click', () => {
    const time = $('#aTime').value;
    if (!/^\d\d:\d\d$/.test(time)) return;
    save({ alarms: [...S.alarms, { id: 'a' + Date.now().toString(36), time, label: $('#aLabel').value.trim(), days: [...days], enabled: true }] });
    $('#aLabel').value = '';
  });
  $('#aTest').addEventListener('click', () => D.testAlarm());
  $('#aStop').addEventListener('click', () => D.dismissAlarm());

  D.on((m) => { if (m && m.type === 'settings') { S = m.settings; render(); } else if (m && m.type === 'tab') show(m.tab); });
  D.getSettings().then((r) => {
    S = r.settings; info = r;
    $('#max').textContent = r.maxMates;
    $('#addModel').replaceChildren(...info.models.map((m, i) => el('option', { value: m.id, selected: i === 1 }, m.name)));
    renderPairs();
    render();
    window.__dcSettings = { ready: true };
  });
})();
