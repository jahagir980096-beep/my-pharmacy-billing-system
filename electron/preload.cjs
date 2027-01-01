const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pharmacyDesktop', {
  platform: process.platform,
  isDesktop: true,
  getUpdateInfo: () => ipcRenderer.invoke('app-update:info'),
  checkForUpdates: () => ipcRenderer.invoke('app-update:check'),
  installUpdateFromZip: () => ipcRenderer.invoke('app-update:install-zip'),
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('app-update:status', listener);
    return () => ipcRenderer.removeListener('app-update:status', listener);
  },
  chooseBackupFolder: (currentPath) => ipcRenderer.invoke('backup:choose-folder', currentPath),
  openBackupFolder: (folderPath) => ipcRenderer.invoke('backup:open-folder', folderPath),
  pickRestoreFile: (defaultFolder) => ipcRenderer.invoke('backup:pick-restore-file', defaultFolder),
});
