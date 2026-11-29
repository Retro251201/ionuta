# App desktop (Electron) — vita sul desktop

Versione dell'app: **1.1.0** (`desktop/package.json`). Installer Windows costruito e provato da GitHub Actions
(`.github/workflows/installer.yml`) e pubblicato nelle Releases a ogni tag `v*`.

## Cosa fa (funzioni in stile Desktop Mate)

| Funzione | Come |
|---|---|
| Si siede sopra le finestre | Trascinala sopra una finestra e lasciala: cade e atterra sul bordo superiore (spesso si siede a gambe penzoloni). Da sola salta da una finestra all'altra. Se sposti la finestra la segue; se la chiudi, la riduci a icona o un'altra finestra copre il punto dove sta, cade. Solo Windows |
| Fisica | Gravità, lanci (la velocità del trascinamento diventa quella del lancio), rimbalzo sui lati dello schermo, atterraggio accovacciato |
| Gioca con il cursore | Lo guarda ovunque sullo schermo; se lo muovi alla sua altezza lo rincorre; se è appena sopra la testa prova ad afferrarlo (a volte con un saltello) |
| Interazioni | Clic: reazione e frase (spesso ti dice l'ora). Cursore avanti e indietro sulla testa: **carezza** (occhi chiusi felici). Tasto destro: menu. Doppio clic: Studio. Ctrl + rotellina: grandezza |
| Sveglie | Impostazioni → Sveglie: ora, promemoria, giorni (vuoto = una volta). All'ora giusta compare (anche se nascosta), alza le braccia, ripete il promemoria, suona (suono generato, nessun file) e mostra una notifica di Windows. Si spegne toccandola o dal menu; «Posticipa di 5 minuti». Smette da sola dopo 2 minuti |
| Ora | Al tocco (opzione) e allo scoccare di ogni ora (opzione) |
| Più personaggi | Fino a 4 insieme, ognuno con il proprio modello e la propria grandezza (menu → Aggiungi un personaggio, o Impostazioni) |
| Azioni di coppia | Due personaggi liberi sullo stesso bordo, a 60–420 px, si girano l'uno verso l'altra e fanno qualcosa in sincrono. Coppie speciali: Nyan + Shino (ballo), Vivi + Victoria (peace), Vita + Darkness (posa «spara»), Fumi + Aoi (ballo lento); le altre si salutano, fanno peace, ballano o si inchinano |
| Grandezza | 50–200 % per personaggio |
| Si ritira al bordo | Dopo N minuti (predefinito 10) senza interazioni cammina fino al bordo esterno dello schermo e sbircia; torna quando avvicini il cursore o la tocchi. Anche a comando dal menu |

Escluso di proposito: sincronizzazione con Mahjong Soul (gioco e DLC proprietari, nessuna interfaccia pubblica) e
voci registrate (su richiesta dell'utente).

## Architettura

```
desktop/main.js        processo principale: finestre dei personaggi, ciclo del comportamento (16–40 ms), menu, tray, IPC,
                       sveglie, coppie, impostazioni; protocollo app:// (extension/ e, sotto /desk/, desktop/ui/)
desktop/lib/brain.js   MateBrain: macchina a stati di un personaggio (fall, land, stand, walk, sit, prep, jump, held,
                       peek, perform, alarm). pos = punto dei piedi in DIP; postura e direzione per il renderer
desktop/lib/geometry.js superfici: pavimento (fondo dell'area di lavoro di ogni schermo) e tratti VISIBILI dei bordi
                       superiori delle finestre (z-order), atterraggio, bordi esterni
desktop/lib/winenum.js finestre di Windows con koffi (EnumWindows, DwmGetWindowAttribute: bordi reali e finestre
                       "cloaked", IsIconic, stili tool/noactivate, classi di sistema escluse). Altrove: null
desktop/lib/alarms.js · settings.js · pairs.js · lines.js   logica pura (sveglie, impostazioni validate, coppie, frasi)
desktop/ui/            pagina Impostazioni e sveglie (CSP restrittiva, parla solo con window.dcDesktop)
extension/src/companion/companion.js   il "corpo": in modalità desktop riceve postura/direzione/gesti/frasi/sveglia e
                       invia ancoraggi (piedi, seduta, cima della testa, larghezza), tocco, carezza, trascinamento, menu
extension/src/engine3d/anim/clips.js   clip native: walk, sit, fall, held, air, crouch, peek_l/peek_r, reach, pat, alarm
```

Ogni personaggio è una finestra trasparente 340×600 × grandezza, che ignora il mouse (inoltro dei movimenti) tranne
sopra la sagoma. La finestra si posiziona come `piedi − ancoraggio dei piedi`; da seduta i piedi stanno
`sitDrop = piedi − seduta` pixel sotto il bordo. Le coordinate delle finestre di Windows (pixel fisici) passano in DIP
con `screen.screenToDipRect`. Impostazioni in `%APPDATA%/Desktop Companion/desktop-settings.json` (migrazione
automatica della posizione dalla 1.0.x).

## Prove

| Prova | Dove | Cosa |
|---|---|---|
| `npm test` (`tools/tests/desktop-life.test.mjs`) | ovunque | geometria, cadute, lanci, salti, sedersi e seguire le finestre, inseguimento, ritirata al bordo, sveglie, impostazioni, coppie, 15 minuti di vita autonoma senza uscire dallo schermo |
| `npm run qa:desktop` | Chrome headless | renderer in modalità desktop con un finto `dcDesktop`: ancoraggi, posture → clip, seduta, camminata in controfase, direzione, gesti, tocco/trascinamento/carezza/menu/rotellina, sveglia, grandezza 200 %; foglio `docs/screenshots/60_desktop_life.jpg` |
| `node tools/desktop/smoke.mjs` | Windows in CI (anche Linux con le librerie GTK) | Electron reale: atterraggio, trascinamento, Studio, **seduta su una finestra vera, la segue, cade quando è ridotta a icona**, impostazioni, sveglia, secondo personaggio. In CI gira due volte: app di sviluppo e app pacchettizzata (`DC_APP`) |
