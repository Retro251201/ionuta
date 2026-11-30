// Frasi del personaggio sul desktop (italiano). Logica pura.
'use strict';

const LINES = {
  tap: ['Ehi! ✨', 'Mi hai chiamata?', 'Sono qui!', 'Hihi, che c\'è?', 'Lavoriamo insieme? 💪', 'Ricordati di bere un po\' d\'acqua 💧', 'Fai una pausa ogni tanto, eh!', 'Ti tengo compagnia ☺️'],
  pat: ['Ehehe~ 💕', 'Mmh, che bello…', 'Ancora! 🥰', 'Così mi fai arrossire…', 'Le carezze sono le mie preferite!'],
  fall: ['Waaah!', 'Aiutoooo!', 'Nooo!'],
  land: ['Atterraggio perfetto!', 'Tutto a posto! 😅', 'Ahia…', 'Fiuu, ce l\'ho fatta!'],
  held: ['Ehi, mettimi giù!', 'Si vola! ✈️', 'Wiii!', 'Dove andiamo?'],
  chase: ['Ti prendo! 🐾', 'Aspetta, cursore!', 'Non scappare!'],
  reach: ['Preso! …quasi.', 'Ce l\'ho quasi!', 'Hop!', 'Ancora un po\'!'],
  sit: ['Mi siedo un attimo qui.', 'Che bella vista da quassù!', 'Comoda questa finestra ☺️', 'Ti guardo lavorare~'],
  wake: ['Eccomi! 👋', 'Mi hai trovata!', 'Sono tornata!', 'Mmh… cinque minuti ancora… 😪', 'Buongiorno! ☀️'],
  back: ['Bentornato! 👋', 'Eccoti! Mi ero addormentata… 😊', 'Bentornato, ti aspettavo! 💕'],
  dizzy: ['Mi gira la testa… @_@', 'Uuuh… tutto gira… 😵‍💫', 'Non scuotermi così! 😵'],
  newWindow: ['Oh, una finestra nuova! ✨', 'Arrivo! 🏃‍♀️', 'Mi siedo qui sopra!', 'Vediamo cosa apri~'],
  tuck: ['Mi metto qui in un angolino…', 'Ti aspetto qui di lato 💤']
};

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function pick(key, random = Math.random) {
  const list = LINES[key] || LINES.tap;
  return list[Math.floor(random() * list.length) % list.length];
}

const timeLine = (d) => `Sono le ${hhmm(d)} 🕒`;
const hourlyLine = (d) => `Sono le ${hhmm(d)}! ⏰`;
const alarmLine = (label, d) => (label ? `⏰ ${label}! (${hhmm(d)})` : `⏰ Sveglia! Sono le ${hhmm(d)}!`);

module.exports = { LINES, pick, hhmm, timeLine, hourlyLine, alarmLine };
