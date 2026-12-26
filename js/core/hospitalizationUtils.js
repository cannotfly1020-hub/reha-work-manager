// js/core/hospitalizationUtils.js
// 入退院履歴の正規化・検証・実施日時点の入院/外来判定（純粋関数・DOM/Storage 非依存）

import { normalizeDateString, normalizeString } from './dataNormalizer.js';

/** 未退院（継続中入院）を期間判定するときの終端 */
export const OPEN_HOSPITALIZATION_END = '9999-12-31';

/**
 * YYYY-MM-DD が実在する暦日か
 * @param {string} ymd
 * @returns {boolean}
 */
function isValidCalendarDate(ymd) {
  if (!ymd || typeof ymd !== 'string') return false;
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

/**
 * 入力日付を有効な YYYY-MM-DD へ。不正・空は空文字
 * @param {any} value
 * @returns {string}
 */
function toValidDate(value) {
  const normalized = normalizeDateString(value);
  return isValidCalendarDate(normalized) ? normalized : '';
}

/**
 * 退院日。空は継続中。不正は null（呼び出し側で除外・エラー）
 * @param {any} value
 * @returns {string|null}
 */
function toDischargeDate(value) {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string' ? value.trim() : value;
  if (raw === '') return '';
  const normalized = toValidDate(raw);
  return normalized || null;
}

/**
 * 期間の終端（空退院日は継続中）
 * @param {{ dischargeDate?: string }} entry
 * @returns {string}
 */
function periodEnd(entry) {
  return entry?.dischargeDate ? entry.dischargeDate : OPEN_HOSPITALIZATION_END;
}

/**
 * dateStr が期間 [admissionDate, dischargeDate || 9999-12-31] に入るか（両端含む）
 * @param {{ admissionDate: string, dischargeDate?: string }} entry
 * @param {string} dateStr
 * @returns {boolean}
 */
function isDateInPeriod(entry, dateStr) {
  if (!entry?.admissionDate || !dateStr) return false;
  return dateStr >= entry.admissionDate && dateStr <= periodEnd(entry);
}

/**
 * 入院日昇順。同日は退院日昇順、未退院（空）は末尾
 * @param {{ admissionDate: string, dischargeDate: string }} a
 * @param {{ admissionDate: string, dischargeDate: string }} b
 * @returns {number}
 */
function compareHospitalizations(a, b) {
  if (a.admissionDate !== b.admissionDate) {
    return a.admissionDate < b.admissionDate ? -1 : 1;
  }
  const aOpen = !a.dischargeDate;
  const bOpen = !b.dischargeDate;
  if (aOpen !== bOpen) return aOpen ? 1 : -1;
  if (a.dischargeDate !== b.dischargeDate) {
    return a.dischargeDate < b.dischargeDate ? -1 : 1;
  }
  return 0;
}

/**
 * 1件をスキーマへ落とす。入院日不正なら null
 * @param {any} raw
 * @returns {{ id: string, admissionDate: string, dischargeDate: string, priorAdmissionDate: string, note: string }|null}
 */
function normalizeOneHospitalization(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const admissionDate = toValidDate(raw.admissionDate);
  if (!admissionDate) return null;
  const dischargeDate = toDischargeDate(raw.dischargeDate);
  if (dischargeDate === null) return null;
  if (dischargeDate && dischargeDate < admissionDate) return null;
  return {
    id: normalizeString(raw.id || ''),
    admissionDate,
    dischargeDate: dischargeDate || '',
    priorAdmissionDate: toValidDate(raw.priorAdmissionDate || ''),
    note: normalizeString(raw.note || '')
  };
}

/**
 * 入退院履歴配列を正規化・ソートして返す
 * @param {any} rawList
 * @returns {Array<{ id: string, admissionDate: string, dischargeDate: string, priorAdmissionDate: string, note: string }>}
 */
export function normalizeHospitalizations(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  rawList.forEach((raw) => {
    const one = normalizeOneHospitalization(raw);
    if (one) out.push(one);
  });
  out.sort(compareHospitalizations);
  return out;
}

/**
 * 入退院履歴を検証する
 * @param {any} rawList
 * @returns {{ valid: boolean, errors: string[], warnings: string[], normalized: object[] }}
 */
export function validateHospitalizations(rawList) {
  const errors = [];
  const warnings = [];

  if (rawList === null || rawList === undefined) {
    return { valid: true, errors, warnings, normalized: [] };
  }
  if (!Array.isArray(rawList)) {
    return {
      valid: false,
      errors: ['入退院履歴の形式が不正です'],
      warnings,
      normalized: []
    };
  }

  rawList.forEach((raw, idx) => {
    const row = idx + 1;
    if (!raw || typeof raw !== 'object') {
      errors.push(`${row}件目: 入退院履歴の形式が不正です`);
      return;
    }
    const admissionRaw = raw.admissionDate;
    const admissionEmpty = admissionRaw === null || admissionRaw === undefined
      || (typeof admissionRaw === 'string' && admissionRaw.trim() === '');
    const admissionDate = toValidDate(admissionRaw);
    if (admissionEmpty) {
      errors.push(`${row}件目: 入院日は必須です`);
    } else if (!admissionDate) {
      errors.push(`${row}件目: 入院日が不正です`);
    }

    const dischargeRaw = raw.dischargeDate;
    const dischargeEmpty = dischargeRaw === null || dischargeRaw === undefined
      || (typeof dischargeRaw === 'string' && String(dischargeRaw).trim() === '');
    let dischargeDate = '';
    if (!dischargeEmpty) {
      dischargeDate = toValidDate(dischargeRaw) || '';
      if (!dischargeDate) {
        errors.push(`${row}件目: 退院日が不正です`);
      }
    }

    if (admissionDate && dischargeDate && dischargeDate < admissionDate) {
      errors.push(`${row}件目: 退院日が入院日より前です`);
    }
  });

  const normalized = normalizeHospitalizations(rawList);

  let openCount = 0;
  normalized.forEach((h) => {
    if (!h.dischargeDate) openCount += 1;
  });
  if (openCount >= 2) {
    warnings.push('未退院（入院中）の履歴が2件以上あります');
  }

  for (let i = 0; i < normalized.length; i += 1) {
    for (let j = i + 1; j < normalized.length; j += 1) {
      const a = normalized[i];
      const b = normalized[j];
      const overlap = a.admissionDate <= periodEnd(b) && b.admissionDate <= periodEnd(a);
      if (overlap) {
        warnings.push(
          `入退院期間が重複しています（${a.admissionDate}〜${a.dischargeDate || '入院中'} と ${b.admissionDate}〜${b.dischargeDate || '入院中'}）`
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized
  };
}

/**
 * 既存データ互換: hospitalizations が未設定または空配列
 * @param {object|null|undefined} patient
 * @returns {boolean}
 */
function hasHospitalizationHistory(patient) {
  return Array.isArray(patient?.hospitalizations) && patient.hospitalizations.length > 0;
}

/**
 * 既存入院患者から互換の1期間を組み立てる
 * @param {object} patient
 * @returns {object|null}
 */
function buildLegacyHospitalization(patient) {
  if (!patient || patient.category !== 'INPATIENT') return null;
  const admissionDate = toValidDate(patient.admissionDate);
  if (!admissionDate) return null;
  return {
    id: '',
    admissionDate,
    dischargeDate: '',
    priorAdmissionDate: toValidDate(patient.priorAdmissionDate || ''),
    note: '',
    isLegacyFallback: true
  };
}

/**
 * 実施日時点の入院/外来区分
 * @param {object|null|undefined} patient
 * @param {string} dateStr
 * @returns {'INPATIENT'|'OUTPATIENT'}
 */
export function getCategoryOnDate(patient, dateStr) {
  if (!patient) return 'OUTPATIENT';
  const date = toValidDate(dateStr);
  if (!date || !hasHospitalizationHistory(patient)) {
    return patient.category === 'INPATIENT' ? 'INPATIENT' : 'OUTPATIENT';
  }
  const list = normalizeHospitalizations(patient.hospitalizations);
  // 壊れた履歴だけが残っている場合は既存の category 判定へ戻す
  if (list.length === 0) {
    return patient.category === 'INPATIENT' ? 'INPATIENT' : 'OUTPATIENT';
  }
  const hit = list.some((h) => isDateInPeriod(h, date));
  return hit ? 'INPATIENT' : 'OUTPATIENT';
}

/**
 * @param {object|null|undefined} patient
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isInpatientOnDate(patient, dateStr) {
  return getCategoryOnDate(patient, dateStr) === 'INPATIENT';
}

/**
 * 実施日を含む入退院期間。重複時は入院日が新しい方。
 * 履歴が空の既存入院患者は admissionDate から互換オブジェクトを返す。
 * @param {object|null|undefined} patient
 * @param {string} dateStr
 * @returns {object|null}
 */
export function getHospitalizationOnDate(patient, dateStr) {
  if (!patient) return null;
  const date = toValidDate(dateStr);
  if (!date) return null;

  if (hasHospitalizationHistory(patient)) {
    const list = normalizeHospitalizations(patient.hospitalizations);
    let found = null;
    list.forEach((h) => {
      if (!isDateInPeriod(h, date)) return;
      if (!found || h.admissionDate >= found.admissionDate) found = h;
    });
    return found;
  }

  const legacy = buildLegacyHospitalization(patient);
  if (!legacy) return null;
  if (date < legacy.admissionDate) return null;
  return legacy;
}

/**
 * 実施日時点の早期加算起算日。外来なら空文字。
 * @param {object|null|undefined} patient
 * @param {string} dateStr
 * @returns {string}
 */
export function getEarlyBonusBaseDateOnDate(patient, dateStr) {
  if (!isInpatientOnDate(patient, dateStr)) return '';
  const period = getHospitalizationOnDate(patient, dateStr);
  if (!period) return '';
  return period.priorAdmissionDate || period.admissionDate || '';
}

/**
 * 指定月と重なる入退院期間
 * @param {object|null|undefined} patient
 * @param {number} year
 * @param {number} month
 * @returns {object[]}
 */
export function getHospitalizationsInMonth(patient, year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!patient || !Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return [];

  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  const monthStart = `${y}-${mm}-01`;
  const monthEnd = `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;

  const overlaps = (h) => h.admissionDate <= monthEnd && periodEnd(h) >= monthStart;

  if (hasHospitalizationHistory(patient)) {
    return normalizeHospitalizations(patient.hospitalizations).filter(overlaps);
  }

  const legacy = buildLegacyHospitalization(patient);
  if (legacy && overlaps(legacy)) return [legacy];
  return [];
}

/**
 * 指定日の入院日・退院日フラグ（日誌記事用）
 * 履歴未設定の既存入院患者は admissionDate のみ互換反映する。
 * @param {object|null|undefined} patient
 * @param {string} dateStr
 * @returns {{ isAdmissionDay: boolean, isDischargeDay: boolean, admissions: object[], discharges: object[] }}
 */
export function getAdmissionsAndDischargesOnDate(patient, dateStr) {
  const empty = {
    isAdmissionDay: false,
    isDischargeDay: false,
    admissions: [],
    discharges: []
  };
  if (!patient) return empty;
  const date = toValidDate(dateStr);
  if (!date) return empty;

  if (hasHospitalizationHistory(patient)) {
    const list = normalizeHospitalizations(patient.hospitalizations);
    const admissions = list.filter((h) => h.admissionDate === date);
    const discharges = list.filter((h) => h.dischargeDate === date);
    return {
      isAdmissionDay: admissions.length > 0,
      isDischargeDay: discharges.length > 0,
      admissions,
      discharges
    };
  }

  const admissionDate = toValidDate(patient.admissionDate);
  if (patient.category === 'INPATIENT' && admissionDate && admissionDate === date) {
    const legacy = buildLegacyHospitalization(patient);
    return {
      isAdmissionDay: true,
      isDischargeDay: false,
      admissions: legacy ? [legacy] : [],
      discharges: []
    };
  }
  return empty;
}
