const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, ipcMain, screen, shell } = require('electron');
const { autoUpdater } = require('electron-updater');

const execFileAsync = promisify(execFile);
let mainWindow = null;
let httpServer = null;
let updateStatus = { state: 'idle', version: '' };
let isInstallingUpdate = false;

async function flushBackupSilentlyBeforeUpdate() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    await Promise.race([
      mainWindow.webContents.executeJavaScript(
        'window.__pharmacyBackupBeforeClose ? window.__pharmacyBackupBeforeClose() : true',
        true
      ),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 4000)),
    ]);
  } catch {
    // Best-effort only; never block update installation
  }
}

function closeEmbeddedServerSafely() {
  if (!httpServer) return;
  try {
    httpServer.close();
  } catch {
    // ignore if already closed
  }
  httpServer = null;
}

function publishUpdateStatus(status) {
  updateStatus = status;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app-update:status', status);
  }
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    publishUpdateStatus({ state: 'checking', version: app.getVersion() });
    console.log('[updater] Checking for updates');
  });
  autoUpdater.on('update-available', (info) => {
    publishUpdateStatus({ state: 'available', version: info.version });
    console.log(`[updater] Update available: ${info.version}`);
  });
  autoUpdater.on('update-not-available', (info) => {
    publishUpdateStatus({ state: 'current', version: info.version });
    console.log(`[updater] App is current: ${info.version}`);
  });
  autoUpdater.on('download-progress', (progress) => {
    publishUpdateStatus({
      state: 'downloading',
      version: updateStatus.version,
      percent: Math.round(progress.percent),
    });
    console.log(`[updater] Downloaded ${Math.round(progress.percent)}%`);
  });
  autoUpdater.on('update-downloaded', async (info) => {
    publishUpdateStatus({ state: 'downloaded', version: info.version });
    console.log(`[updater] Downloaded ${info.version}; installing silently and restarting`);
    await flushBackupSilentlyBeforeUpdate();
    isInstallingUpdate = true;
    closeEmbeddedServerSafely();
    // isSilent=true (no Everyone/User wizard or prompts), isForceRunAfter=true (auto-launch app immediately)
    autoUpdater.quitAndInstall(true, true);
  });
  autoUpdater.on('error', (error) => {
    publishUpdateStatus({ state: 'error', version: app.getVersion(), message: error.message });
    console.error('[updater] Update failed:', error);
  });

  if (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR) {
    autoUpdater.checkForUpdates().catch((error) => {
      publishUpdateStatus({ state: 'error', version: app.getVersion(), message: error.message });
      console.error('[updater] Could not check for updates:', error);
    });
  }
}

async function extractOfflineInstaller(zipPath, destination) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$archive = [System.IO.Compression.ZipFile]::OpenRead($env:PHARMACY_UPDATE_ZIP)',
    'try {',
    '  if ($archive.Entries.Count -ne 1) { throw "ZIP must contain exactly one installer file." }',
    '  $entry = $archive.Entries[0]',
    '  if ($entry.FullName -notmatch "^[^/\\\\]+\\.exe$" -or $entry.Name -notmatch "^MY[ .-]+PHARMACY[ .-]+BILLING[ .-]+SYSTEM[ .-]+Setup[ .-]+.*\\.exe$") { throw "ZIP must contain the official Pharmacy Setup installer at its root." }',
    '  if ($entry.Length -le 0 -or $entry.Length -gt 1073741824) { throw "Installer size is invalid." }',
    '  $target = Join-Path $env:PHARMACY_UPDATE_DIR $entry.Name',
    '  $sourceStream = $entry.Open()',
    '  try {',
    '    $targetStream = [System.IO.File]::Open($target, [System.IO.FileMode]::CreateNew)',
    '    try { $sourceStream.CopyTo($targetStream) } finally { $targetStream.Dispose() }',
    '  } finally { $sourceStream.Dispose() }',
    '  [Console]::Write($target)',
    '} finally { $archive.Dispose() }',
  ].join('\n');

  const { stdout } = await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    env: { ...process.env, PHARMACY_UPDATE_ZIP: zipPath, PHARMACY_UPDATE_DIR: destination },
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

function registerUpdateHandlers() {
  ipcMain.handle('app-update:info', () => ({
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    isWindows: process.platform === 'win32',
    supportsOnlineUpdates: app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR,
    status: updateStatus,
  }));

  ipcMain.handle('app-update:check', async () => {
    if (!app.isPackaged) throw new Error('Online updates are only available in the installed desktop app.');
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
      throw new Error('Online updates require the installed Windows version. Portable builds can use the official update ZIP.');
    }
    const result = await autoUpdater.checkForUpdates();
    if (result && !result.isUpdateAvailable) {
      publishUpdateStatus({ state: 'current', version: app.getVersion() });
    }
    return { version: result?.updateInfo.version || app.getVersion() };
  });

  ipcMain.handle('app-update:install-zip', async () => {
    if (!app.isPackaged || process.platform !== 'win32') {
      throw new Error('Offline ZIP updates are only available in the installed Windows desktop app.');
    }

    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select official Pharmacy update ZIP',
      properties: ['openFile'],
      filters: [{ name: 'ZIP update package', extensions: ['zip'] }],
    });
    if (canceled || !filePaths[0]) return { installed: false };

    const zipPath = filePaths[0];
    const zipStat = await fs.stat(zipPath);
    if (!zipStat.isFile() || zipStat.size > 1073741824) {
      throw new Error('Update ZIP is not a valid file or is larger than 1 GB.');
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pharmacy-billing-update-'));
    let installerPath;
    try {
      installerPath = await extractOfflineInstaller(zipPath, tempDir);
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true });
      throw new Error(`Could not verify update ZIP: ${error.message}`);
    }

    const powershellPath = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const installScript = [
      '$ErrorActionPreference = "Stop"',
      'while (Get-Process -Id ([int]$env:PHARMACY_APP_PID) -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 250 }',
      'try { Start-Process -FilePath $env:PHARMACY_INSTALLER -ArgumentList @("--updated", "/S", "--force-run") -Wait } finally { Remove-Item -LiteralPath $env:PHARMACY_UPDATE_DIR -Recurse -Force -ErrorAction SilentlyContinue }',
    ].join('; ');
    await flushBackupSilentlyBeforeUpdate();
    const installerProcess = spawn(
      powershellPath,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', installScript],
      {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          PHARMACY_APP_PID: String(process.pid),
          PHARMACY_INSTALLER: installerPath,
          PHARMACY_UPDATE_DIR: tempDir,
        },
      }
    );
    try {
      await new Promise((resolve, reject) => {
        installerProcess.once('spawn', resolve);
        installerProcess.once('error', reject);
      });
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true });
      throw error;
    }
    installerProcess.unref();
    publishUpdateStatus({ state: 'offline-installing', version: app.getVersion() });
    isInstallingUpdate = true;
    closeEmbeddedServerSafely();
    app.quit();
    return { installed: true };
  });
}

function registerBackupHandlers() {
  ipcMain.handle('backup:choose-folder', async (_event, currentPath) => {
    const opts = {
      title: 'Select Backup Folder (ब्याकअप फोल्डर छान्नुहोस्)',
      buttonLabel: 'Select Backup Folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    if (typeof currentPath === 'string' && currentPath.trim()) {
      opts.defaultPath = currentPath.trim();
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, opts);
    if (canceled || !filePaths[0]) {
      return { canceled: true, folderPath: null };
    }
    return { canceled: false, folderPath: filePaths[0] };
  });

  ipcMain.handle('backup:open-folder', async (_event, folderPath) => {
    const target = typeof folderPath === 'string' && folderPath.trim()
      ? folderPath.trim()
      : path.join(app.getPath('userData'), 'pharmacy-data', 'backups');
    await fs.mkdir(target, { recursive: true });
    const errMsg = await shell.openPath(target);
    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true, folderPath: target };
  });

  ipcMain.handle('backup:pick-restore-file', async (_event, defaultFolder) => {
    const opts = {
      title: 'Select Backup File to Restore (.json / .xlsx / .zip)',
      buttonLabel: 'Open Backup File',
      properties: ['openFile'],
      filters: [
        { name: 'Pharmacy Backup Files', extensions: ['json', 'xlsx', 'zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    };
    if (typeof defaultFolder === 'string' && defaultFolder.trim()) {
      opts.defaultPath = defaultFolder.trim();
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, opts);
    if (canceled || !filePaths[0]) {
      return { canceled: true };
    }
    const filePath = filePaths[0];
    const bytes = await fs.readFile(filePath);
    return {
      canceled: false,
      fileName: path.basename(filePath),
      fullPath: filePath,
      base64Data: bytes.toString('base64'),
    };
  });
}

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
  const workArea = screen.getPrimaryDisplay().workArea;
  mainWindow = new BrowserWindow({
    x: workArea.x,
    y: workArea.y,
    width: workArea.width,
    height: workArea.height,
    minWidth: Math.min(900, workArea.width),
    minHeight: Math.min(560, workArea.height),
    show: false,
    resizable: true,
    maximizable: true,
    minimizable: true,
    title: 'MY PHARMACY BILLING SYSTEM',
    backgroundColor: '#fff5f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  let startupShown = false;
  const openFullMaximized = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isMaximized()) mainWindow.maximize();
    if (!startupShown || !mainWindow.isVisible()) {
      startupShown = true;
      mainWindow.show();
    }
    mainWindow.focus();
  };

  mainWindow.once('ready-to-show', openFullMaximized);

  await mainWindow.loadURL(`http://localhost:${port}`);
  openFullMaximized();
  let allowClose = false;
  let closeInProgress = false;
  mainWindow.on('close', async (e) => {
    if (allowClose || isInstallingUpdate) return;
    e.preventDefault();
    if (closeInProgress) return;
    closeInProgress = true;
    let backupResult = false;
    try {
      backupResult = await Promise.race([
        mainWindow.webContents.executeJavaScript(
          'window.__pharmacyBackupBeforeClose ? window.__pharmacyBackupBeforeClose() : "no_data"',
          true
        ),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 6000)),
      ]);
    } catch {
      backupResult = false;
    }
    if (backupResult === true || backupResult === 'no_data') {
      allowClose = true;
      mainWindow.close();
      return;
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Backup Required Before Closing',
      message: 'Real-time backup could not finish saving yet.',
      detail: 'Please wait or cancel to save your backup file before closing the app.',
      buttons: ['Cancel (Stay Open)', 'Close Anyway'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) {
      allowClose = true;
      mainWindow.close();
    } else {
      closeInProgress = false;
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isMaximized()) mainWindow.maximize();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerUpdateHandlers();
    registerBackupHandlers();
    await createWindow();
    setupAutoUpdater();
  });

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isMaximized()) mainWindow.maximize();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('window-all-closed', () => {
    closeEmbeddedServerSafely();
    if (process.platform !== 'darwin') app.quit();
  });
}
