// main/homeVisitPdf.js
// 家屋調査アプリ（reha-home-visit）が出力した報告書PDFの検索・パス検証（Electron 非依存・テスト可能）
// 既定の連携フォルダ（家屋調査アプリ reha-home-visit の最新仕様）:
//   第1優先 <Documents>/家屋調査報告書PDF
//   第2優先 <Documents>/RehaHomeVisitReports（旧バージョン互換フォールバック）
// ユーザーが「連携PDFフォルダを変更」で指定した場合は userData の設定ファイルのパスを優先する

const fs = require('fs');
const path = require('path');

const REPORTS_DIR_NAME = '家屋調査報告書PDF';
const LEGACY_REPORTS_DIR_NAME = 'RehaHomeVisitReports';
const CONFIG_FILE_NAME = 'home-visit-config.json';

/**
 * 最新の標準フォルダ
 * @param {string} documentsPath app.getPath('documents')
 * @returns {string}
 */
function getReportsDir(documentsPath) {
  return path.join(documentsPath, REPORTS_DIR_NAME);
}

/**
 * 旧バージョン互換フォルダ
 * @param {string} documentsPath
 * @returns {string}
 */
function getLegacyReportsDir(documentsPath) {
  return path.join(documentsPath, LEGACY_REPORTS_DIR_NAME);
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
 * 実際に使う連携PDFフォルダ
 * - ユーザーがフォルダを指定している場合: そのフォルダのみ（dirs = [custom]）
 * - 未指定: 最新 `家屋調査報告書PDF` → 旧 `RehaHomeVisitReports` の順（dirs）。dir/exists は最新フォルダ側
 * @param {string} documentsPath app.getPath('documents')
 * @param {string} userDataPath app.getPath('userData')
 * @returns {{ dir: string, dirs: string[], isCustom: boolean, exists: boolean }}
 */
function resolveReportsDir(documentsPath, userDataPath) {
  const custom = loadCustomReportsDir(userDataPath);
  const dir = custom || getReportsDir(documentsPath);
  const dirs = custom ? [custom] : [dir, getLegacyReportsDir(documentsPath)];
  let exists = false;
  try {
    exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  } catch (_) {
    exists = false;
  }
  return { dir, dirs, isCustom: Boolean(custom), exists };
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
 * 1つのフォルダ内から患者のPDFを探す（複数該当時は更新日時が最新の1件）
 * 1) 患者IDあり: ファイル名が `${patientId}_` で始まる .pdf
 *    （`P001_田中太郎様_家屋調査報告書.pdf` / `P001_家屋調査報告書.pdf` / 旧形式すべて）
 * 2) IDなし or ID一致なし: 氏名の空白（半角・全角）を除いた compactName で
 *    `${compactName}様_家屋調査報告書_*.pdf`（日付付き）/ `${compactName}様_家屋調査報告書.pdf` /
 *    `${compactName}_家屋調査報告書.pdf`（旧形式）。氏名の空白ありの表記ゆれも許容。
 * @param {string} dir
 * @param {{ patientId?: string, patientName?: string }} query
 * @returns {{ exists: boolean, filePath?: string, fileName?: string, updatedAt?: string }}
 */
function findPdfInDir(dir, query) {
  try {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return { exists: false };
    }

    const patientId = String(query?.patientId ?? '').trim();
    const patientName = String(query?.patientName ?? '').trim();
    const pdfNames = fs.readdirSync(dir).filter(isPdfName);

    let matches = [];
    if (patientId) {
      const prefix = `${patientId}_`;
      matches = pdfNames.filter((name) => name.startsWith(prefix));
    }

    if (matches.length === 0 && patientName) {
      const safe = sanitizeFileNamePart(patientName);
      const compact = safe.replace(/[\s\u3000]+/g, '');
      const names = [...new Set([compact, safe].filter(Boolean))];
      const exactSet = new Set();
      const datedPrefixes = [];
      names.forEach((n) => {
        exactSet.add(`${n}様_家屋調査報告書.pdf`.toLowerCase());
        exactSet.add(`${n}_家屋調査報告書.pdf`.toLowerCase());
        datedPrefixes.push(`${n}様_家屋調査報告書_`.toLowerCase());
      });
      matches = pdfNames.filter((name) => {
        const lower = name.toLowerCase();
        return exactSet.has(lower) || datedPrefixes.some((pre) => lower.startsWith(pre));
      });
    }

    let best = null;
    matches.forEach((name) => {
      const filePath = path.join(dir, name);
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
 * 連携フォルダ（単一 or 優先順の配列）から患者のPDFを探す。
 * 配列は先頭（最新フォルダ）を優先し、見つからない場合のみ次（旧フォルダ）を検索する。
 * @param {string|string[]} reportsDirs
 * @param {{ patientId?: string, patientName?: string }} query
 * @returns {{ exists: boolean, filePath?: string, fileName?: string, updatedAt?: string }}
 */
function findHomeVisitPdf(reportsDirs, query) {
  const dirs = Array.isArray(reportsDirs) ? reportsDirs : [reportsDirs];
  for (const dir of dirs) {
    const res = findPdfInDir(dir, query);
    if (res.exists) return res;
  }
  return { exists: false };
}

/**
 * パストラバーサル防止: 許可ディレクトリ（複数可）配下の実在する .pdf ファイルのみ許可
 * （シンボリックリンクは実体パスで再検証する。前方一致だけの別フォルダ・`..` は拒否）
 * @param {string|string[]} reportsDirs
 * @param {string} filePath
 * @returns {boolean}
 */
function isAllowedPdfPath(reportsDirs, filePath) {
  try {
    if (typeof filePath !== 'string' || !filePath) return false;
    if (!isPdfName(filePath)) return false;
    const roots = (Array.isArray(reportsDirs) ? reportsDirs : [reportsDirs]).filter(Boolean);
    if (roots.length === 0) return false;

    const target = fs.realpathSync(path.resolve(filePath));
    if (!isPdfName(target)) return false;

    const insideRoot = roots.some((dir) => {
      try {
        const root = fs.realpathSync(dir);
        const relative = path.relative(root, target);
        return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
      } catch (_) {
        return false;
      }
    });
    return insideRoot && fs.statSync(target).isFile();
  } catch (_) {
    return false;
  }
}

module.exports = {
  REPORTS_DIR_NAME,
  LEGACY_REPORTS_DIR_NAME,
  CONFIG_FILE_NAME,
  getReportsDir,
  getLegacyReportsDir,
  loadCustomReportsDir,
  saveCustomReportsDir,
  resolveReportsDir,
  sanitizeFileNamePart,
  findHomeVisitPdf,
  isAllowedPdfPath
};
