// js/excel/sheets/yearlyTrendSheet.js
// 年間推移（点数票準拠・暦年 1月〜12月＋年間合計）
// 「年間推移」1枚完結: 上段=疾患別合算表 / 下段=総点数＋3大疾患グラフ（A4横1枚）
// 原本（点数票_2.xlsx）準拠: 運動器・脳血管・廃用・早期加算・請求総点数（入外合算）
// 2026年1〜9月: annualScoreHistorical2026.js 確定値／10月以降: システム実績ライブ集計（未実績の未来月は空欄）
// ※既存の個別リハ患者シート・20名分割・PT/OT結合は本ファイルでは触らない

import { ANNUAL_HISTORICAL_DATA_2026 } from '../../annualScoreHistorical2026.js';
import { REHA_RULES } from '../../config/rules.js';
import { evaluateEarlyBonusPhase, getDailyBasePoints } from '../../core/deadlineCalc.js';
import { isInpatientOnDate, getEarlyBonusBaseDateOnDate } from '../../core/hospitalizationUtils.js';
import { aggregateFromAppSchedule } from '../../store/scheduleStore.js';
import { hasMonthLoadFailed } from '../../store/archiveManager.js';
import {
  getEarlyBaseDate, thinBorder,
  setStyledCell, updateSheetRange, appendOrReplaceSheet,
  applyA4LandscapePrintSetup, YEARLY_TREND_SHEET, YEARLY_TREND_GRAPH_SHEET
} from '../sheetUtils.js';
import {
  renderRevenuePointsChartPng,
  renderDiseaseUnitsChartPng
} from '../yearlyTrendChart.js';

const RESPIRATORY_FALLBACK_POINTS = 85;

/** 暦年 1〜12月 */
const CALENDAR_MONTHS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

/**
 * 互換: 旧呼び出し向け（暦年では year をそのまま返す）
 * @param {number} year
 * @param {number} [_month]
 * @returns {number}
 */
export function resolveFiscalStartYear(year, _month = 4) {
  return Number(year) || new Date().getFullYear();
}

function emptyDiseaseBucket() {
  return { units: 0, points: 0, count: 0 };
}

function emptyMonthStats() {
  return {
    in: {
      CEREBROVASCULAR: emptyDiseaseBucket(),
      DISUSE: emptyDiseaseBucket(),
      LOCOMOTIVE: emptyDiseaseBucket(),
      RESPIRATORY: emptyDiseaseBucket(),
      units: 0,
      points: 0
    },
    out: {
      CEREBROVASCULAR: emptyDiseaseBucket(),
      DISUSE: emptyDiseaseBucket(),
      LOCOMOTIVE: emptyDiseaseBucket(),
      ANALGESIA: emptyDiseaseBucket(),
      units: 0,
      points: 0
    },
    early: emptyDiseaseBucket(),
    plan: emptyDiseaseBucket(),
    grandUnits: 0,
    grandPoints: 0,
    /** 未確定月（数式SUM対象だが表示は空） */
    isBlank: false,
    /** historical=原本確定(1〜9) / live=システム集計(10月〜等) */
    source: 'live'
  };
}

function hasHospitalizationHistory(patient) {
  return Array.isArray(patient?.hospitalizations) && patient.hospitalizations.length > 0;
}

function resolveEarlyBaseOnDate(patient, dateStr) {
  if (!isInpatientOnDate(patient, dateStr)) return '';
  if (hasHospitalizationHistory(patient)) {
    return getEarlyBonusBaseDateOnDate(patient, dateStr);
  }
  return getEarlyBaseDate(patient);
}

function resolveDiseaseKey(patient) {
  const t = String(patient?.diseaseType || '').toUpperCase();
  if (t === 'CEREBROVASCULAR' || t === 'DISUSE' || t === 'LOCOMOTIVE' || t === 'RESPIRATORY' || t === 'ANALGESIA') {
    return t;
  }
  if (t === 'CARDIAC' || t === 'CARDIOVASCULAR') return 'CEREBROVASCULAR';
  if (t.includes('RESP')) return 'RESPIRATORY';
  return 'LOCOMOTIVE';
}

/**
 * 履歴モジュール1ヶ月分 → 内部stats
 * 新スキーマ（点数票_2.xlsx スクリーンショット転記）:
 *   grandTotalPoints / diseaseTotals.*.units / earlyBonusTotal.units
 * 旧スキーマ（入外別 units/points）もフォールバック対応
 * @param {typeof ANNUAL_HISTORICAL_DATA_2026} hist
 * @param {number} month 1-9
 */
function statsFromHistorical(hist, month) {
  const st = emptyMonthStats();
  st.source = 'historical';
  const m = Number(month);
  if (!hist || !m) return st;

  // —— 新スキーマ（原本スクリーンショット確定値）——
  // ※ 1〜9月の数値は原本どおり・加工なし。フィールド名は units だが表・グラフ上は「点数」として扱う。
  //    グラフが points を読む経路でも 0 にならないよう、同一確定値を points にもミラーする。
  if (hist.grandTotalPoints || hist.diseaseTotals || hist.earlyBonusTotal) {
    const cerebro = Number(hist.diseaseTotals?.cerebrovascular?.units?.[m]) || 0;
    const loco = Number(hist.diseaseTotals?.locomotive?.units?.[m]) || 0;
    const disuse = Number(hist.diseaseTotals?.disuse?.units?.[m]) || 0;
    const early = Number(hist.earlyBonusTotal?.units?.[m]) || 0;
    const grandPts = Number(hist.grandTotalPoints?.[m]) || 0;

    // 原本は入院+外来合算の疾患別値 → 入院側に合算を載せ、外来は0（二重計上防止）
    st.in.CEREBROVASCULAR.units = cerebro;
    st.in.CEREBROVASCULAR.points = cerebro;
    st.in.LOCOMOTIVE.units = loco;
    st.in.LOCOMOTIVE.points = loco;
    st.in.DISUSE.units = disuse;
    st.in.DISUSE.points = disuse;
    st.in.units = cerebro + loco + disuse;
    st.in.points = cerebro + loco + disuse;

    st.early.units = early;
    st.early.points = early;
    st.grandUnits = st.in.units;
    // 総点数は原本「総点数」を優先（入外・加算の内訳合算ではない）
    st.grandPoints = grandPts;
    return st;
  }

  // —— 旧スキーマ（入外別）——
  st.in.CEREBROVASCULAR.units = Number(hist.inpatient?.cerebrovascular?.units?.[m]) || 0;
  st.in.CEREBROVASCULAR.points = Number(hist.inpatient?.cerebrovascular?.points?.[m]) || 0;
  st.in.DISUSE.units = Number(hist.inpatient?.disuse?.units?.[m]) || 0;
  st.in.DISUSE.points = Number(hist.inpatient?.disuse?.points?.[m]) || 0;
  st.in.LOCOMOTIVE.units = Number(hist.inpatient?.locomotive?.units?.[m]) || 0;
  st.in.LOCOMOTIVE.points = Number(hist.inpatient?.locomotive?.points?.[m]) || 0;
  st.in.RESPIRATORY.units = Number(hist.inpatient?.respiratory?.units?.[m]) || 0;
  st.in.RESPIRATORY.points = Number(hist.inpatient?.respiratory?.points?.[m]) || 0;
  st.in.units = st.in.CEREBROVASCULAR.units + st.in.DISUSE.units + st.in.LOCOMOTIVE.units + st.in.RESPIRATORY.units;
  st.in.points = st.in.CEREBROVASCULAR.points + st.in.DISUSE.points + st.in.LOCOMOTIVE.points + st.in.RESPIRATORY.points;

  st.out.CEREBROVASCULAR.units = Number(hist.outpatient?.cerebrovascular?.units?.[m]) || 0;
  st.out.CEREBROVASCULAR.points = Number(hist.outpatient?.cerebrovascular?.points?.[m]) || 0;
  st.out.DISUSE.units = Number(hist.outpatient?.disuse?.units?.[m]) || 0;
  st.out.DISUSE.points = Number(hist.outpatient?.disuse?.points?.[m]) || 0;
  st.out.LOCOMOTIVE.units = Number(hist.outpatient?.locomotive?.units?.[m]) || 0;
  st.out.LOCOMOTIVE.points = Number(hist.outpatient?.locomotive?.points?.[m]) || 0;
  st.out.ANALGESIA.count = Number(hist.outpatient?.disuseTreatment?.count?.[m]) || 0;
  st.out.ANALGESIA.points = Number(hist.outpatient?.disuseTreatment?.points?.[m]) || 0;
  st.out.units = st.out.CEREBROVASCULAR.units + st.out.DISUSE.units + st.out.LOCOMOTIVE.units;
  st.out.points = st.out.CEREBROVASCULAR.points + st.out.DISUSE.points
    + st.out.LOCOMOTIVE.points + st.out.ANALGESIA.points;

  st.early.units = Number(hist.additions?.earlyAddition?.units?.[m]) || 0;
  st.early.points = Number(hist.additions?.earlyAddition?.points?.[m]) || 0;
  st.plan.count = Number(hist.additions?.rehabPlan?.count?.[m]) || 0;
  st.plan.points = Number(hist.additions?.rehabPlan?.points?.[m]) || 0;

  st.grandUnits = st.in.units + st.out.units;
  st.grandPoints = st.in.points + st.out.points + st.early.points + st.plan.points;
  return st;
}

/**
 * ライブ集計1ヶ月分
 * @param {object} aggregated
 */
export function aggregateMonthTrendStats(aggregated) {
  const st = emptyMonthStats();
  st.source = 'live';
  Object.values(aggregated?.patientMap || {}).forEach((item) => {
    const p = item?.patient;
    if (!p) return;

    (item.slots || []).forEach((s) => {
      if (!s) return;
      // 透析時運動指導等加算は並行レーン（units: 0）。通常リハ1単位へ誤加算しない
      if (s.isDialysisReha) return;

      const isIn = isInpatientOnDate(p, s.date);

      if (s.isAnalgesia || p.diseaseType === 'ANALGESIA') {
        // 現行仕様: 入院日の消炎は年間推移から除外し、外来日のみ計上
        if (!isIn) {
          const pts = Number(REHA_RULES.LIMIT_DAYS.ANALGESIA?.defaultPoints) || 35;
          st.out.ANALGESIA.count += 1;
          st.out.ANALGESIA.points += pts;
          st.out.points += pts;
          st.grandPoints += pts;
        }
        return;
      }

      const u = Number(s.units) || 1;
      const dKey = resolveDiseaseKey(p);
      const rate = getDailyBasePoints(p, s.date);
      let unitPts = Number(rate?.points);
      if (!Number.isFinite(unitPts) || unitPts <= 0) {
        if (dKey === 'RESPIRATORY') unitPts = RESPIRATORY_FALLBACK_POINTS;
        else unitPts = Number(REHA_RULES.LIMIT_DAYS[dKey]?.defaultPoints) || 170;
      }
      const linePts = u * unitPts;

      if (isIn) {
        const inKey = st.in[dKey] ? dKey : 'LOCOMOTIVE';
        st.in[inKey].units += u;
        st.in[inKey].points += linePts;
        st.in.units += u;
        st.in.points += linePts;
      } else if (dKey === 'ANALGESIA') {
        st.out.ANALGESIA.count += 1;
        st.out.ANALGESIA.points += linePts;
        st.out.points += linePts;
      } else {
        const outKey = st.out[dKey] ? dKey : 'LOCOMOTIVE';
        st.out[outKey].units += u;
        st.out[outKey].points += linePts;
        st.out.units += u;
        st.out.points += linePts;
      }

      st.grandUnits += u;
      st.grandPoints += linePts;

      if (s.billingPlan && REHA_RULES.PLAN_POINTS[s.billingPlan]) {
        const pPts = Number(REHA_RULES.PLAN_POINTS[s.billingPlan]) || 0;
        st.plan.count += 1;
        st.plan.points += pPts;
        st.grandPoints += pPts;
      }

      const baseEarlyDate = resolveEarlyBaseOnDate(p, s.date);
      if (isIn && baseEarlyDate && s.date) {
        const ph = evaluateEarlyBonusPhase(baseEarlyDate, s.date, 'INPATIENT');
        if (ph.points > 0) {
          const ePts = ph.points * u;
          st.early.units += u;
          st.early.count += 1;
          st.early.points += ePts;
          st.grandPoints += ePts;
        }
      }
    });
  });
  return st;
}

function blankMonthStats() {
  const blank = emptyMonthStats();
  blank.isBlank = true;
  blank.source = 'blank';
  return blank;
}

/**
 * ライブ集計に実績が1件もないか（単位・点数・早期加算・計画料・消炎）
 * @param {ReturnType<typeof emptyMonthStats>} st
 */
function isEmptyLiveStats(st) {
  if (!st) return true;
  if ((Number(st.grandPoints) || 0) !== 0) return false;
  if ((Number(st.grandUnits) || 0) !== 0) return false;
  if ((Number(st.in?.units) || 0) !== 0 || (Number(st.in?.points) || 0) !== 0) return false;
  if ((Number(st.out?.units) || 0) !== 0 || (Number(st.out?.points) || 0) !== 0) return false;
  if ((Number(st.early?.units) || 0) !== 0 || (Number(st.early?.points) || 0) !== 0 || (Number(st.early?.count) || 0) !== 0) {
    return false;
  }
  if ((Number(st.plan?.count) || 0) !== 0 || (Number(st.plan?.points) || 0) !== 0) return false;
  if ((Number(st.out?.ANALGESIA?.count) || 0) !== 0 || (Number(st.out?.ANALGESIA?.points) || 0) !== 0) return false;
  return true;
}

/**
 * 基準年月より後の暦月か
 * @param {number} year
 * @param {number} month
 * @param {Date} [now]
 */
function isFutureCalendarMonth(year, month, now = new Date()) {
  const nowYear = now.getFullYear();
  const nowMonth = now.getMonth() + 1;
  return year > nowYear || (year === nowYear && month > nowMonth);
}

/**
 * 暦年12ヶ月の統計を構築
 * @param {number} calendarYear
 * @param {Date} [now] 未来月空欄判定の基準日（省略時は現在日時）
 * @param {{ yearMonth: string, message: string }[]} [warnings] 集計失敗した月の記録先
 * @returns {ReturnType<typeof emptyMonthStats>[]}
 */
export function buildCalendarYearStats(calendarYear, now = new Date(), warnings = []) {
  const y = Number(calendarYear);
  const hist = (y === Number(ANNUAL_HISTORICAL_DATA_2026?.year))
    ? ANNUAL_HISTORICAL_DATA_2026
    : null;
  const confirmed = new Set(
    Array.isArray(hist?.months) ? hist.months.map((n) => Number(n)) : []
  );

  return CALENDAR_MONTHS.map((month) => {
    // 2026年1〜9月: 確定履歴
    if (hist && confirmed.has(month) && month <= 9) {
      return statsFromHistorical(hist, month);
    }
    // 上記以外（2026年10〜12月、2027年以降の1〜12月）: ライブ集計
    const yearMonth = `${y}-${String(month).padStart(2, '0')}`;
    if (hasMonthLoadFailed(y, month)) {
      console.error('[yearlyTrend] schedule load failed:', y, month);
      warnings.push({ yearMonth, message: '時間割の読込に失敗しました' });
    }
    try {
      const live = aggregateMonthTrendStats(aggregateFromAppSchedule(y, month));
      if (isFutureCalendarMonth(y, month, now) && isEmptyLiveStats(live)) {
        return blankMonthStats();
      }
      return live;
    } catch (err) {
      console.error('[yearlyTrend] live aggregate failed:', y, month, err);
      warnings.push({ yearMonth, message: String(err?.message || err) });
      if (isFutureCalendarMonth(y, month, now)) return blankMonthStats();
      return emptyMonthStats();
    }
  });
}

/** 入院+外来合算単位（履歴は in のみ格納、ライブは in+out） */
function combinedDiseaseUnits(st, diseaseKey) {
  return (Number(st?.in?.[diseaseKey]?.units) || 0) + (Number(st?.out?.[diseaseKey]?.units) || 0);
}

/** 入院+外来合算点数（ライブ月用: 単位×規定単価の積算済み） */
function combinedDiseasePoints(st, diseaseKey) {
  return (Number(st?.in?.[diseaseKey]?.points) || 0) + (Number(st?.out?.[diseaseKey]?.points) || 0);
}

/**
 * 点数優先・units フォールバック（1〜9月確定が units のみでも折れ線が 0 にならない）
 * @param {{ units?: number, points?: number }|null|undefined} bucket
 */
function pointsOrUnits(bucket) {
  const pts = Number(bucket?.points);
  if (Number.isFinite(pts) && pts !== 0) return pts;
  const u = Number(bucket?.units);
  if (Number.isFinite(u) && u !== 0) return u;
  if (Number.isFinite(pts)) return pts;
  return Number.isFinite(u) ? u : 0;
}

/**
 * 表・グラフ用の疾患別表示値（通年「点数」）
 * - historical（1〜9月確定）: 原本値を加工せず points||units で取得
 * - live（10月〜等）: 規定単価込みの点数（0 なら units フォールバック）
 */
function tableDiseaseValue(st, diseaseKey) {
  if (!st || st.isBlank) return 0;
  if (st.source === 'historical') {
    return pointsOrUnits(st.in?.[diseaseKey]) + pointsOrUnits(st.out?.[diseaseKey]);
  }
  const pts = combinedDiseasePoints(st, diseaseKey);
  if (pts !== 0) return pts;
  return combinedDiseaseUnits(st, diseaseKey);
}

/**
 * 早期加算の表示値（通年「点数」: points||units）
 */
function tableEarlyValue(st) {
  if (!st || st.isBlank) return 0;
  return pointsOrUnits(st.early);
}

function styleHeader() {
  return {
    font: { name: 'Meiryo UI', sz: 11, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '1E293B' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: thinBorder()
  };
}

function styleCat(fillRgb) {
  return {
    font: { name: 'Meiryo UI', sz: 11, bold: true, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: fillRgb } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: thinBorder()
  };
}

function styleItem(zebra) {
  return {
    font: { name: 'Meiryo UI', sz: 11 },
    fill: zebra ? { fgColor: { rgb: 'F8FAFC' } } : { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'left', vertical: 'center', shrinkToFit: true },
    border: thinBorder()
  };
}

function styleMetric(zebra) {
  return {
    font: { name: 'Meiryo UI', sz: 10, bold: true, color: { rgb: '475569' } },
    fill: zebra ? { fgColor: { rgb: 'F8FAFC' } } : { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'center', vertical: 'center', shrinkToFit: true },
    border: thinBorder()
  };
}

function styleNum(zebra, emphasize) {
  return {
    font: {
      name: 'Meiryo UI',
      sz: 11,
      bold: !!emphasize,
      color: { rgb: emphasize ? '0F172A' : '334155' }
    },
    fill: zebra ? { fgColor: { rgb: 'F8FAFC' } } : { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'right', vertical: 'center', shrinkToFit: true, wrapText: false },
    border: thinBorder(),
    numFmt: '#,##0'
  };
}

function styleSubTotal() {
  return {
    font: { name: 'Meiryo UI', sz: 10, bold: true, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'E2E8F0' } },
    alignment: { horizontal: 'right', vertical: 'center', shrinkToFit: true, wrapText: false },
    border: {
      top: { style: 'thin', color: { rgb: '64748B' } },
      bottom: { style: 'double', color: { rgb: '334155' } },
      left: { style: 'thin', color: { rgb: 'CBD5E1' } },
      right: { style: 'thin', color: { rgb: 'CBD5E1' } }
    },
    numFmt: '#,##0'
  };
}

function styleGrand() {
  return {
    font: { name: 'Meiryo UI', sz: 11, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '0F172A' } },
    alignment: { horizontal: 'right', vertical: 'center', shrinkToFit: true, wrapText: false },
    border: {
      top: { style: 'thin', color: { rgb: '0F172A' } },
      bottom: { style: 'double', color: { rgb: '0F172A' } },
      left: { style: 'thin', color: { rgb: '0F172A' } },
      right: { style: 'thin', color: { rgb: '0F172A' } }
    },
    numFmt: '#,##0'
  };
}

function setFormulaCell(ws, r, c, formula, style = {}) {
  const addr = window.XLSX.utils.encode_cell({ r, c });
  ws[addr] = { t: 'n', f: formula, s: style };
}

/**
 * @returns {number} nextRow
 */
function writeMetricRow(ws, row, merges, opts) {
  const {
    catLabel, catFill, itemLabel, metricLabel,
    monthValues, blankFlags, zebra, isSubtotal, isGrand, mergeCatRows
  } = opts;

  const catStyle = isGrand
    ? { ...styleGrand(), alignment: { horizontal: 'center', vertical: 'center', wrapText: true } }
    : (isSubtotal
      ? { ...styleSubTotal(), alignment: { horizontal: 'center', vertical: 'center', wrapText: true } }
      : styleCat(catFill));
  const itemStyle = isGrand
    ? { ...styleGrand(), alignment: { horizontal: 'left', vertical: 'center', shrinkToFit: true, wrapText: false } }
    : (isSubtotal
      ? { ...styleSubTotal(), alignment: { horizontal: 'left', vertical: 'center', shrinkToFit: true, wrapText: false } }
      : styleItem(zebra));
  const metricStyle = isGrand
    ? { ...styleGrand(), alignment: { horizontal: 'center', vertical: 'center', shrinkToFit: true, wrapText: false } }
    : (isSubtotal
      ? { ...styleSubTotal(), alignment: { horizontal: 'center', vertical: 'center', shrinkToFit: true, wrapText: false } }
      : styleMetric(zebra));
  const numStyle = isGrand ? styleGrand() : (isSubtotal ? styleSubTotal() : styleNum(zebra, false));
  const totalStyle = isGrand ? styleGrand() : (isSubtotal ? styleSubTotal() : styleNum(zebra, true));

  setStyledCell(ws, row, 0, catLabel || '', catStyle);
  setStyledCell(ws, row, 1, itemLabel || '', itemStyle);
  setStyledCell(ws, row, 2, metricLabel || '', metricStyle);

  // D〜O = 1月〜12月（列3〜14）
  for (let i = 0; i < 12; i += 1) {
    const col = 3 + i;
    const blank = blankFlags?.[i];
    if (blank) {
      setStyledCell(ws, row, col, '', numStyle);
    } else {
      setStyledCell(ws, row, col, Number(monthValues[i]) || 0, numStyle);
    }
  }

  // P列: 年間合計 = SUM(D:O)  ※Excel行は1始まり
  const excelRow = row + 1;
  setFormulaCell(ws, row, 15, `SUM(D${excelRow}:O${excelRow})`, totalStyle);

  if (mergeCatRows && mergeCatRows > 1) {
    merges.push({ s: { r: row, c: 0 }, e: { r: row + mergeCatRows - 1, c: 0 } });
  }
  return row + 1;
}

/**
 * @param {Object} wb
 * @param {number} year 暦年
 * @param {number} [_month] 互換引数（未使用）
 * @param {{ yearMonth: string, message: string }[]} [warnings] 集計失敗した月の記録先
 */
export function writeYearlyTrendSheet(wb, year, _month, warnings = []) {
  const calendarYear = Number(year) || new Date().getFullYear();
  const statsList = buildCalendarYearStats(calendarYear, undefined, warnings);
  const blankFlags = statsList.map((s) => !!s.isBlank);

  const ws = {};
  const merges = [];
  const rowHeights = [];
  let r = 0;

  // —— 上段（Excel 1〜10行付近）: 疾患別合算表 ——
  setStyledCell(ws, r, 0, `【${calendarYear}年 リハビリテーション科 年間推移（点数票準拠・表＋グラフ A4横1枚）】`, {
    font: { name: 'Meiryo UI', sz: 12, bold: true, color: { rgb: '0F172A' } }
  });
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 15 } });
  rowHeights[r] = 22;
  r += 1;

  const histNote = (calendarYear === 2026)
    ? '1〜9月=点数票_2.xlsx確定値（変更なし）／10月以降=システム実績ライブ集計（単位×規定単価・未実績の未来月は空欄）'
    : '月次ライブ集計（点数・未実績の未来月は空欄）';
  setStyledCell(ws, r, 0, `${histNote}　※下段: 左=請求総点数／右=3大疾患`, {
    font: { name: 'Meiryo UI', sz: 8.5, color: { rgb: '64748B' } }
  });
  merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 15 } });
  rowHeights[r] = 14;
  r += 1;

  const headerRow = r;
  const headers = [
    '区分', '項目', '指標',
    '1月', '2月', '3月', '4月', '5月', '6月',
    '7月', '8月', '9月', '10月', '11月', '12月',
    '年間合計'
  ];
  headers.forEach((h, c) => setStyledCell(ws, headerRow, c, h, styleHeader()));
  rowHeights[headerRow] = 20;
  r = headerRow + 1;

  const monthVals = (picker) => statsList.map((st) => picker(st));
  const rowOpts = (partial) => ({ blankFlags, ...partial });

  // 1〜9月=原本確定値（加工なし）／10月〜=ライブ集計の点数（単位×規定単価）
  const dataRowH = 18;
  r = writeMetricRow(ws, r, merges, rowOpts({
    catLabel: '点数', catFill: 'FFEDD5',
    itemLabel: '運動器', metricLabel: '点数',
    monthValues: monthVals((s) => tableDiseaseValue(s, 'LOCOMOTIVE')), zebra: false
  }));
  rowHeights[r - 1] = dataRowH;

  r = writeMetricRow(ws, r, merges, rowOpts({
    catLabel: '点数', catFill: 'DBEAFE',
    itemLabel: '脳血管', metricLabel: '点数',
    monthValues: monthVals((s) => tableDiseaseValue(s, 'CEREBROVASCULAR')), zebra: true
  }));
  rowHeights[r - 1] = dataRowH;

  r = writeMetricRow(ws, r, merges, rowOpts({
    catLabel: '点数', catFill: 'D1FAE5',
    itemLabel: '廃用症候群', metricLabel: '点数',
    monthValues: monthVals((s) => tableDiseaseValue(s, 'DISUSE')), zebra: false
  }));
  rowHeights[r - 1] = dataRowH;

  r = writeMetricRow(ws, r, merges, rowOpts({
    catLabel: '加算', catFill: 'EDE9FE',
    itemLabel: '早期加算', metricLabel: '点数',
    monthValues: monthVals((s) => tableEarlyValue(s)), zebra: true
  }));
  rowHeights[r - 1] = dataRowH;

  r = writeMetricRow(ws, r, merges, rowOpts({
    catLabel: '総合計', catFill: '0F172A',
    itemLabel: '請求総点数', metricLabel: '点数',
    monthValues: monthVals((s) => s.grandPoints), isGrand: true
  }));
  rowHeights[r - 1] = 20;

  // 表を Excel 行10までに揃え、11行目は余白、12行目からグラフ
  while (r < 10) {
    rowHeights[r] = rowHeights[r] || 4;
    r += 1;
  }
  rowHeights[10] = 10; // Excel 行11: スペーサ

  // —— 下段（Excel 12行目〜）: 左右グラフ 460×260 ——
  const chartAnchorRow = 11; // Excel row 12
  const chartW = 460;
  const chartH = 260;
  setStyledCell(ws, chartAnchorRow, 0, '■ 請求総点数推移（表と同一）', {
    font: { name: 'Meiryo UI', sz: 9, bold: true, color: { rgb: '0369A1' } }
  });
  setStyledCell(ws, chartAnchorRow, 8, '■ 3大疾患 点数推移（表と同一・未集計月は非描画）', {
    font: { name: 'Meiryo UI', sz: 9, bold: true, color: { rgb: '047857' } }
  });
  rowHeights[chartAnchorRow] = 14;
  const chartImgRow = chartAnchorRow + 1; // Excel 13

  // 表セルと同じ picker。未集計月は null（0 埋め禁止 → 折れ線の急降下防止）
  const monthChartVal = (picker) => statsList.map((s) => {
    if (s.isBlank) return null;
    const v = Number(picker(s));
    return Number.isFinite(v) ? v : 0;
  });
  try {
    const embedded = [];
    // グラフ1: 表「請求総点数」行のみ（入外線なし＝10月の急変ズレ解消）
    const grandForChart = monthChartVal((s) => s.grandPoints);
    const revenueChart = renderRevenuePointsChartPng({
      calendarYear,
      calendarMode: true,
      grandPointsByMonth: grandForChart,
      showInOutLines: false,
      width: chartW,
      height: chartH,
      pixelRatio: 2
    });
    if (revenueChart?.png) {
      embedded.push({
        name: 'revenue_points_chart',
        png: revenueChart.png,
        fromCol: 0,
        fromRow: chartImgRow,
        widthPx: chartW,
        heightPx: chartH
      });
    }
    // グラフ2: 表の運動器・脳血管・廃用と同一系列
    const diseasePointsByMonth = {
      locomotive: monthChartVal((s) => tableDiseaseValue(s, 'LOCOMOTIVE')),
      cerebrovascular: monthChartVal((s) => tableDiseaseValue(s, 'CEREBROVASCULAR')),
      disuse: monthChartVal((s) => tableDiseaseValue(s, 'DISUSE'))
    };
    const diseaseChart = renderDiseaseUnitsChartPng({
      calendarYear,
      calendarMode: true,
      metricLabel: '点数',
      cerebrovascularUnits: diseasePointsByMonth.cerebrovascular,
      locomotiveUnits: diseasePointsByMonth.locomotive,
      disuseUnits: diseasePointsByMonth.disuse,
      cerebrovascularPoints: diseasePointsByMonth.cerebrovascular,
      locomotivePoints: diseasePointsByMonth.locomotive,
      disusePoints: diseasePointsByMonth.disuse,
      width: chartW,
      height: chartH,
      pixelRatio: 2
    });
    if (diseaseChart?.png) {
      embedded.push({
        name: 'disease_points_chart',
        png: diseaseChart.png,
        fromCol: 8,
        fromRow: chartImgRow,
        widthPx: chartW,
        heightPx: chartH
      });
    }
    if (embedded.length) {
      ws['!rehaEmbeddedImages'] = embedded;
      for (let i = 0; i < 14; i += 1) {
        rowHeights[chartImgRow + i] = rowHeights[chartImgRow + i] || 14;
      }
    }
  } catch (err) {
    console.warn('[yearlyTrend] chart render skipped:', err);
  }

  ws['!cols'] = [
    { wch: 8 },
    { wch: 12 },
    { wch: 6 },
    ...Array.from({ length: 12 }, () => ({ wch: 12 })),
    { wch: 14 }
  ];
  ws['!rows'] = rowHeights.map((h) => ({ hpt: h || 16 }));
  ws['!merges'] = merges;
  ws['!views'] = [{ showGridLines: true }];
  ws['!freeze'] = { xSplit: 3, ySplit: headerRow + 1, topLeftCell: 'D4', activePane: 'bottomRight', state: 'frozen' };

  // 表＋グラフを A4横 1枚に収容（別シート分割なし・rowBreaks なし）
  applyA4LandscapePrintSetup(ws, 1);
  ws['!margins'] = {
    left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15
  };
  ws['!pageSetup'] = {
    ...(ws['!pageSetup'] || {}),
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 1,
    scale: 100
  };
  ws['!sheetPr'] = { pageSetUpPr: { fitToPage: true } };
  ws['!rehaPrintSetup'] = {
    paperSize: 9,
    orientation: 'landscape',
    fitToWidth: 1,
    fitToHeight: 1,
    fitHeight: true,
    scale: 100,
    margins: {
      left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15
    }
  };

  updateSheetRange(ws);
  appendOrReplaceSheet(wb, ws, YEARLY_TREND_SHEET);

  // 旧「年間推移グラフ」シートが残っていれば除去（1枚完結化）
  try {
    const idx = wb.SheetNames.indexOf(YEARLY_TREND_GRAPH_SHEET);
    if (idx >= 0) {
      wb.SheetNames.splice(idx, 1);
      delete wb.Sheets[YEARLY_TREND_GRAPH_SHEET];
    }
  } catch (_) { /* ignore */ }
}

/**
 * @deprecated 年間推移は1枚完結のため未使用。互換のため残置（呼び出しても何もしない）。
 */
export function writeYearlyTrendGraphSheet(_wb, _calendarYear, _statsListPrefetched) {
  /* no-op: charts are embedded in YEARLY_TREND_SHEET */
}
