// js/core/homeVisitLink.js
// 外部デスクトップアプリ（reha-home-visit）起動用 カスタムURLスキームの組み立て（純粋関数・DOM/Store非依存）
// 例: reha-home-visit://open?patientId=...&patientName=...&patientKana=...&diseaseName=...&careType=...&admissionDate=...&therapistName=...

export const HOME_VISIT_URL_BASE = 'reha-home-visit://open';

/** クエリのキー順（仕様固定。値が空でも必ず付与する） */
export const HOME_VISIT_QUERY_KEYS = Object.freeze([
  'patientId',
  'patientName',
  'patientKana',
  'diseaseName',
  'careType',
  'admissionDate',
  'therapistName'
]);

/**
 * 患者台帳 → 家屋調査報告書アプリへ渡すペイロード
 * careType は台帳の careInsuranceType コード（NONE / SUPPORT / CARE）をそのまま渡す
 * @param {object} patient
 * @param {string} [therapistName]
 * @returns {Record<string, string>}
 */
export function buildHomeVisitPayload(patient, therapistName = '') {
  const p = patient || {};
  return {
    patientId: String(p.id ?? ''),
    patientName: String(p.name ?? ''),
    patientKana: String(p.nameKana ?? ''),
    diseaseName: String(p.diseaseName ?? ''),
    careType: String(p.careInsuranceType ?? ''),
    admissionDate: String(p.admissionDate ?? ''),
    therapistName: String(therapistName ?? '')
  };
}

/** autoPrint に指定できる値（家屋調査アプリ側が起動直後に自動印刷する帳票） */
export const HOME_VISIT_AUTO_PRINT_VALUES = Object.freeze(['fieldSheet']);

/**
 * ペイロードを URL エンコードしてカスタムURLを生成
 * @param {Record<string, string>} payload
 * @param {{ autoPrint?: 'fieldSheet' }} [options] autoPrint 指定時のみ末尾に &autoPrint=... を付与（未指定は従来URL）
 * @returns {string}
 */
export function buildHomeVisitUrl(payload, options = {}) {
  const data = payload || {};
  const query = HOME_VISIT_QUERY_KEYS
    .map((key) => `${key}=${encodeURIComponent(String(data[key] ?? ''))}`)
    .join('&');
  const autoPrint = options?.autoPrint;
  const suffix = HOME_VISIT_AUTO_PRINT_VALUES.includes(autoPrint)
    ? `&autoPrint=${encodeURIComponent(autoPrint)}`
    : '';
  return `${HOME_VISIT_URL_BASE}?${query}${suffix}`;
}

/**
 * PDFの更新日時（ISO文字列など）→ 端末ローカルの YYYY/MM/DD。不正値は空文字
 * @param {string|number|Date} value
 * @returns {string}
 */
export function formatHomeVisitPdfDate(value) {
  if (value === undefined || value === null || value === '') return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

/**
 * 患者台帳に「明示的に」登録された担当セラピストID（なければ ''）。
 * スケジュール実績からの推定は行わない（実際の訪問担当者と最多単位者は異なることが多く、
 * URLで送ると家屋調査アプリ側の担当者設定 localStorage を意図せず上書きするため）。
 * 'NONE' / 'ANALGESIA' は未登録扱い。
 * @param {object} patient
 * @returns {string}
 */
export function resolveExplicitTherapistId(patient) {
  const id = String(
    patient?.mainTherapistId || patient?.assignedTherapistId
    || patient?.primaryTherapistId || patient?.therapistId || ''
  ).trim();
  return id === 'NONE' || id === 'ANALGESIA' ? '' : id;
}

/**
 * スロット一覧から最も実施単位の多い担当セラピストIDを返す
 * （※家屋調査アプリ連携の URL には使用しない。他用途向けの純粋関数として残置）（同数なら ID 昇順）
 * 消炎・透析・NONE は除外
 * @param {Array<{ therapist?: string, therapistId?: string, units?: number, isAnalgesia?: boolean }>} slots
 * @returns {string}
 */
export function pickMainTherapistId(slots) {
  /** @type {Record<string, number>} */
  const unitsByTherapist = {};
  (Array.isArray(slots) ? slots : []).forEach((s) => {
    if (!s || s.isAnalgesia) return;
    const id = String(s.therapist || s.therapistId || '').trim();
    if (!id || id === 'NONE' || id === 'ANALGESIA' || id === 'DIALYSIS') return;
    const u = Number(s.units) || 0;
    if (u <= 0) return;
    unitsByTherapist[id] = (unitsByTherapist[id] || 0) + u;
  });
  let bestId = '';
  let bestUnits = -1;
  Object.entries(unitsByTherapist).forEach(([id, units]) => {
    if (units > bestUnits
      || (units === bestUnits && bestId && id.localeCompare(bestId, undefined, { numeric: true }) < 0)) {
      bestUnits = units;
      bestId = id;
    }
  });
  return bestId;
}
