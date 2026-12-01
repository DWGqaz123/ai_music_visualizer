import { Menu } from 'electron';

// the menu's own items in the page's language (the page tells it: app:lang); the system's menus (app, Edit,
// View, Window) follow the system's language
const MENU_ZH = {
  File: '文件', 'Import Audio Files…': '导入音频文件…', Playback: '播放', 'Play / Pause        Space': '播放 / 暂停        空格',
  Previous: '上一首', Next: '下一首', 'Volume Up': '音量加', 'Volume Down': '音量减', 'Repeat Mode': '循环模式',
  'Import Scene…': '导入场景…', 'Export Scene…': '导出场景…', 'Restore Default Scene': '恢复默认场景',
};

export function installMenu(lang, { importAudio, command }) {
  const mac = process.platform === 'darwin';
  const L = (s) => (lang === 'zh' ? MENU_ZH[s] ?? s : s);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: L('File'),
      submenu: [
        { label: L('Import Audio Files…'), accelerator: 'CmdOrCtrl+O', click: () => importAudio() },
        { id: 'importScene', label: L('Import Scene…'), click: () => command('importScene') },
        { id: 'exportScene', label: L('Export Scene…'), click: () => command('exportScene') },
        { id: 'restoreScene', label: L('Restore Default Scene'), click: () => command('restoreScene') },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    // Playback: the page acts (as for its own keys). Space is shown in the label only: as a menu shortcut it
    // would take the space key from text fields (the NetEase search).
    {
      label: L('Playback'),
      submenu: [
        { label: L('Play / Pause        Space'), click: () => command('playPause') },
        { type: 'separator' },
        { label: L('Previous'), accelerator: 'CmdOrCtrl+Left', click: () => command('previous') },
        { label: L('Next'), accelerator: 'CmdOrCtrl+Right', click: () => command('next') },
        { type: 'separator' },
        { label: L('Volume Up'), accelerator: 'CmdOrCtrl+Up', click: () => command('volumeUp') },
        { label: L('Volume Down'), accelerator: 'CmdOrCtrl+Down', click: () => command('volumeDown') },
        { type: 'separator' },
        { label: L('Repeat Mode'), click: () => command('mode') },
      ],
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}
