'use strict';

const { app, BrowserWindow, shell, dialog, session, ipcMain, safeStorage } = require('electron');
const path = require('node:path');
const { createDesktopAiStore, ALLOWED_IPC_CHANNELS } = require('./ai_local_store.cjs');
const { createDesktopAiHttpGateway } = require('./ai_provider_gateway.cjs');
const APP_URL = 'https://parsa-pag.github.io/Smart-test/';
const APP_ORIGIN = new URL(APP_URL).origin;
const APP_PATH_PREFIX = '/Smart-test/';
let aiStore = null;
let aiHttpGateway = null;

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
      preload: path.join(__dirname, 'ai_storage_preload.cjs'),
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
    if (target.origin === APP_ORIGIN && target.pathname.startsWith(APP_PATH_PREFIX)) return;
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      event.preventDefault();
      void openExternalSafely(targetUrl);
      return;
    }
    event.preventDefault();
  });

  win.webContents.on('will-attach-webview', event => event.preventDefault());

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || validatedURL === new URL(APP_URL).origin + '/desktop/offline.html') return;
    win.loadFile(require('node:path').join(__dirname, 'offline.html')).catch(() => {});
  });

  win.loadURL(APP_URL).catch(() => {
    win.loadFile(require('node:path').join(__dirname, 'offline.html')).catch(() => {});
  });

  return win;
}

app.whenReady().then(() => {
  // Allow camera capture strictly for the app's own HTTPS origin; deny all other permissions/origins.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    try {
      const origin = new URL(webContents.getURL()).origin;
      callback(origin === APP_ORIGIN && permission === 'media');
    } catch {
      callback(false);
    }
  });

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

  aiStore = createDesktopAiStore({
    userDataDir: app.getPath('userData'),
    safeStorage
  });
  aiHttpGateway = createDesktopAiHttpGateway({ aiStore });

  function isTrustedWebContents(webContents) {
    try {
      if (!webContents || webContents.isDestroyed()) return false;
      const parsed = new URL(webContents.getURL());
      return parsed.origin === APP_ORIGIN && parsed.pathname.startsWith(APP_PATH_PREFIX);
    } catch {
      return false;
    }
  }

  function isTrustedAppSender(event) {
    try {
      if (!event || !event.senderFrame || !event.sender) return false;
      if (event.sender.mainFrame && event.senderFrame !== event.sender.mainFrame) return false;
      const frameUrl = event.senderFrame.url || '';
      const parsed = new URL(frameUrl);
      return parsed.origin === APP_ORIGIN && parsed.pathname.startsWith(APP_PATH_PREFIX);
    } catch {
      return false;
    }
  }

  for (const channel of ALLOWED_IPC_CHANNELS) {
    ipcMain.handle(channel, (event, payload) => {
      if (!isTrustedAppSender(event)) {
        return { ok: false, code: 'ORIGIN_DENIED' };
      }
      try {
        return aiStore.handle(channel, payload);
      } catch {
        return { ok: false, code: 'DESKTOP_STORE_ERROR' };
      }
    });
  }

  ipcMain.handle('ai:http:request', (event, payload) => {
    if (!isTrustedAppSender(event)) {
      return { ok: false, code: 'ORIGIN_DENIED' };
    }
    return aiHttpGateway.executeRequest(payload, evt => {
      try {
        if (event && event.sender && isTrustedWebContents(event.sender)) {
          event.sender.send('ai:http:event', evt);
        }
      } catch { /* renderer closed */ }
    });
  });

  ipcMain.handle('ai:http:cancel', (event, payload) => {
    if (!isTrustedAppSender(event)) {
      return { ok: false, code: 'ORIGIN_DENIED' };
    }
    return aiHttpGateway.cancel(payload && payload.requestId);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (aiHttpGateway) aiHttpGateway.shutdown();
  if (process.platform !== 'darwin') app.quit();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});
