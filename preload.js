const { contextBridge, ipcRenderer } = require('electron');
const os = require('os');

/**
 * デスクトップ専用 API（日次バックアップ＋院内共有マスター同期＋端末名）
 * window.desktopApp / window.electronBackup の両方に同一オブジェクトを公開
 */
const backupBridge = {
  isDesktop: true,
  platform: process.platform,
  version: '1.0.0',

  /**
   * 端末ホスト名（監査ログ併記用）
   * @returns {string}
   */
  getHostname: () => {
    try {
      return os.hostname() || 'UNKNOWN-PC';
    } catch (_) {
      return 'UNKNOWN-PC';
    }
  },

  /**
   * 日次自動バックアップデータをPCの専用フォルダ（ドキュメント/リハ業務管理_自動バックアップ/）へ直接書き出す
   * @param {Object} dumpData バックアップJSONオブジェクト
   * @returns {Promise<{ success: boolean, filePath?: string, error?: string }>}
   */
  saveDailyBackup: (dumpData) => {
    return ipcRenderer.invoke('save-daily-backup-file', dumpData);
  },

  /**
   * 自動バックアップが保存されているフォルダをWindowsエクスプローラーで直接開く
   * @returns {Promise<boolean|{ success: boolean }>}
   */
  openBackupFolder: () => {
    return ipcRenderer.invoke('open-backup-folder');
  },

  /** 日次自動バックアップ保存先の情報 */
  getBackupFolderPath: async () => {
    try {
      return await ipcRenderer.invoke('get-backup-folder-path');
    } catch (_) {
      return { success: false, message: 'バックアップフォルダ情報を取得できませんでした。' };
    }
  },

  /** バックアップ保存先をダイアログで変更（即時保存） */
  selectBackupFolder: async () => {
    try {
      return await ipcRenderer.invoke('select-backup-folder');
    } catch (_) {
      return { success: false, message: 'バックアップフォルダの選択に失敗しました。' };
    }
  },

  /** バックアップ保存先を初期（ドキュメント/リハ業務管理_自動バックアップ）へ戻す */
  resetBackupFolder: async () => {
    try {
      return await ipcRenderer.invoke('reset-backup-folder');
    } catch (_) {
      return { success: false, message: 'バックアップフォルダ設定を初期化できませんでした。' };
    }
  },

  /**
   * 共有フォルダ内の reha_shared_master.json を読み込む
   * @returns {Promise<{ exists: boolean, success?: boolean, data?: Object, sharedDir?: string, filePath?: string }>}
   */
  loadSharedMaster: () => {
    return ipcRenderer.invoke('load-shared-master');
  },

  /**
   * フルダンプを共有マスターへアトミック保存（日次バックアップも併記）
   * @param {Object} dumpData
   * @returns {Promise<{ success: boolean, filePath?: string, message?: string }>}
   */
  saveSharedMaster: (dumpData) => {
    return ipcRenderer.invoke('save-shared-master', dumpData);
  },

  /**
   * 院内共有フォルダ（NAS等）をダイアログで選択・保存
   * @returns {Promise<{ success: boolean, path?: string, canceled?: boolean }>}
   */
  selectSharedFolder: () => {
    return ipcRenderer.invoke('select-shared-folder');
  },

  /**
   * 現在の共有フォルダパスを取得
   * @returns {Promise<{ success: boolean, path?: string, masterPath?: string, masterExists?: boolean }>}
   */
  getSharedFolderPath: () => {
    return ipcRenderer.invoke('get-shared-folder-path');
  },

  /**
   * 共有フォルダをエクスプローラーで開く
   * @returns {Promise<{ success: boolean, path?: string, message?: string }>}
   */
  openSharedFolder: () => {
    return ipcRenderer.invoke('open-shared-folder');
  },

  /**
   * 家屋調査報告書アプリ（reha-home-visit）をカスタムURLスキームで起動する
   * @param {string} url reha-home-visit://open?... 形式のURL
   * @returns {Promise<{ success: boolean, message?: string }>}
   */
  openHomeVisitApp: (url) => {
    return ipcRenderer.invoke('open-home-visit-app', url);
  },

  /**
   * 家屋調査報告書PDFを探す。customFolderPath 指定時はそのフォルダのみ、
   * 未指定時は ドキュメント/家屋調査報告書PDF → 旧 RehaHomeVisitReports の順。
   * 失敗時も例外にせず { exists: false } を返す
   * @param {{ patientId: string, patientName: string, customFolderPath?: string }} query
   * @returns {Promise<{ exists: boolean, filePath?: string, fileName?: string, updatedAt?: string }>}
   */
  findHomeVisitPdf: async (query) => {
    try {
      const res = await ipcRenderer.invoke('home-visit:find-pdf', {
        patientId: String(query?.patientId ?? ''),
        patientName: String(query?.patientName ?? ''),
        customFolderPath: String(query?.customFolderPath ?? '')
      });
      return res && res.exists ? res : { exists: false };
    } catch (_) {
      return { exists: false };
    }
  },

  /**
   * 参照フォルダ内のPDFをOS標準ビューアで開く（パス検証はメインプロセス側）
   * @param {string} filePath
   * @param {string} [customFolderPath] 検索時に使った参照フォルダ（未指定=既定フォルダ）
   * @returns {Promise<{ success: boolean, message?: string }>}
   */
  openHomeVisitPdf: async (filePath, customFolderPath = '') => {
    try {
      return await ipcRenderer.invoke('home-visit:open-pdf', String(filePath ?? ''), String(customFolderPath ?? ''));
    } catch (_) {
      return { success: false, message: 'PDFを開けませんでした。' };
    }
  },

  /**
   * 参照フォルダ選択ダイアログ
   * @param {string} [currentPath] ダイアログの初期位置
   * @returns {Promise<{ canceled: boolean, folderPath?: string }>}
   */
  selectHomeVisitPdfFolder: async (currentPath = '') => {
    try {
      return await ipcRenderer.invoke('home-visit:select-pdf-folder', String(currentPath ?? ''));
    } catch (_) {
      return { canceled: true };
    }
  },

  /** 家屋調査PDF参照フォルダをエクスプローラーで開く */
  openHomeVisitPdfFolder: async (customFolderPath = '') => {
    try {
      return await ipcRenderer.invoke('home-visit:open-folder', String(customFolderPath ?? ''));
    } catch (_) {
      return { success: false, message: 'フォルダを開けませんでした。' };
    }
  }
};

// 既存コード互換
contextBridge.exposeInMainWorld('desktopApp', backupBridge);
// 仕様名（electronBackup）でも同一 API を公開
contextBridge.exposeInMainWorld('electronBackup', backupBridge);

window.addEventListener('DOMContentLoaded', () => {
  console.log('リハビリ業務管理システム: デスクトップアプリケーションモードで起動しました（共有マスター同期API有効）。');
});
