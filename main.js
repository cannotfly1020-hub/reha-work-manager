const { app, BrowserWindow, Menu, shell, protocol, net, ipcMain, dialog } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

// file:// で開くと origin が null になり、type="module" の app.js が CORS で拒否される。
// 標準スキーム app:// で配信し、モジュール読み込みを許可する。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// 二重起動防止のロック取得
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;

const { getBackupDirectoryPath, setupBackupIpc } = require('./main/backupIpc');
const {
  resolveReportsDir, saveCustomReportsDir, findHomeVisitPdf, isAllowedPdfPath
} = require('./main/homeVisitPdf');

function isInsideAppDirectory(filePath) {
  const root = path.resolve(__dirname);
  const target = path.resolve(filePath);
  const relativePath = path.relative(root, target);
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath));
}

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const requestUrl = new URL(request.url);
    let pathname = decodeURIComponent(requestUrl.pathname);
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const filePath = path.join(__dirname, pathname);
    if (!isInsideAppDirectory(filePath)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'リハビリ業務管理システム (reha-work-manager)',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // 外部ファイル連携とプリロード通信のためfalseに変更しcontextBridgeで厳格保護
      webSecurity: true
    }
  });

  // 医療現場向けに不要なメニューバーを整理
  const menuTemplate = [
    {
      label: 'ファイル',
      submenu: [
        {
          label: 'バックアップフォルダを開く',
          accelerator: 'CmdOrCtrl+B',
          click: () => {
            const dir = getBackupDirectoryPath();
            shell.openPath(dir);
          }
        },
        { type: 'separator' },
        {
          label: '最新状態に更新 (リロード)',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow.reload()
        },
        { type: 'separator' },
        {
          label: '終了',
          accelerator: 'CmdOrCtrl+Q',
          click: () => app.quit()
        }
      ]
    },
    {
      label: '表示',
      submenu: [
        { label: '拡大', role: 'zoomIn' },
        { label: '縮小', role: 'zoomOut' },
        { label: '標準サイズに戻す', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全画面表示切替', role: 'togglefullscreen' }
      ]
    },
    {
      label: '開発者ツール',
      submenu: [
        {
          label: '開発者ツールを開く/閉じる (F12)',
          accelerator: 'F12',
          click: () => mainWindow.webContents.toggleDevTools()
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  mainWindow.loadURL('app://localhost/index.html');

  // ウィンドウが閉じられたときの参照解除
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * 外部デスクトップアプリ（reha-home-visit）をカスタムURLスキームで起動する。
 * 任意URLを開けないよう、スキームは reha-home-visit: かつホストが open のものだけ許可する。
 */
const HOME_VISIT_NOT_LAUNCHED_MESSAGE =
  '家屋調査報告書アプリを起動できませんでした。アプリがインストールされているか確認してください';

function setupHomeVisitIpc() {
  ipcMain.handle('open-home-visit-app', async (event, url) => {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol !== 'reha-home-visit:' || parsed.hostname !== 'open') {
        return { success: false, message: '許可されていないURLです。' };
      }

      // 未インストール判定: OS にこのスキームのハンドラが登録されていなければ起動せず通知する
      // （Windows で未登録スキームを開くと無反応・OSダイアログのみになるのを防ぐ）
      let handlerName = '';
      try {
        handlerName = app.getApplicationNameForProtocol('reha-home-visit://open');
      } catch (_) {
        handlerName = '';
      }
      if (!handlerName) {
        return { success: false, message: HOME_VISIT_NOT_LAUNCHED_MESSAGE };
      }

      await shell.openExternal(parsed.toString());
      return { success: true };
    } catch (error) {
      console.error('open-home-visit-app error:', error);
      return { success: false, message: HOME_VISIT_NOT_LAUNCHED_MESSAGE };
    }
  });
}

/** 連携PDFフォルダ（ユーザー設定 > 既定: <Documents>/家屋調査報告書PDF → 旧 RehaHomeVisitReports） */
function currentReportsDir() {
  return resolveReportsDir(app.getPath('documents'), app.getPath('userData'));
}

/**
 * 家屋調査報告書PDFの有無確認・表示・連携フォルダ設定。
 * PDF本体は localStorage に保存せず、OS標準ビューアで連携フォルダのファイルを直接開く。
 */
function setupHomeVisitPdfIpc() {
  ipcMain.handle('home-visit:get-folder', async () => {
    try {
      return { success: true, ...currentReportsDir() };
    } catch (error) {
      console.error('home-visit:get-folder error:', error);
      return { success: false, message: '連携PDFフォルダを取得できませんでした。' };
    }
  });

  // 「📂 連携PDFフォルダを変更」: フォルダ選択ダイアログ（院内共有サーバーも可）
  ipcMain.handle('home-visit:choose-folder', async () => {
    try {
      const current = currentReportsDir();
      const options = {
        title: '連携PDFフォルダを選択（家屋調査報告書アプリと同じフォルダを指定）',
        defaultPath: current.exists ? current.dir : app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory']
      };
      const result = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true };
      if (!saveCustomReportsDir(app.getPath('userData'), result.filePaths[0])) {
        return { success: false, message: 'フォルダ設定を保存できませんでした。' };
      }
      return { success: true, ...currentReportsDir() };
    } catch (error) {
      console.error('home-visit:choose-folder error:', error);
      return { success: false, message: 'フォルダを変更できませんでした。' };
    }
  });

  ipcMain.handle('home-visit:reset-folder', async () => {
    try {
      if (!saveCustomReportsDir(app.getPath('userData'), '')) {
        return { success: false, message: 'フォルダ設定を初期化できませんでした。' };
      }
      return { success: true, ...currentReportsDir() };
    } catch (error) {
      console.error('home-visit:reset-folder error:', error);
      return { success: false, message: 'フォルダ設定を初期化できませんでした。' };
    }
  });

  ipcMain.handle('home-visit:find-pdf', async (event, query) => {
    try {
      const reportsDir = currentReportsDir().dirs;
      return findHomeVisitPdf(reportsDir, {
        patientId: query?.patientId,
        patientName: query?.patientName
      });
    } catch (error) {
      console.error('home-visit:find-pdf error:', error);
      return { exists: false };
    }
  });

  ipcMain.handle('home-visit:open-pdf', async (event, filePath) => {
    try {
      const reportsDir = currentReportsDir().dirs;
      if (!isAllowedPdfPath(reportsDir, filePath)) {
        return { success: false, message: '開けるのは連携PDFフォルダ内のPDFのみです。' };
      }
      const errorMessage = await shell.openPath(path.resolve(filePath));
      if (errorMessage) {
        return { success: false, message: `PDFを開けませんでした: ${errorMessage}` };
      }
      return { success: true };
    } catch (error) {
      console.error('home-visit:open-pdf error:', error);
      return { success: false, message: 'PDFを開けませんでした。' };
    }
  });
}

app.whenReady().then(() => {
  registerAppProtocol();
  setupBackupIpc();
  setupHomeVisitIpc();
  setupHomeVisitPdfIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Windowsでは全ウィンドウが閉じられたらアプリを終了
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 二重起動が試みられた場合は既存ウィンドウを前面に表示
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});
