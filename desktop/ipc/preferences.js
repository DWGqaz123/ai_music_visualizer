export function registerPreferences(handle, { settings, setLang }) {
  // the player's remembered state (the page checks what it reads back)
  handle('player:load', () => settings.player());
  handle('player:save', (state) => settings.setPlayer(state));
  // the Colours panel's changes (all songs, and per song)
  handle('colours:load', () => settings.colours());
  handle('colours:save', (store) => settings.setColours(store));
  // the page's language: the menu follows
  handle('app:lang', (lang) => setLang(lang));
}
