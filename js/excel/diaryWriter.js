// js/excel/diaryWriter.js
// 業務日誌Excel生成層（原本R8.6準拠 / 検印欄 / 動的スタッフ名・リハ助手名完全反映 / 当日までの累積シート生成 / 外来0名・公休スマート自動記録 / 右側テーブル本日収益金額¥完全連携 / A4横用紙完全均整・堂々美麗レイアウト版）

import { REHA_RULES, TIME_SLOTS, ORTHOTICS_RULES } from '../config/rules.js';
import { isFeatureEnabled } from '../config/facilityConfig.js';
import { isAfternoonSlot } from '../core/timeSlotGenerator.js';
import { evaluateEarlyBonusPhase, getDailyBasePoints } from '../core/deadlineCalc.js';
import {
  isInpatientOnDate,
  getEarlyBonusBaseDateOnDate,
  getAdmissionsAndDischargesOnDate
} from '../core/hospitalizationUtils.js';
import { getDailySchedule } from '../store/scheduleStore.js';
import { getPatientById, getAllPatients } from '../store/patientStore.js';
import { getAllTherapists, THERAPIST_STATUS } from '../store/therapistStore.js';
import { getAssistantSettings } from '../store/assistantStore.js';

/**
 * 装具種別コード → 表示ラベル・点数
 * @param {string} typeCode
 * @returns {{ label: string, points: number }}
 */
function resolveOrthoticsType(typeCode) {
  const found = (ORTHOTICS_RULES.TYPES || []).find((t) => t.code === typeCode);
  if (found) return { label: found.label, points: Number(found.points) || 0 };
  return { label: String(typeCode || '装具'), points: 0 };
}

function emptyDiaryBreakdown() {
  return {
    IN: {
      LOCOMOTIVE: { u: 0, p: new Set(), yen: 0 },
      CEREBROVASCULAR: { u: 0, p: new Set(), yen: 0 },
      DISUSE: { u: 0, p: new Set(), yen: 0 },
      earlyYen: 0
    },
    OUT: {
      LOCOMOTIVE: { u: 0, p: new Set(), yen: 0 },
      CEREBROVASCULAR: { u: 0, p: new Set(), yen: 0 },
      DISUSE: { u: 0, p: new Set(), yen: 0 }
    }
  };
}

/**
 * 指定日の入院・退院を記事欄用に「入院: 氏名 / 退院: 氏名」へまとめる
 * @param {string} dateStr
 * @returns {string}
 */
export function buildDiaryAdmissionDischargeNote(dateStr) {
  const admissionNames = [];
  const dischargeNames = [];
  const seenAdmission = new Set();
  const seenDischarge = new Set();

  getAllPatients(true).forEach((p) => {
    if (!p) return;
    const flags = getAdmissionsAndDischargesOnDate(p, dateStr);
    const name = String(p.name || p.id || '').trim();
    if (!name) return;
    if (flags.isAdmissionDay && !seenAdmission.has(name)) {
      seenAdmission.add(name);
      admissionNames.push(name);
    }
    if (flags.isDischargeDay && !seenDischarge.has(name)) {
      seenDischarge.add(name);
      dischargeNames.push(name);
    }
  });

  const parts = [];
  if (admissionNames.length) parts.push(`入院: ${admissionNames.join('、')}`);
  if (dischargeNames.length) parts.push(`退院: ${dischargeNames.join('、')}`);
  return parts.join(' / ');
}

/**
 * 記事欄の既存行を維持したまま入退院行を足す
 * @param {{ autoNoteText?: string, hospNoteText?: string, orthoticsNoteLines?: string[] }} input
 * @returns {Array<{ text: string, bold: boolean }>}
 */
export function buildDiaryNoteBodyRows(input = {}) {
  const autoNoteText = String(input.autoNoteText || '');
  const hospNoteText = String(input.hospNoteText || '');
  const orthoticsNoteLines = Array.isArray(input.orthoticsNoteLines) ? input.orthoticsNoteLines : [];
  const rows = [{ text: autoNoteText, bold: Boolean(autoNoteText) }];
  if (hospNoteText) rows.push({ text: hospNoteText, bold: true });
  orthoticsNoteLines.forEach((line) => {
    rows.push({ text: String(line || ''), bold: false });
  });
  while (rows.length < 4) rows.push({ text: '', bold: false });
  return rows;
}

/**
 * 業務日誌の日別入院/外来単位・早期加算円・消炎人数（実施日判定）
 * @param {string} dateStr
 * @returns {{
 *   inUnits: number,
 *   outUnits: number,
 *   earlyYen: number,
 *   aInCount: number,
 *   aOutCount: number,
 *   aPatientsCount: number
 * }}
 */
export function summarizeDiaryDayCategories(dateStr) {
  const schedule = getDailySchedule(dateStr);
  const activeStaffList = getAllTherapists().filter((t) => t.status !== THERAPIST_STATUS.RETIRED);
  const breakdown = emptyDiaryBreakdown();

  activeStaffList.forEach((t) => {
    const slots = schedule[t.id] || {};
    Object.values(slots).forEach((item) => {
      if (item?.itemType === 'TASK' || item?.itemType === 'LEAVE' || item?.itemType === 'HOLIDAY' || item?.itemType === 'SPECIAL_LEAVE') return;
      if (!item?.patientId) return;
      const p = getPatientById(item.patientId);
      const u = item.units || 1;
      const isInput = isInpatientOnDate(p, dateStr);
      const catKey = isInput ? 'IN' : 'OUT';
      const dKey = p?.diseaseType in breakdown[catKey] ? p.diseaseType : 'LOCOMOTIVE';
      const unitPts = getDailyBasePoints(p, dateStr).points
        || REHA_RULES.LIMIT_DAYS[dKey]?.defaultPoints
        || 170;
      breakdown[catKey][dKey].u += u;
      breakdown[catKey][dKey].p.add(item.patientId);
      breakdown[catKey][dKey].yen += u * unitPts * 10;

      if (isInput && p && p.diseaseType !== 'ANALGESIA') {
        const baseEarlyDate = getEarlyBonusBaseDateOnDate(p, dateStr);
        if (baseEarlyDate) {
          const ph = evaluateEarlyBonusPhase(baseEarlyDate, dateStr, 'INPATIENT');
          if (ph.points > 0) {
            breakdown.IN.earlyYen += ph.points * u * 10;
          }
        }
      }
    });
  });

  const aPatients = Object.values(schedule.analgesia || {}).flat();
  const aInCount = aPatients.filter((id) => isInpatientOnDate(getPatientById(id), dateStr)).length;
  const inUnits = breakdown.IN.LOCOMOTIVE.u + breakdown.IN.CEREBROVASCULAR.u + breakdown.IN.DISUSE.u;
  const outUnits = breakdown.OUT.LOCOMOTIVE.u + breakdown.OUT.CEREBROVASCULAR.u + breakdown.OUT.DISUSE.u;
  return {
    inUnits,
    outUnits,
    earlyYen: breakdown.IN.earlyYen,
    aInCount,
    aOutCount: aPatients.length - aInCount,
    aPatientsCount: aPatients.length
  };
}

const STYLES = {
  headerNavy: {
    font: { name: 'Meiryo UI', sz: 9.5, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '1E293B' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: thinBorder('475569')
  },
  headerSub: {
    font: { name: 'Meiryo UI', sz: 9, bold: true, color: { rgb: '1E293B' } },
    fill: { fgColor: { rgb: 'F1F5F9' } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder('94A3B8')
  },
  cellLabel: {
    font: { name: 'Meiryo UI', sz: 9, bold: true, color: { rgb: '334155' } },
    fill: { fgColor: { rgb: 'F8FAFC' } },
    alignment: { vertical: 'center' },
    border: thinBorder('CBD5E1')
  },
  cellVal: {
    font: { name: 'Meiryo UI', sz: 9 },
    alignment: { horizontal: 'right', vertical: 'center' },
    border: thinBorder('CBD5E1')
  },
  cellCenter: {
    font: { name: 'Meiryo UI', sz: 9 },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder('CBD5E1')
  }
};

export function detectDiaryLeaveType(slots) {
  const rank = {
    FULL_SPECIAL_LEAVE: 7,
    FULL_HOLIDAY: 6,
    FULL_LEAVE: 5,
    AM_HOLIDAY: 4,
    PM_HOLIDAY: 3,
    AM_LEAVE: 2,
    PM_LEAVE: 1
  };
  let leaveStatus = null;
  let sawAmHoliday = false;
  let sawPmHoliday = false;
  let sawAmLeave = false;
  let sawPmLeave = false;

  Object.entries(slots || {}).forEach(([slotId, item]) => {
    if (!item) return;
    const title = item.title || '';
    const count = Number(item.slotsCount || item.units || 1);
    const isSpecialLeave = item.itemType === 'SPECIAL_LEAVE' || title.includes('特別休暇');
    const isHoliday = item.itemType === 'HOLIDAY' || title.includes('公休');
    const isLeave = item.itemType === 'LEAVE' || title.includes('有休') || title.includes('有給');
    const slotIdx = TIME_SLOTS.findIndex((slot) => slot.id === slotId);
    const slotMeta = slotIdx >= 0 ? TIME_SLOTS[slotIdx] : null;
    // 施設設定で午前コマ数が変わっても period で午前／午後を判定（固定 index>=12 は廃止）
    const isAfternoon = isAfternoonSlot(slotMeta);
    let next = null;
    if (isSpecialLeave) {
      // 特別休暇は終日運用（慶弔・リフレッシュ・子の看護等）
      next = 'FULL_SPECIAL_LEAVE';
    } else if (isHoliday) {
      if (count >= 20) next = 'FULL_HOLIDAY';
      else if (isAfternoon) {
        next = 'PM_HOLIDAY';
        sawPmHoliday = true;
      } else {
        next = 'AM_HOLIDAY';
        sawAmHoliday = true;
      }
    } else if (isLeave) {
      if (count >= 20) next = 'FULL_LEAVE';
      else if (isAfternoon) {
        next = 'PM_LEAVE';
        sawPmLeave = true;
      } else {
        next = 'AM_LEAVE';
        sawAmLeave = true;
      }
    }
    if (next && (!leaveStatus || rank[next] > rank[leaveStatus])) leaveStatus = next;
  });

  if (sawAmHoliday && sawPmHoliday) return 'FULL_HOLIDAY';
  if (sawAmLeave && sawPmLeave && !sawAmHoliday && !sawPmHoliday) return 'FULL_LEAVE';
  return leaveStatus;
}

function thinBorder(colorHex = 'CBD5E1') {
  const b = { style: 'thin', color: { rgb: colorHex } };
  return { top: b, bottom: b, left: b, right: b };
}

/**
 * 業務日誌ワークブック生成（A4横用紙を贅沢に使った堂々美麗レイアウト）
 */
export function generateDiaryWorkbook(aggregated, targetDay = null) {
  if (!window.XLSX) throw new Error('SheetJS (xlsx-js-style) が読み込まれていません。');
  const wb = window.XLSX.utils.book_new();
  const { year, month, daysInMonth } = aggregated;

  const allTherapists = getAllTherapists();
  const activeStaffList = allTherapists.filter((t) => t.status !== THERAPIST_STATUS.RETIRED);

  const now = new Date();
  const isCurrentMonth = (now.getFullYear() === year && (now.getMonth() + 1) === month);
  let endDay = daysInMonth;

  if (targetDay !== null && targetDay !== undefined) {
    endDay = Math.min(daysInMonth, Math.max(1, targetDay));
  } else if (isCurrentMonth) {
    endDay = Math.min(daysInMonth, now.getDate());
  }

  for (let day = 1; day <= endDay; day++) {
    const ws = {};
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dayOfWeek = new Date(year, month - 1, day).getDay();
    const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
    const reiwaYear = year - 2018;
    const isSunday = dayOfWeek === 0;

    // 1. タイトル & 日付 & 検印枠（右上）
    setStyledCell(ws, 0, 0, 'リハビリテーション科 業務日誌', {
      font: { name: 'Meiryo UI', sz: 15, bold: true, color: { rgb: '0F172A' } },
      alignment: { vertical: 'center' }
    });

    const dayColor = isSunday ? { rgb: 'DC2626' } : (dayOfWeek === 6 ? { rgb: '2563EB' } : { rgb: '334155' });
    setStyledCell(ws, 1, 0, `令和${reiwaYear}年 ${month}月 ${day}日 (${dayNames[dayOfWeek]})`, {
      font: { name: 'Meiryo UI', sz: 11.5, bold: true, color: dayColor },
      alignment: { vertical: 'center' }
    });

    // 検印枠（4連: 院長・事務長・科長・担当）
    const sealTitles = ['院 長', '事務長', '科 長', '担 当'];
    sealTitles.forEach((title, idx) => {
      const c = 4 + idx;
      setStyledCell(ws, 0, c, title, STYLES.headerSub);
      setStyledCell(ws, 1, c, '', { border: thinBorder('94A3B8'), alignment: { horizontal: 'center', vertical: 'center' } });
    });

    // 2. データ集計（単位・患者数・本日収益）
    const schedule = getDailySchedule(dateStr);
    const ptStats = {};
    activeStaffList.forEach((t) => {
      ptStats[t.id] = { name: t.name, units: 0, pSet: new Set() };
    });

    const breakdown = {
      IN: {
        LOCOMOTIVE: { u: 0, p: new Set(), yen: 0 },
        CEREBROVASCULAR: { u: 0, p: new Set(), yen: 0 },
        DISUSE: { u: 0, p: new Set(), yen: 0 },
        earlyYen: 0
      },
      OUT: {
        LOCOMOTIVE: { u: 0, p: new Set(), yen: 0 },
        CEREBROVASCULAR: { u: 0, p: new Set(), yen: 0 },
        DISUSE: { u: 0, p: new Set(), yen: 0 }
      }
    };
    let planCount = 0;
    let planYen = 0;

    /** @type {Array<{ patientName: string, typeLabel: string, points: number, doctorName: string, therapistName: string }>} */
    const orthoticsRecords = [];
    let dialysisRehaCount = 0;

    activeStaffList.forEach((t) => {
      const slots = schedule[t.id] || {};
      Object.values(slots).forEach((item) => {
        if (item?.itemType === 'TASK' || item?.itemType === 'LEAVE' || item?.itemType === 'HOLIDAY' || item?.itemType === 'SPECIAL_LEAVE') return;
        if (item?.patientId) {
          const p = getPatientById(item.patientId);
          const u = item.units || 1;
          if (ptStats[t.id]) {
            ptStats[t.id].units += u;
            ptStats[t.id].pSet.add(item.patientId);
          }

          // 装具採型採寸（個別スロット）／透析は並行レーン集計を後段で加算
          if (item.orthoticsBilling && typeof item.orthoticsBilling === 'object') {
            const orthoMeta = resolveOrthoticsType(item.orthoticsBilling.typeCode);
            orthoticsRecords.push({
              patientName: p?.name || item.patientId || '不明',
              typeLabel: orthoMeta.label,
              points: orthoMeta.points,
              doctorName: String(item.orthoticsBilling.doctorName || '').trim() || '—',
              therapistName: t.name || t.id
            });
          }

          const isInput = isInpatientOnDate(p, dateStr);
          const catKey = isInput ? 'IN' : 'OUT';
          const dKey = p?.diseaseType in breakdown[catKey] ? p.diseaseType : 'LOCOMOTIVE';
          const unitPts = getDailyBasePoints(p, dateStr).points
            || REHA_RULES.LIMIT_DAYS[dKey]?.defaultPoints
            || 170;
          const baseYen = u * unitPts * 10;

          breakdown[catKey][dKey].u += u;
          breakdown[catKey][dKey].p.add(item.patientId);
          breakdown[catKey][dKey].yen += baseYen;

          // 入院早期加算の算定（実施日の入院期間。消炎は除外）
          if (isInput && p && p.diseaseType !== 'ANALGESIA') {
            const baseEarlyDate = getEarlyBonusBaseDateOnDate(p, dateStr);
            if (baseEarlyDate) {
              const ph = evaluateEarlyBonusPhase(baseEarlyDate, dateStr, 'INPATIENT');
              if (ph.points > 0) {
                // 早期加算は単位ごとに加算（画面KPI・収益ダッシュボードと一致）
                breakdown.IN.earlyYen += ph.points * u * 10;
              }
            }
          }

          // 計画書の算定
          if (item.billingPlan && REHA_RULES.PLAN_POINTS[item.billingPlan]) {
            planCount++;
            planYen += REHA_RULES.PLAN_POINTS[item.billingPlan] * 10;
          }
        }
      });
    });

    // 透析時運動指導等加算: 並行レーン（schedule.dialysis）＋旧スロット互換
    Object.values(schedule.dialysis || {}).forEach((ids) => {
      if (Array.isArray(ids)) dialysisRehaCount += ids.length;
    });
    activeStaffList.forEach((t) => {
      Object.values(schedule[t.id] || {}).forEach((item) => {
        if (item?.isDialysisReha === true) dialysisRehaCount += 1;
      });
    });

    // 3. 左側上部：勤務状況・出勤確認
    setStyledCell(ws, 3, 0, '職種 / 担当', STYLES.headerNavy);
    setStyledCell(ws, 3, 1, '出欠・勤務区分', STYLES.headerNavy);
    setStyledCell(ws, 3, 2, '備考', STYLES.headerNavy);

    let curLeftRow = 4;
    activeStaffList.forEach((t) => {
      const isWorking = ptStats[t.id]?.units > 0;
      const leaveType = detectDiaryLeaveType(schedule[t.id] || {});
      let statusStr = '出勤';
      let statusColor = { rgb: '15803D' };

      if (leaveType === 'FULL_SPECIAL_LEAVE') {
        statusStr = '特別休暇';
        statusColor = { rgb: '7C3AED' };
      } else if (leaveType === 'FULL_HOLIDAY') {
        statusStr = '公休';
        statusColor = { rgb: 'DB2777' };
      } else if (leaveType === 'AM_HOLIDAY') {
        statusStr = '午前公休 (出勤)';
        statusColor = { rgb: 'BE185D' };
      } else if (leaveType === 'PM_HOLIDAY') {
        statusStr = '午後公休 (出勤)';
        statusColor = { rgb: 'BE185D' };
      } else if (leaveType === 'FULL_LEAVE') {
        statusStr = '有休';
        statusColor = { rgb: 'D97706' };
      } else if (leaveType === 'AM_LEAVE') {
        statusStr = '午前有休 (出勤)';
        statusColor = { rgb: 'B45309' };
      } else if (leaveType === 'PM_LEAVE') {
        statusStr = '午後有休 (出勤)';
        statusColor = { rgb: 'B45309' };
      } else if (isSunday && !isWorking) {
        statusStr = '公休';
        statusColor = { rgb: '64748B' };
      } else if (t.status === THERAPIST_STATUS.LEAVE) {
        statusStr = '休職';
        statusColor = { rgb: 'B45309' };
      }

      setStyledCell(ws, curLeftRow, 0, t.name, STYLES.cellLabel);
      setStyledCell(ws, curLeftRow, 1, statusStr, {
        ...STYLES.cellCenter,
        font: { name: 'Meiryo UI', sz: 9, bold: true, color: statusColor }
      });
      setStyledCell(ws, curLeftRow, 2, '', STYLES.cellCenter);
      curLeftRow++;
    });

    // ★設定されたリハビリ助手氏名を動的に反映（未入力時はフォールバック表示）
    const assistants = getAssistantSettings();
    const aide1Name = assistants.assistant1 || 'リハビリ助手 1';
    const aide2Name = assistants.assistant2 || 'リハビリ助手 2';

    [aide1Name, aide2Name].forEach((aide) => {
      const aideStatus = isSunday ? '公休' : '出勤 [　　]';
      setStyledCell(ws, curLeftRow, 0, aide, STYLES.cellLabel);
      setStyledCell(ws, curLeftRow, 1, aideStatus, STYLES.cellCenter);
      setStyledCell(ws, curLeftRow, 2, '', STYLES.cellCenter);
      curLeftRow++;
    });

    // 4. 左側下部：担当セラピスト別実績（行潰れ防止設計）
    setStyledCell(ws, curLeftRow, 0, '担当セラピスト', STYLES.headerNavy);
    setStyledCell(ws, curLeftRow, 1, '実施単位', STYLES.headerNavy);
    setStyledCell(ws, curLeftRow, 2, '実施患者数', STYLES.headerNavy);
    curLeftRow++;

    activeStaffList.forEach((t) => {
      const stats = ptStats[t.id] || { units: 0, pSet: new Set() };
      setStyledCell(ws, curLeftRow, 0, t.name, STYLES.cellLabel);
      setStyledCell(ws, curLeftRow, 1, `${stats.units} 単位`, { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 9, bold: stats.units > 0 } });
      setStyledCell(ws, curLeftRow, 2, `${stats.pSet.size} 名`, STYLES.cellVal);
      curLeftRow++;
    });

    // 5. 右側：入院・外来別 実績集計表（収益金額¥完全連携）
    setStyledCell(ws, 3, 4, '区分 / 疾患項目', STYLES.headerNavy);
    setStyledCell(ws, 3, 5, '単位数', STYLES.headerNavy);
    setStyledCell(ws, 3, 6, '実施人数', STYLES.headerNavy);
    setStyledCell(ws, 3, 7, '本日収益金額 (¥)', STYLES.headerNavy);

    const inUnits = breakdown.IN.LOCOMOTIVE.u + breakdown.IN.CEREBROVASCULAR.u + breakdown.IN.DISUSE.u;
    const inPatients = new Set([...breakdown.IN.LOCOMOTIVE.p, ...breakdown.IN.CEREBROVASCULAR.p, ...breakdown.IN.DISUSE.p]).size;
    const inBaseYen = breakdown.IN.LOCOMOTIVE.yen + breakdown.IN.CEREBROVASCULAR.yen + breakdown.IN.DISUSE.yen;
    const inTotalYen = inBaseYen + breakdown.IN.earlyYen;

    const outUnits = breakdown.OUT.LOCOMOTIVE.u + breakdown.OUT.CEREBROVASCULAR.u + breakdown.OUT.DISUSE.u;
    const outPatients = new Set([...breakdown.OUT.LOCOMOTIVE.p, ...breakdown.OUT.CEREBROVASCULAR.p, ...breakdown.OUT.DISUSE.p]).size;
    const outTotalYen = breakdown.OUT.LOCOMOTIVE.yen + breakdown.OUT.CEREBROVASCULAR.yen + breakdown.OUT.DISUSE.yen;

    const aPatients = Object.values(schedule.analgesia || {}).flat();
    const aInCount = aPatients.filter((id) => isInpatientOnDate(getPatientById(id), dateStr)).length;
    const aOutCount = aPatients.length - aInCount;
    const aTotalYen = aPatients.length * 35 * 10;

    // いとう腎クリニック専用加算（伊藤内科はフラグ false のため 0 のまま）
    const showDialysis = isFeatureEnabled('hasDialysisReha');
    const showOrthotics = isFeatureEnabled('hasOrthoticsBilling');
    const dialysisPts = Number(ORTHOTICS_RULES.DIALYSIS_REHA_POINTS) || 75;
    const dialysisRehaYen = showDialysis ? dialysisRehaCount * dialysisPts * 10 : 0;
    const orthoticsPointsSum = orthoticsRecords.reduce((sum, r) => sum + (Number(r.points) || 0), 0);
    const orthoticsTotalYen = showOrthotics ? orthoticsPointsSum * 10 : 0;
    const orthoticsCount = showOrthotics ? orthoticsRecords.length : 0;

    const grandTotalYen = inTotalYen + outTotalYen + aTotalYen + planYen
      + dialysisRehaYen + orthoticsTotalYen;
    const fmtYen = (val) => (val > 0 ? `¥${val.toLocaleString()}` : '¥0');

    const summaryGrid = [
      ['【入院】運動器リハ(Ⅱ)', `${breakdown.IN.LOCOMOTIVE.u} 単位`, `${breakdown.IN.LOCOMOTIVE.p.size} 名`, fmtYen(breakdown.IN.LOCOMOTIVE.yen)],
      ['【入院】脳血管等リハ(Ⅲ)', `${breakdown.IN.CEREBROVASCULAR.u} 単位`, `${breakdown.IN.CEREBROVASCULAR.p.size} 名`, fmtYen(breakdown.IN.CEREBROVASCULAR.yen)],
      ['【入院】廃用症候群(Ⅲ)', `${breakdown.IN.DISUSE.u} 単位`, `${breakdown.IN.DISUSE.p.size} 名`, fmtYen(breakdown.IN.DISUSE.yen)],
      ['【入院】小計', `${inUnits} 単位`, `${inPatients} 名`, fmtYen(inTotalYen)],
      ['【外来】運動器リハ(Ⅱ)', `${breakdown.OUT.LOCOMOTIVE.u} 単位`, `${breakdown.OUT.LOCOMOTIVE.p.size} 名`, fmtYen(breakdown.OUT.LOCOMOTIVE.yen)],
      ['【外来】脳血管等リハ(Ⅲ)', `${breakdown.OUT.CEREBROVASCULAR.u} 単位`, `${breakdown.OUT.CEREBROVASCULAR.p.size} 名`, fmtYen(breakdown.OUT.CEREBROVASCULAR.yen)],
      ['【外来】廃用症候群(Ⅲ)', `${breakdown.OUT.DISUSE.u} 単位`, `${breakdown.OUT.DISUSE.p.size} 名`, fmtYen(breakdown.OUT.DISUSE.yen)],
      ['【外来】小計', `${outUnits} 単位`, `${outPatients} 名`, fmtYen(outTotalYen)],
      ['消炎鎮痛処置 (物療)', `${aPatients.length} 件`, `${aPatients.length} 名`, fmtYen(aTotalYen)],
      ['総合計画書策定件数', `${planCount} 件`, '-', fmtYen(planYen)]
    ];
    if (showDialysis) {
      summaryGrid.push([
        '透析時運動指導等加算',
        `${dialysisRehaCount} 件`,
        '-',
        fmtYen(dialysisRehaYen)
      ]);
    }
    if (showOrthotics) {
      summaryGrid.push([
        '装具採型採寸料',
        `${orthoticsCount} 件`,
        '-',
        fmtYen(orthoticsTotalYen)
      ]);
    }
    summaryGrid.push([
      '個別リハ 合計実績',
      `${inUnits + outUnits} 単位`,
      `${inPatients + outPatients} 名`,
      fmtYen(grandTotalYen)
    ]);

    summaryGrid.forEach((row, idx) => {
      const r = 4 + idx;
      const isSub = row[0].includes('小計');
      const isTotal = row[0].includes('合計');

      let styleLbl = STYLES.cellLabel;
      let styleVal = STYLES.cellVal;
      let styleYen = STYLES.cellVal;

      if (isSub) {
        styleLbl = { ...STYLES.cellLabel, font: { name: 'Meiryo UI', sz: 9, bold: true }, fill: { fgColor: { rgb: 'F1F5F9' } } };
        styleVal = { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 9, bold: true }, fill: { fgColor: { rgb: 'F1F5F9' } } };
        styleYen = { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 9, bold: true, color: { rgb: '047857' } }, fill: { fgColor: { rgb: 'F1F5F9' } } };
      } else if (isTotal) {
        styleLbl = { ...STYLES.cellLabel, font: { name: 'Meiryo UI', sz: 9.5, bold: true, color: { rgb: '0F172A' } }, fill: { fgColor: { rgb: 'E0F2FE' } } };
        styleVal = { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 9.5, bold: true, color: { rgb: '0369A1' } }, fill: { fgColor: { rgb: 'E0F2FE' } } };
        styleYen = { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 10, bold: true, color: { rgb: '047857' } }, fill: { fgColor: { rgb: 'E0F2FE' } } };
      } else {
        styleYen = { ...STYLES.cellVal, font: { name: 'Meiryo UI', sz: 9, color: { rgb: '047857' } } };
      }

      setStyledCell(ws, r, 4, row[0], styleLbl);
      setStyledCell(ws, r, 5, row[1], styleVal);
      setStyledCell(ws, r, 6, row[2], styleVal);
      setStyledCell(ws, r, 7, row[3], styleYen);
    });

    // 6. 下部：記事・申し送り事項（用紙下部の白紙余白を埋める堂々としたエリア）
    const noteStartRow = Math.max(curLeftRow, 4 + summaryGrid.length) + 1;
    setStyledCell(ws, noteStartRow, 0, '記事・申し送り事項', STYLES.headerNavy);
    for (let c = 1; c <= 7; c++) setStyledCell(ws, noteStartRow, c, '', STYLES.headerNavy);

    let autoNoteText = '';
    const totalDayUnits = inUnits + outUnits;
    if (isSunday && totalDayUnits === 0 && aPatients.length === 0) {
      autoNoteText = '※ 休診日 (公休)';
    } else if (!isSunday && outUnits === 0 && aOutCount === 0) {
      autoNoteText = '※ 本日は外来患者来院なし（配置・待機・院内リハ業務実施）';
    }

    // いとう腎クリニック: 装具採型採寸の実績を記事欄へ自動印字（伊藤内科は空行維持）
    const orthoticsNoteLines = (showOrthotics && orthoticsRecords.length > 0)
      ? orthoticsRecords.map((r) => (
        `※ 【装具採型採寸】${r.patientName} 様（${r.typeLabel} ${r.points}点 / 立会: ${r.doctorName} / 担当: ${r.therapistName}）`
      ))
      : [];
    const hospNoteText = buildDiaryAdmissionDischargeNote(dateStr);
    const noteRows = buildDiaryNoteBodyRows({ autoNoteText, hospNoteText, orthoticsNoteLines });
    const noteBodyRowCount = noteRows.length;

    for (let rOffset = 1; rOffset <= noteBodyRowCount; rOffset++) {
      const nr = noteStartRow + rOffset;
      const row = noteRows[rOffset - 1] || { text: '', bold: false };
      setStyledCell(ws, nr, 0, row.text, {
        border: thinBorder('CBD5E1'),
        fill: { fgColor: { rgb: 'FFFFFF' } },
        font: { name: 'Meiryo UI', sz: row.text.length > 48 ? 8.5 : 9.5, color: { rgb: '334155' }, bold: row.bold },
        alignment: { vertical: 'center', wrapText: true }
      });
      for (let c = 1; c <= 7; c++) {
        setStyledCell(ws, nr, c, '', { border: thinBorder('CBD5E1'), fill: { fgColor: { rgb: 'FFFFFF' } } });
      }
    }

    const maxRowIndex = noteStartRow + noteBodyRowCount;

    // 各行の高さを一括最適化（A4横520ptを満たすバランス設計）
    const finalRowHeights = [];
    for (let r = 0; r <= maxRowIndex; r++) {
      if (r === 0) finalRowHeights[r] = { hpt: 32 };
      else if (r === 1) finalRowHeights[r] = { hpt: 26 };
      else if (r === 2) finalRowHeights[r] = { hpt: 12 };
      else if (r === 3 || r === noteStartRow) finalRowHeights[r] = { hpt: 26 };
      else if (r > noteStartRow) {
        const noteText = String(ws[window.XLSX.utils.encode_cell({ r, c: 0 })]?.v || '');
        finalRowHeights[r] = { hpt: noteText.length > 48 ? 36 : 28 };
      }
      else finalRowHeights[r] = { hpt: 23.5 };
    }
    ws['!rows'] = finalRowHeights;

    // 列幅設定（A4横いっぱいに広がる最適バランス幅：合計約115wch）
    setSheetCols(ws, [20, 15, 14, 3, 24, 13, 13, 18]);

    applyA4LandscapePrintSetup(ws);
    updateSheetRange(ws);
    window.XLSX.utils.book_append_sheet(wb, ws, `${day}日`);
  }

  return wb;
}

function applyA4LandscapePrintSetup(ws) {
  ws['!sheetPr'] = { pageSetUpPr: { fitToPage: true } };
  ws['!properties'] = { pageSetUpPr: { fitToPage: true } };
  ws['!pageSetup'] = {
    paperSize: 9, // A4
    orientation: 'landscape', // 原本通りの横向き
    fitToWidth: 1, // 横1ページ
    fitToHeight: 1, // 縦1ページ（1日＝1枚完全収容）
    fitToPage: true
  };
  ws['!margins'] = { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.1, footer: 0.1 };
}

function setStyledCell(ws, r, c, val, style = {}) {
  const addr = window.XLSX.utils.encode_cell({ r, c });
  if (val === '' || val === null || val === undefined) {
    ws[addr] = { t: 's', v: '', s: style };
    return;
  }
  const isNum = typeof val === 'number';
  ws[addr] = { t: isNum ? 'n' : 's', v: val, s: style };
}

function setSheetCols(ws, widthList) {
  ws['!cols'] = widthList.map((w) => ({ wch: w }));
}

function updateSheetRange(ws) {
  const keys = Object.keys(ws).filter((k) => !k.startsWith('!'));
  if (keys.length === 0) return;
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  keys.forEach((k) => {
    const cell = window.XLSX.utils.decode_cell(k);
    if (cell.r < minR) minR = cell.r;
    if (cell.r > maxR) maxR = cell.r;
    if (cell.c < minC) minC = cell.c;
    if (cell.c > maxC) maxC = cell.c;
  });
  ws['!ref'] = window.XLSX.utils.encode_range({ r: minR, c: minC }, { r: maxR, c: maxC });
}
