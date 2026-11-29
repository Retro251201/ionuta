// Elenco delle finestre di Windows in un thread separato: l'enumerazione (decine di chiamate di sistema per finestra)
// non blocca mai il ciclo del comportamento e i movimenti dei personaggi.
'use strict';
const { parentPort } = require('worker_threads');
const { createWindowLister } = require('./winenum');

const lister = createWindowLister();
parentPort.postMessage({ type: 'ready', ok: !!lister });
parentPort.on('message', (m) => {
  if (!m || m.type !== 'list') return;
  const t0 = Date.now();
  let list = [];
  try { list = lister ? lister.list(new Set(m.exclude || [])) : []; } catch (e) { list = []; }
  parentPort.postMessage({ type: 'list', seq: m.seq, list, ms: Date.now() - t0 });
});
