'use strict';

const { app, BrowserWindow, shell, dialog, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const APP_ENTRY = path.join(__dirname, '..', 'pwa', 'index.html');
const APP_ROOT = path.resolve(path.dirname(APP_ENTRY));

function isInsideApp(filePath) {
  const resolved = path.resolve(filePath);
  return resolved === APP_ROOT || resolved.startsWith(APP_ROOT + path.sep);
}

function isSafeExternalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

async function openExternalSafely(rawUrl) {
  if (isSafeExternalUrl(rawUrl)) {
    try { await shell.openExternal(rawUrl); } catch { /* OS handler may be unavailable */ }
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#090f24',
    title: 'PAG Smart Sheet',
    webPreferences: {
      preload: undefined,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged
    }
  });

  win.once('ready-to-show', () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    let target;
    try { target = new URL(targetUrl); } catch { event.preventDefault(); return; }
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      event.preventDefault();
      void openExternalSafely(targetUrl);
      return;
    }
    if (target.protocol !== 'file:' || !isInsideApp(decodeURIComponent(target.pathname))) {
      event.preventDefault();
    }
  });

  win.webContents.on('will-attach-webview', event => event.preventDefault());

  win.loadFile(APP_ENTRY).catch(async error => {
    await dialog.showMessageBox(win, {
      type: 'error',
      title: 'PAG Smart Sheet',
      message: 'برنامه نتوانست فایل‌های اصلی خود را بارگذاری کند.',
      detail: String(error)
    });
    app.quit();
  });

  return win;
}

app.whenReady().then(() => {
  if (!fs.existsSync(APP_ENTRY)) {
    dialog.showErrorBox('PAG Smart Sheet', 'فایل اصلی برنامه پیدا نشد.');
    app.quit();
    return;
  }

  // Save downloads through a native Save As dialog instead of silently choosing a path.
  session.defaultSession.on('will-download', async (event, item, webContents) => {
    const suggested = path.basename(item.getFilename() || 'PAG-Smart-Sheet-download');
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(webContents), {
      defaultPath: suggested
    });
    if (result.canceled || !result.filePath) {
      item.cancel();
      return;
    }
    item.setSavePath(result.filePath);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});
