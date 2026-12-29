// js/views/monthly/revenueDashboard.js
// 月間収益の数値と本日内訳モーダル

import { REHA_RULES } from '../../config/rules.js';
import {
  calculatePatientDeadlines, getDailyBasePoints, checkMonth13UnitsViolation,
  formatMonth13Window, describeMonth13Window
} from '../../core/deadlineCalc.js';
import { sanitizeHtml } from '../../core/dataNormalizer.js';
import { isInpatientOnDate } from '../../core/hospitalizationUtils.js';
import { getLocalDateStr } from '../../core/dateUtils.js';
import { monthlyState } from './monthlyState.js';

function getPlanPoints(planKey) {
  if (!planKey) return 0;
  if (typeof planKey === 'string' && REHA_RULES.PLAN_POINTS[planKey]) {
    return REHA_RULES.PLAN_POINTS[planKey];
  }
  // 未知キーは過大計上を避け 0（旧データで true 等の残骸があった場合の防御）
  return 0;
}

/**
 * 実施日の早期加算点数（1単位あたり）。外来日・消炎は 0。
 * 履歴空の既存患者は hospitalizationUtils の category フォールバックを使う。
 * @param {object} patient
 * @param {{ date?: string, isAnalgesia?: boolean }} slot
 * @returns {number}
 */
export function resolveSlotEarlyBonusPoints(patient, slot) {
  if (!patient || !slot || slot.isAnalgesia) return 0;
  const dateStr = String(slot.date || '');
  if (!dateStr) return 0;
  if (!isInpatientOnDate(patient, dateStr)) return 0;
  const deadlines = calculatePatientDeadlines(patient, dateStr);
  return (deadlines.earlyBonus && deadlines.earlyBonus.points > 0)
    ? Number(deadlines.earlyBonus.points) || 0
    : 0;
}

/**
 * スロット1件の収益点数（基本料＋早期加算＋計画書）
 * @param {object} patient
 * @param {object} slot
 * @returns {{ points: number, yen: number, earlyBonusPerUnit: number, units: number }}
 */
export function calcSlotRevenue(patient, slot) {
  const disease = REHA_RULES.LIMIT_DAYS[patient?.diseaseType] || REHA_RULES.LIMIT_DAYS.ANALGESIA;
  if (slot?.isAnalgesia) {
    const points = Number(slot.points || 35);
    return {
      points,
      yen: points * REHA_RULES.POINT_RATE,
      earlyBonusPerUnit: 0,
      units: 0
    };
  }
  const units = Number(slot?.units) || 0;
  const rate = getDailyBasePoints(patient, slot?.date);
  const basePoint = rate.points || disease.defaultPoints;
  const earlyBonusPerUnit = resolveSlotEarlyBonusPoints(patient, slot);
  let points = (basePoint + earlyBonusPerUnit) * units;
  if (slot?.billingPlan) points += getPlanPoints(slot.billingPlan);
  return {
    points,
    yen: points * REHA_RULES.POINT_RATE,
    earlyBonusPerUnit,
    units
  };
}

/**
 * 月間／本日収益の純粋集計（ダッシュボード表示用）
 * @param {object} aggregated
 * @param {string} todayStr
 * @returns {{ todayUnits: number, todayRevenue: number, monthUnits: number, monthRevenue: number, monthEarlyBonusYen: number }}
 */
export function aggregateDashboardRevenue(aggregated, todayStr) {
  let todayUnits = 0;
  let todayRevenue = 0;
  let monthUnits = 0;
  let monthRevenue = 0;
  let monthEarlyBonusYen = 0;

  Object.values(aggregated?.patientMap || {}).forEach((item) => {
    const p = item.patient;
    (item.slots || []).forEach((s) => {
      const billed = calcSlotRevenue(p, s);
      const isToday = s.date === todayStr;
      monthRevenue += billed.yen;
      if (!s.isAnalgesia) monthUnits += billed.units;
      if (billed.earlyBonusPerUnit > 0) {
        monthEarlyBonusYen += billed.earlyBonusPerUnit * billed.units * REHA_RULES.POINT_RATE;
      }
      if (isToday) {
        todayRevenue += billed.yen;
        if (!s.isAnalgesia) todayUnits += billed.units;
      }
    });
  });

  return { todayUnits, todayRevenue, monthUnits, monthRevenue, monthEarlyBonusYen };
}

/**
 * 月13単位アラート対象を抽出する（収益計算とは独立・個別リハ単位のみ）
 * alerts: 13単位以上。超過→上限到達、単位の多い順
 * near: 11〜12単位
 */
export function collectMonth13Alerts(aggregated, year = aggregated?.year, month = aggregated?.month) {
  const y = Number(year || monthlyState.year);
  const m = Number(month || monthlyState.month);
  const max = REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX;
  const alerts = [];
  const near = [];
  Object.values(aggregated?.patientMap || {}).forEach((item) => {
    const p = item?.patient;
    if (!p || p.diseaseType === 'ANALGESIA') return;
    const v = checkMonth13UnitsViolation(p, y, m, item.dailyRehaUnits || {});
    if (!v.windowStart || v.applicableUnits < 11) return;
    const row = {
      patientId: p.id,
      name: p.name || p.id,
      applicableUnits: v.applicableUnits,
      totalUnits: Number(item.rehaTotalUnits ?? 0) || 0,
      windowStart: v.windowStart,
      windowEnd: v.windowEnd,
      excludedBeforeDate: v.excludedBeforeDate,
      status: v.status
    };
    if (v.applicableUnits >= max) alerts.push(row);
    else near.push(row);
  });
  const order = (a, b) => (b.applicableUnits - a.applicableUnits)
    || String(a.name).localeCompare(String(b.name), 'ja');
  return { alerts: alerts.sort(order), near: near.sort(order) };
}

function buildMonth13AlertItem(row) {
  const max = REHA_RULES.LIMITS.MONTHLY_MAINTENANCE_MAX;
  const tone = row.status === 'OVER_13' ? 'over' : (row.status === 'REACHED_13' ? 'limit' : 'near');
  const tag = tone === 'over' ? '⚠️超過' : (tone === 'limit' ? '上限' : `残${max - row.applicableUnits}`);
  const excluded = row.totalUnits - row.applicableUnits;
  const note = excluded > 0
    ? `<span class="m13-item-note">月総${row.totalUnits}・期限前${excluded}は対象外</span>`
    : '<span class="m13-item-note">月総単位と同じ</span>';
  const title = `${describeMonth13Window(row)}／対象単位 ${row.applicableUnits}・当月総単位 ${row.totalUnits}`;
  return `<li class="m13-item m13-item-${tone}" title="${sanitizeHtml(title)}">`
    + `<span class="m13-item-tag">${tag}</span>`
    + `<strong>${sanitizeHtml(row.name)}</strong>`
    + `<span>${formatMonth13Window(row)}</span>`
    + `<span class="m13-item-units">${row.applicableUnits}/${max}</span>`
    + `${note}</li>`;
}

export function buildMonth13AlertPanelHtml({ alerts, near }) {
  const nearHtml = near.length
    ? `<details class="m13-near"><summary>11〜12単位の注意患者 ${near.length}名</summary>`
      + `<ul class="m13-list">${near.map(buildMonth13AlertItem).join('')}</ul></details>`
    : '';
  if (!alerts.length) {
    return `<div class="m13-head m13-head-empty"><strong>月13単位 上限・超過アラート</strong>`
      + '<span>上限到達・超過患者なし</span></div>' + nearHtml;
  }
  const overCount = alerts.filter((r) => r.status === 'OVER_13').length;
  return `<div class="m13-head"><strong>月13単位 上限・超過アラート</strong>`
    + `<span class="m13-count-over">14+超過 ${overCount}名</span>`
    + `<span class="m13-count-limit">13上限到達 ${alerts.length - overCount}名</span>`
    + '<span class="m13-legend">単位数は維持期対象期間の個別リハのみ</span></div>'
    + `<ul class="m13-list">${alerts.map(buildMonth13AlertItem).join('')}</ul>` + nearHtml;
}

export function renderRevenueDashboard(aggregated) {
  const alertPanel = document.getElementById('month13AlertPanel');
  if (alertPanel) {
    const result = collectMonth13Alerts(aggregated);
    alertPanel.classList.toggle('has-alerts', result.alerts.length > 0);
    alertPanel.innerHTML = buildMonth13AlertPanelHtml(result);
  }

  const todayStr = getLocalDateStr();
  const billed = aggregateDashboardRevenue(aggregated, todayStr);
  const todayUnits = billed.todayUnits;
  const todayRevenue = billed.todayRevenue;
  const monthUnits = billed.monthUnits;
  const monthRevenue = billed.monthRevenue;

  const revTodayEl = document.getElementById('kpiTodayRevenue');
  const unitsTodayEl = document.getElementById('kpiTodayUnits');
  const revMonthEl = document.getElementById('kpiMonthRevenue');
  const unitsMonthEl = document.getElementById('kpiMonthUnits');

  if (revTodayEl) revTodayEl.textContent = `¥${todayRevenue.toLocaleString()}`;
  if (unitsTodayEl) unitsTodayEl.textContent = `(${todayUnits})`;
  if (revMonthEl) revMonthEl.textContent = `¥${monthRevenue.toLocaleString()}`;
  if (unitsMonthEl) unitsMonthEl.textContent = `(${monthUnits})`;
}

export function setupRevenueBreakdownModalListeners() {
  const modal = document.getElementById('modalRevenueBreakdown');
  const btnClose = document.getElementById('btnCloseRevenueModal');
  const btnCloseX = document.getElementById('btnCloseRevenueModalX');

  btnClose?.addEventListener('click', () => modal?.classList.remove('active'));
  btnCloseX?.addEventListener('click', () => modal?.classList.remove('active'));
}

export function openRevenueBreakdownModal() {
  const modal = document.getElementById('modalRevenueBreakdown');
  const tbody = document.getElementById('revenueBreakdownTbody');
  const totalUnitsCell = document.getElementById('breakdownTotalUnitsCell');
  const totalAmountCell = document.getElementById('breakdownTotalAmountCell');
  const titleEl = document.getElementById('revenueBreakdownTitle');

  if (!modal || !tbody || !monthlyState.lastAggregated) return;

  const todayStr = getLocalDateStr();
  if (titleEl) {
    titleEl.textContent = `📊 本日リハビリ収益 内訳明細 (${todayStr})`;
  }

  // 9項目の集計カウンタ定義
  const breakdown = {
    LOCO_STD: { name: '運動器リハ(Ⅱ)', units: 0, points: 170, amount: 0, unitLabel: '単位' },
    LOCO_MAINT: { name: '運動器リハ(Ⅱ) 【維持期減算】', units: 0, points: 102, amount: 0, unitLabel: '単位' },
    CEREBRO_STD: { name: '脳血管等リハ(Ⅲ)', units: 0, points: 100, amount: 0, unitLabel: '単位' },
    CEREBRO_MAINT: { name: '脳血管等リハ(Ⅲ)【維持期減算】', units: 0, points: 60, amount: 0, unitLabel: '単位' },
    DISUSE_STD: { name: '廃用症候群リハ(Ⅲ)', units: 0, points: 77, amount: 0, unitLabel: '単位' },
    DISUSE_MAINT: { name: '廃用症候群リハ(Ⅲ)【維持期減算】', units: 0, points: 46, amount: 0, unitLabel: '単位' },
    ANALGESIA: { name: '消炎鎮痛等処置 (物療)', units: 0, points: 35, amount: 0, unitLabel: '件' },
    EARLY_P1: { name: '早期加算 (入院1〜3日目)', units: 0, points: 60, amount: 0, unitLabel: '単位' },
    EARLY_P2: { name: '早期加算 (入院4〜14日目)', units: 0, points: 25, amount: 0, unitLabel: '単位' },
    PLAN_1_FIRST: { name: '総合実施計画書1 (初回)', units: 0, points: 300, amount: 0, unitLabel: '件' },
    PLAN_1_FOLLOW: { name: '総合実施計画書1 (2回目以降)', units: 0, points: 240, amount: 0, unitLabel: '件' },
    PLAN_2_FIRST: { name: '総合実施計画書2 (初回)', units: 0, points: 240, amount: 0, unitLabel: '件' },
    PLAN_2_FOLLOW: { name: '総合実施計画書2 (2回目以降)', units: 0, points: 196, amount: 0, unitLabel: '件' }
  };

  let totalRehaUnits = 0;
  let grandTotalYen = 0;

  Object.values(monthlyState.lastAggregated.patientMap).forEach((item) => {
    const p = item.patient;

    item.slots.forEach((s) => {
      if (s.date !== todayStr) return;

      if (s.isAnalgesia) {
        breakdown.ANALGESIA.units += 1;
        breakdown.ANALGESIA.amount += 35 * REHA_RULES.POINT_RATE;
        grandTotalYen += 35 * REHA_RULES.POINT_RATE;
        return;
      }

      totalRehaUnits += s.units;
      const deadlines = calculatePatientDeadlines(p, s.date);
      const rate = getDailyBasePoints(p, s.date);
      const isMaint = rate.isCareReduced === true;
      const basePoint = rate.points;

      // 疾患別基本料（点数減算時のみ維持期行へ。医療保険のみ超過は正規点数行）
      if (p.diseaseType === 'LOCOMOTIVE') {
        const target = isMaint ? breakdown.LOCO_MAINT : breakdown.LOCO_STD;
        target.units += s.units;
        const yen = basePoint * s.units * REHA_RULES.POINT_RATE;
        target.amount += yen;
        grandTotalYen += yen;
      } else if (p.diseaseType === 'CEREBROVASCULAR') {
        const target = isMaint ? breakdown.CEREBRO_MAINT : breakdown.CEREBRO_STD;
        target.units += s.units;
        const yen = basePoint * s.units * REHA_RULES.POINT_RATE;
        target.amount += yen;
        grandTotalYen += yen;
      } else if (p.diseaseType === 'DISUSE') {
        const target = isMaint ? breakdown.DISUSE_MAINT : breakdown.DISUSE_STD;
        target.units += s.units;
        const yen = basePoint * s.units * REHA_RULES.POINT_RATE;
        target.amount += yen;
        grandTotalYen += yen;
      }

      // 早期加算判定（実施日の入院日のみ。外来日・消炎は 0）
      const earlyPts = resolveSlotEarlyBonusPoints(p, s);
      if (earlyPts > 0) {
        const isPhase1 = deadlines.earlyBonus.phase === 'PHASE_1';
        const target = isPhase1 ? breakdown.EARLY_P1 : breakdown.EARLY_P2;
        target.units += s.units;
        const bonusYen = earlyPts * s.units * REHA_RULES.POINT_RATE;
        target.amount += bonusYen;
        grandTotalYen += bonusYen;
      }

      // 計画書4区分判定
      if (s.billingPlan) {
        const pKey = String(s.billingPlan);
        const target = breakdown[pKey] || breakdown.PLAN_1_FIRST;
        target.units += 1;
        const planYen = target.points * REHA_RULES.POINT_RATE;
        target.amount += planYen;
        grandTotalYen += planYen;
      }
    });
  });

  // テーブルHTML生成
  let rowsHtml = '';
  Object.values(breakdown).forEach((row) => {
    const isZero = row.units === 0;
    const rowStyle = isZero ? 'color:#94a3b8;' : 'font-weight:600; color:#0f172a;';
    const amountStyle = isZero ? 'color:#94a3b8;' : 'font-weight:700; color:#0369a1;';

    rowsHtml += `
      <tr style="${rowStyle}">
        <td style="padding:6px 10px;">${row.name}</td>
        <td style="padding:6px 8px; text-align:center;">${row.units} ${row.unitLabel}</td>
        <td style="padding:6px 8px; text-align:right;">${row.points} 点</td>
        <td style="padding:6px 10px; text-align:right; ${amountStyle}">¥${row.amount.toLocaleString()}</td>
      </tr>
    `;
  });

  tbody.innerHTML = rowsHtml;
  if (totalUnitsCell) totalUnitsCell.textContent = `${totalRehaUnits} 単位`;
  if (totalAmountCell) totalAmountCell.textContent = `¥${grandTotalYen.toLocaleString()}`;

  modal.classList.add('active');
}
