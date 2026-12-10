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
  settings: { get: inv('settings:get'), set: inv('settings:set') },
  tabs: { save: (data) => ipcRenderer.send('tabs:save', data), get: inv('tabs:get') },
  suggest: inv('suggest:get'),
  tools: { headers: inv('tools:headers'), cookies: inv('tools:cookies'), setUA: inv('tools:setUA'), getUA: inv('tools:getUA') },
  on: (channel, fn) => {
    const allowed = ['stats', 'blocker-status', 'vpn-progress', 'open-tab', 'maximized', 'download', 'shortcut', 'account', 'settings'];
    if (allowed.includes(channel)) ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
  newTabUrl: () => new URL('newtab.html', location.href).href,
});
