// main/homeVisitPdf.js
// 家屋調査アプリ（reha-home-visit）が出力した報告書PDFの検索・パス検証（Electron 非依存・テスト可能）
// 既定の共有フォルダ: <Documents>/RehaHomeVisitReports（家屋調査アプリ側の既存保存先に合わせる）
// ユーザーが「連携PDFフォルダを変更」で指定した場合は userData の設定ファイルのパスを優先する

const fs = require('fs');
const path = require('path');

const REPORTS_DIR_NAME = 'RehaHomeVisitReports';
const CONFIG_FILE_NAME = 'home-visit-config.json';

/**
 * @param {string} documentsPath app.getPath('documents')
 * @returns {string}
 */
function getReportsDir(documentsPath) {
  return path.join(documentsPath, REPORTS_DIR_NAME);
}

/**
 * ユーザー設定の連携PDFフォルダを読み込む（未設定・不正・読み取り失敗時は ''）
 * @param {string} userDataPath app.getPath('userData')
 * @returns {string}
 */
function loadCustomReportsDir(userDataPath) {
  try {
    const raw = fs.readFileSync(path.join(userDataPath, CONFIG_FILE_NAME), 'utf8');
    const dir = JSON.parse(raw)?.reportsDir;
    return typeof dir === 'string' && path.isAbsolute(dir) ? dir : '';
  } catch (_) {
    return '';
  }
}

/**
 * 連携PDFフォルダを保存する。空文字なら設定を削除して既定に戻す。
 * @param {string} userDataPath
 * @param {string} dir 絶対パス or ''
 * @returns {boolean}
 */
function saveCustomReportsDir(userDataPath, dir) {
  try {
    const file = path.join(userDataPath, CONFIG_FILE_NAME);
    if (!dir) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return true;
    }
    if (!path.isAbsolute(dir)) return false;
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ reportsDir: dir }, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 実際に使う連携PDFフォルダ（ユーザー設定 > 既定）
 * @param {string} documentsPath app.getPath('documents')
 * @param {string} userDataPath app.getPath('userData')
 * @returns {{ dir: string, isCustom: boolean, exists: boolean }}
 */
function resolveReportsDir(documentsPath, userDataPath) {
  const custom = loadCustomReportsDir(userDataPath);
  const dir = custom || getReportsDir(documentsPath);
  let exists = false;
  try {
    exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  } catch (_) {
    exists = false;
  }
  return { dir, isCustom: Boolean(custom), exists };
}

/**
 * ファイル名に使えない文字を '_' へ置換
 * @param {string} value
 * @returns {string}
 */
function sanitizeFileNamePart(value) {
  return String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
}

function isPdfName(name) {
  return String(name).toLowerCase().endsWith('.pdf');
}

/**
 * 共有フォルダ内から患者のPDFを探す
 * 1) ファイル名が `${patientId}_` で始まる .pdf
 * 2) なければ `${safePatientName}_家屋調査報告書.pdf`（空白あり／なし／全角空白なしの表記ゆれを許容）
 * 複数該当時は更新日時が最新のもの。
 * @param {string} reportsDir
 * @param {{ patientId?: string, patientName?: string }} query
 * @returns {{ exists: boolean, filePath?: string, fileName?: string, updatedAt?: string }}
 */
function findHomeVisitPdf(reportsDir, query) {
  try {
    if (!reportsDir || !fs.existsSync(reportsDir) || !fs.statSync(reportsDir).isDirectory()) {
      return { exists: false };
    }

    const patientId = String(query?.patientId ?? '').trim();
    const patientName = String(query?.patientName ?? '').trim();
    const pdfNames = fs.readdirSync(reportsDir).filter(isPdfName);

    let matches = [];
    if (patientId) {
      const prefix = `${patientId}_`;
      matches = pdfNames.filter((name) => name.startsWith(prefix));
    }

    if (matches.length === 0 && patientName) {
      const safe = sanitizeFileNamePart(patientName);
      const compact = safe.replace(/[\s\u3000]+/g, '');
      // `{氏名}様_家屋調査報告書.pdf`（氏名の空白あり／なし）および敬称なしの旧表記
      const candidates = new Set([
        `${safe}様_家屋調査報告書.pdf`,
        `${compact}様_家屋調査報告書.pdf`,
        `${safe}_家屋調査報告書.pdf`,
        `${compact}_家屋調査報告書.pdf`
      ].map((n) => n.toLowerCase()));
      matches = pdfNames.filter((name) => candidates.has(name.toLowerCase()));
    }

    let best = null;
    matches.forEach((name) => {
      const filePath = path.join(reportsDir, name);
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch (_) {
        return;
      }
      if (!stat.isFile()) return;
      if (!best || stat.mtimeMs > best.mtimeMs) {
        best = { filePath, fileName: name, mtimeMs: stat.mtimeMs, updatedAt: stat.mtime.toISOString() };
      }
    });

    if (!best) return { exists: false };
    return { exists: true, filePath: best.filePath, fileName: best.fileName, updatedAt: best.updatedAt };
  } catch (error) {
    return { exists: false };
  }
}

/**
 * パストラバーサル防止: reportsDir 配下の実在する .pdf ファイルのみ許可
 * （シンボリックリンクは実体パスで再検証する）
 * @param {string} reportsDir
 * @param {string} filePath
 * @returns {boolean}
 */
function isAllowedPdfPath(reportsDir, filePath) {
  try {
    if (typeof filePath !== 'string' || !filePath || !reportsDir) return false;
    if (!isPdfName(filePath)) return false;

    const root = fs.realpathSync(reportsDir);
    const target = fs.realpathSync(path.resolve(filePath));
    if (!isPdfName(target)) return false;

    const relative = path.relative(root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    return fs.statSync(target).isFile();
  } catch (_) {
    return false;
  }
}

module.exports = {
  REPORTS_DIR_NAME,
  CONFIG_FILE_NAME,
  getReportsDir,
  loadCustomReportsDir,
  saveCustomReportsDir,
  resolveReportsDir,
  sanitizeFileNamePart,
  findHomeVisitPdf,
  isAllowedPdfPath
};
