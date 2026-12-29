// js/core/deadlineCalc.js
// 期限・早期加算・要介護3分の1移行日計算・総合計画書自動判定エンジン
// DOMおよびStorageに一切依存しない純粋関数群として実装（200行制限準拠）

import { REHA_RULES } from '../config/rules.js';
import { normalizeDateString } from './dataNormalizer.js';
import { getCategoryOnDate, getEarlyBonusBaseDateOnDate } from './hospitalizationUtils.js';

/**
 * 日付オブジェクトまたは文字列を、時刻を切り捨てたローカルDateに変換する
 * @param {string|Date} input 
 * @returns {Date|null}
 */
export function normalizeDate(input) {
  if (!input) return null;
  if (input instanceof Date) {
    if (isNaN(input.getTime())) return null;
    return new Date(input.getFullYear(), input.getMonth(), input.getDate());
  }
  const dateStr = normalizeDateString(input);
  if (!dateStr) return null;
  const parts = dateStr.split('-');
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

/**
 * Dateオブジェクトを YYYY-MM-DD 形式にフォーマットする
 * @param {Date} date 
 * @returns {string}
 */
export function formatDate(date) {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 2つの日付の暦日差を返す。同日は 0。算定日数（初日算入）そのものではない。
 * ローカル日付の 0:00 同士で引くため、JST と UTC の 9 時間差は入らない。
 * @param {string|Date} fromDate
 * @param {string|Date} toDate
 * @returns {number|null}
 */
export function getDiffDays(fromDate, toDate) {
  const f = normalizeDate(fromDate);
  const t = normalizeDate(toDate);
  if (!f || !t) return null;
  const diffTime = t.getTime() - f.getTime();
  return Math.floor(diffTime / (1000 * 60 * 60 * 24));
}

/**
 * 起算日当日を 1 日目とする経過日数（診療報酬の初日算入）。
 * 同日は 1。起算日の前日は 0。
 * @param {string|Date} fromDate 起算日
 * @param {string|Date} toDate 判定日
 * @returns {number|null}
 */
export function getInclusiveDayCount(fromDate, toDate) {
  const diff = getDiffDays(fromDate, toDate);
  if (diff === null) return null;
  return diff + 1;
}

/**
 * 疾患区分に応じた標準算定日数の3分の1日数を取得する
 * @param {string} diseaseType LOCOMOTIVE | CEREBROVASCULAR | DISUSE | ANALGESIA
 * @returns {number}
 */
export function getOneThirdDays(diseaseType) {
  const rule = REHA_RULES.LIMIT_DAYS[diseaseType];
  return rule ? rule.oneThirdDays : 9999;
}

/**
 * 基準日に指定日数を加算した日付文字列を返す
 * @param {string|Date} baseDate 
 * @param {number} daysToAdd 
 * @returns {string}
 */
export function addDays(baseDate, daysToAdd) {
  const d = normalizeDate(baseDate);
  if (!d) return '';
  d.setDate(d.getDate() + daysToAdd);
  return formatDate(d);
}

/**
 * 早期加算 60点／25点の各満了日を算出する（起算日当日＝第1日目）
 * 令和8年度: 60点=通算3日目まで、25点=通算14日目まで
 * @param {string|Date} earlyStart 早期加算起算日
 * @returns {{ phase1EndDateStr: string, phase2EndDateStr: string }}
 */
export function getEarlyBonusDeadlineDates(earlyStart) {
  const start = normalizeDateString(earlyStart) || formatDate(normalizeDate(earlyStart));
  if (!start) {
    return { phase1EndDateStr: '', phase2EndDateStr: '' };
  }
  const p1Days = REHA_RULES.EARLY_BONUS.PHASE_1.maxDays;
  const p2Days = REHA_RULES.EARLY_BONUS.PHASE_2.maxDays;
  return {
    phase1EndDateStr: addDays(start, p1Days - 1),
    phase2EndDateStr: addDays(start, p2Days - 1)
  };
}

/**
 * 入院患者の早期加算フェーズ・終了日・残日数を自動評価する（令和8年度改定準拠）
 * 起算日（転院患者は前医入院日、直接入院は当院入院日）当日を 1 日目とする
 * 1〜3日目: 60点, 4〜14日目: 25点, 15日目以降: なし
 * 告示は「起算日から4日目以降は25点」「14日を限度」。旧30日限度は令和8年度で廃止。
 * @param {string|Date} admissionOrStart 早期起算日
 * @param {string|Date} sessionDate 実施日
 * @param {string} category 患者区分 (INPATIENT | OUTPATIENT)
 * @returns {Object}
 */
export function evaluateEarlyBonusPhase(admissionOrStart, sessionDate, category = 'INPATIENT') {
  const deadlineDates = getEarlyBonusDeadlineDates(admissionOrStart);
  if (category !== 'INPATIENT') {
    return {
      phase: null,
      points: 0,
      label: '外来対象外',
      isEligible: false,
      endDateStr: '',
      remainingDays: null,
      shortLabel: '',
      phase1EndDateStr: '',
      phase2EndDateStr: ''
    };
  }
  const dayCount = getInclusiveDayCount(admissionOrStart, sessionDate);
  if (dayCount === null || dayCount < 1) {
    return {
      phase: null,
      points: 0,
      label: '対象外',
      isEligible: false,
      endDateStr: '',
      remainingDays: null,
      shortLabel: '',
      phase1EndDateStr: deadlineDates.phase1EndDateStr,
      phase2EndDateStr: deadlineDates.phase2EndDateStr
    };
  }
  const maxAllowedDays = REHA_RULES.EARLY_BONUS.PHASE_2.maxDays;
  const endDateStr = deadlineDates.phase2EndDateStr || addDays(admissionOrStart, maxAllowedDays - 1);
  const remainingDays = maxAllowedDays - dayCount;

  const endParts = endDateStr.split('-');
  const shortDateStr = endParts.length === 3 ? `${Number(endParts[1])}/${Number(endParts[2])}` : '';

  if (dayCount <= REHA_RULES.EARLY_BONUS.PHASE_1.maxDays) {
    return {
      phase: 'PHASE_1',
      points: REHA_RULES.EARLY_BONUS.PHASE_1.points,
      label: `早期加算(Ⅰ) +${REHA_RULES.EARLY_BONUS.PHASE_1.points}点 [${dayCount}日目]`,
      isEligible: true,
      dayCount,
      endDateStr,
      remainingDays,
      shortLabel: `早:〜${shortDateStr}`,
      phase1EndDateStr: deadlineDates.phase1EndDateStr,
      phase2EndDateStr: deadlineDates.phase2EndDateStr
    };
  }
  if (dayCount <= maxAllowedDays) {
    return {
      phase: 'PHASE_2',
      points: REHA_RULES.EARLY_BONUS.PHASE_2.points,
      label: `早期加算(Ⅱ) +${REHA_RULES.EARLY_BONUS.PHASE_2.points}点 [${dayCount}日目]`,
      isEligible: true,
      dayCount,
      endDateStr,
      remainingDays,
      shortLabel: `早:〜${shortDateStr}`,
      phase1EndDateStr: deadlineDates.phase1EndDateStr,
      phase2EndDateStr: deadlineDates.phase2EndDateStr
    };
  }
  return {
    phase: null,
    points: 0,
    label: `早期加算終了 [${dayCount}日目]`,
    isEligible: false,
    dayCount,
    endDateStr,
    remainingDays: 0,
    shortLabel: '',
    phase1EndDateStr: deadlineDates.phase1EndDateStr,
    phase2EndDateStr: deadlineDates.phase2EndDateStr
  };
}

/**
 * 患者の標準算定上限日・早期加算ステータス・要介護3分の1移行日を包括計算する
 * @param {Object} patient 患者マスター情報
 * @param {string|Date} baseDate 判定基準日（通常は当日）
 * @returns {Object} 判定結果オブジェクト
 */
export function calculatePatientDeadlines(patient, baseDate = new Date()) {
  const disease = REHA_RULES.LIMIT_DAYS[patient?.diseaseType] || REHA_RULES.LIMIT_DAYS.ANALGESIA;
  const rawStartDate = patient?.onsetDate || patient?.admissionDate || '';
  const startDateStr = normalizeDateString(rawStartDate) || rawStartDate;
  const refDateStr = normalizeDateString(baseDate);
  const hasHospitalizationHistory = Array.isArray(patient?.hospitalizations)
    && patient.hospitalizations.length > 0;
  // 早期加算: 履歴がある日は実施日の入院期間から起算。履歴なしは従来どおり前医入院日 ＞ 当院入院日
  const earlyStartStr = hasHospitalizationHistory
    ? getEarlyBonusBaseDateOnDate(patient, refDateStr)
    : (patient?.priorAdmissionDate || patient?.admissionDate || '');
  const categoryOnDate = getCategoryOnDate(patient, refDateStr);

  let limitDateStr = '';
  let remainingDays = null;
  let elapsedDays = null;
  let isLimitExceeded = false;

  if (startDateStr && disease.days < 9000) {
    // limitDateStr（期限最終日）= 起算日 + (標準日数 - 1)。起算日が1日目、標準日数日目が最終算定日。
    // 満了日当日までは期限内（月13単位に合算しない）。翌日（標準日数 + 1 日目）から維持期（月13単位）。
    limitDateStr = addDays(startDateStr, disease.days - 1);
    elapsedDays = getInclusiveDayCount(startDateStr, baseDate);
    if (elapsedDays !== null) {
      isLimitExceeded = elapsedDays > disease.days;
      remainingDays = disease.days - elapsedDays;
    }
  }

  const earlyBonus = evaluateEarlyBonusPhase(earlyStartStr, baseDate, categoryOnDate);
  const earlyDeadlines = getEarlyBonusDeadlineDates(earlyStartStr);

  let plan2TransitionDateStr = '';
  let plan2RemainingDays = null;
  let isPlan2Required = false;

  // 評価料2移行は要介護（CARE）のみ。要支援（SUPPORT）・医療のみ（NONE）は対象外
  const isCare = patient?.careInsuranceType === 'CARE';
  if (isCare && startDateStr && disease.oneThirdDays < 9000) {
    // 「3分の1を超えた」翌日が移行日。50日なら起算日から数えて51日目 = 起算日+50日。
    plan2TransitionDateStr = addDays(startDateStr, disease.oneThirdDays);
    const diffToPlan2 = getDiffDays(baseDate, plan2TransitionDateStr);
    plan2RemainingDays = diffToPlan2 !== null ? diffToPlan2 : null;
    // 基準日 >= 移行日 なら計画2必須（同日含む）
    isPlan2Required = plan2RemainingDays !== null && plan2RemainingDays <= 0;
  }

  // 単価は実施日（baseDate）単位で判定。月一括の一律掛けはしない。
  const rate = getDailyBasePoints(patient, baseDate);
  const isCareInsured = rate.isCareInsured;
  const isMaintenanceReduction = rate.isCareReduced;
  const currentBasePoints = rate.points;

  return {
    diseaseLabel: disease.shortLabel,
    diseaseFullName: disease.fullName,
    standardDays: disease.days,
    startDateStr,
    elapsedDays,
    limitDateStr,
    remainingDays,
    isLimitExceeded,
    earlyBonus,
    earlyPhase1EndDateStr: earlyBonus.phase1EndDateStr || earlyDeadlines.phase1EndDateStr || '',
    earlyPhase2EndDateStr: earlyBonus.phase2EndDateStr || earlyDeadlines.phase2EndDateStr || '',
    earlyStartDateStr: earlyStartStr || '',
    isCareInsured,
    isMaintenanceReduction,
    currentBasePoints,
    careInsuranceType: patient?.careInsuranceType || 'NONE',
    plan2TransitionDateStr,
    plan2RemainingDays,
    isPlan2Required,
    dailyRateReason: rate.reason
  };
}

/**
 * 介護保険あり（要支援・要介護・介護保険申請中）か。
 * 算定期限翌日以降の維持期減算（点数）の対象判定に使う。月13単位の回数上限とは独立。
 * ※評価料2への移行（plan2）は要介護（CARE）のみで、本関数とは別扱い。
 * @param {Object|null|undefined} patient
 * @returns {boolean}
 */
export function isCareInsuredPatient(patient) {
  const t = patient?.careInsuranceType;
  return t === 'CARE' || t === 'SUPPORT' || t === 'APPLYING';
}

/**
 * 特定の実施日におけるリハビリ1単位あたりの算定点数を厳密取得する。
 * 満了日当日（第N日）までは正規点数、翌日（第N+1日）から維持期判定へ切り替える。
 * 医療保険のみ（NONE）は超過後も所定点数のまま。要介護・要支援のみ maintPoints を適用する。
 * @param {Object} patient
 * @param {string|Date} sessionDateStr
 * @returns {{ points: number, isMaintenance: boolean, isCareReduced: boolean, isCareInsured: boolean, reason: string }}
 */
export function getDailyBasePoints(patient, sessionDateStr) {
  const disease = REHA_RULES.LIMIT_DAYS[patient?.diseaseType] || REHA_RULES.LIMIT_DAYS.ANALGESIA;
  const isCareInsured = isCareInsuredPatient(patient);

  if (!patient || patient.diseaseType === 'ANALGESIA' || disease.days >= 9000) {
    return {
      points: disease.defaultPoints,
      isMaintenance: false,
      isCareReduced: false,
      isCareInsured,
      reason: 'REGULAR'
    };
  }

  const force13 = patient.force13Limit === true || patient.force13UnitsLimit === true;
  if (force13 && isCareInsured) {
    return {
      points: disease.maintPoints,
      isMaintenance: true,
      isCareReduced: true,
      isCareInsured,
      reason: 'FORCE_CARE_MAINTENANCE'
    };
  }

  const startDateStr = normalizeDateString(patient.onsetDate || patient.admissionDate || '');
  if (!startDateStr) {
    return {
      points: disease.defaultPoints,
      isMaintenance: false,
      isCareReduced: false,
      isCareInsured,
      reason: 'NO_START_DATE'
    };
  }

  const elapsedDays = getInclusiveDayCount(startDateStr, sessionDateStr);
  // 標準算定日数以内（満了日当日を含む）: 誰でも正規満額
  if (elapsedDays === null || elapsedDays <= disease.days) {
    return {
      points: disease.defaultPoints,
      isMaintenance: false,
      isCareReduced: false,
      isCareInsured,
      reason: 'WITHIN_STANDARD_DAYS'
    };
  }

  // 標準算定日数超過後（満了日の翌日以降）
  if (!isCareInsured) {
    return {
      points: disease.defaultPoints,
      isMaintenance: true,
      isCareReduced: false,
      isCareInsured,
      reason: 'MEDICAL_ONLY_EXPIRED'
    };
  }

  return {
    points: disease.maintPoints,
    isMaintenance: true,
    isCareReduced: true,
    isCareInsured,
    reason: 'CARE_MAINTENANCE_REDUCED'
  };
}

/**
 * リハ総合計画評価料（4区分）の推奨選択肢を自動判定する純粋関数
 *
 * ライフサイクル:
 * - 要介護（CARE）かつ基準日 >= plan2TransitionDateStr
 *   → 評価2未算定（hasPlan2History=false・台帳 PLAN_2_FOLLOW でない）: PLAN_2_FIRST
 *     （評価1初回→評価1継→評価2初回 / 評価1初回→評価2初回 のどちらでも評価2は初回から）
 *   → 評価2算定済み（hasPlan2History=true）: PLAN_2_FOLLOW
 * - 要支援（SUPPORT）・医療保険のみ（NONE）、または要介護でも3分の1経過日前
 *   → 算定歴なし: PLAN_1_FIRST / あり: PLAN_1_FOLLOW（評価料2対象外）
 * - 台帳で PLAN_2_FOLLOW 明示固定 → 期日前でも PLAN_2_FOLLOW を最優先
 *
 * @param {Object} patient 患者マスター情報
 * @param {string} targetDateStr 算定対象日 (YYYY-MM-DD)
 * @param {boolean} hasPastPlan 過去（対象日より前）に計画書の算定実績があるか（評価1・2問わず）
 * @param {boolean} [hasPlan2History=false] 過去に PLAN_2_FIRST / PLAN_2_FOLLOW の算定実績があるか
 * @returns {{ recommendedPlan: string, label: string, points: number, reason: string }}
 */
export function evaluateRecommendedPlan(patient, targetDateStr, hasPastPlan = false, hasPlan2History = false) {
  if (!patient || patient.diseaseType === 'ANALGESIA') {
    return { recommendedPlan: '', label: 'なし (算定しない)', points: 0, reason: '物療または患者未選択' };
  }

  const planStatus = String(patient.planStatus || 'NOT_YET');
  // ★評価料2は要介護認定のみ。要支援（SUPPORT）は含めない
  const isCare = patient.careInsuranceType === 'CARE';

  // A: 台帳で計画書2継続を明示固定 → 期日前でも196点固定（手動上書き最優先）
  if (planStatus === 'PLAN_2_FOLLOW') {
    return {
      recommendedPlan: 'PLAN_2_FOLLOW',
      label: '総合実施計画書2 (2回目以降: 196点)',
      points: REHA_RULES.PLAN_POINTS.PLAN_2_FOLLOW,
      reason: '患者台帳: 計画書2継続中 (196点固定・手動上書き尊重)'
    };
  }

  const deadlines = calculatePatientDeadlines(patient, targetDateStr);
  // 基準日時点で移行日に到達しているか（同日含む）を厳密判定（要介護のみ deadlines に設定される）
  const transitionStr = String(deadlines.plan2TransitionDateStr || '');
  const targetNorm = normalizeDateString(targetDateStr) || String(targetDateStr || '');
  const reachedPlan2ByDate = Boolean(
    isCare
    && transitionStr
    && targetNorm
    && targetNorm >= transitionStr
  );
  const isPlan2 = isCare && (Boolean(deadlines.isPlan2Required) || reachedPlan2ByDate);

  // 算定歴: 引数 or 台帳が継続フェーズ
  const hadPast = Boolean(hasPastPlan)
    || planStatus === 'PLAN_1_FOLLOW'
    || planStatus === 'PLAN_2_FOLLOW';

  // B: 要介護かつ計画2期日到来
  //   評価2の算定実績あり（hasPlan2History）→ PLAN_2_FOLLOW（※台帳 PLAN_2_FOLLOW は上の A で処理済み）
  //   評価2が未算定 → 評価1の算定歴（PLAN_1_FOLLOW 台帳含む）に関わらず PLAN_2_FIRST
  if (isPlan2) {
    if (hasPlan2History) {
      return {
        recommendedPlan: 'PLAN_2_FOLLOW',
        label: '総合実施計画書2 (2回目以降: 196点)',
        points: REHA_RULES.PLAN_POINTS.PLAN_2_FOLLOW,
        reason: '要介護認定 ＋ 3分の1経過日到達 ＋ 評価2算定済み (2回目以降)'
      };
    }
    return {
      recommendedPlan: 'PLAN_2_FIRST',
      label: '総合実施計画書2 (初回: 240点)',
      points: REHA_RULES.PLAN_POINTS.PLAN_2_FIRST,
      reason: hadPast
        ? '3分の1経過日到達 → 評価1から評価2へ移行 (評価2は初回算定)'
        : '要介護認定 ＋ 3分の1経過日到達 (初回)'
    };
  }

  // C: 計画1（要支援・医療のみ、または要介護でも移行日前）
  if (planStatus === 'PLAN_1_FOLLOW' || hadPast) {
    return {
      recommendedPlan: 'PLAN_1_FOLLOW',
      label: '総合実施計画書1 (2回目以降: 240点)',
      points: REHA_RULES.PLAN_POINTS.PLAN_1_FOLLOW,
      reason: planStatus === 'PLAN_1_FOLLOW'
        ? '患者台帳: 計画書1継続中 (2回目以降)'
        : (isCare
          ? '通常算定 (2回目以降・算定歴あり)'
          : '要支援/医療のみ → 評価料1継続 (評価料2対象外)')
    };
  }

  return {
    recommendedPlan: 'PLAN_1_FIRST',
    label: '総合実施計画書1 (初回: 300点)',
    points: REHA_RULES.PLAN_POINTS.PLAN_1_FIRST,
    reason: isCare
      ? '通常算定 (初回・未算定)'
      : '要支援/医療のみ → 評価料1初回 (評価料2対象外)'
  };
}

function sumUnits(dailyUnitsMap) {
  return Object.values(dailyUnitsMap || {}).reduce((sum, units) => sum + (Number(units) || 0), 0);
}

/** 月13単位の注意表示を始める単位数 */
const MONTH13_NEAR_UNITS = 11;

function isForced13Patient(patient) {
  return patient?.force13Limit === true || patient?.force13UnitsLimit === true;
}

function monthDateString(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function resolveMonth13Status(units) {
  const max = REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX;
  if (units > max) return 'OVER_13';
  if (units === max) return 'REACHED_13';
  if (units >= MONTH13_NEAR_UNITS) return 'NEAR_13';
  return 'WITHIN';
}

/**
 * 当月の月13単位対象期間を求める。
 * force13Limit / force13UnitsLimit は期限日に関わらず当月全日を対象とする個別指定（既存仕様）。
 * それ以外は満了日（limitDateStr）の翌日〜月末のみ。満了日が月末日以降なら当月は対象日なし。
 */
function resolveMonth13Window(patient, year, month) {
  const y = Number(year);
  const m = Number(month);
  const daysInMonth = new Date(y, m, 0).getDate();
  const base = {
    year: y, month: m, daysInMonth, windowStart: '', windowEnd: '', excludedBeforeDate: '', limitDateStr: ''
  };
  const none = (reason, status, extra = {}) => ({ ...base, reason, inactiveStatus: status, ...extra });

  if (!patient || patient.diseaseType === 'ANALGESIA') return none('NOT_APPLICABLE', 'NOT_APPLICABLE');
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    return none('NOT_APPLICABLE', 'NOT_APPLICABLE');
  }
  const monthStartStr = monthDateString(y, m, 1);
  const monthEndStr = monthDateString(y, m, daysInMonth);

  if (isForced13Patient(patient)) {
    return { ...base, reason: 'FORCE_13_LIMIT', windowStart: monthStartStr, windowEnd: monthEndStr };
  }

  // 起算日は calculatePatientDeadlines と同一（onsetDate || admissionDate）
  const onsetStr = normalizeDateString(patient.onsetDate || patient.admissionDate || '');
  const rule = REHA_RULES.LIMIT_DAYS[patient.diseaseType];
  if (!onsetStr) {
    const inactive = rule && rule.days && rule.days < 9000 ? 'NO_START_DATE' : 'NOT_APPLICABLE';
    return none('NOT_APPLICABLE', inactive);
  }
  if (!rule || !rule.days || rule.days >= 9000) return none('NO_LIMIT_RULE', 'NOT_APPLICABLE');

  const deadlineStr = addDays(onsetStr, rule.days - 1);
  if (!deadlineStr) return none('NOT_APPLICABLE', 'NO_START_DATE');

  if (deadlineStr < monthStartStr) {
    return {
      ...base, reason: 'EXPIRED_BEFORE_MONTH', limitDateStr: deadlineStr,
      windowStart: monthStartStr, windowEnd: monthEndStr
    };
  }
  if (deadlineStr < monthEndStr) {
    return {
      ...base, reason: 'EXPIRED_DURING_MONTH', limitDateStr: deadlineStr,
      windowStart: addDays(deadlineStr, 1), windowEnd: monthEndStr, excludedBeforeDate: deadlineStr
    };
  }
  return none('WITHIN_LIMIT', 'BEFORE_MAINTENANCE', { limitDateStr: deadlineStr });
}

function sumWindowUnits(win, dailyUnitsMap) {
  if (!win.windowStart) return 0;
  const fromDay = Number(win.windowStart.slice(8, 10));
  if (fromDay === 1) return sumUnits(dailyUnitsMap);
  let total = 0;
  for (let day = fromDay; day <= win.daysInMonth; day += 1) {
    total += Number(dailyUnitsMap?.[day]) || 0;
  }
  return total;
}

/**
 * 対象月の実施が月13単位制限を超えるかを、期限満了日の翌日から数えて判定する。
 * 介護保険の有無・点数減算とは独立し、標準算定日数の満了後、または個別の13単位指定がある全患者が対象。
 * @param {Object} patient
 * @param {number} year
 * @param {number} month 1〜12
 * @param {Object|number[]} dailyUnitsMap 日別単位。キーは日（1〜31）
 * @returns {{
 *   isOver13: boolean, applicableUnits: number, reason: string,
 *   windowStart: string, windowEnd: string, excludedBeforeDate: string, limitDateStr: string,
 *   status: 'WITHIN'|'NEAR_13'|'REACHED_13'|'OVER_13'|'BEFORE_MAINTENANCE'|'NO_START_DATE'|'NOT_APPLICABLE'
 * }}
 */
export function checkMonth13UnitsViolation(patient, year, month, dailyUnitsMap = {}) {
  const win = resolveMonth13Window(patient, year, month);
  const applicableUnits = sumWindowUnits(win, dailyUnitsMap);
  return {
    isOver13: applicableUnits > REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX,
    applicableUnits,
    reason: win.reason,
    windowStart: win.windowStart,
    windowEnd: win.windowEnd,
    excludedBeforeDate: win.excludedBeforeDate,
    limitDateStr: win.limitDateStr,
    isMonthEndExpiry: win.reason === 'WITHIN_LIMIT'
      && win.limitDateStr === monthDateString(win.year, win.month, win.daysInMonth),
    status: win.windowStart ? resolveMonth13Status(applicableUnits) : win.inactiveStatus
  };
}

function shortMonthDay(dateStr) {
  if (!dateStr) return '';
  return `${Number(dateStr.slice(5, 7))}/${Number(dateStr.slice(8, 10))}`;
}

/** 対象期間の短表記（例: 12/5〜12/31） */
export function formatMonth13Window(info) {
  if (!info?.windowStart || !info?.windowEnd) return '';
  return `${shortMonthDay(info.windowStart)}〜${shortMonthDay(info.windowEnd)}`;
}

/** 対象期間の説明（例: 対象期間: 12/5〜12/31（12/4以前は非合算）） */
export function describeMonth13Window(info) {
  const range = formatMonth13Window(info);
  if (!range) return '';
  const excluded = info.excludedBeforeDate ? `（${shortMonthDay(info.excludedBeforeDate)}以前は非合算）` : '';
  return `対象期間: ${range}${excluded}`;
}

/**
 * 当月内の「通常算定（満了日まで）」と「維持期減算（満了日の翌日以降）」の単位内訳を日割り集計する。
 * 医事課向け帳票用。対象は疾患別リハ（ANALGESIA 以外）かつ介護保険あり（CARE / SUPPORT / APPLYING）。
 *
 * 境界: 満了日当日まで通常、満了日の翌日（limitDateStr + 1日）から減算対象。
 * - 'MID_MONTH'    : 満了日が当月内（月末より前）。翌日以降が当月内に1日以上ある
 * - 'BEFORE_MONTH' : 満了日が前月以前。当月全日が減算期間（減算単位が1以上のときのみ applicable）
 *
 * @param {Object} patient
 * @param {number} year
 * @param {number} month 1〜12
 * @param {Object|number[]} dailyUnitsMap 日別個別リハ単位（PT+OT+ST）。キーは日（1〜31）
 * @returns {{
 *   applicable: boolean,
 *   reason: 'MID_MONTH'|'BEFORE_MONTH'|'NOT_APPLICABLE',
 *   limitDateStr: string,
 *   reducedFromDay: number,
 *   normalUnits: number,
 *   reducedUnits: number,
 *   maintPoints: number,
 *   careType: string
 * }}
 */
export function calculateMaintenanceSplit(patient, year, month, dailyUnitsMap = {}) {
  const none = {
    applicable: false,
    reason: 'NOT_APPLICABLE',
    limitDateStr: '',
    reducedFromDay: 0,
    normalUnits: 0,
    reducedUnits: 0,
    maintPoints: 0,
    careType: String(patient?.careInsuranceType || 'NONE')
  };
  if (!patient || patient.diseaseType === 'ANALGESIA' || !isCareInsuredPatient(patient)) return none;

  const disease = REHA_RULES.LIMIT_DAYS[patient.diseaseType];
  if (!disease || disease.days >= 9000) return none;

  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return none;
  const daysInMonth = new Date(y, m, 0).getDate();
  const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
  const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

  const limitDateStr = calculatePatientDeadlines(patient, monthEnd).limitDateStr;
  if (!limitDateStr) return none;
  // 満了日が月末以降 → 当月内に減算対象日なし
  if (limitDateStr >= monthEnd) return { ...none, limitDateStr };

  const dayUnits = (d) => Number(dailyUnitsMap?.[d]) || 0;
  let reducedFromDay;
  let reason;
  if (limitDateStr < monthStart) {
    reducedFromDay = 1;
    reason = 'BEFORE_MONTH';
  } else {
    reducedFromDay = Number(limitDateStr.slice(8, 10)) + 1;
    reason = 'MID_MONTH';
  }

  let normalUnits = 0;
  let reducedUnits = 0;
  for (let d = 1; d <= daysInMonth; d += 1) {
    if (d < reducedFromDay) normalUnits += dayUnits(d);
    else reducedUnits += dayUnits(d);
  }

  // 前月以前に満了済みは「減算単位がある」場合のみ表示対象
  const applicable = reason === 'MID_MONTH' || reducedUnits > 0;
  return {
    applicable,
    reason: applicable ? reason : 'NOT_APPLICABLE',
    limitDateStr,
    reducedFromDay: applicable ? reducedFromDay : 0,
    normalUnits,
    reducedUnits,
    maintPoints: Number(disease.maintPoints) || 0,
    careType: String(patient.careInsuranceType)
  };
}

/**
 * 維持期減算バナーの文言を生成する（印刷帳票用・純粋関数）。
 * @param {ReturnType<typeof calculateMaintenanceSplit>} split
 * @param {number} month 1〜12（当月）
 * @returns {string} 対象外は ''
 */
export function formatMaintenanceBannerText(split, month) {
  if (!split || !split.applicable) return '';
  const shortLabel = split.careType === 'SUPPORT'
    ? '要支援'
    : (split.careType === 'APPLYING'
      ? (REHA_RULES.CARE_INSURANCE?.APPLYING?.shortLabel || '申請中')
      : '要介護');
  const head = `⚠️ 維持期減算対象（${shortLabel}・${split.maintPoints}点）`;
  const lm = Number(split.limitDateStr.slice(5, 7));
  const ld = Number(split.limitDateStr.slice(8, 10));
  if (split.reason === 'BEFORE_MONTH') {
    return `${head}：${lm}/${ld}満了済 → 当月全 ${split.reducedUnits}単位が減算対象`;
  }
  return `${head}：${lm}/${ld}満了 → ${month}/${split.reducedFromDay}〜 減算対象 ${split.reducedUnits}単位（${lm}/${ld}まで通常 ${split.normalUnits}単位）`;
}

/**
 * 患者の既定配置単位（未設定時は 3）を 1〜4 に正規化する
 * @param {Object|null|undefined} patient
 * @returns {number}
 */
export function getPatientDefaultUnits(patient) {
  const raw = Number(patient?.defaultUnits);
  if (!Number.isFinite(raw)) return 3;
  return Math.min(4, Math.max(1, Math.round(raw)));
}

/**
 * 実施日時点で月13単位制限の対象か（個別指定、または標準算定日数超過後）。
 * 介護保険の区分は参照しない。満了日当日は false、翌日以降が true。
 * @param {Object} patient
 * @param {string|Date} sessionDateStr
 * @returns {boolean}
 */
export function isMonth13LimitActiveOnDate(patient, sessionDateStr) {
  if (!patient || patient.diseaseType === 'ANALGESIA') return false;
  if (isForced13Patient(patient)) return true;
  const dl = calculatePatientDeadlines(patient, sessionDateStr);
  return Boolean(dl.isLimitExceeded);
}

/**
 * 月13単位制限に対する配置・変更・移動の事前判定（純粋関数）。
 * dailyUnitsMap は操作前の対象月の日別個別リハ単位（未来の予定日を含む）。
 * @param {Object} patient
 * @param {{
 *   year?: number, month?: number, targetDateStr: string, newUnits: number,
 *   dailyUnitsMap?: Object|number[], existingTargetUnits?: number,
 *   sourceDateStr?: string|null, sourceUnits?: number, lane?: string
 * }} options
 *   existingTargetUnits: targetDateStr 上で置き換えられる同一患者の既存単位
 *   sourceDateStr / sourceUnits: 移動元の枠。同月かつ維持期対象日のときだけ差し引く
 *   lane: 'ANALGESIA' / 'DIALYSIS' のときは対象外
 */
export function evaluateMonth13Placement(patient, {
  year, month, targetDateStr, newUnits, dailyUnitsMap = {},
  existingTargetUnits = 0, sourceDateStr = null, sourceUnits = 0, lane = ''
} = {}) {
  const max = REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX;
  const target = normalizeDateString(targetDateStr);
  // 対象日が属する月を優先し、別月の日別マップと混ざらないようにする
  const y = target ? Number(target.slice(0, 4)) : Number(year);
  const m = target ? Number(target.slice(5, 7)) : Number(month);
  const win = resolveMonth13Window(patient, y, m);
  const added = Math.max(0, Number(newUnits) || 0);
  const info = {
    windowStart: win.windowStart,
    windowEnd: win.windowEnd,
    excludedBeforeDate: win.excludedBeforeDate,
    limitDateStr: win.limitDateStr,
    max
  };
  const pass = (reason) => ({
    allowed: true, reason, code: '', warning: '', currentApplicable: 0, projected: added,
    remaining: max, message: '', ...info
  });

  const laneKey = String(lane || '').toUpperCase();
  if (laneKey === 'ANALGESIA' || laneKey === 'DIALYSIS') return pass('NOT_APPLICABLE');
  if (!target) return pass('NOT_APPLICABLE');
  if (!isMonth13LimitActiveOnDate(patient, target)) {
    if (win.inactiveStatus === 'NOT_APPLICABLE' || win.inactiveStatus === 'NO_START_DATE') {
      return pass(win.inactiveStatus);
    }
    return pass('BEFORE_MAINTENANCE');
  }
  const currentApplicable = sumWindowUnits(win, dailyUnitsMap);
  const inWindow = (dateStr) => Boolean(dateStr)
    && dateStr >= win.windowStart && dateStr <= win.windowEnd
    && isMonth13LimitActiveOnDate(patient, dateStr);
  const existing = Math.max(0, Number(existingTargetUnits) || 0);
  let subtracted = existing;
  const source = normalizeDateString(sourceDateStr);
  const movedUnits = inWindow(source) ? Math.max(0, Number(sourceUnits) || 0) : 0;
  subtracted += movedUnits;
  const projected = Math.max(0, currentApplicable - subtracted) + added;
  const sameDayReplaced = existing + (source === target ? movedUnits : 0);
  const isSameDayNoChange = added > 0 && subtracted === sameDayReplaced && sameDayReplaced === added;
  const remaining = Math.max(0, max - projected);
  const range = formatMonth13Window(info);
  const result = { currentApplicable, projected, remaining, code: '', warning: '', reason: win.reason, ...info };

  if (projected > max) {
    // 既存超過でも、同じ日の中で単位数が変わらない移動・入れ替え・メモ修正は許可
    if (currentApplicable > max && projected === currentApplicable && isSameDayNoChange) {
      return {
        ...result, allowed: true, warning: 'OVER_13',
        message: `維持期 ${range}：${projected}/${max}単位（超過中です）`
      };
    }
    if (currentApplicable > max && projected < currentApplicable) {
      return {
        ...result, allowed: true, warning: 'OVER_13',
        message: `維持期 ${range}：${projected}/${max}単位（なお超過中です）`
      };
    }
    return {
      ...result, allowed: false, code: 'EXCEEDS_13',
      message: `月13単位制限を超えるため保存できません（維持期 ${range}／現在 ${currentApplicable}単位 → 変更後 ${projected}単位／上限 ${max}単位）`
    };
  }
  if (projected === max) {
    return {
      ...result, allowed: true, warning: 'REACHED_13',
      message: `維持期 ${range}：${projected}/${max}単位（上限到達）`
    };
  }
  if (projected >= MONTH13_NEAR_UNITS) {
    return {
      ...result, allowed: true, warning: 'NEAR_13',
      message: `維持期 ${range}：${projected}/${max}単位（残り${remaining}単位）`
    };
  }
  return { ...result, allowed: true, message: '' };
}

/**
 * パレット→グリッド「ドロップ即配置」用の推奨単位数。
 * 既定は患者 defaultUnits（初期3）。月13単位制限対象で残り枠が足りない場合は自動縮小
 * （例: 適用累計12単位済み → 残り1のため1単位配置＝いわゆる5回目ブレーキ）。
 *
 * @param {Object} patient
 * @param {string} sessionDateStr YYYY-MM-DD
 * @param {Object|number[]} dailyUnitsMap 当月の日別個別リハ単位（配置前の状態）
 * @returns {{
 *   units: number,
 *   preferred: number,
 *   capped: boolean,
 *   blocked: boolean,
 *   applicableUnits: number,
 *   remaining: number,
 *   message: string
 * }}
 */
export function getSuggestedPlacementUnits(patient, sessionDateStr, dailyUnitsMap = {}) {
  const preferred = getPatientDefaultUnits(patient);
  const dateStr = normalizeDateString(sessionDateStr);
  if (!patient || !dateStr) {
    return {
      units: preferred,
      preferred,
      capped: false,
      blocked: false,
      applicableUnits: 0,
      remaining: 13,
      message: ''
    };
  }

  if (!isMonth13LimitActiveOnDate(patient, dateStr)) {
    return {
      units: preferred,
      preferred,
      capped: false,
      blocked: false,
      applicableUnits: 0,
      remaining: 13,
      message: ''
    };
  }

  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  const check = checkMonth13UnitsViolation(patient, y, m, dailyUnitsMap);
  const applicableUnits = Number(check.applicableUnits) || 0;
  const maxMonthly = REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX;
  const remaining = maxMonthly - applicableUnits;

  if (remaining <= 0) {
    return {
      units: 0,
      preferred,
      capped: true,
      blocked: true,
      applicableUnits,
      remaining: 0,
      message: `月13単位制限の上限に達しているため配置できません（維持期 ${formatMonth13Window(check)}／現在 ${applicableUnits}単位／上限 ${maxMonthly}単位）`
    };
  }

  const units = Math.min(preferred, remaining);
  const capped = units < preferred;
  return {
    units,
    preferred,
    capped,
    blocked: false,
    applicableUnits,
    remaining,
    message: capped
      ? `維持期 ${formatMonth13Window(check)}：残${remaining}単位のため${units}単位で配置しました。${maxMonthly}単位上限到達`
      : ''
  };
}
