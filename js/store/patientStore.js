// js/store/patientStore.js
// 患者マスターCRUD・LocalStorage永続化・ステータス管理(継続/終了・退院)・計画書ステータス同期・消炎鎮痛制御層
// ★検索: ひらがな⇄カタカナ・全角⇄半角英数の相互一致対応

import {
  normalizeString, normalizePatientId, normalizeDateString, normalizeToKatakana
} from '../core/dataNormalizer.js';
import {
  normalizeHospitalizations, validateHospitalizations
} from '../core/hospitalizationUtils.js';
import { storageGet } from '../core/storageAdapter.js';
import { writeStorageItem } from './storageWrite.js';
import { appendAuditLog, AUDIT_CATEGORY, AUDIT_ACTION } from './auditLogStore.js';

const STORAGE_KEY = 'reha_patients_master';

/**
 * 患者の通院・入院ステータス定数
 */
export const PATIENT_STATUS = {
  ACTIVE: 'ACTIVE',           // 通院・入院中（継続）
  DISCONTINUED: 'DISCONTINUED' // 終了・退院（中止）
};

/**
 * 終了・退院日の正規化（YYYY-MM-DD）
 * @param {Object} patient
 * @returns {string}
 */
function resolveExitDateStr(patient) {
  if (!patient) return '';
  const raw = patient.exitDate
    || patient.plannedDischargeDate
    || patient.dischargeDate
    || patient.discontinuedDate
    || patient.endDate
    || '';
  if (!raw || typeof raw !== 'string') return '';
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw.trim().slice(0, 10);
}

/**
 * 基準日時点で患者が退院・終了しているかを動的判定
 * - 未来の exitDate → 継続（退院予定）
 * - 当日・過去の exitDate → 終了（退院済）自動移行
 * - 日付未設定 → 保存済み status を採用
 * @param {Object} patient
 * @param {Date|string} [asOf=new Date()]
 * @returns {{ isEffectiveDiscontinued: boolean, isPlannedFuture: boolean, exitDateStr: string }}
 */
export function evaluatePatientStatus(patient, asOf = new Date()) {
  const exitDateStr = resolveExitDateStr(patient);

  if (!exitDateStr) {
    const isDisc = patient?.status === PATIENT_STATUS.DISCONTINUED;
    return { isEffectiveDiscontinued: isDisc, isPlannedFuture: false, exitDateStr: '' };
  }

  let asOfStr = '';
  if (asOf instanceof Date && !isNaN(asOf.getTime())) {
    const y = asOf.getFullYear();
    const m = String(asOf.getMonth() + 1).padStart(2, '0');
    const d = String(asOf.getDate()).padStart(2, '0');
    asOfStr = `${y}-${m}-${d}`;
  } else {
    asOfStr = String(asOf).slice(0, 10);
  }

  // 退院日・終了日が今日以前（到達済み）なら自動的に終了・退院扱い
  if (asOfStr && asOfStr >= exitDateStr) {
    return { isEffectiveDiscontinued: true, isPlannedFuture: false, exitDateStr };
  }

  // 退院日が今日より未来なら、まだ継続中（未来の予定）
  return { isEffectiveDiscontinued: false, isPlannedFuture: true, exitDateStr };
}

/**
 * 初期シードデータ（未登録時のフォールバック用サンプル）
 */
const DEFAULT_PATIENTS = [
  {
    id: 'P001',
    name: '田中 太郎',
    nameKana: 'タナカ タロウ',
    diseaseName: '右大腿骨頸部骨折 術後',
    category: 'INPATIENT',
    status: PATIENT_STATUS.ACTIVE,
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'CARE',
    planStatus: 'PLAN_2_FOLLOW',
    admissionDate: '2026-09-01',
    priorAdmissionDate: '',
    earlyBonusStartDate: '2026-09-01',
    onsetDate: '2026-08-28',
    defaultUnits: 3,
    notes: '歩行訓練中心。疼痛注意。'
  },
  {
    id: 'P002',
    name: '佐藤 花子',
    nameKana: 'サトウ ハナコ',
    diseaseName: '脳梗塞後遺症（左片麻痺）',
    category: 'INPATIENT',
    status: PATIENT_STATUS.ACTIVE,
    diseaseType: 'CEREBROVASCULAR',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '2026-09-15',
    priorAdmissionDate: '',
    earlyBonusStartDate: '2026-09-15',
    onsetDate: '2026-09-10',
    defaultUnits: 3,
    notes: '上肢機能訓練およびADL練習'
  },
  {
    id: 'P003',
    name: '鈴木 一郎',
    nameKana: 'スズキ イチロウ',
    diseaseName: '腰部脊柱管狭窄症',
    category: 'OUTPATIENT',
    status: PATIENT_STATUS.ACTIVE,
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'SUPPORT',
    planStatus: 'PLAN_1_FOLLOW',
    admissionDate: '',
    priorAdmissionDate: '',
    earlyBonusStartDate: '',
    onsetDate: '2026-06-01',
    defaultUnits: 3,
    notes: '維持期・外来リハビリ'
  },
  {
    id: 'P004',
    name: '高橋 健二',
    nameKana: 'タカハシ ケンジ',
    diseaseName: '変形性膝関節症（物療）',
    category: 'OUTPATIENT',
    status: PATIENT_STATUS.ACTIVE,
    diseaseType: 'ANALGESIA',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '',
    priorAdmissionDate: '',
    earlyBonusStartDate: '',
    onsetDate: '2026-09-01',
    defaultUnits: 3,
    notes: '外来・消炎鎮痛処置（温熱・低周波）'
  },
  {
    id: 'P005',
    name: '伊藤 幸子',
    nameKana: 'イトウ サチコ',
    diseaseName: '頸椎症性神経根症（入院物療）',
    category: 'INPATIENT',
    status: PATIENT_STATUS.ACTIVE,
    diseaseType: 'ANALGESIA',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '2026-09-20',
    priorAdmissionDate: '',
    earlyBonusStartDate: '2026-09-20',
    onsetDate: '2026-09-15',
    defaultUnits: 3,
    notes: '病棟牽引・消炎鎮痛処置'
  }
];

/**
 * 主担当セラピストIDを正規化（NONE/ANALGESIA/空白 → ''）
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeMainTherapistId(value) {
  const id = String(value ?? '').trim();
  if (!id || id === 'NONE' || id === 'ANALGESIA') return '';
  return id;
}

/**
 * 患者オブジェクトから主担当IDを解決（mainTherapistId 優先、旧キー互換）
 * @param {object|null|undefined} patient
 * @returns {string}
 */
export function resolveMainTherapistIdFromPatient(patient) {
  if (!patient || typeof patient !== 'object') return '';
  return normalizeMainTherapistId(
    patient.mainTherapistId
    ?? patient.assignedTherapistId
    ?? patient.primaryTherapistId
    ?? patient.therapistId
    ?? ''
  );
}

export function getAllPatients(includeDiscontinued = true) {
  try {
    const raw = storageGet(STORAGE_KEY);
    if (!raw) {
      saveAllPatients(DEFAULT_PATIENTS);
      return [...DEFAULT_PATIENTS];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    // 既存データに status / defaultUnits がない場合は補完
    const normalized = parsed.map((p) => {
      const rawUnits = Number(p.defaultUnits);
      const defaultUnits = Number.isFinite(rawUnits)
        ? Math.min(4, Math.max(1, Math.round(rawUnits)))
        : 3;
      // 旧データ: exitDate 未設定なら旧フィールドから補完（破壊しない）
      const exitDate = p.exitDate
        || p.discontinuedDate
        || p.endDate
        || p.plannedDischargeDate
        || p.dischargeDate
        || '';
      const next = {
        ...p,
        status: p.status || PATIENT_STATUS.ACTIVE,
        defaultUnits,
        exitDate,
        // 旧データ補完: 前医入院日未定義なら空文字（早期加算は未入力時 admissionDate）
        priorAdmissionDate: normalizeDateString(p.priorAdmissionDate || ''),
        // 主担当: 旧キーのみのデータは mainTherapistId へ補完（1キー統一）
        mainTherapistId: resolveMainTherapistIdFromPatient(p)
      };
      // 旧キー force13UnitsLimit を force13Limit へ引き継ぐ
      if (p.force13UnitsLimit === true) next.force13Limit = true;
      // 配列がある既存レコードだけ正規化。未定義の旧データへ空配列は付けない
      if (Array.isArray(p.hospitalizations)) {
        next.hospitalizations = normalizeHospitalizations(p.hospitalizations);
      }
      return next;
    });

    if (includeDiscontinued) return normalized;
    // ★exitDate 到来による動的終了を反映（通院中パレット・検索用）
    return normalized.filter((p) => !evaluatePatientStatus(p).isEffectiveDiscontinued);
  } catch (error) {
    console.error('getAllPatients error:', error);
    return [];
  }
}

export function getPatientById(id) {
  if (!id) return null;
  const targetId = normalizePatientId(id);
  const patients = getAllPatients(true);
  return patients.find((p) => p.id === targetId) || null;
}

export function saveAllPatients(patients) {
  try {
    if (!Array.isArray(patients)) return false;
    return writeStorageItem(STORAGE_KEY, JSON.stringify(patients));
  } catch (error) {
    console.error('saveAllPatients error:', error);
    return false;
  }
}

export function upsertPatient(rawData) {
  if (!rawData) return { success: false, message: '入力データが空です。' };

  const id = normalizePatientId(rawData.id);
  const name = normalizeString(rawData.name);
  if (!id) return { success: false, message: '患者IDは必須です。' };
  if (!name) return { success: false, message: '患者氏名は必須です。' };

  // ★終了・退院日の正本。フォームが exitDate を渡したらそれを優先（空＝クリア）。
  // 旧呼び出し互換: exitDate キー未指定時のみ旧フィールドから採用。
  const exitDate = Object.prototype.hasOwnProperty.call(rawData, 'exitDate')
    ? normalizeDateString(rawData.exitDate || '')
    : normalizeDateString(
      rawData.discontinuedDate
      || rawData.endDate
      || rawData.plannedDischargeDate
      || rawData.dischargeDate
      || ''
    );

  const list = getAllPatients(true);
  const existingIndex = list.findIndex((p) => p.id === id);
  const prev = existingIndex >= 0 ? list[existingIndex] : null;

  // 主担当: raw の新・旧キー → 既存値の順。NONE/ANALGESIA は未設定へ正規化して mainTherapistId 1キーに統一
  const mainTherapistId = normalizeMainTherapistId(
    rawData.mainTherapistId
    ?? rawData.assignedTherapistId
    ?? rawData.primaryTherapistId
    ?? rawData.therapistId
    ?? prev?.mainTherapistId
    ?? ''
  );

  // 入退院履歴: 未指定の部分更新は既存を保持。配列が渡されたときだけ検証・正規化して保存
  let hospitalizations;
  const hospitalizationsSpecified = Object.prototype.hasOwnProperty.call(rawData, 'hospitalizations')
    && rawData.hospitalizations !== undefined;
  if (!hospitalizationsSpecified) {
    if (prev && Array.isArray(prev.hospitalizations)) {
      hospitalizations = prev.hospitalizations;
    }
  } else if (Array.isArray(rawData.hospitalizations)) {
    const checked = validateHospitalizations(rawData.hospitalizations);
    if (!checked.valid) {
      return { success: false, message: checked.errors.join(' / ') || '入退院履歴が不正です。' };
    }
    hospitalizations = checked.normalized;
  } else {
    return { success: false, message: '入退院履歴の形式が不正です。' };
  }

  const cleanPatient = {
    id,
    name,
    nameKana: normalizeString(rawData.nameKana || ''),
    diseaseName: normalizeString(rawData.diseaseName || '未記入'),
    category: rawData.category === 'OUTPATIENT' ? 'OUTPATIENT' : 'INPATIENT',
    status: rawData.status === PATIENT_STATUS.DISCONTINUED ? PATIENT_STATUS.DISCONTINUED : PATIENT_STATUS.ACTIVE,
    diseaseType: ['LOCOMOTIVE', 'CEREBROVASCULAR', 'DISUSE', 'ANALGESIA'].includes(rawData.diseaseType)
      ? rawData.diseaseType : 'LOCOMOTIVE',
    careInsuranceType: ['NONE', 'SUPPORT', 'CARE', 'APPLYING'].includes(rawData.careInsuranceType)
      ? rawData.careInsuranceType : 'NONE',
    planStatus: ['NOT_YET', 'PLAN_1_FOLLOW', 'PLAN_2_FOLLOW'].includes(rawData.planStatus)
      ? rawData.planStatus : 'NOT_YET',
    admissionDate: normalizeDateString(rawData.admissionDate),
    // 転院患者用: 早期加算起算は priorAdmissionDate || admissionDate
    priorAdmissionDate: normalizeDateString(rawData.priorAdmissionDate || ''),
    // 後方互換フィールド: 保存時は入院日に揃える（判定自体は priorAdmissionDate 優先）
    earlyBonusStartDate: normalizeDateString(rawData.admissionDate),
    onsetDate: normalizeDateString(rawData.onsetDate),
    exitDate,
    // 後方互換ミラー（月間単位表・旧読取経路は同一日を参照）
    plannedDischargeDate: exitDate,
    discontinuedDate: exitDate,
    endDate: exitDate,
    // 旧キー force13UnitsLimit も force13Limit へ統合。両キー未指定の更新では既存値を保持
    force13Limit: (() => {
      if (rawData.force13UnitsLimit === true) return true;
      if (rawData.force13Limit !== undefined) return Boolean(rawData.force13Limit);
      if (rawData.force13UnitsLimit !== undefined) return Boolean(rawData.force13UnitsLimit);
      return prev?.force13UnitsLimit === true;
    })(),
    defaultUnits: (() => {
      const rawUnits = Number(rawData.defaultUnits);
      if (!Number.isFinite(rawUnits)) return 3;
      return Math.min(4, Math.max(1, Math.round(rawUnits)));
    })(),
    notes: normalizeString(rawData.notes || ''),
    mainTherapistId
  };
  if (hospitalizations !== undefined) {
    cleanPatient.hospitalizations = hospitalizations;
  }

  if (existingIndex >= 0) list[existingIndex] = cleanPatient;
  else list.push(cleanPatient);

  const saved = saveAllPatients(list);
  if (!saved) return { success: false, storageFailed: true };

  try {
    const becameDisc = cleanPatient.status === PATIENT_STATUS.DISCONTINUED
      && prev?.status !== PATIENT_STATUS.DISCONTINUED;
    const exitChanged = Boolean(cleanPatient.exitDate)
      && cleanPatient.exitDate !== (prev?.exitDate || '');
    let action = prev ? AUDIT_ACTION.UPDATE : AUDIT_ACTION.CREATE;
    let description = prev
      ? `患者台帳を更新（${cleanPatient.name}）`
      : `患者を新規登録（${cleanPatient.name}）`;
    if (becameDisc || (exitChanged && cleanPatient.status === PATIENT_STATUS.DISCONTINUED)) {
      action = AUDIT_ACTION.DISCONTINUE;
      description = `終了・退院を設定（${cleanPatient.exitDate || '日付なし'}）: ${cleanPatient.name}`;
    }
    appendAuditLog({
      category: AUDIT_CATEGORY.PATIENT,
      action,
      targetPatientId: cleanPatient.id,
      targetPatientName: cleanPatient.name,
      description
    });
  } catch (_) { /* ignore audit failures */ }

  return { success: true, patient: cleanPatient };
}

/**
 * 起算日・疾患区分の変更に伴う planStatus リセット確認を出すか判定（純粋関数）
 * - 既存患者（prev あり）で、変更前の planStatus が NOT_YET 以外
 * - 起算日が（空でない値へ）変更された、または疾患区分が変更された（疾患名テキストのみの修正は対象外）
 * - 今回フォームで planStatus を NOT_YET に手動変更していない
 * - 変更後が消炎鎮痛（計画書算定対象外）の場合は対象外
 * @param {object|null} prev 変更前の患者
 * @param {object} next 保存しようとする rawData（planStatus / onsetDate / diseaseType）
 * @returns {boolean}
 */
export function shouldOfferPlanStatusReset(prev, next) {
  if (!prev || !next) return false;
  if (String(prev.planStatus || 'NOT_YET') === 'NOT_YET') return false;
  if (String(next.planStatus || 'NOT_YET') === 'NOT_YET') return false;
  if (next.diseaseType === 'ANALGESIA') return false;

  const newOnset = normalizeDateString(next.onsetDate || '');
  const prevOnset = normalizeDateString(prev.onsetDate || '');
  const onsetChanged = newOnset !== '' && prevOnset !== newOnset;
  const diseaseTypeChanged = String(prev.diseaseType || '') !== String(next.diseaseType || '');
  return onsetChanged || diseaseTypeChanged;
}

/**
 * 時間割等からの計画書算定実績確定に伴い、患者の計画書ステータスを更新する
 *
 * マッピング（台帳の有効値は NOT_YET / PLAN_1_FOLLOW / PLAN_2_FOLLOW）:
 * - PLAN_1_FIRST 算定 → PLAN_1_FOLLOW（新起算日での初回算定とみなし、PLAN_2_FOLLOW からでも更新）
 * - PLAN_1_FOLLOW 算定 → PLAN_1_FOLLOW（既に PLAN_2_FOLLOW ならダウングレード禁止）
 * - PLAN_2_FIRST / PLAN_2_FOLLOW 算定 → PLAN_2_FOLLOW 固定
 *
 * @param {string} patientId
 * @param {string} planType PLAN_1_FIRST | PLAN_1_FOLLOW | PLAN_2_FIRST | PLAN_2_FOLLOW
 * @returns {boolean}
 */
export function updatePatientPlanStatus(patientId, planType) {
  const patient = getPatientById(patientId);
  if (!patient) return false;

  const current = String(patient.planStatus || 'NOT_YET');
  const billed = String(planType || '');
  let newStatus = current;

  if (billed === 'PLAN_2_FIRST' || billed === 'PLAN_2_FOLLOW' || billed.includes('PLAN_2')) {
    // 計画2を一度でも算定したら今後は継続固定
    newStatus = 'PLAN_2_FOLLOW';
  } else if (billed === 'PLAN_1_FIRST') {
    // 評価1・初回を明示算定 ＝ 新しい疾患・起算日での初回算定とみなし、
    // 台帳が PLAN_2_FOLLOW でも PLAN_1_FOLLOW（次回から評価1・2回目以降）へ更新する
    newStatus = 'PLAN_1_FOLLOW';
  } else if (billed === 'PLAN_1_FOLLOW' || billed.includes('PLAN_1')) {
    // 通常算定: 計画2継続中からの勝手なダウングレードを防ぐ
    if (current !== 'PLAN_2_FOLLOW') {
      newStatus = 'PLAN_1_FOLLOW';
    }
  }

  if (!['NOT_YET', 'PLAN_1_FOLLOW', 'PLAN_2_FOLLOW'].includes(newStatus)) {
    newStatus = 'NOT_YET';
  }

  if (current !== newStatus) {
    patient.planStatus = newStatus;
    const list = getAllPatients(true);
    const idx = list.findIndex((p) => p.id === patient.id);
    if (idx >= 0) {
      list[idx] = patient;
      return saveAllPatients(list);
    }
  }
  return true;
}

export function deletePatient(id) {
  if (!id) return false;
  const targetId = normalizePatientId(id);
  const list = getAllPatients(true);
  const target = list.find((p) => p.id === targetId);
  const filtered = list.filter((p) => p.id !== targetId);
  if (filtered.length === list.length) return false;
  const ok = saveAllPatients(filtered);
  if (ok) {
    appendAuditLog({
      category: AUDIT_CATEGORY.PATIENT,
      action: AUDIT_ACTION.DELETE,
      targetPatientId: targetId,
      targetPatientName: target?.name || '',
      description: `患者レコードを削除（${target?.name || targetId}）`
    });
  }
  return ok;
}

/**
 * 検索クエリを正規化（全角英数→半角・空白整理・小文字化）
 * @param {string} keyword
 * @returns {string}
 */
function normalizeSearchQuery(keyword) {
  // normalizeString 内で [！-～] 全角英数記号 → 半角へ変換済み
  return normalizeString(keyword).toLowerCase();
}

/**
 * 患者検索（ひらがな・カタカナ・全角半角の相互一致）
 * - ID: 全角「１２」「Ｐ００１」→ 半角比較
 * - 氏名・疾患名: 小文字＋半角正規化比較
 * - フリガナ: ひらがな入力「たなか」→ カタカナ「タナカ」へ変換して照合
 *
 * @param {string} keyword
 * @param {string} category 'ALL' | 'INPATIENT' | 'OUTPATIENT' | 'ANALGESIA'
 * @param {boolean} includeDiscontinued
 * @returns {Array}
 */
export function searchPatients(keyword = '', category = 'ALL', includeDiscontinued = false) {
  let list = getAllPatients(true);

  if (!includeDiscontinued) {
    // ★保存 status ではなく exitDate 到達による動的ステータスで除外
    list = list.filter((p) => !evaluatePatientStatus(p).isEffectiveDiscontinued);
  }

  if (category === 'ANALGESIA') {
    list = list.filter((p) => p.diseaseType === 'ANALGESIA');
  } else if (category && category !== 'ALL') {
    list = list.filter((p) => p.category === category);
  }

  if (!keyword || !String(keyword).trim()) return list;

  const q = normalizeSearchQuery(keyword);
  const queryKana = normalizeToKatakana(keyword).toLowerCase();

  return list.filter((p) => {
    const idNorm = normalizeSearchQuery(p.id || '');
    const nameNorm = normalizeSearchQuery(p.name || '');
    const diseaseNorm = normalizeSearchQuery(p.diseaseName || '');
    const kanaNorm = normalizeToKatakana(p.nameKana || '').toLowerCase();

    return idNorm.includes(q)
      || nameNorm.includes(q)
      || diseaseNorm.includes(q)
      || (queryKana.length > 0 && kanaNorm.includes(queryKana));
  });
}
