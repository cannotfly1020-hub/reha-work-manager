// js/ui/systemFolderSettingsUi.js
// 施設設定タブ「システム・外部フォルダ連携」の表示・即時保存操作

import { showToast } from './toast.js';
import {
  handleSelectSharedFolder,
  handleOpenSharedFolder,
  refreshSharedFolderStatusUi
} from './sharedFolderUi.js';
import {
  getHomeVisitPdfFolder,
  setHomeVisitPdfFolder
} from '../core/homeVisitPdfFolderSettings.js';

function getBridge() {
  return window.desktopApp || window.electronBackup || null;
}

function shortenPath(pathStr, max = 72) {
  const s = String(pathStr || '');
  if (s.length <= max) return s;
  return `…${s.slice(-(max - 1))}`;
}

/** 共有マスター行を更新 */
async function refreshFacilitySharedFolderRow() {
  const label = document.getElementById('facilitySharedFolderPathLabel');
  if (!label) return;
  const bridge = getBridge();
  if (!bridge?.getSharedFolderPath) {
    label.textContent = '共有先: デスクトップ版でのみ設定できます';
    label.title = '';
    return;
  }
  try {
    const info = await bridge.getSharedFolderPath();
    const path = info?.configuredPath || info?.path || '';
    const configured = Boolean(info?.configuredPath);
    label.textContent = configured
      ? `共有先: ${shortenPath(path)}`
      : `共有先: 未設定（フォールバック: ${shortenPath(info?.path || 'ローカル')}）`;
    label.title = path || '';
  } catch (_) {
    label.textContent = '共有先: 取得失敗';
    label.title = '';
  }
}

/** 日次バックアップ行を更新 */
async function refreshFacilityBackupFolderRow() {
  const label = document.getElementById('facilityBackupFolderPathLabel');
  const resetBtn = document.getElementById('btnFacilityResetBackupFolder');
  if (!label) return;
  const bridge = getBridge();
  if (!bridge?.getBackupFolderPath) {
    label.textContent = '保存先: デスクトップ版でのみ変更できます（既定: ドキュメント/リハ業務管理_自動バックアップ）';
    label.title = '';
    if (resetBtn) resetBtn.style.display = 'none';
    return;
  }
  try {
    const info = await bridge.getBackupFolderPath();
    const path = info?.path || info?.defaultPath || '';
    label.textContent = info?.isCustom
      ? `保存先: ${shortenPath(path)}（カスタム）`
      : `保存先: 初期フォルダ（${shortenPath(path)}）`;
    label.title = path;
    if (resetBtn) resetBtn.style.display = info?.isCustom ? 'inline-block' : 'none';
  } catch (_) {
    label.textContent = '保存先: 取得失敗';
    if (resetBtn) resetBtn.style.display = 'none';
  }
}

/** 家屋調査PDF参照行を更新 */
function refreshFacilityHomeVisitFolderRow() {
  const label = document.getElementById('facilityHomeVisitFolderPathLabel');
  const resetBtn = document.getElementById('btnFacilityResetHomeVisitFolder');
  if (!label) return;
  const custom = getHomeVisitPdfFolder();
  if (custom) {
    const name = custom.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || custom;
    label.textContent = `参照先: ${name}`;
    label.title = custom;
  } else {
    label.textContent = '参照先: 初期フォルダ（家屋調査報告書PDF）';
    label.title = 'ドキュメント/家屋調査報告書PDF（旧 RehaHomeVisitReports も互換検索）';
  }
  if (resetBtn) resetBtn.style.display = custom ? 'inline-block' : 'none';
}

/** 施設タブ内の3フォルダ表示をまとめて更新 */
export async function refreshSystemFolderSettingsUi() {
  refreshFacilityHomeVisitFolderRow();
  await Promise.all([
    refreshFacilitySharedFolderRow(),
    refreshFacilityBackupFolderRow(),
    refreshSharedFolderStatusUi().catch(() => null)
  ]);
}

async function selectBackupFolder() {
  const bridge = getBridge();
  if (!bridge?.selectBackupFolder) {
    showToast('バックアップフォルダの変更はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  const res = await bridge.selectBackupFolder();
  if (res?.canceled) return;
  if (!res?.success) {
    showToast(res?.message || 'バックアップフォルダを変更できませんでした', 'error');
    return;
  }
  showToast(res.message || `バックアップ保存先: ${res.path}`, 'success');
  await refreshFacilityBackupFolderRow();
}

async function resetBackupFolder() {
  const bridge = getBridge();
  if (!bridge?.resetBackupFolder) {
    showToast('バックアップフォルダの初期化はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  const res = await bridge.resetBackupFolder();
  if (!res?.success) {
    showToast(res?.message || '初期化に失敗しました', 'error');
    return;
  }
  showToast(res.message || 'バックアップ保存先を初期フォルダに戻しました', 'success');
  await refreshFacilityBackupFolderRow();
}

async function openBackupFolder() {
  const bridge = getBridge();
  if (!bridge?.openBackupFolder) {
    showToast('バックアップフォルダを開く機能はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  const res = await bridge.openBackupFolder();
  if (res?.success === false) {
    showToast(res.message || 'フォルダを開けませんでした', 'warn');
    return;
  }
  showToast('📂 バックアップフォルダを開きました', 'success');
}

async function selectHomeVisitFolder() {
  const bridge = getBridge();
  if (!bridge?.selectHomeVisitPdfFolder) {
    showToast('参照フォルダの変更はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  const res = await bridge.selectHomeVisitPdfFolder(getHomeVisitPdfFolder());
  if (!res || res.canceled || !res.folderPath) return;
  setHomeVisitPdfFolder(res.folderPath);
  showToast(`家屋調査PDF参照先: ${res.folderPath}`, 'success');
  refreshFacilityHomeVisitFolderRow();
}

function resetHomeVisitFolder() {
  setHomeVisitPdfFolder('');
  showToast('家屋調査PDF参照先を初期フォルダに戻しました', 'success');
  refreshFacilityHomeVisitFolderRow();
}

async function openHomeVisitFolder() {
  const bridge = getBridge();
  if (!bridge?.openHomeVisitPdfFolder) {
    showToast('参照フォルダを開く機能はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  const res = await bridge.openHomeVisitPdfFolder(getHomeVisitPdfFolder());
  if (!res?.success) {
    showToast(res?.message || 'フォルダを開けませんでした', 'warn');
    return;
  }
  showToast(`📂 参照フォルダを開きました${res.path ? `: ${res.path}` : ''}`, 'success');
}

/** 施設設定モーダル内のフォルダ操作ボタンを一度だけバインド */
export function setupSystemFolderSettingsUi() {
  const root = document.getElementById('systemExternalFolderSection');
  if (!root || root.dataset.bound === '1') return;
  root.dataset.bound = '1';

  document.getElementById('btnFacilitySelectSharedFolder')?.addEventListener('click', async () => {
    await handleSelectSharedFolder();
    await refreshFacilitySharedFolderRow();
  });
  document.getElementById('btnFacilityOpenSharedFolder')?.addEventListener('click', () => {
    handleOpenSharedFolder();
  });

  document.getElementById('btnFacilitySelectBackupFolder')?.addEventListener('click', () => {
    selectBackupFolder();
  });
  document.getElementById('btnFacilityResetBackupFolder')?.addEventListener('click', () => {
    resetBackupFolder();
  });
  document.getElementById('btnFacilityOpenBackupFolder')?.addEventListener('click', () => {
    openBackupFolder();
  });

  document.getElementById('btnFacilitySelectHomeVisitFolder')?.addEventListener('click', () => {
    selectHomeVisitFolder();
  });
  document.getElementById('btnFacilityResetHomeVisitFolder')?.addEventListener('click', () => {
    resetHomeVisitFolder();
  });
  document.getElementById('btnFacilityOpenHomeVisitFolder')?.addEventListener('click', () => {
    openHomeVisitFolder();
  });
}

/**
 * Excel出力の案内バーから施設設定（フォルダセクション）を開く
 * @param {() => void} [openStaffModal]
 */
export function setupExportFolderSettingsHint(openStaffModal) {
  document.getElementById('btnOpenFacilityFolderSettingsFromExport')?.addEventListener('click', () => {
    if (typeof openStaffModal === 'function') openStaffModal();
    else document.getElementById('btnOpenStaffSettings')?.click();
    // 施設タブへ
    document.getElementById('tabBtnFacility')?.click();
    setTimeout(() => {
      document.getElementById('systemExternalFolderSection')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 100);
  });
}
