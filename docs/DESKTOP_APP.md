# App desktop (Electron) — vita sul desktop

Versione dell'app: **1.3.0** (`desktop/package.json`). Installer Windows costruito e provato da GitHub Actions
(`.github/workflows/installer.yml`) e pubblicato nelle Releases a ogni tag `v*`.

## Cosa fa (funzioni in stile Desktop Mate)

| Funzione | Come |
|---|---|
| Si siede sopra le finestre | Trascinala e lasciala: cade e **si siede** dove atterra (bordo superiore di una finestra o barra delle applicazioni), cosce sul bordo e gambe a penzoloni. Sui bordi vicini alla cima dello schermo, dove non c'è posto per stare in piedi, resta seduta. Da sola salta da una finestra all'altra. Se sposti la finestra la segue; se la chiudi, la riduci a icona o un'altra finestra copre il punto dove sta, cade. Solo Windows |
| Finestre nuove | Quando apri una finestra (o ne ripristini una ridotta a icona), appena smette di muoversi (0,7 s) il personaggio libero più vicino ci salta sopra e si siede sul bordo. Non succede se è in braccio, in volo o con la sveglia, se la finestra è massimizzata o se l'opzione «Va sulle finestre che apri» è spenta |
| Sdraiata e pisolino | Ogni tanto si sdraia sul fianco lungo il bordo; se il cursore resta fermo per 3 minuti (opzione) si addormenta con i «💤»; quando torni si sveglia, si stiracchia sbadigliando e ti dà il bentornato. Anche dal menu: «Sdraiati», «Fai un pisolino», «Svegliati» |
| Capogiro e stiracchiate | Se la scuoti mentre la trascini, atterrando le gira la testa; ogni tanto si stiracchia |
| Fisica | Gravità, lanci (la velocità del trascinamento diventa quella del lancio), rimbalzo sui lati dello schermo, atterraggio accovacciato |
| Gioca con il cursore | Lo guarda ovunque sullo schermo; se lo muovi alla sua altezza lo rincorre; se è appena sopra la testa prova ad afferrarlo (a volte con un saltello) |
| Interazioni | Clic: reazione e frase (spesso ti dice l'ora). Cursore avanti e indietro sulla testa: **carezza** (occhi chiusi felici). Tasto destro: menu. Doppio clic: Studio. Ctrl + rotellina: grandezza |
| Sveglie | Impostazioni → Sveglie: ora, promemoria, giorni (vuoto = una volta). All'ora giusta compare (anche se nascosta), alza le braccia, ripete il promemoria, suona (suono generato, nessun file) e mostra una notifica di Windows. Si spegne toccandola o dal menu; «Posticipa di 5 minuti». Smette da sola dopo 2 minuti |
| Ora | Al tocco (opzione) e allo scoccare di ogni ora (opzione) |
| Più personaggi | Fino a 4 insieme, ognuno con il proprio modello e la propria grandezza (menu → Aggiungi un personaggio, o Impostazioni) |
| Azioni di coppia | Due personaggi liberi sullo stesso bordo, a 60–420 px, si girano l'uno verso l'altra e fanno qualcosa in sincrono. Coppie speciali: Nyan + Shino (ballo), Vivi + Victoria (peace), Vita + Darkness (posa «spara»), Fumi + Aoi (ballo lento); le altre si salutano, fanno peace, ballano o si inchinano |
| Grandezza | 50–200 % per personaggio; alla prima apertura la figura è alta circa il 30 % dello schermo |
| Balli e pose | Tutta la libreria (balli VRMA, pose, saluto, gesti) nel menu «Balli e pose»; da sola ogni tanto balla e fa pose |
| Si ritira al bordo | Dopo N minuti (predefinito 10) senza interazioni cammina fino al bordo esterno dello schermo e sbircia; torna quando avvicini il cursore o la tocchi. Anche a comando dal menu |

Escluso di proposito: sincronizzazione con Mahjong Soul (gioco e DLC proprietari, nessuna interfaccia pubblica) e
voci registrate (su richiesta dell'utente).

## Architettura

```
desktop/main.js        processo principale: un livello trasparente per schermo, ciclo del comportamento (16–33 ms), menu, tray, IPC,
                       sveglie, coppie, impostazioni; protocollo app:// (extension/ e, sotto /desk/, desktop/ui/)
desktop/lib/brain.js   MateBrain: macchina a stati di un personaggio (fall, land, stand, walk, sit, prep, jump, held,
                       peek, perform, alarm). pos = punto dei piedi in DIP; postura e direzione per il renderer
desktop/lib/geometry.js superfici: pavimento (fondo dell'area di lavoro di ogni schermo) e tratti VISIBILI dei bordi
                       superiori delle finestre (z-order), atterraggio, bordi esterni
desktop/lib/winenum-worker.js  thread separato che elenca le finestre (il ciclo non si blocca mai)
desktop/lib/winenum.js finestre di Windows con koffi (EnumWindows, DwmGetWindowAttribute: bordi reali e finestre
                       "cloaked", IsIconic, stili tool/noactivate, classi di sistema escluse). Altrove: null
desktop/lib/new-windows.js  riconosce le finestre appena aperte e ferme
desktop/lib/alarms.js · settings.js · pairs.js · lines.js   logica pura (sveglie, impostazioni validate, coppie, frasi)
desktop/ui/            pagina Impostazioni e sveglie (CSP restrittiva, parla solo con window.dcDesktop)
extension/src/companion/overlay.js     il livello di uno schermo: un motore 3D per personaggio in un riquadro spostato con
                       transform CSS, posizioni interpolate (45 ms) dai campioni del processo principale, trascinamento
                       applicato subito; invia ancoraggi (piedi, seduta, cima della testa, larghezza) e la libreria delle
                       clip, tocco, carezza, trascinamento, menu; fuori schermo il motore si sospende
extension/src/engine3d/anim/clips.js   clip native: walk, sit, fall, held, air, crouch, peek_l/peek_r, reach, pat, alarm
```

Ogni schermo ha un livello trasparente grande quanto lo schermo (1 px più basso, così Windows non lo tratta come
un'app a schermo intero) che ignora il mouse (inoltro dei movimenti) tranne sopra le sagome. Nessuna finestra si
muove: dalla 1.2.0 i personaggi sono riquadri 340×600 × grandezza dentro il livello, posizionati a
`piedi − ancoraggio dei piedi`; da seduta i piedi stanno `sitDrop = piedi − seduta` pixel sotto il bordo. Un
personaggio vicino al bordo di uno schermo viene caricato anche nel livello accanto. La camera del desktop (`desk`)
guarda la figura un po' dall'alto, come chi guarda lo schermo. Le coordinate delle finestre di Windows (pixel fisici) passano in DIP
con `screen.screenToDipRect`. Impostazioni in `%APPDATA%/Desktop Companion/desktop-settings.json` (migrazione
automatica della posizione dalla 1.0.x).

## Prove

| Prova | Dove | Cosa |
|---|---|---|
| `npm test` (`tools/tests/desktop-life.test.mjs`) | ovunque | geometria, cadute, lanci, salti, sedersi e seguire le finestre, inseguimento, ritirata al bordo, sveglie, impostazioni, coppie, 15 minuti di vita autonoma senza uscire dallo schermo |
| `npm run qa:desktop` | Chrome headless | renderer in modalità desktop con un finto `dcDesktop`: ancoraggi, posture → clip, seduta, camminata in controfase, direzione, gesti, tocco/trascinamento/carezza/menu/rotellina, sveglia, grandezza 200 %; foglio `docs/screenshots/60_desktop_life.jpg` |
| `node tools/desktop/smoke.mjs` | Windows in CI (anche Linux con le librerie GTK) | Electron reale: atterraggio, trascinamento, Studio, **seduta su una finestra vera, la segue, cade quando è ridotta a icona**, impostazioni, sveglia, secondo personaggio. In CI gira due volte: app di sviluppo e app pacchettizzata (`DC_APP`) |
