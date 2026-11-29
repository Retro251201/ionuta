// Diagnostica su Windows: (1) l'elenco delle finestre di sistema funziona in node con koffi; (2) l'app Electron parte
// e scrive sul terminale (utile quando l'avvio automatico fallisce senza messaggi).
// Uso: node tools/desktop/win-probe.mjs [--launch]
import { createRequire } from 'module';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { createWindowLister } = require('../../desktop/lib/winenum.js');
const lister = createWindowLister();
if (process.platform === 'win32') {
  if (!lister) { console.error('elenco finestre NON disponibile'); process.exit(1); }
  const list = lister.list();
  console.log(`finestre trovate: ${list.length}`);
  for (const w of list.slice(0, 12)) console.log(`  ${w.id} ${w.x},${w.y} ${w.w}×${w.h}`);
  if (!list.every((w) => [w.x, w.y, w.w, w.h].every(Number.isFinite))) { console.error('rettangoli non validi'); process.exit(1); }
} else console.log('non Windows: elenco finestre disattivato (atteso)', lister === null);

if (process.argv.includes('--launch')) {
  const exe = path.join(root, process.platform === 'win32' ? 'node_modules/electron/dist/electron.exe' : 'node_modules/electron/dist/electron');
  const p = spawn(exe, [path.join(root, 'desktop/main.js'), '--enable-logging', '--v=0'], { env: { ...process.env, DC_NO_TRAY: '1', ELECTRON_ENABLE_LOGGING: '1', ELECTRON_ENABLE_STACK_DUMPING: '1' } });
  p.stdout.on('data', (d) => process.stdout.write('[out] ' + d));
  p.stderr.on('data', (d) => process.stdout.write('[err] ' + d));
  p.on('exit', (c, s) => console.log('electron uscito', c, s));
  setTimeout(() => { console.log('ancora in esecuzione dopo 25 s: avvio riuscito'); p.kill(); process.exit(0); }, 25000);
}
