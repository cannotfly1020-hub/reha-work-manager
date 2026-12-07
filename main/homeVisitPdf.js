// main/homeVisitPdf.js
// 家屋調査アプリ（reha-home-visit）が出力した報告書PDFの検索・パス検証（Electron 非依存・テスト可能）
// 既定の連携フォルダ（家屋調査アプリ reha-home-visit の最新仕様）:
//   第1優先 <Documents>/家屋調査報告書PDF
//   第2優先 <Documents>/RehaHomeVisitReports（旧バージョン互換フォールバック）
// 参照フォルダを変更した場合（customFolderPath）は、そのフォルダのみを検索・検証対象にする
//（パスの保存はレンダラの localStorage。PDF本体は保存しない）

const fs = require('fs');
const path = require('path');

const REPORTS_DIR_NAME = '家屋調査報告書PDF';
const LEGACY_REPORTS_DIR_NAME = 'RehaHomeVisitReports';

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
 * 検索・検証の対象フォルダ（優先順）を決める
 * - customFolderPath が絶対パスで指定されている → そのフォルダのみ
 * - 未指定 → 最新 `家屋調査報告書PDF` → 旧 `RehaHomeVisitReports`（後方互換）
 * @param {string} documentsPath app.getPath('documents')
 * @param {string} [customFolderPath]
 * @returns {{ dirs: string[], isCustom: boolean }}
 */
function resolveSearchDirs(documentsPath, customFolderPath) {
  const custom = typeof customFolderPath === 'string' ? customFolderPath.trim() : '';
  if (custom && path.isAbsolute(custom)) {
    return { dirs: [custom], isCustom: true };
  }
  return { dirs: [getReportsDir(documentsPath), getLegacyReportsDir(documentsPath)], isCustom: false };
}

/**
 * ファイル名に使えない文字を '_' へ置換
 * @param {string} value
 * @returns {string}
 */
function sanitizeFileNamePart(value) {
  return String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
}

/** `{氏名}(様)_家屋調査報告書(_YYYYMMDD).pdf`（氏名部分をキャプチャ） */
const NAME_PDF_PATTERN = /^(.+?)様?_家屋調査報告書(?:_\d{8})?\.pdf$/i;

/**
 * 氏名の照合用正規化（NFKC・空白・記号除去）
 * @param {string} value
 * @returns {string}
 */
function normalizeNameForMatch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\s_\-・･.,、。，．()（）\[\]「」'"]/g, '')
    .toLowerCase();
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

    const patientId = sanitizeFileNamePart(query?.patientId).trim();
    const patientName = String(query?.patientName ?? '').trim();
    const pdfNames = fs.readdirSync(dir).filter(isPdfName);

    let matches = [];
    if (patientId) {
      const prefix = `${patientId}_`;
      matches = pdfNames.filter((name) => name.startsWith(prefix));
    }

    if (matches.length === 0 && patientName) {
      // `{氏名}様_家屋調査報告書.pdf` / `{氏名}様_家屋調査報告書_{YYYYMMDD}.pdf` / 旧 `{氏名}_家屋調査報告書.pdf`
      // 氏名は空白（半角・全角）・記号のゆれを無視して比較する
      const target = normalizeNameForMatch(patientName);
      if (target) {
        matches = pdfNames.filter((name) => {
          const m = NAME_PDF_PATTERN.exec(name);
          return Boolean(m) && normalizeNameForMatch(m[1]) === target;
        });
      }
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
  getReportsDir,
  getLegacyReportsDir,
  resolveSearchDirs,
  sanitizeFileNamePart,
  findHomeVisitPdf,
  isAllowedPdfPath
};
