const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('pharmacyDesktop', {
  platform: process.platform,
  isDesktop: true,
});
