const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { fork } = require('child_process');
const path = require('path');

let serverProcess = null;

function startLocalServer() {
  if (serverProcess) return serverProcess;
  serverProcess = fork(path.join(__dirname, 'server.js'), [], {
    cwd: __dirname,
    silent: true,
    env: { ...process.env }
  });

  serverProcess.stdout?.on('data', () => {});
  serverProcess.stderr?.on('data', () => {});
  serverProcess.on('exit', () => {
    serverProcess = null;
  });

  return serverProcess;
}

function stopLocalServer() {
  if (!serverProcess) return;
  serverProcess.kill();
  serverProcess = null;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    frame: false,
    titleBarStyle: 'hidden',
    fullscreenable: true,
    title: 'Expansion Completionist',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  win.loadURL('http://localhost:3000/WorldofWarcraft.html');
  win.setFullScreen(true);

  ipcMain.handle('window-is-maximized', () => win.isMaximized());
  ipcMain.on('window-maximize', () => { if (!win.isMaximized()) win.maximize(); });
  ipcMain.on('window-unmaximize', () => { if (win.isMaximized()) win.unmaximize(); });
  ipcMain.on('window-minimize', () => { win.minimize(); });
  ipcMain.on('window-close', () => { win.close(); });
  ipcMain.on('open-url', (_, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

app.whenReady().then(() => {
  startLocalServer();
  setTimeout(createWindow, 900);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopLocalServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopLocalServer();
});
