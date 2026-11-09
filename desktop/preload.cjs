// The page's only way into the desktop app (sandboxed preload, so CommonJS). window.soundscapeDesktop:
//   sources.list(source, opts) / detail(source, id) / audio(source, id) / lyrics(source, id)
//   library.pick()            open-file dialog, imports the chosen files
//   library.importFiles(files) import File objects dropped on the page (their paths stay in here)
//   library.onChanged(fn)     after any import (also from the File menu): fn({ added, skipped })

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('soundscapeDesktop', {
  sources: {
    list: (source, opts) => ipcRenderer.invoke('source:list', source, opts),
    detail: (source, id) => ipcRenderer.invoke('source:detail', source, id),
    audio: (source, id) => ipcRenderer.invoke('source:audio', source, id),
    lyrics: (source, id) => ipcRenderer.invoke('source:lyrics', source, id),
  },
  library: {
    pick: () => ipcRenderer.invoke('library:pick'),
    importFiles: (files) => ipcRenderer.invoke('library:import', Array.from(files, (f) => webUtils.getPathForFile(f)).filter(Boolean)),
    onChanged: (fn) => {
      const listener = (_e, info) => fn(info);
      ipcRenderer.on('library:changed', listener);
      return () => ipcRenderer.removeListener('library:changed', listener);
    },
  },
});
