// main/backupFolderConfig.js
// 日次自動バックアップ保存先の解決（Electron 非依存・テスト可能）
// 未設定時の既定: <Documents>/リハ業務管理_自動バックアップ
// カスタム時: userData/reha_backup_folder_config.json の directoryPath

const fs = require('fs');
const path = require('path');

const BACKUP_DIR_NAME = 'リハ業務管理_自動バックアップ';
const BACKUP_CONFIG_FILE = 'reha_backup_folder_config.json';

/**
 * @param {string} documentsPath app.getPath('documents')
 * @returns {string}
 */
function getDefaultBackupDirectoryPath(documentsPath) {
  return path.join(documentsPath, BACKUP_DIR_NAME);
}

/**
 * @param {string} userDataPath app.getPath('userData')
 * @returns {string}
 */
function getBackupConfigPath(userDataPath) {
  return path.join(userDataPath, BACKUP_CONFIG_FILE);
}

/**
 * @param {string} userDataPath
 * @returns {string} 絶対パス or ''
 */
function loadCustomBackupDirectory(userDataPath) {
  try {
    const raw = fs.readFileSync(getBackupConfigPath(userDataPath), 'utf8');
    const dir = JSON.parse(raw)?.directoryPath;
    return typeof dir === 'string' && path.isAbsolute(dir.trim()) ? dir.trim() : '';
  } catch (_) {
    return '';
  }
}

/**
 * @param {string} userDataPath
 * @param {string} dir 絶対パス or ''（空で設定削除＝初期に戻す）
 * @returns {boolean}
 */
function saveCustomBackupDirectory(userDataPath, dir) {
  try {
    const file = getBackupConfigPath(userDataPath);
    if (!dir) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return true;
    }
    if (!path.isAbsolute(dir)) return false;
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ directoryPath: dir, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * @param {string} documentsPath
 * @param {string} userDataPath
 * @returns {{ dir: string, defaultDir: string, isCustom: boolean, exists: boolean }}
 */
function resolveBackupDirectory(documentsPath, userDataPath) {
  const defaultDir = getDefaultBackupDirectoryPath(documentsPath);
  const custom = loadCustomBackupDirectory(userDataPath);
  const dir = custom || defaultDir;
  let exists = false;
  try {
    exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  } catch (_) {
    exists = false;
  }
  return { dir, defaultDir, isCustom: Boolean(custom), exists };
}

/**
 * バックアップ書込用にディレクトリを確保して絶対パスを返す
 * @param {string} documentsPath
 * @param {string} userDataPath
 * @returns {string}
 */
function ensureBackupDirectory(documentsPath, userDataPath) {
  const { dir } = resolveBackupDirectory(documentsPath, userDataPath);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    console.error('Failed to create backup directory:', e);
  }
  return dir;
}

module.exports = {
  BACKUP_DIR_NAME,
  BACKUP_CONFIG_FILE,
  getDefaultBackupDirectoryPath,
  getBackupConfigPath,
  loadCustomBackupDirectory,
  saveCustomBackupDirectory,
  resolveBackupDirectory,
  ensureBackupDirectory
};
