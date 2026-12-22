// js/store/loanStore.js
// リハビリ物品・装具貸出CRUD・返却管理・LocalStorage永続化層

import { normalizeString, normalizePatientId, normalizeDateString } from '../core/dataNormalizer.js';
import { getLocalDateStr } from '../core/dateUtils.js';
import { storageGet } from '../core/storageAdapter.js';
import { writeStorageItem } from './storageWrite.js';
import { appendAuditLog, AUDIT_CATEGORY, AUDIT_ACTION } from './auditLogStore.js';

const STORAGE_KEY = 'reha_loans_master';

/**
 * 初期貸出シードデータ（初回起動・リセット時用サンプル）
 */
const DEFAULT_LOANS = [
  {
    id: 'LN-2026-001',
    patientId: 'P001',
    patientName: '田中 太郎',
    itemName: '短下肢装具（プラスチックAFO 右）',
    ownerType: 'HOSPITAL', // 'HOSPITAL'(院内備品) | 'VENDOR'(業者貸出)
    vendorName: '',
    loanDate: '2026-09-05',
    dueDate: '2026-10-05',
    returnDate: '',
    status: 'ACTIVE', // 'ACTIVE'(貸出中) | 'RETURNED'(返却済)
    notes: '病棟歩行訓練および退院前屋外歩行用。'
  },
  {
    id: 'LN-2026-002',
    patientId: 'P002',
    patientName: '佐藤 花子',
    itemName: 'モジュール型車椅子（チルト＆リクライニング式）',
    ownerType: 'VENDOR',
    vendorName: 'ヤマシタケアサービス',
    loanDate: '2026-09-18',
    dueDate: '2026-10-18',
    returnDate: '',
    status: 'ACTIVE',
    notes: 'デモ機試乗中。シーティング評価実施。'
  },
  {
    id: 'LN-2026-003',
    patientId: 'P003',
    patientName: '鈴木 一郎',
    itemName: 'ロフストランドクラッチ（両側）',
    ownerType: 'HOSPITAL',
    vendorName: '',
    loanDate: '2026-08-10',
    dueDate: '2026-09-10',
    returnDate: '2026-09-08',
    status: 'RETURNED',
    notes: '疼痛軽減に伴い杖歩行自立のため返却完了。'
  }
];

/**
 * @param {unknown} value
 * @returns {string}
 */
function safeText(value) {
  return value == null ? '' : String(value);
}

/**
 * 請求区分を正規化。院内備品は常に NONE。
 * @param {string} ownerType
 * @param {unknown} billingType
 * @returns {'NONE'|'PATIENT_BILLING'}
 */
export function resolveBillingType(ownerType, billingType) {
  if (ownerType !== 'VENDOR') return 'NONE';
  return billingType === 'PATIENT_BILLING' ? 'PATIENT_BILLING' : 'NONE';
}

/**
 * 既存レコード向け。未設定は NONE / 空文字として扱う（保存データは書き換えない）。
 * @param {object|null|undefined} loan
 * @returns {'NONE'|'PATIENT_BILLING'}
 */
export function getLoanBillingType(loan) {
  return resolveBillingType(loan?.ownerType === 'VENDOR' ? 'VENDOR' : 'HOSPITAL', loan?.billingType);
}

/**
 * @param {object} loan
 * @param {string} action
 * @param {string} description
 */
function logLoanAudit(loan, action, description) {
  appendAuditLog({
    category: AUDIT_CATEGORY.LOAN,
    action,
    targetPatientId: loan?.patientId || '',
    targetPatientName: loan?.patientName || '',
    description
  });
}

/**
 * LocalStorageから全貸出レコードを取得する（存在しない場合は初期データを保存）
 * ホワイトリスト再構築は行わず、未知フィールドも保持する。
 * @returns {Array<Object>} 貸出レコード配列
 */
export function getAllLoans() {
  try {
    const raw = storageGet(STORAGE_KEY);
    if (!raw) {
      saveAllLoans(DEFAULT_LOANS);
      return [...DEFAULT_LOANS];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error('getAllLoans parse error:', error);
    return [];
  }
}

/**
 * 全貸出配列をLocalStorageに一括保存する
 * @param {Array<Object>} loans
 * @returns {boolean}
 */
export function saveAllLoans(loans) {
  try {
    if (!Array.isArray(loans)) return false;
    return writeStorageItem(STORAGE_KEY, JSON.stringify(loans));
  } catch (error) {
    console.error('saveAllLoans write error:', error);
    return false;
  }
}

/**
 * 新規物品貸出レコードを作成・登録する
 * @param {Object} rawData
 * @returns {{ success: boolean, loan?: Object, message?: string, storageFailed?: boolean }}
 */
export function registerLoan(rawData) {
  if (!rawData) return { success: false, message: '入力データが空です。' };

  const itemName = normalizeString(rawData.itemName);
  const patientId = normalizePatientId(rawData.patientId);
  const loanDate = normalizeDateString(rawData.loanDate) || getLocalDateStr();

  if (!itemName) return { success: false, message: '品名・装具名は必須です。' };
  if (!patientId) return { success: false, message: '対象患者を選択してください。' };

  const uniqueId = `LN-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000)}`;
  const ownerType = rawData.ownerType === 'VENDOR' ? 'VENDOR' : 'HOSPITAL';

  const newLoan = {
    id: uniqueId,
    patientId,
    patientName: normalizeString(rawData.patientName || '未登録患者'),
    itemName,
    ownerType,
    vendorName: ownerType === 'VENDOR' ? normalizeString(rawData.vendorName || '') : '',
    loanDate,
    dueDate: normalizeDateString(rawData.dueDate),
    returnDate: '',
    status: 'ACTIVE',
    notes: normalizeString(rawData.notes || ''),
    billingType: resolveBillingType(ownerType, rawData.billingType),
    rentalFee: normalizeString(rawData.rentalFee || '')
  };

  const list = getAllLoans();
  list.unshift(newLoan);

  const saved = saveAllLoans(list);
  if (!saved) return { success: false, storageFailed: true };
  logLoanAudit(newLoan, AUDIT_ACTION.CREATE, `物品貸出を登録: ${newLoan.itemName}`);
  return { success: true, loan: newLoan };
}

/**
 * 既存貸出を部分更新する（id / status / returnDate は維持）
 * @param {string} loanId
 * @param {Object} patch
 * @returns {{ success: boolean, loan?: Object, message?: string, storageFailed?: boolean }}
 */
export function updateLoan(loanId, patch = {}) {
  if (!loanId) return { success: false, message: '貸出IDが指定されていません。' };
  const list = getAllLoans();
  const index = list.findIndex((item) => item.id === loanId);
  if (index === -1) return { success: false, message: '対象の貸出記録が見つかりません。' };

  const current = list[index] || {};
  const next = { ...current };

  if (Object.prototype.hasOwnProperty.call(patch, 'patientId')) {
    const patientId = normalizePatientId(patch.patientId);
    if (!patientId) return { success: false, message: '対象患者を選択してください。' };
    next.patientId = patientId;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'patientName')) {
    next.patientName = normalizeString(patch.patientName || '未登録患者');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'itemName')) {
    const itemName = normalizeString(patch.itemName);
    if (!itemName) return { success: false, message: '品名・装具名は必須です。' };
    next.itemName = itemName;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'ownerType')) {
    next.ownerType = patch.ownerType === 'VENDOR' ? 'VENDOR' : 'HOSPITAL';
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'vendorName')) {
    next.vendorName = normalizeString(patch.vendorName || '');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'loanDate')) {
    next.loanDate = normalizeDateString(patch.loanDate) || next.loanDate || getLocalDateStr();
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'dueDate')) {
    next.dueDate = normalizeDateString(patch.dueDate);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'notes')) {
    next.notes = normalizeString(patch.notes || '');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'rentalFee')) {
    next.rentalFee = normalizeString(patch.rentalFee || '');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'billingType')) {
    next.billingType = patch.billingType;
  }

  next.ownerType = next.ownerType === 'VENDOR' ? 'VENDOR' : 'HOSPITAL';
  if (next.ownerType === 'HOSPITAL') {
    next.vendorName = '';
    next.billingType = 'NONE';
  } else {
    next.billingType = resolveBillingType('VENDOR', next.billingType);
    next.vendorName = normalizeString(next.vendorName || '');
  }
  next.rentalFee = normalizeString(next.rentalFee || '');
  next.id = current.id;
  next.status = current.status;
  next.returnDate = current.returnDate;

  list[index] = next;
  const saved = saveAllLoans(list);
  if (!saved) return { success: false, storageFailed: true };
  logLoanAudit(next, AUDIT_ACTION.UPDATE, `物品貸出を編集: ${next.itemName || loanId}`);
  return { success: true, loan: next };
}

/**
 * 貸出中の物品を「返却済み」に更新する
 * @param {string} loanId
 * @param {string} returnDate YYYY-MM-DD
 * @returns {boolean}
 */
export function markAsReturned(loanId, returnDate = '') {
  if (!loanId) return false;
  const list = getAllLoans();
  const index = list.findIndex((item) => item.id === loanId);
  if (index === -1) return false;
  if (list[index].status !== 'ACTIVE') return false;

  const resolvedReturnDate = normalizeDateString(returnDate) || getLocalDateStr();
  list[index].returnDate = resolvedReturnDate;
  list[index].status = 'RETURNED';

  const saved = saveAllLoans(list);
  if (saved) {
    logLoanAudit(list[index], AUDIT_ACTION.UPDATE, `物品を返却済みに更新: ${list[index].itemName || loanId}`);
  }
  return saved;
}

/**
 * 返却済みの貸出を貸出中へ戻す
 * @param {string} loanId
 * @returns {boolean}
 */
export function revertToActive(loanId) {
  if (!loanId) return false;
  const list = getAllLoans();
  const index = list.findIndex((item) => item.id === loanId);
  if (index === -1) return false;
  if (list[index].status !== 'RETURNED') return false;

  list[index].status = 'ACTIVE';
  list[index].returnDate = '';

  const saved = saveAllLoans(list);
  if (saved) {
    logLoanAudit(list[index], AUDIT_ACTION.UPDATE, `物品貸出を貸出中へ戻す: ${list[index].itemName || loanId}`);
  }
  return saved;
}

/**
 * 物品貸出レコードを完全に削除する
 * @param {string} loanId
 * @returns {boolean}
 */
export function deleteLoan(loanId) {
  if (!loanId) return false;
  const list = getAllLoans();
  const target = list.find((item) => item.id === loanId);
  const filtered = list.filter((item) => item.id !== loanId);
  if (filtered.length === list.length) return false;
  const saved = saveAllLoans(filtered);
  if (saved && target) {
    logLoanAudit(target, AUDIT_ACTION.DELETE, `物品貸出を削除: ${target.itemName || loanId}`);
  }
  return saved;
}

/**
 * 物品貸出リストをステータス・所有区分・請求区分・キーワードで絞り込む
 * @param {Object} filterOptions { status, ownerType, billingType, keyword }
 * @returns {Array<Object>}
 */
export function filterLoans(filterOptions = {}) {
  const { status = 'ALL', ownerType = 'ALL', billingType = 'ALL', keyword = '' } = filterOptions;
  let list = getAllLoans();

  if (status && status !== 'ALL') {
    list = list.filter((item) => item?.status === status);
  }

  if (ownerType && ownerType !== 'ALL') {
    list = list.filter((item) => item?.ownerType === ownerType);
  }

  if (billingType && billingType !== 'ALL') {
    list = list.filter((item) => getLoanBillingType(item) === billingType);
  }

  if (keyword && String(keyword).trim()) {
    const q = normalizeString(keyword).toLowerCase();
    list = list.filter((item) => {
      const matchItem = safeText(item?.itemName).toLowerCase().includes(q);
      const matchPatient = safeText(item?.patientName).toLowerCase().includes(q);
      const matchId = safeText(item?.patientId).toLowerCase().includes(q);
      const matchVendor = safeText(item?.vendorName).toLowerCase().includes(q);
      return matchItem || matchPatient || matchId || matchVendor;
    });
  }

  return list;
}
