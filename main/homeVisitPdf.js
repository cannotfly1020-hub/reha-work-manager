// main/homeVisitPdf.js
// 家屋調査アプリ（reha-home-visit）が出力した報告書PDFの検索・パス検証（Electron 非依存・テスト可能）
// 共有フォルダ: <Documents>/RehaHomeVisitReports

const fs = require('fs');
const path = require('path');

const REPORTS_DIR_NAME = 'RehaHomeVisitReports';

/**
 * @param {string} documentsPath app.getPath('documents')
 * @returns {string}
 */
function getReportsDir(documentsPath) {
  return path.join(documentsPath, REPORTS_DIR_NAME);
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
      const candidates = new Set([
        `${safe}_家屋調査報告書.pdf`,
        `${safe.replace(/[\s\u3000]+/g, '')}_家屋調査報告書.pdf`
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
  getReportsDir,
  sanitizeFileNamePart,
  findHomeVisitPdf,
  isAllowedPdfPath
};
