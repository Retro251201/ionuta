// Prepara la cartella dell'app desktop da pacchettizzare: desktop/ (processo principale, logica del comportamento,
// pagina delle impostazioni) + extension/ (motore 3D, modelli, animazioni, foto) + koffi (elenco delle finestre di
// Windows) con il solo modulo nativo della piattaforma installata. Usato dall'installer (electron-builder) e dal
// pacchetto portatile (build.mjs).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const STAGE = path.join(root, 'dist/.stage');

export function stageApp() {
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });
  for (const f of ['main.js', 'preload.js', 'package.json']) fs.copyFileSync(path.join(root, 'desktop', f), path.join(STAGE, f));
  for (const d of ['lib', 'ui']) fs.cpSync(path.join(root, 'desktop', d), path.join(STAGE, d), { recursive: true });
  fs.cpSync(path.join(root, 'extension'), path.join(STAGE, 'extension'), { recursive: true });
  // koffi: pacchetto JS + moduli nativi presenti (npm installa solo quello della piattaforma corrente)
  const nm = path.join(root, 'node_modules');
  fs.cpSync(path.join(nm, 'koffi'), path.join(STAGE, 'node_modules/koffi'), { recursive: true });
  const scope = path.join(nm, '@koromix');
  if (fs.existsSync(scope)) for (const d of fs.readdirSync(scope)) if (d.startsWith('koffi-')) fs.cpSync(path.join(scope, d), path.join(STAGE, 'node_modules/@koromix', d), { recursive: true });
  return STAGE;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('app pronta in', path.relative(root, stageApp()));
