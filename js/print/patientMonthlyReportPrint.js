// js/print/patientMonthlyReportPrint.js
// 退院時・医事課提出用「患者個人 月間リハビリ実施実績表」A4横1枚印刷
// （入院日・算定期限・早期加算期限・介護認定なし表記・評価料種別・PT/OT日別分離）
// ★帳票ローカルで計画書算定日サマリー・早期加算Ⅰ/Ⅱ単位を分離算出（共有集計は非変更）

import { sanitizeHtml } from '../core/dataNormalizer.js';
import { REHA_RULES, ORTHOTICS_RULES } from '../config/rules.js';
import { isFeatureEnabled } from '../config/facilityConfig.js';
import {
  calculatePatientDeadlines,
  checkMonth13UnitsViolation,
  calculateMaintenanceSplit,
  formatMaintenanceBannerText,
  evaluateRecommendedPlan,
  evaluateEarlyBonusPhase
} from '../core/deadlineCalc.js';
import { buildDailyUnitsByRole, getTherapistRole } from '../core/therapistRoleUtil.js';
import {
  isInpatientOnDate,
  getEarlyBonusBaseDateOnDate,
  getHospitalizationsInMonth,
  getAdmissionsAndDischargesOnDate
} from '../core/hospitalizationUtils.js';
import { getPatientById } from '../store/patientStore.js';
import { getAllTherapists, getTherapistById } from '../store/therapistStore.js';
import {
  aggregateFromAppSchedule, getDailySchedule,
  hasPatientPastPlan, hasPatientPlan2History, resolvePlanHistoryBaseDate
} from '../store/scheduleStore.js';
import { loadMonthOnDemand } from '../store/archiveManager.js';
import { showToast } from '../ui/toast.js';
import { formatOperatorLabel } from '../store/operatorStore.js';

/**
 * 装具種別コード → 表示ラベル・点数
 * @param {string} typeCode
 * @returns {{ label: string, points: number }}
 */
function resolveOrthoticsMeta(typeCode) {
  const found = (ORTHOTICS_RULES.TYPES || []).find((t) => t.code === typeCode);
  if (found) return { label: found.label, points: Number(found.points) || 0 };
  return { label: String(typeCode || '装具'), points: 0 };
}

/**
 * 当月スケジュールから患者の透析加算・装具採型実績を収集
 * （aggregate slots に含まれない施設専用フィールドを日別 store から直接読む）
 * @param {string} patientId
 * @param {number} year
 * @param {number} month
 * @param {number} daysInMonth
 * @returns {{ dailyDialysis: Record<number, boolean>, totalDialysisCount: number, orthoticsByKey: Map<string, object> }}
 */
function collectFacilityBillingFromMonthSchedule(patientId, year, month, daysInMonth) {
  /** @type {Record<number, boolean>} */
  const dailyDialysis = {};
  let totalDialysisCount = 0;
  /** @type {Map<string, { date: string, typeCode: string, doctorName: string, points: number, label: string }>} */
  const orthoticsByKey = new Map();
  const y = Number(year);
  const m = Number(month);
  const pId = String(patientId || '');

  for (let d = 1; d <= daysInMonth; d += 1) {
    const dayStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const schedule = getDailySchedule(dayStr);
    Object.entries(schedule || {}).forEach(([key, slotsMap]) => {
      // 透析並行レーン: slotId → patientId[]
      if (key === 'dialysis' && slotsMap && typeof slotsMap === 'object' && !Array.isArray(slotsMap)) {
        Object.values(slotsMap).forEach((ids) => {
          if (!Array.isArray(ids) || !ids.includes(pId)) return;
          if (!dailyDialysis[d]) dailyDialysis[d] = true;
          totalDialysisCount += 1;
        });
        return;
      }
      if (!slotsMap || typeof slotsMap !== 'object') return;
      if (key === 'analgesia' || Array.isArray(slotsMap)) return;
      Object.values(slotsMap).forEach((item) => {
        if (!item || item.patientId !== pId) return;
        if (item.isDialysisReha === true) {
          if (!dailyDialysis[d]) {
            dailyDialysis[d] = true;
          }
          totalDialysisCount += 1;
        }
        if (item.orthoticsBilling && typeof item.orthoticsBilling === 'object') {
          const meta = resolveOrthoticsMeta(item.orthoticsBilling.typeCode);
          const keyOrtho = `${dayStr}|${item.orthoticsBilling.typeCode || ''}|${item.orthoticsBilling.doctorName || ''}`;
          if (!orthoticsByKey.has(keyOrtho)) {
            orthoticsByKey.set(keyOrtho, {
              date: dayStr,
              typeCode: String(item.orthoticsBilling.typeCode || ''),
              doctorName: String(item.orthoticsBilling.doctorName || '').trim(),
              points: meta.points,
              label: meta.label
            });
          }
        }
      });
    });
  }

  return { dailyDialysis, totalDialysisCount, orthoticsByKey };
}

/**
 * YYYY-MM-DD → YYYY/MM/DD（空は —）
 * @param {string} dateStr
 * @returns {string}
 */
function fmtSlash(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '—';
  const s = dateStr.trim();
  if (!s) return '—';
  return s.replace(/-/g, '/');
}

function hasHospitalizationHistory(patient) {
  return Array.isArray(patient?.hospitalizations) && patient.hospitalizations.length > 0;
}

function monthDateStr(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 当月の入院/外来推移ラベル。全日同一なら「入院」「外来」、混在なら重複を省いた遷移。
 * @param {object} patient
 * @param {number} year
 * @param {number} month
 * @returns {string}
 */
export function resolvePatientMonthlyCategoryLabel(patient, year, month) {
  const y = Number(year);
  const m = Number(month);
  const daysInMonth = new Date(y, m, 0).getDate();
  const seq = [];
  let prev = '';
  let sawIn = false;
  let sawOut = false;
  for (let d = 1; d <= daysInMonth; d += 1) {
    const label = isInpatientOnDate(patient, monthDateStr(y, m, d)) ? '入院' : '外来';
    if (label === '入院') sawIn = true;
    else sawOut = true;
    if (label !== prev) {
      seq.push(label);
      prev = label;
    }
  }
  const core = (sawIn && sawOut) ? seq.join(' → ') : (sawIn ? '入院' : '外来');
  return patient?.diseaseType === 'ANALGESIA' ? `消炎鎮痛（${core}）` : core;
}

/**
 * 当月ヘッダの入院日表示。履歴が空なら従来の admissionDate。
 * @param {object} patient
 * @param {number} year
 * @param {number} month
 * @returns {string}
 */
export function formatPatientMonthlyAdmissionDisplay(patient, year, month) {
  if (!hasHospitalizationHistory(patient)) {
    return fmtSlash(patient?.admissionDate || '');
  }
  const stays = getHospitalizationsInMonth(patient, year, month);
  if (!stays.length) return '—';
  return stays.map((h) => {
    const start = fmtSlash(h.admissionDate);
    const end = h.dischargeDate ? fmtSlash(h.dischargeDate) : '入院中';
    return `${start}〜${end}`;
  }).join(' / ');
}

/**
 * 当月に非消炎の入院日があるか（早期加算KPI用）
 * @param {object} patient
 * @param {number} year
 * @param {number} month
 * @returns {string} 最初の入院日。なければ空文字
 */
export function findFirstInpatientDayInMonth(patient, year, month) {
  if (patient?.diseaseType === 'ANALGESIA') return '';
  const y = Number(year);
  const m = Number(month);
  const daysInMonth = new Date(y, m, 0).getDate();
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dateStr = monthDateStr(y, m, d);
    if (isInpatientOnDate(patient, dateStr)) return dateStr;
  }
  return '';
}

/**
 * 介護認定の帳票表記（なし・未取得は「介護認定なし」。医療のみ表記は使わない）
 * @param {object} patient
 * @returns {string}
 */
function resolveCareInsuranceDisplay(patient) {
  const careLevel = String(patient?.careLevel || patient?.careCertification || '').trim();
  if (careLevel
    && careLevel !== 'なし'
    && careLevel !== '無し'
    && careLevel !== '自立'
    && careLevel !== 'NONE'
    && careLevel !== '介護認定なし') {
    return careLevel;
  }

  const type = String(patient?.careInsuranceType || 'NONE').toUpperCase();
  if (type === 'CARE') {
    return REHA_RULES.CARE_INSURANCE?.CARE?.label || '要介護';
  }
  if (type === 'SUPPORT') {
    return REHA_RULES.CARE_INSURANCE?.SUPPORT?.label || '要支援';
  }
  if (type === 'APPLYING') {
    return REHA_RULES.CARE_INSURANCE?.APPLYING?.label || '介護保険 申請中';
  }

  const insuranceType = String(patient?.insuranceType || '');
  if (insuranceType.includes('介護') && !insuranceType.includes('なし')) {
    return '介護保険あり';
  }

  return '介護認定なし';
}

/**
 * 評価表（リハ総合計画評価料）の台帳分類ラベル
 * @param {object} patient
 * @returns {string}
 */
function resolvePlanStatusLabel(patient) {
  const status = patient?.planStatus || 'NOT_YET';
  if (status === 'PLAN_2_FOLLOW') return '計画書2継続中（196点固定）';
  if (status === 'PLAN_1_FOLLOW') return '計画書1継続中（2回目以降）';
  if (status === 'NOT_YET') return '未算定（初回対象）';
  return String(status);
}

/**
 * スロットの billingPlan を短い評価料種別へ
 * @param {string} billingPlan
 * @returns {string}
 */
function resolveBillingPlanShort(billingPlan) {
  if (!billingPlan) return '—';
  const key = String(billingPlan);
  const opt = (REHA_RULES.PLAN_OPTIONS || []).find((o) => o.value === key);
  if (opt?.label) {
    // 「総合実施計画書1 (初回: 300点)」→「計1初回300」
    if (key === 'PLAN_1_FIRST') return '計1初回300';
    if (key === 'PLAN_1_FOLLOW') return '計1継続240';
    if (key === 'PLAN_2_FIRST') return '計2初回240';
    if (key === 'PLAN_2_FOLLOW') return '計2継続196';
    return opt.label;
  }
  if (key.includes('PLAN_2')) return '計画書2';
  if (key.includes('PLAN_1')) return '計画書1';
  return key;
}

/**
 * 計画書算定日サマリー用の超短縮ラベル（例: 計1初）
 * @param {string} billingPlan
 * @returns {string}
 */
function resolveBillingPlanTiny(billingPlan) {
  const key = String(billingPlan || '');
  if (key === 'PLAN_1_FIRST') return '計1初';
  if (key === 'PLAN_1_FOLLOW') return '計1継';
  if (key === 'PLAN_2_FIRST') return '計2初';
  if (key === 'PLAN_2_FOLLOW') return '計2継';
  if (key.includes('PLAN_2')) return '計2';
  if (key.includes('PLAN_1')) return '計1';
  return key ? String(key).slice(0, 6) : '';
}

/**
 * YYYY-MM-DD → M/D
 * @param {string} dateStr
 * @returns {string}
 */
function fmtMdCompact(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return `${Number(m[2])}/${Number(m[3])}`;
}

/**
 * 帳票ローカル: 計画書算定日サマリー ＋ 早期加算Ⅰ/Ⅱの日別・合計単位
 * （aggregateFromAppSchedule / deadlineCalc 本体は変更せず、evaluateEarlyBonusPhase のみ参照）
 * @param {object} patient
 * @param {object[]} slots
 * @param {number} daysInMonth
 * @returns {{
 *   planDatesSummary: string,
 *   dailyEarly1Units: number[],
 *   dailyEarly2Units: number[],
 *   totalEarly1Units: number,
 *   totalEarly2Units: number
 * }}
 */
export function collectLocalPlanAndEarlySplit(patient, slots, daysInMonth) {
  const days = Math.max(1, Number(daysInMonth) || 31);
  /** @type {number[]} */
  const dailyEarly1Units = Array(days + 1).fill(0);
  /** @type {number[]} */
  const dailyEarly2Units = Array(days + 1).fill(0);
  let totalEarly1Units = 0;
  let totalEarly2Units = 0;

  /** @type {{ date: string, tiny: string, sortKey: string }[]} */
  const planEntries = [];
  const seenPlanKey = new Set();

  const isAnalgesiaPatient = patient?.diseaseType === 'ANALGESIA';
  const useHistoryEarlyBase = hasHospitalizationHistory(patient);

  (Array.isArray(slots) ? slots : []).forEach((s) => {
    if (!s || !s.date) return;

    // ① 計画書算定日（消炎枠以外・billingPlan あり）
    if (!s.isAnalgesia && s.billingPlan) {
      const tiny = resolveBillingPlanTiny(s.billingPlan);
      const md = fmtMdCompact(s.date);
      const dedupeKey = `${s.date}|${String(s.billingPlan)}`;
      if (md && tiny && !seenPlanKey.has(dedupeKey)) {
        seenPlanKey.add(dedupeKey);
        planEntries.push({ date: String(s.date), tiny, sortKey: `${s.date}|${tiny}` });
      }
    }

    // ② 早期加算Ⅰ/Ⅱ（実施日が入院・非消炎・単位>0 のみ）
    if (isAnalgesiaPatient || s.isAnalgesia) return;
    if (!isInpatientOnDate(patient, s.date)) return;
    const u = Number(s.units || s.unit || 0);
    if (u <= 0) return;
    const earlyBase = useHistoryEarlyBase
      ? getEarlyBonusBaseDateOnDate(patient, s.date)
      : (patient?.priorAdmissionDate || patient?.admissionDate || '');
    if (!earlyBase) return;
    const dayNum = Number(String(s.date).slice(8, 10));
    if (!Number.isFinite(dayNum) || dayNum < 1 || dayNum > days) return;

    const ph = evaluateEarlyBonusPhase(earlyBase, s.date, 'INPATIENT');
    if (ph.phase === 'PHASE_1') {
      dailyEarly1Units[dayNum] += u;
      totalEarly1Units += u;
    } else if (ph.phase === 'PHASE_2') {
      dailyEarly2Units[dayNum] += u;
      totalEarly2Units += u;
    }
  });

  planEntries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  const planDatesSummary = planEntries.length
    ? planEntries.map((e) => `${fmtMdCompact(e.date)}(${e.tiny})`).join(', ')
    : 'なし';

  return {
    planDatesSummary,
    planEntries,
    dailyEarly1Units,
    dailyEarly2Units,
    totalEarly1Units,
    totalEarly2Units
  };
}

/**
 * @param {string} patientId
 * @param {number} year
 * @param {number} month
 * @param {object} [preAggregated] aggregateFromAppSchedule の結果（あれば再利用）
 */
export async function printPatientMonthlyReport(patientId, year, month, preAggregated = null) {
  const y = Number(year);
  const m = Number(month);
  const pId = String(patientId || '').trim();
  if (!pId || !y || !m) {
    showToast('患者または対象月が不正です', 'warn');
    return;
  }

  try {
    await loadMonthOnDemand(y, m);
  } catch (e) {
    console.warn('[patientMonthlyReport] loadMonthOnDemand soft-fail:', e);
  }

  const aggregated = preAggregated || aggregateFromAppSchedule(y, m);
  const entry = aggregated?.patientMap?.[pId];
  const patient = entry?.patient || getPatientById(pId);
  if (!patient) {
    showToast('患者マスターに該当がありません', 'error');
    return;
  }

  const html = buildPatientMonthlyReportHtml(patient, y, m, aggregated);
  const printWindow = window.open('', '_blank', 'width=1200,height=850');
  if (!printWindow) {
    showToast('印刷ポップアップがブロックされました。ブラウザ設定をご確認ください。', 'warn');
    return;
  }
  printWindow.document.write(html);
  printWindow.document.close();
  showToast(`${patient.name} 様の ${y}年${m}月 実績表を印刷します`, 'success');
}

/**
 * 個人月間実績表の HTML を組み立てる（印刷ウィンドウ非依存）
 * @param {object} patient
 * @param {number} y
 * @param {number} m
 * @param {object} aggregated
 * @returns {string}
 */
export function buildPatientMonthlyReportHtml(patient, y, m, aggregated) {
  const pId = String(patient?.id || '');
  const entry = aggregated?.patientMap?.[pId];
  const daysInMonth = aggregated?.daysInMonth || new Date(y, m, 0).getDate();
  // 帳票の単位表示は個別リハ専用値のみ使用（dailyUnits は消炎専任時に来院フラグ1が入る互換値のため使わない）
  const dailyReha = Array.isArray(entry?.dailyRehaUnits)
    ? entry.dailyRehaUnits
    : Array(daysInMonth + 1).fill(0);
  const dailyAnalgesia = entry?.dailyAnalgesia || Array(daysInMonth + 1).fill(0);
  const slots = Array.isArray(entry?.slots) ? entry.slots : [];
  const rehaTotal = Number(entry?.rehaTotalUnits) || 0;
  // KPI「当月総単位」も個別リハ単位に揃え、消炎来院日数の混入を防ぐ
  const totalUnits = rehaTotal;
  const planCount = entry?.planCount || 0;
  const analgesiaDays = entry?.totalAnalgesiaDays || 0;

  // ★帳票ローカル: 計画書算定日サマリー ＋ 早期Ⅰ/Ⅱ分離（共有集計は参照のみ）
  const localSplit = collectLocalPlanAndEarlySplit(patient, slots, daysInMonth);
  const planDatesSummary = localSplit.planDatesSummary;
  const planEntries = Array.isArray(localSplit.planEntries) ? localSplit.planEntries : [];
  const dailyEarly1Units = localSplit.dailyEarly1Units;
  const dailyEarly2Units = localSplit.dailyEarly2Units;
  const totalEarly1Units = localSplit.totalEarly1Units;
  const totalEarly2Units = localSplit.totalEarly2Units;

  // KPI「計画書算定」: 算定日を隣KPI数値と同格の主役サイズで表示
  const planKpiMainHtml = planEntries.length > 0
    ? `<div class="k-plan-main">${planEntries.map((e) => (
      `<span class="plan-date-badge">${sanitizeHtml(`${fmtMdCompact(e.date)} (${e.tiny})`)}</span>`
    )).join('')}</div>`
    : '<div class="k-value k-plan-empty">なし</div>';

  const hasDialysis = isFeatureEnabled('hasDialysisReha');
  const hasOrthotics = isFeatureEnabled('hasOrthoticsBilling');
  const facilityBilling = (hasDialysis || hasOrthotics)
    ? collectFacilityBillingFromMonthSchedule(pId, y, m, daysInMonth)
    : { dailyDialysis: {}, totalDialysisCount: 0, orthoticsByKey: new Map() };
  const dailyDialysis = facilityBilling.dailyDialysis;
  const totalDialysisCount = facilityBilling.totalDialysisCount;

  const isAnalgesia = patient.diseaseType === 'ANALGESIA';
  const catLabel = resolvePatientMonthlyCategoryLabel(patient, y, m);
  const diseaseRule = REHA_RULES.LIMIT_DAYS[patient.diseaseType] || REHA_RULES.LIMIT_DAYS.LOCOMOTIVE;
  const diseaseLabel = diseaseRule?.label || diseaseRule?.fullName || patient.diseaseType || '-';
  const standardDays = diseaseRule?.days;
  const standardDaysLabel = (standardDays && standardDays < 9000) ? `${standardDays}日` : '上限なし';

  const exitDate = patient.exitDate || patient.plannedDischargeDate || patient.discontinuedDate || patient.endDate || '';
  const admissionDate = patient.admissionDate || '';
  const onsetDate = patient.onsetDate || '';
  const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  const firstInpatientDay = findFirstInpatientDayInMonth(patient, y, m);
  const hasInpatientDay = Boolean(firstInpatientDay);
  const earlyRefDate = firstInpatientDay || monthEnd;
  const deadlines = calculatePatientDeadlines(patient, monthEnd);
  const earlyDeadlines = calculatePatientDeadlines(patient, earlyRefDate);
  const earlyStartDate = hasHospitalizationHistory(patient)
    ? (earlyDeadlines.earlyStartDateStr || '')
    : (patient.priorAdmissionDate || patient.admissionDate || '');
  const admissionDisplay = formatPatientMonthlyAdmissionDisplay(patient, y, m);
  const showHospDayMarks = hasHospitalizationHistory(patient)
    || catLabel.includes(' → ');

  const careInsuranceDisplay = resolveCareInsuranceDisplay(patient);
  const planStatusLabel = resolvePlanStatusLabel(patient);

  // 当月末時点の推奨評価料（台帳分類＋推奨区分）
  // 算定履歴は slotModal と同じく「現在の起算日以降」のみ（別疾患・旧起算日の算定は無視）。
  // 台帳 planStatus（FOLLOW 系）は evaluateRecommendedPlan 側で別途尊重される。
  const historyBase = resolvePlanHistoryBaseDate(patient);
  const monthPlanSlots = slots.filter((s) => (
    !s?.isAnalgesia && s?.billingPlan && (!historyBase || String(s.date || '') >= historyBase)
  ));
  const nextMonthFirst = m >= 12
    ? `${y + 1}-01-01`
    : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const hasPastPlan = monthPlanSlots.length > 0 || hasPatientPastPlan(patient.id, nextMonthFirst);
  const hasPlan2History = monthPlanSlots.some((s) => String(s.billingPlan).includes('PLAN_2'))
    || hasPatientPlan2History(patient.id, nextMonthFirst);
  const recommendedPlan = evaluateRecommendedPlan(patient, monthEnd, hasPastPlan, hasPlan2History);
  const planEvalDisplay = isAnalgesia
    ? '対象外（消炎鎮痛）'
    : `${planStatusLabel} ／ 推奨: ${recommendedPlan.label || '—'} ／ 算定日: ${planDatesSummary}`;

  // 疾患別リハ算定期限
  let diseaseLimitDisplay = '上限なし';
  if (!isAnalgesia && deadlines.limitDateStr) {
    const exceeded = deadlines.isLimitExceeded ? '（超過）' : '';
    diseaseLimitDisplay = `${fmtSlash(deadlines.limitDateStr)}${exceeded}（起算${standardDaysLabel}）`;
  } else if (isAnalgesia) {
    diseaseLimitDisplay = '対象外（消炎）';
  }

  // 早期加算Ⅰ・Ⅱ期限（令和8年度: Ⅰ=通算3日・60点 / Ⅱ=通算14日・25点）
  const earlyP1Days = REHA_RULES.EARLY_BONUS?.PHASE_1?.maxDays ?? 3;
  const earlyP2Days = REHA_RULES.EARLY_BONUS?.PHASE_2?.maxDays ?? 14;
  const earlyP1Pts = REHA_RULES.EARLY_BONUS?.PHASE_1?.points ?? 60;
  const earlyP2Pts = REHA_RULES.EARLY_BONUS?.PHASE_2?.points ?? 25;
  let early1Display = '—';
  let early2Display = '—';
  if (isAnalgesia || !hasInpatientDay) {
    early1Display = '対象外（外来/消炎）';
    early2Display = '対象外（外来/消炎）';
  } else if (earlyDeadlines.earlyPhase1EndDateStr || earlyDeadlines.earlyPhase2EndDateStr) {
    early1Display = `${fmtSlash(earlyDeadlines.earlyPhase1EndDateStr)}（Ⅰ:〜${earlyP1Days}日・${earlyP1Pts}点）`;
    early2Display = `${fmtSlash(earlyDeadlines.earlyPhase2EndDateStr)}（Ⅱ:〜${earlyP2Days}日・${earlyP2Pts}点）`;
  } else if (!earlyStartDate && !admissionDate) {
    early1Display = '起算日未設定';
    early2Display = '起算日未設定';
  }

  const dailyMap = {};
  for (let d = 1; d <= daysInMonth; d += 1) dailyMap[d] = dailyReha[d] || 0;
  const violation = checkMonth13UnitsViolation(patient, y, m, dailyMap);
  // 維持期減算（算定期限翌日以降）の日別内訳。対象外なら applicable=false（帳票は従来どおり）
  const maintSplit = calculateMaintenanceSplit(patient, y, m, dailyMap);
  const maintReducedFromDay = maintSplit.applicable ? maintSplit.reducedFromDay : 0;

  // 曜日ヘッダー
  const dowLabels = ['日', '月', '火', '水', '木', '金', '土'];
  let dayHeaderCells = '';
  let dowRowCells = '';
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dt = new Date(y, m - 1, d);
    const dow = dt.getDay();
    const isSun = dow === 0;
    const isSat = dow === 6;
    const dateStr = monthDateStr(y, m, d);
    const flags = showHospDayMarks ? getAdmissionsAndDischargesOnDate(patient, dateStr) : null;
    const inHosp = showHospDayMarks && isInpatientOnDate(patient, dateStr);
    const hospCls = [
      isSun ? 'sun' : (isSat ? 'sat' : ''),
      inHosp ? 'hosp-in' : '',
      flags?.isAdmissionDay ? 'hosp-adm' : '',
      flags?.isDischargeDay ? 'hosp-dis' : ''
    ].filter(Boolean).join(' ');
    const marks = `${flags?.isAdmissionDay ? '<span class="hosp-mark">入</span>' : ''}${flags?.isDischargeDay ? '<span class="hosp-mark dis">退</span>' : ''}`;
    dayHeaderCells += `<th class="${hospCls}">${d}${marks}</th>`;
    dowRowCells += `<td class="dow ${isSun ? 'sun' : (isSat ? 'sat' : '')}">${dowLabels[dow]}</td>`;
  }
  for (let d = daysInMonth + 1; d <= 31; d += 1) {
    dayHeaderCells += '<th class="empty-day">-</th>';
    dowRowCells += '<td class="dow empty-day">-</td>';
  }

  // ★印刷時のみ PT / OT /（ST）/ 総計 に日別分離（画面マトリクスは1患者1行のまま）
  const therapistsMaster = getAllTherapists();
  const roleAgg = buildDailyUnitsByRole(slots, daysInMonth, therapistsMaster);
  const dailyPt = roleAgg.dailyByRole.PT;
  const dailyOt = roleAgg.dailyByRole.OT;
  const dailySt = roleAgg.dailyByRole.ST;
  const showStRow = roleAgg.hasRole.ST;
  // スロット無しフォールバック: 個別リハ単位のみ PT に寄せる（消炎来院フラグは含めない）
  const roleSlotTotal = (roleAgg.totalsByRole.PT || 0) + (roleAgg.totalsByRole.OT || 0) + (roleAgg.totalsByRole.ST || 0);
  if (roleSlotTotal === 0) {
    for (let d = 1; d <= daysInMonth; d += 1) {
      dailyPt[d] = dailyReha[d] || 0;
    }
  }

  let ptCells = '';
  let otCells = '';
  let stCells = '';
  let totalCells = '';
  let early1Cells = '';
  let early2Cells = '';
  let analgesiaCells = '';
  let dialysisCells = '';
  for (let d = 1; d <= 31; d += 1) {
    if (d > daysInMonth) {
      ptCells += '<td class="empty-day">-</td>';
      otCells += '<td class="empty-day">-</td>';
      stCells += '<td class="empty-day">-</td>';
      totalCells += '<td class="empty-day">-</td>';
      early1Cells += '<td class="empty-day">-</td>';
      early2Cells += '<td class="empty-day">-</td>';
      analgesiaCells += '<td class="empty-day">-</td>';
      dialysisCells += '<td class="empty-day">-</td>';
      continue;
    }
    const ptU = dailyPt[d] || 0;
    const otU = dailyOt[d] || 0;
    const stU = dailySt[d] || 0;
    // 総計は個別リハのみ（消炎フラグ日を 1 単位と誤認しない）
    const totU = (ptU + otU + stU) || (dailyReha[d] || 0);
    const e1 = dailyEarly1Units[d] || 0;
    const e2 = dailyEarly2Units[d] || 0;
    const au = dailyAnalgesia[d] || 0;
    const hasDialysisDay = Boolean(dailyDialysis[d]);
    const exitDay = exitDate ? Number(String(exitDate).slice(8, 10)) : 0;
    const exitMonthMatch = exitDate && exitDate.startsWith(`${y}-${String(m).padStart(2, '0')}`);
    const afterExit = exitMonthMatch && exitDay > 0 && d > exitDay;
    const onExit = exitMonthMatch && exitDay > 0 && d === exitDay;
    const cellCls = afterExit ? 'after-exit' : (onExit ? 'on-exit' : '');
    const dateStr = monthDateStr(y, m, d);
    const hospDayCls = (showHospDayMarks && !cellCls && isInpatientOnDate(patient, dateStr)) ? 'hosp-in' : '';
    // 維持期減算対象日（満了翌日以降）: PT/OT/ST/総計のみ薄橙。退院後・退院日の既存色が優先
    const maintCls = (!cellCls && maintReducedFromDay > 0 && d >= maintReducedFromDay) ? 'maint' : '';
    const unitCls = cellCls || maintCls || hospDayCls;
    const otherCls = cellCls || hospDayCls;
    ptCells += `<td class="${unitCls}">${ptU > 0 ? `<strong class="pt">${ptU}</strong>` : '<span class="dash">-</span>'}</td>`;
    otCells += `<td class="${unitCls}">${otU > 0 ? `<strong class="ot">${otU}</strong>` : '<span class="dash">-</span>'}</td>`;
    stCells += `<td class="${unitCls}">${stU > 0 ? `<strong class="st">${stU}</strong>` : '<span class="dash">-</span>'}</td>`;
    totalCells += `<td class="${unitCls}">${totU > 0 ? `<strong>${totU}</strong>` : '<span class="dash">-</span>'}</td>`;
    early1Cells += `<td class="${otherCls}">${e1 > 0 ? `<strong class="early1">${e1}</strong>` : '<span class="dash">-</span>'}</td>`;
    early2Cells += `<td class="${otherCls}">${e2 > 0 ? `<strong class="early2">${e2}</strong>` : '<span class="dash">-</span>'}</td>`;
    analgesiaCells += `<td class="${otherCls}">${au > 0 ? '<strong class="analg">●</strong>' : '<span class="dash">-</span>'}</td>`;
    dialysisCells += `<td class="${otherCls}">${hasDialysisDay ? '<strong class="dialysis" style="color:#2563eb;">⚡</strong>' : '<span class="dash">-</span>'}</td>`;
  }

  const dialysisMatrixRow = hasDialysis ? `
        <tr>
          <td class="row-label">透析加算</td>
          ${dialysisCells}
        </tr>` : '';

  const dialysisKpiHtml = hasDialysis ? `
      <div class="kpi">
        <div class="k-label">透析加算</div>
        <div class="k-value">${totalDialysisCount}</div>
      </div>` : '';

  const stMatrixRow = showStRow ? `
        <tr>
          <td class="row-label role-st">ST</td>
          ${stCells}
        </tr>` : '';

  // 実施明細（計画書行を優先表示し、切り詰めで算定行が消えないようにする）
  // 早期Ⅰ/Ⅱマトリクス行増分のため最大行数を抑制し A4横 190mm を死守
  const detailSlots = slots
    .slice()
    .sort((a, b) => {
      const aPlan = (!a?.isAnalgesia && a?.billingPlan) ? 0 : 1;
      const bPlan = (!b?.isAnalgesia && b?.billingPlan) ? 0 : 1;
      if (aPlan !== bPlan) return aPlan - bPlan;
      return String(a?.date || '').localeCompare(String(b?.date || ''))
        || String(a?.slotId || '').localeCompare(String(b?.slotId || ''));
    });
  // 維持期減算バナー（+1行）・凡例の分だけ明細を1行減らし、A4横1枚（下段が切れない）を維持する
  const maxDetailRows = ((showStRow || hasDialysis) ? 6 : 8) - (maintReducedFromDay > 0 ? 1 : 0);
  const shownSlots = detailSlots.slice(0, maxDetailRows);
  const omitted = Math.max(0, detailSlots.length - shownSlots.length);

  /** 明細の評価料欄: 計画書 +（いとう腎クリニック時）装具・透析 */
  function buildDetailEvalLabel(s) {
    if (s.isAnalgesia) return '—';
    const parts = [];
    const plan = resolveBillingPlanShort(s.billingPlan);
    if (plan && plan !== '—') parts.push(plan);
    if (hasDialysis && s.isDialysisReha === true) {
      const pts = Number(ORTHOTICS_RULES.DIALYSIS_REHA_POINTS) || 75;
      parts.push(`透析加算(${pts}点)`);
    }
    if (hasOrthotics && s.orthoticsBilling && typeof s.orthoticsBilling === 'object') {
      const meta = resolveOrthoticsMeta(s.orthoticsBilling.typeCode);
      const doctor = String(s.orthoticsBilling.doctorName || '').trim();
      const shortLabel = String(meta.label || '装具').replace(/\s*採型採寸料?$/, '') || '装具';
      parts.push(doctor
        ? `${shortLabel}(${meta.points}点)/立会:${doctor}`
        : `${shortLabel}(${meta.points}点)`);
    }
    return parts.length ? parts.join(' / ') : '—';
  }

  // 明細用に日別ストアの施設専用フィールドをスロットへマージ
  const facilitySlotExtras = new Map();
  if (hasDialysis || hasOrthotics) {
    for (let d = 1; d <= daysInMonth; d += 1) {
      const dayStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const schedule = getDailySchedule(dayStr);
      Object.entries(schedule || {}).forEach(([tId, slotsMap]) => {
        if (!slotsMap || typeof slotsMap !== 'object' || Array.isArray(slotsMap)) return;
        Object.entries(slotsMap).forEach(([slotId, item]) => {
          if (!item || item.patientId !== pId) return;
          if (!item.isDialysisReha && !item.orthoticsBilling) return;
          facilitySlotExtras.set(`${dayStr}|${tId}|${slotId}`, {
            isDialysisReha: item.isDialysisReha === true,
            orthoticsBilling: item.orthoticsBilling || null
          });
        });
      });
    }
  }

  let detailRows = '';
  shownSlots.forEach((s) => {
    const therapist = s.therapist ? getTherapistById(s.therapist) : null;
    const tName = s.isAnalgesia ? '消炎枠' : (therapist?.name || s.therapist || '-');
    const roleSuffix = s.isAnalgesia
      ? ''
      : ` [${getTherapistRole(s.therapist || '', therapist?.name || '', therapistsMaster)}]`;
    const extra = facilitySlotExtras.get(`${s.date}|${s.therapist}|${s.slotId}`) || {};
    const enriched = { ...s, ...extra };
    const plan = buildDetailEvalLabel(enriched);
    const isPlanRow = !s.isAnalgesia && Boolean(s.billingPlan);
    detailRows += `
      <tr class="${isPlanRow ? 'row-plan' : ''}">
        <td>${sanitizeHtml(String(s.date || '').replace(/-/g, '/'))}</td>
        <td>${sanitizeHtml(tName)}${sanitizeHtml(roleSuffix)}</td>
        <td class="num">${s.isAnalgesia ? '消炎' : (s.units || 0)}</td>
        <td class="${isPlanRow ? 'plan-cell' : ''}">${sanitizeHtml(plan)}</td>
      </tr>`;
  });

  if (shownSlots.length === 0) {
    detailRows = '<tr><td colspan="4" class="empty-msg">当月の実施明細はありません</td></tr>';
  } else if (omitted > 0) {
    detailRows += `<tr><td colspan="4" class="empty-msg">…他 ${omitted} 件（合計は上表の単位に含む）</td></tr>`;
  }

  const over13Note = violation.isOver13
    ? `⚠️ 月13単位制限超過（対象${violation.applicableUnits}単位）`
    : '';

  const maintBannerText = formatMaintenanceBannerText(maintSplit, m);
  const warnBannerHtml = (maintBannerText || over13Note)
    ? `<div class="warn-banners">${maintBannerText ? `<div class="warn-banner maint-banner">${sanitizeHtml(maintBannerText)}</div>` : ''}${over13Note ? `<div class="warn-banner">${sanitizeHtml(over13Note)}</div>` : ''}</div>`
    : '';
  const maintLegendHtml = maintReducedFromDay > 0
    ? '<span class="maint-legend">※薄橙背景＝算定期限超過後の維持期減算対象日</span>'
    : '';

  const printedAt = new Date();
  const printedStr = `${printedAt.getFullYear()}/${String(printedAt.getMonth() + 1).padStart(2, '0')}/${String(printedAt.getDate()).padStart(2, '0')} ${String(printedAt.getHours()).padStart(2, '0')}:${String(printedAt.getMinutes()).padStart(2, '0')}`;
  const operatorLabel = formatOperatorLabel();

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>月間リハ実施実績_${sanitizeHtml(patient.name)}_${y}-${String(m).padStart(2, '0')}</title>
  <style>
    /* 1. ブラウザ印刷ダイアログへの横向き絶対強制 */
    @page {
      size: A4 landscape;
      size: 297mm 210mm;
      margin: 8mm 10mm;
    }

    @media print {
      @page {
        size: A4 landscape;
        size: 297mm 210mm;
        margin: 8mm 10mm;
      }
      html, body {
        width: 297mm !important;
        height: 210mm !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
        overflow: hidden !important;
      }
      .sheet,
      .patient-monthly-report-container {
        width: 277mm !important;
        height: 186mm !important;
        max-width: 277mm !important;
        max-height: 190mm !important;
        overflow: hidden !important;
        box-sizing: border-box !important;
        page-break-inside: avoid !important;
        break-inside: avoid !important;
      }
    }

    /* 2. プレビュー画面・共通スタイル */
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      font-family: "Meiryo UI", "Hiragino Sans", "Segoe UI", sans-serif;
      color: #0f172a;
      background: #fff;
      font-size: 9pt;
      line-height: 1.25;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet,
    .patient-monthly-report-container {
      width: 100%;
      max-width: 277mm;
      height: 186mm;
      max-height: 190mm;
      margin: 0 auto;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 6px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .head {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      border-bottom: 2.5px solid #0f172a;
      padding-bottom: 4px;
      flex-shrink: 0;
    }
    .head-title {
      font-size: 14.5pt;
      font-weight: 800;
      letter-spacing: 0.02em;
    }
    .head-sub {
      font-size: 8pt;
      color: #475569;
      font-weight: 700;
      margin-top: 2px;
    }
    .head-meta { text-align: right; font-size: 10pt; font-weight: 800; }
    .month-badge {
      display: inline-block;
      background: #e0f2fe;
      color: #0369a1;
      border: 1px solid #7dd3fc;
      border-radius: 4px;
      padding: 3px 10px;
      font-size: 12pt;
      font-weight: 800;
    }
    /* 横幅を活かした6列属性グリッド */
    .info-grid {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 3px 8px;
      border: 1px solid #94a3b8;
      border-radius: 4px;
      padding: 5px 8px;
      background: #f8fafc;
      font-size: 8.5pt;
      flex-shrink: 0;
    }
    .info-grid .cell { min-width: 0; }
    .info-grid .label {
      color: #64748b;
      font-weight: 700;
      font-size: 7pt;
      line-height: 1.15;
    }
    .info-grid .value {
      font-weight: 800;
      color: #0f172a;
      font-size: 8.5pt;
      line-height: 1.25;
      word-break: break-all;
    }
    .info-grid .span-2 { grid-column: span 2; }
    .info-grid .span-3 { grid-column: span 3; }
    .info-grid .span-6 { grid-column: 1 / -1; }
    .kpi-row { display: flex; gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
    .kpi {
      flex: 1;
      min-width: 0;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 4px 6px;
      text-align: center;
      background: #fff;
    }
    .kpi .k-label { font-size: 7.5pt; color: #64748b; font-weight: 700; }
    .kpi .k-value { font-size: 14pt; font-weight: 800; color: #0369a1; }
    .kpi.warn .k-value { color: #dc2626; }
    .kpi-early-split .k-split {
      display: flex;
      justify-content: space-around;
      gap: 4px;
      margin-top: 2px;
    }
    .kpi-early-split .k-split > div {
      flex: 1;
      line-height: 1.15;
    }
    .kpi-early-split .k-sub {
      display: block;
      font-size: 6.5pt;
      color: #64748b;
      font-weight: 700;
    }
    .kpi-early-split .k-num {
      font-size: 13pt;
      font-weight: 800;
      color: #6d28d9;
    }
    .kpi-early-split .k-num.e2 { color: #047857; }
    .kpi.kpi-plan {
      background: #fff7ed;
      border-color: #fdba74;
    }
    .kpi .k-plan-main {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      align-items: center;
      gap: 4px;
      margin-top: 2px;
    }
    .kpi .plan-date-badge {
      display: inline-block;
      font-size: 12.5pt;
      font-weight: 800;
      color: #c2410c;
      line-height: 1.2;
      letter-spacing: 0.01em;
      padding: 1px 4px;
      border: 1.5px solid #fb923c;
      border-radius: 4px;
      background: #fff;
      white-space: nowrap;
    }
    .kpi .k-plan-empty {
      color: #94a3b8;
      font-size: 13pt;
    }
    .section-title {
      font-size: 9pt;
      font-weight: 800;
      color: #0f172a;
      border-left: 4px solid #0284c7;
      padding-left: 6px;
      margin-top: 0;
      flex-shrink: 0;
    }
    .matrix {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: 8.5pt;
      flex-shrink: 0;
    }
    .matrix th, .matrix td {
      border: 1px solid #64748b;
      text-align: center;
      vertical-align: middle;
      padding: 1px 0;
      height: 16px;
    }
    .matrix th {
      background: #1e293b;
      color: #fff;
      font-weight: 800;
      font-size: 8pt;
    }
    .matrix th.sat, .matrix td.sat { background: #eff6ff; color: #1d4ed8; }
    .matrix th.sun, .matrix td.sun { background: #fff1f2; color: #be123c; }
    .matrix th.empty-day, .matrix td.empty-day { background: #f1f5f9; color: #cbd5e1; }
    .matrix td.row-label {
      width: 58px;
      background: #f1f5f9;
      font-weight: 800;
      font-size: 7.5pt;
      color: #334155;
    }
    .matrix td.maint {
      background: #fef3c7;
      color: #92400e;
      font-weight: 700;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .matrix td.maint .pt, .matrix td.maint .ot, .matrix td.maint .st, .matrix td.maint strong { color: #92400e; }
    .matrix td.maint .dash { color: #d6a85a; }
    .maint-legend {
      margin-left: 8px;
      font-size: 6.5pt;
      font-weight: 600;
      color: #92400e;
      white-space: nowrap;
    }
    .matrix td.on-exit { background: #ffedd5 !important; }
    .matrix td.after-exit { background: #f1f5f9 !important; color: #94a3b8; }
    .matrix td.hosp-in { background: #fffbeb; }
    .matrix th.hosp-in { box-shadow: inset 0 -2px 0 #fbbf24; }
    .matrix th .hosp-mark {
      display: inline-block;
      margin-left: 1px;
      font-size: 6pt;
      font-weight: 800;
      color: #fde68a;
      line-height: 1;
    }
    .matrix th .hosp-mark.dis { color: #fdba74; }
    .matrix th.sat .hosp-mark, .matrix th.sun .hosp-mark { color: #b45309; }
    .matrix th.sat .hosp-mark.dis, .matrix th.sun .hosp-mark.dis { color: #c2410c; }
    .matrix .dash { color: #cbd5e1; font-weight: 400; }
    .matrix .early1 { color: #6d28d9; }
    .matrix .early2 { color: #047857; }
    .matrix .analg { color: #16a34a; }
    .matrix .dialysis { color: #2563eb; font-size: 8pt; }
    .matrix .pt { color: #1d4ed8; }
    .matrix .ot { color: #047857; }
    .matrix .st { color: #6d28d9; }
    .matrix td.row-label.role-pt { background: #dbeafe; color: #1d4ed8; }
    .matrix td.row-label.role-ot { background: #d1fae5; color: #047857; }
    .matrix td.row-label.role-st { background: #ede9fe; color: #6d28d9; }
    .matrix td.row-label.role-total { background: #e2e8f0; color: #0f172a; }
    .matrix td.row-label.early1-label { background: #f3e8ff; color: #6d28d9; }
    .matrix td.row-label.early2-label { background: #ecfdf5; color: #047857; }
    .matrix .dow { font-size: 7pt; color: #64748b; height: 13px; background: #f8fafc; }
    /* 下段: 明細＋押印を横並び。flex:1 で用紙下部の空きを吸収 */
    .bottom-split {
      display: grid;
      grid-template-columns: 1.55fr 1fr;
      gap: 8px;
      align-items: stretch;
      min-height: 0;
      flex: 1 1 auto;
      overflow: hidden;
    }
    .bottom-left, .bottom-right {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
      min-height: 0;
    }
    .detail-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8pt;
      table-layout: fixed;
    }
    .detail-table th, .detail-table td {
      border: 1px solid #94a3b8;
      padding: 2px 4px;
    }
    .detail-table th {
      background: #e2e8f0;
      font-weight: 800;
      text-align: center;
      font-size: 7.5pt;
    }
    .detail-table .num { text-align: center; font-weight: 800; }
    .detail-table .empty-msg {
      text-align: center;
      color: #94a3b8;
      font-weight: 600;
    }
    .detail-table tr.row-plan td {
      background: #fff7ed;
      font-weight: 800;
    }
    .detail-table td.plan-cell {
      color: #c2410c;
    }
    .sign-row {
      display: grid;
      grid-template-columns: 1fr;
      gap: 6px;
      flex: 1;
    }
    .sign-box {
      border: 1px solid #64748b;
      border-radius: 4px;
      min-height: 40px;
      flex: 1;
      padding: 4px 6px;
      font-size: 8pt;
      font-weight: 700;
      color: #475569;
    }
    .sign-box .line {
      margin-top: 16px;
      border-top: 1px solid #94a3b8;
      font-size: 7.5pt;
      color: #94a3b8;
      text-align: right;
      padding-top: 2px;
    }
    .footer {
      display: flex;
      justify-content: space-between;
      font-size: 7.5pt;
      color: #64748b;
      border-top: 1px solid #cbd5e1;
      padding-top: 3px;
      margin-top: 0;
      flex-shrink: 0;
      flex-shrink: 0;
    }
    .warn-banners {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex-shrink: 0;
    }
    .warn-banners .warn-banner { padding: 2px 6px; line-height: 1.25; }
    .warn-banner.maint-banner {
      background: #fef3c7;
      border-color: #f59e0b;
      color: #92400e;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .warn-banner {
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #b91c1c;
      font-size: 8pt;
      font-weight: 800;
      padding: 3px 6px;
      border-radius: 3px;
      flex-shrink: 0;
    }
  </style>
</head>
<body>
  <div class="sheet patient-monthly-report-container">
    <div class="head">
      <div>
        <div class="head-title">リハビリテーション実施実績表（患者個人）</div>
        <div class="head-sub">医事課提出・カルテ挟込用 / 令和8年度改定準拠 / PT・OT日別分離</div>
      </div>
      <div class="head-meta">
        <div class="month-badge">${y}年 ${m}月分</div>
        <div style="margin-top:2px; font-size:8pt; font-weight:700; color:#475569;">A4横・1枚完結</div>
      </div>
    </div>

    <div class="info-grid">
      <div class="cell">
        <div class="label">患者氏名 (ID)</div>
        <div class="value">${sanitizeHtml(patient.name)} <span style="font-weight:600;color:#64748b;">(${sanitizeHtml(patient.id)})</span></div>
      </div>
      <div class="cell">
        <div class="label">区分 / 疾患</div>
        <div class="value">${catLabel} / ${sanitizeHtml(diseaseLabel)}</div>
      </div>
      <div class="cell">
        <div class="label">介護認定</div>
        <div class="value">${sanitizeHtml(careInsuranceDisplay)}</div>
      </div>
      <div class="cell">
        <div class="label">入院日</div>
        <div class="value">${sanitizeHtml(admissionDisplay)}</div>
      </div>
      <div class="cell">
        <div class="label">発症日・手術日（起算）</div>
        <div class="value">${fmtSlash(onsetDate)}</div>
      </div>
      <div class="cell">
        <div class="label">終了・退院日</div>
        <div class="value">${fmtSlash(exitDate)}</div>
      </div>

      <div class="cell span-2">
        <div class="label">疾患別リハ算定期限（満了日）</div>
        <div class="value">${sanitizeHtml(diseaseLimitDisplay)}</div>
      </div>
      <div class="cell span-2">
        <div class="label">早期加算Ⅰ 算定期限（起算: ${fmtSlash(earlyStartDate)}）</div>
        <div class="value">${sanitizeHtml(early1Display)}</div>
      </div>
      <div class="cell span-2">
        <div class="label">早期加算Ⅱ 算定期限</div>
        <div class="value">${sanitizeHtml(early2Display)}</div>
      </div>

      <div class="cell span-3">
        <div class="label">評価表（リハビリテーション総合計画評価料）分類・種別</div>
        <div class="value">${sanitizeHtml(planEvalDisplay)}</div>
      </div>
      <div class="cell span-3">
        <div class="label">病名（自由記述）</div>
        <div class="value" style="font-weight:700;">${sanitizeHtml(patient.diseaseName || '—')}</div>
      </div>
    </div>

    ${warnBannerHtml}

    <div class="kpi-row">
      <div class="kpi${violation.isOver13 ? ' warn' : ''}">
        <div class="k-label">当月総単位</div>
        <div class="k-value">${totalUnits}</div>
      </div>
      <div class="kpi">
        <div class="k-label">個別リハ単位</div>
        <div class="k-value">${rehaTotal}</div>
      </div>
      <div class="kpi kpi-plan">
        <div class="k-label">計画書算定（${planCount}件）</div>
        ${planKpiMainHtml}
      </div>
      <div class="kpi kpi-early-split">
        <div class="k-label">早期加算単位</div>
        <div class="k-split">
          <div><span class="k-sub">Ⅰ(60点)</span><span class="k-num">${totalEarly1Units}</span></div>
          <div><span class="k-sub">Ⅱ(25点)</span><span class="k-num e2">${totalEarly2Units}</span></div>
        </div>
      </div>
      <div class="kpi">
        <div class="k-label">消炎来院日</div>
        <div class="k-value">${analgesiaDays}</div>
      </div>
      ${dialysisKpiHtml}
    </div>

    <div class="section-title">日別実施単位マトリクス（PT / OT 分離・1〜${daysInMonth}日）${maintLegendHtml}</div>
    <table class="matrix">
      <thead>
        <tr>
          <th style="width:56px;">項目</th>
          ${dayHeaderCells}
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="row-label">曜日</td>
          ${dowRowCells}
        </tr>
        <tr>
          <td class="row-label role-pt">PT</td>
          ${ptCells}
        </tr>
        <tr>
          <td class="row-label role-ot">OT</td>
          ${otCells}
        </tr>
        ${stMatrixRow}
        <tr>
          <td class="row-label role-total">総計</td>
          ${totalCells}
        </tr>
        <tr>
          <td class="row-label early1-label">早期Ⅰ(60)</td>
          ${early1Cells}
        </tr>
        <tr>
          <td class="row-label early2-label">早期Ⅱ(25)</td>
          ${early2Cells}
        </tr>
        <tr>
          <td class="row-label">消炎</td>
          ${analgesiaCells}
        </tr>
        ${dialysisMatrixRow}
      </tbody>
    </table>

    <div class="bottom-split">
      <div class="bottom-left">
        <div class="section-title">実施明細（セラピスト別・抜粋）／評価料種別</div>
        <table class="detail-table">
          <thead>
            <tr>
              <th style="width:18%;">実施日</th>
              <th style="width:34%;">担当</th>
              <th style="width:16%;">単位/区分</th>
              <th style="width:32%;">評価料種別</th>
            </tr>
          </thead>
          <tbody>
            ${detailRows}
          </tbody>
        </table>
      </div>
      <div class="bottom-right">
        <div class="section-title">確認・受領</div>
        <div class="sign-row">
          <div class="sign-box">理学療法士 確認印<div class="line">印</div></div>
          <div class="sign-box">医事課 受領印<div class="line">印</div></div>
          <div class="sign-box">備考・特記<div class="line">&nbsp;</div></div>
        </div>
      </div>
    </div>

    <div class="footer">
      <span>出力: ${printedStr} / 操作者: ${sanitizeHtml(operatorLabel)}</span>
      <span>reha-work-manager · 患者個人月間実績 · A4横1枚</span>
    </div>
  </div>
  <script>
    window.onload = function () { window.print(); };
  </script>
</body>
</html>`;


  return html;
}
