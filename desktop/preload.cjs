// The page's only way into the desktop app (sandboxed preload, so CommonJS). window.soundscapeDesktop:
//   sources.list(source, opts) / detail(source, id) / audio(source, id) / lyrics(source, id)
//   library.pick()            open-file dialog, imports the chosen files
//   library.importFiles(files) import File objects dropped on the page (their paths stay in here)
//   library.onChanged(fn)     after any import (also from the File menu): fn({ added, skipped })
//   netease.*                 NetEase account: status / login (NetEase's own login page in a window) / logout (no cookie here);
//                             playlists / playlist(id) / daily: the account's music
//   deep.*                    deep layer: settings, key (checked with MVSEP, stored in the keychain),
//                             analyse / cancel / status, the analysed songs (list), cached files, cache size; onProgress(fn);
//                             the local models (local / localInstall / localCancel / localUninstall, onLocalProgress),
//                             preview (where the jobs would run, credits), useMvsep (a failed local job on MVSEP)
//   app.setLang(lang)           the page's interface language ('en' / 'zh'): the menu follows
//   player.load() / save(state)  the player's remembered state; player.onCommand(fn): the Playback menu
//                             (fn(action): playPause / previous / next / volumeUp / volumeDown / mode)
//   colours.load() / save(store)  the Colours panel's changes (all songs, per song)

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('soundscapeDesktop', {
  sources: {
    list: (source, opts) => ipcRenderer.invoke('source:list', source, opts),
    detail: (source, id) => ipcRenderer.invoke('source:detail', source, id),
    audio: (source, id) => ipcRenderer.invoke('source:audio', source, id),
    lyrics: (source, id) => ipcRenderer.invoke('source:lyrics', source, id),
  },
  deep: {
    settings: () => ipcRenderer.invoke('deep:settings'),
    setSettings: (s) => ipcRenderer.invoke('deep:setSettings', s),
    setKey: (key) => ipcRenderer.invoke('deep:setKey', key),
    clearKey: () => ipcRenderer.invoke('deep:clearKey'),
    local: () => ipcRenderer.invoke('deep:local'),
    localInstall: () => ipcRenderer.invoke('deep:localInstall'),
    localCancel: () => ipcRenderer.invoke('deep:localCancel'),
    localUninstall: () => ipcRenderer.invoke('deep:localUninstall'),
    orchestralInstall: () => ipcRenderer.invoke('deep:orchestralInstall'),
    orchestralCancel: () => ipcRenderer.invoke('deep:orchestralCancel'),
    orchestralUninstall: () => ipcRenderer.invoke('deep:orchestralUninstall'),
    onLocalProgress: (fn) => {
      const listener = (_e, p) => fn(p);
      ipcRenderer.on('deep:localProgress', listener);
      return () => ipcRenderer.removeListener('deep:localProgress', listener);
    },
    preview: (opts) => ipcRenderer.invoke('deep:preview', opts),
    useMvsep: (source, id) => ipcRenderer.invoke('deep:useMvsep', source, id),
    status: (source, id) => ipcRenderer.invoke('deep:status', source, id),
    analyse: (source, id) => ipcRenderer.invoke('deep:analyse', source, id),
    cancel: (source, id) => ipcRenderer.invoke('deep:cancel', source, id),
    splitSingers: (source, id) => ipcRenderer.invoke('deep:splitSingers', source, id),
    cache: () => ipcRenderer.invoke('deep:cache'),
    list: () => ipcRenderer.invoke('deep:list'),
    clearCache: () => ipcRenderer.invoke('deep:clearCache'),
    clearStore: (source) => ipcRenderer.invoke('deep:clearStore', source),
    file: (source, id, rel) => ipcRenderer.invoke('deep:file', source, id, rel),
    onProgress: (fn) => {
      const listener = (_e, p) => fn(p);
      ipcRenderer.on('deep:progress', listener);
      return () => ipcRenderer.removeListener('deep:progress', listener);
    },
  },
  netease: {
    status: () => ipcRenderer.invoke('netease:status'),
    login: (fresh = false) => ipcRenderer.invoke('netease:login', fresh),
    logout: () => ipcRenderer.invoke('netease:logout'),
    playlists: () => ipcRenderer.invoke('netease:playlists'),
    playlist: (id) => ipcRenderer.invoke('netease:playlist', id),
    daily: () => ipcRenderer.invoke('netease:daily'),
  },
  app: {
    setLang: (lang) => ipcRenderer.invoke('app:lang', lang),
  },
  colours: {
    load: () => ipcRenderer.invoke('colours:load'),
    save: (store) => ipcRenderer.invoke('colours:save', store),
  },
  scene: {
    pick: () => ipcRenderer.invoke('scene:pick'),
    save: (text) => ipcRenderer.invoke('scene:save', text),
  },
  player: {
    load: () => ipcRenderer.invoke('player:load'),
    save: (state) => ipcRenderer.invoke('player:save', state),
    onCommand: (fn) => {
      const listener = (_e, action) => fn(action);
      ipcRenderer.on('player:command', listener);
      return () => ipcRenderer.removeListener('player:command', listener);
    },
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
