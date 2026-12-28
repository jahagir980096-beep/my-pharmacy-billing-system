const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

let mainWindow = null;
let httpServer = null;

async function startEmbeddedServer() {
  const userDataDir = path.join(app.getPath('userData'), 'pharmacy-data');
  const serverModule = await import(pathToFileURL(path.join(__dirname, '..', 'server.js')).href);
  httpServer = serverModule.createPharmacyServer({
    dataDir: userDataDir,
    distDir: path.join(__dirname, '..', 'dist'),
  });
  return new Promise((resolve) => {
    const port = Number(process.env.PORT || 8080);
    httpServer.listen(port, '0.0.0.0', () => resolve(port));
  });
}

async function createWindow() {
  const port = await startEmbeddedServer();
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'MY PHARMACY BILLING SYSTEM',
    backgroundColor: '#fff5f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await mainWindow.loadURL(`http://localhost:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (httpServer) httpServer.close();
  if (process.platform !== 'darwin') app.quit();
});
