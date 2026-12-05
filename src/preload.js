const { contextBridge, ipcRenderer } = require('electron');

const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('thho', {
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  getStats: inv('stats:get'),
  getTiles: inv('tiles:get'),
  setVpn: inv('vpn:set'),
  getVpn: inv('vpn:get'),
  account: { get: inv('account:get'), register: inv('account:register'), login: inv('account:login'), logout: inv('account:logout') },
  history: { get: inv('history:get'), remove: inv('history:delete'), clear: inv('history:clear') },
  on: (channel, fn) => {
    const allowed = ['stats', 'blocker-status', 'vpn-progress', 'open-tab', 'maximized', 'download', 'shortcut'];
    if (allowed.includes(channel)) ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
  newTabUrl: () => new URL('newtab.html', location.href).href,
});
