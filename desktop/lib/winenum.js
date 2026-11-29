// Elenco delle finestre aperte di Windows (in z-order, dalla più in alto) per far sedere il personaggio sui loro
// bordi. Usa le API di sistema (user32/dwmapi) tramite koffi, senza moduli nativi da ricompilare.
// Su altri sistemi, o se koffi non è disponibile, createWindowLister() restituisce null: il personaggio usa
// solo il pavimento (barra delle applicazioni).
'use strict';

const SKIP_CLASSES = new Set([
  'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW', 'NotifyIconOverflowWindow',
  'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TopLevelWindowForOverflowXamlIsland',
  'ForegroundStaging', 'MultitaskingViewFrame', 'TaskListThumbnailWnd', 'Xaml_WindowedPopupClass', 'tooltips_class32'
]);
const GWL_EXSTYLE = -20, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;

function createWindowLister() {
  if (process.platform !== 'win32') return null;
  let koffi;
  try { koffi = require('koffi'); } catch (e) { console.warn('[DC] koffi non disponibile:', e.message); return null; }
  try {
    const user32 = koffi.load('user32.dll'), dwm = koffi.load('dwmapi.dll');
    const RECT = koffi.struct('DC_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    const EnumProc = koffi.proto('__stdcall', 'DC_EnumWindowsProc', 'int', ['void *', 'intptr_t']);
    const EnumWindows = user32.func('__stdcall', 'EnumWindows', 'int', [koffi.pointer(EnumProc), 'intptr_t']);
    const IsWindowVisible = user32.func('__stdcall', 'IsWindowVisible', 'int', ['void *']);
    const IsIconic = user32.func('__stdcall', 'IsIconic', 'int', ['void *']);
    const GetWindowRect = user32.func('__stdcall', 'GetWindowRect', 'int', ['void *', koffi.out(koffi.pointer(RECT))]);
    const GetWindowLongPtrW = user32.func('__stdcall', 'GetWindowLongPtrW', 'intptr_t', ['void *', 'int']);
    const GetClassNameW = user32.func('__stdcall', 'GetClassNameW', 'int', ['void *', koffi.out(koffi.pointer('uint16_t')), 'int']);
    const GetWindowTextLengthW = user32.func('__stdcall', 'GetWindowTextLengthW', 'int', ['void *']);
    const DwmRect = dwm.func('__stdcall', 'DwmGetWindowAttribute', 'int32', ['void *', 'uint32', koffi.out(koffi.pointer(RECT)), 'uint32']);
    const DwmInt = dwm.func('__stdcall', 'DwmGetWindowAttribute', 'int32', ['void *', 'uint32', koffi.out(koffi.pointer('int32')), 'uint32']);
    const RSIZE = koffi.sizeof(RECT);

    const className = (h) => { const buf = new Uint16Array(128); const n = GetClassNameW(h, buf, 128); return n > 0 ? String.fromCharCode(...buf.subarray(0, n)) : ''; };

    /**
     * @param {Set<string>} exclude  handle (come stringa decimale) delle finestre da ignorare (i personaggi stessi)
     * @returns {Array<{id:string, x:number, y:number, w:number, h:number}>}  pixel fisici dello schermo
     */
    function list(exclude = new Set()) {
      const out = [];
      const cb = (h) => {
        try {
          const id = String(koffi.address(h));
          if (exclude.has(id) || !IsWindowVisible(h) || IsIconic(h)) return 1;
          const ex = Number(GetWindowLongPtrW(h, GWL_EXSTYLE));
          if (ex & WS_EX_TOOLWINDOW || ex & WS_EX_NOACTIVATE) return 1;
          const cloaked = [0];
          if (DwmInt(h, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return 1;
          if (GetWindowTextLengthW(h) === 0) return 1;
          if (SKIP_CLASSES.has(className(h))) return 1;
          const r = {};
          if (DwmRect(h, DWMWA_EXTENDED_FRAME_BOUNDS, r, RSIZE) !== 0 && !GetWindowRect(h, r)) return 1;
          const w = r.right - r.left, hh = r.bottom - r.top;
          if (w < 120 || hh < 60) return 1;
          out.push({ id, x: r.left, y: r.top, w, h: hh });
        } catch (e) { /* finestra chiusa durante l'enumerazione */ }
        return 1;
      };
      EnumWindows(cb, 0);
      return out;
    }
    list(); // prova subito: se le firme non funzionano meglio saperlo ora
    return { list };
  } catch (e) {
    console.warn('[DC] elenco finestre non disponibile:', e.message);
    return null;
  }
}

/** Handle nativo di una BrowserWindow nello stesso formato di list() (stringa decimale). */
function hwndOf(win) {
  try { const b = win.getNativeWindowHandle(); return String(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0)); } catch (e) { return ''; }
}

module.exports = { createWindowLister, hwndOf };
