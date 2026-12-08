// js/core/homeVisitPdfFolderSettings.js
// 家屋調査PDF参照フォルダ（パスのみ localStorage 保存。PDF本体は保存しない）

export const HOME_VISIT_PDF_FOLDER_KEY = 'reha-work-manager:homeVisitPdfFolder';

/** @returns {string} カスタム参照フォルダ（未設定は ''＝初期フォルダ） */
export function getHomeVisitPdfFolder() {
  try {
    return String(localStorage.getItem(HOME_VISIT_PDF_FOLDER_KEY) || '').trim();
  } catch (_) {
    return '';
  }
}

/** @param {string} folderPath 空文字で初期フォルダへ戻す */
export function setHomeVisitPdfFolder(folderPath) {
  try {
    if (folderPath) localStorage.setItem(HOME_VISIT_PDF_FOLDER_KEY, folderPath);
    else localStorage.removeItem(HOME_VISIT_PDF_FOLDER_KEY);
  } catch (_) {
    // 保存不可の環境では初期フォルダのまま
  }
}
