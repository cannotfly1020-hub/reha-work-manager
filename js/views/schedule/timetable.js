// js/views/schedule/timetable.js
// 当日時間割グリッドとドラッグ＆ドロップ
// ★パレットからのドロップ即配置・月13単位スマートブレーキ・カード内クイック単位ボタン

import { TIME_SLOTS, REHA_RULES, TOTAL_SLOT_COUNT, HALF_DAY_LEAVE_SLOTS } from '../../config/rules.js';
import { sanitizeHtml, safeParseInt, normalizePatientId } from '../../core/dataNormalizer.js';
import {
  getActiveTherapists, getTherapistById,
  isTherapistLunchSlot, resolveTherapistLunchBreak
} from '../../store/therapistStore.js';
import { getPatientById } from '../../store/patientStore.js';
import {
  getDailySchedule, moveScheduleSlot, swapScheduleSlots, checkSwapConflict,
  setScheduleSlot, addAnalgesiaPatient, getAnalgesiaSlotPatients,
  addDialysisPatient, getDialysisSlotPatients,
  isNonPatientBlock, getSlotSpan, slotRangeOverlaps, getPatientMonthDailyRehaUnitsMap,
  getMonthDailyRehaUnitsByPatient
} from '../../store/scheduleStore.js';
import {
  calculatePatientDeadlines,
  getSuggestedPlacementUnits
} from '../../core/deadlineCalc.js';
import {
  getDiseaseLimitUrgency,
  buildDeadlineBadgeHtml,
  getMonth13Badge,
  buildMonth13BadgeHtml
} from './deadlineUrgencyUi.js';
import {
  validateTimeConflict, validateDailyLimit, validateTherapistWorkload, evaluateMonth13Placement
} from '../../core/validator.js';
import {
  blockIfScheduleMonthLoading, guardMonth13Placement, notifyMonth13Warning, monthOfDate
} from './month13Guard.js';
import {
  getTherapistWeeklyUnits,
  getTherapistWeeklyUnitsMeter,
  buildTherapistHeaderUnitsHtml
} from '../../core/therapistWeeklyUnits.js';
import { isFeatureEnabled } from '../../config/facilityConfig.js';
import { showToast } from '../../ui/toast.js';
import { openSlotModal } from '../modals/slotModal.js';
import { openAnalgesiaModal } from '../modals/analgesiaModal.js';
import { openDialysisModal } from '../modals/dialysisModal.js';
import { scheduleState } from './scheduleState.js';
import { renderScheduleView } from '../scheduleView.js';

/**
 * セラピスト×スロットが昼休み時間帯か
 * @param {object|null} therapist
 * @param {string} slotId
 * @returns {boolean}
 */
function isLunchBreakCell(therapist, slotId) {
  const slot = TIME_SLOTS.find((s) => s.id === slotId);
  if (!slot || !therapist) return false;
  return isTherapistLunchSlot(therapist, slot.start);
}

/**
 * 昼休み時間帯への配置時の注意トースト（拒絶せず許容）
 * @param {string} therapistId
 * @param {string} slotId
 */
function warnLunchBreakPlacement(therapistId, slotId) {
  const therapist = getTherapistById(therapistId) || { id: therapistId };
  if (!isLunchBreakCell(therapist, slotId)) return;
  const lunch = resolveTherapistLunchBreak(therapist);
  showToast(`⚠️ 昼休み時間帯への配置です（${lunch.start}〜${lunch.end}）`, 'warn');
}

function buildTaskCardHtml(cellData, tId, slotId, isLunch = false) {
  const u = Math.min(24, Math.max(1, safeParseInt(cellData.slotsCount || cellData.units, 1)));
  const calculatedHeight = (52 * u) - 5;
  const title = cellData.title || '';
  let cardClass = 'card-task';
  let badgeClass = 'badge-task';
  let badgeText = '業務';
  if (cellData.itemType === 'SPECIAL_LEAVE' || title.includes('特別休暇')) {
    cardClass = 'card-special-leave';
    badgeClass = 'badge-special-leave';
    badgeText = '特別休暇';
  } else if (cellData.itemType === 'LEAVE' || title.includes('有休') || title.includes('有給')) {
    cardClass = 'card-leave';
    badgeClass = 'badge-leave';
    badgeText = '有休';
  } else if (cellData.itemType === 'HOLIDAY' || title.includes('公休')) {
    cardClass = 'card-holiday';
    badgeClass = 'badge-holiday';
    badgeText = '公休';
  }
  const halfSlots = HALF_DAY_LEAVE_SLOTS;
  const fullSlots = TOTAL_SLOT_COUNT || 27;
  const durationLabel = u >= fullSlots ? '終日' : (u >= halfSlots ? '半日' : `${u * 20}分`);
  const lunchCls = isLunch ? ' cell-lunch-break' : '';
  return `
    <div class="cell-slot${lunchCls}" data-therapist="${tId}" data-slot="${slotId}" data-occupied="1">
      <div class="reha-slot-card ${cardClass} card-unit-${u}" draggable="true" data-therapist="${tId}" data-slot="${slotId}"
           style="height:${calculatedHeight}px !important; max-height:${calculatedHeight}px !important; box-sizing:border-box; overflow:hidden; cursor:grab;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
            <span class="${badgeClass}">${badgeText}</span>
            <span style="font-weight:800; font-size:0.8rem; margin-left:4px;">${sanitizeHtml(title || badgeText)}</span>
          </div>
          <span style="font-size:0.68rem; font-weight:700;">${durationLabel}</span>
        </div>
        <div style="font-size:0.68rem; opacity:0.8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px;">
          ${sanitizeHtml(cellData.note || '')}
        </div>
      </div>
    </div>`;
}

function buildQuickUnitButtonsHtml(currentUnits) {
  const u = Math.min(4, Math.max(1, safeParseInt(currentUnits, 1)));
  return `
    <div class="slot-quick-units" title="単位をクイック変更">
      <button type="button" class="btn-quick-unit${u === 1 ? ' is-active' : ''}" data-quick-unit="1">1</button>
      <button type="button" class="btn-quick-unit${u === 2 ? ' is-active' : ''}" data-quick-unit="2">2</button>
      <button type="button" class="btn-quick-unit${u === 3 ? ' is-active' : ''}" data-quick-unit="3">3</button>
    </div>`;
}

export function buildSlotCardHtml(p, u, cellData, tId, slotId, isLunch = false, monthDailyUnits = {}) {
  const isOut = p.category === 'OUTPATIENT';
  const cardClass = isOut ? 'card-outpatient' : 'card-inpatient';
  const disRule = REHA_RULES.LIMIT_DAYS[p.diseaseType] || REHA_RULES.LIMIT_DAYS.ANALGESIA;
  const diseaseTag = `<span style="font-size:0.65rem; font-weight:700; background:${disRule.tagBg}; color:${disRule.tagColor}; border:1px solid ${disRule.tagBorder}; padding:1px 3px; border-radius:3px;">${disRule.shortLabel}</span>`;

  let planBadge = '';
  if (cellData.billingPlan) {
    const lbl = String(cellData.billingPlan).includes('PLAN_2') ? '📝計2' : '📝計画書';
    planBadge = `<span class="badge-plan" style="margin-left:2px;">${lbl}</span>`;
  }

  let earlyBadge = '';
  if (!isOut) {
    const dl = calculatePatientDeadlines(p, scheduleState.dateStr);
    if (dl.earlyBonus?.isEligible && dl.earlyBonus.shortLabel) {
      const isUrgent = dl.earlyBonus.remainingDays !== null && dl.earlyBonus.remainingDays <= 3;
      const bBg = isUrgent ? '#fef3c7' : '#ecfdf5';
      const bCol = isUrgent ? '#b45309' : '#047857';
      const bBorder = isUrgent ? '#f59e0b' : '#10b981';
      earlyBadge = `<span style="font-size:0.63rem; font-weight:700; background:${bBg}; color:${bCol}; border:1px solid ${bBorder}; padding:1px 4px; border-radius:3px; margin-left:3px;" title="${dl.earlyBonus.shortLabel}">${dl.earlyBonus.shortLabel}</span>`;
    }
  }

  const deadlineUrgency = getDiseaseLimitUrgency(p, scheduleState.dateStr);
  // 維持期対象日のカードにだけ月13単位バッジを出す（維持期前の日は null）
  const month13 = getMonth13Badge(p, scheduleState.dateStr, monthDailyUnits);
  const deadlineBadge = month13 ? '' : buildDeadlineBadgeHtml(deadlineUrgency);
  const deadlineClass = !month13 && deadlineUrgency?.cardClass ? ` ${deadlineUrgency.cardClass}` : '';
  const cardTitle = [month13?.title, deadlineUrgency?.title].filter(Boolean).join(' / ');
  const deadlineTitleAttr = cardTitle
    ? ` title="${sanitizeHtml(cardTitle)}"`
    : '';

  // ★【セル枠完全密着の精密計算】
  // 1セル高さ52pxに対して、u単位（uコマ）分の高さを算出し、下枠線と重ならないよう -5px を適用
  // 1単位: 47px / 2単位: 99px / 3単位: 151px / 4単位: 203px
  const calculatedHeight = (52 * u) - 5;
  const lunchCls = isLunch ? ' cell-lunch-break' : '';

  return `
    <div class="cell-slot${lunchCls}" data-therapist="${tId}" data-slot="${slotId}" data-occupied="1">
      <div class="reha-slot-card ${cardClass} card-unit-${u}${deadlineClass}" draggable="true" data-therapist="${tId}" data-slot="${slotId}"${deadlineTitleAttr}
           style="height:${calculatedHeight}px !important; max-height:${calculatedHeight}px !important; box-sizing:border-box; overflow:hidden; cursor:grab;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
          <div style="display:flex; align-items:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; flex:1;">
            ${diseaseTag}<span style="font-weight:700; font-size:0.8rem; margin-left:3px;">${sanitizeHtml(p.name)}</span>${deadlineBadge}
          </div>
          <div style="display:flex; align-items:center; flex-shrink:0;">
            <span class="badge-unit badge-unit-${u}">${u}単位</span>${planBadge}${earlyBadge}
          </div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:flex-end; gap:4px; margin-top:2px;">
          <div style="font-size:0.68rem; color:#475569; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; flex:1;${month13 ? ' display:flex; align-items:center; gap:3px;' : ''}">
            ${month13
              ? `${buildMonth13BadgeHtml(month13)}<span style="overflow:hidden; text-overflow:ellipsis; min-width:0;">${sanitizeHtml(cellData.note || p.diseaseName || '')}</span>`
              : sanitizeHtml(cellData.note || p.diseaseName || '')}
          </div>
          ${buildQuickUnitButtonsHtml(u)}
        </div>
      </div>
    </div>`;
}

export function renderTimetableGrid() {
  const gridEl = document.getElementById('timetableGrid');
  if (!gridEl) return;

  const therapists = getActiveTherapists();
  const schedule = getDailySchedule(scheduleState.dateStr);
  const therapistCount = therapists.length;
  // いとう腎クリニックのみ透析並行レーンを描画（伊藤内科は従来構成のまま）
  const showDialysisLane = isFeatureEnabled('hasDialysisReha');

  gridEl.style.display = 'grid';
  // 人数増で列が狭まっても名前優先のコンパクト表示へ切替できるよう下限を 96px に
  gridEl.style.gridTemplateColumns = showDialysisLane
    ? `88px repeat(${therapistCount}, minmax(96px, 1fr)) 100px 110px`
    : `88px repeat(${therapistCount}, minmax(96px, 1fr)) 100px`;
  gridEl.style.overflowX = 'auto';

  let html = '<div class="timetable-header">時間帯</div>';
  therapists.forEach((t) => {
    const meter = getTherapistWeeklyUnitsMeter(t.id, scheduleState.dateStr);
    html += `
      <div class="timetable-header therapist-col-header therapist-header-cell"
        data-therapist-header="${sanitizeHtml(t.id)}">
        ${buildTherapistHeaderUnitsHtml(sanitizeHtml(t.name), meter, scheduleState.dateStr)}
      </div>`;
  });
  html += '<div class="timetable-header" style="background:#f0fdf4; color:#166534;">消炎鎮痛</div>';
  if (showDialysisLane) {
    html += '<div class="timetable-header th-dialysis" style="width:110px; background:#0284c7; color:#fff;">⚡ 透析運動</div>';
  }

  const viewMonth = monthOfDate(scheduleState.dateStr);
  const monthUnitsByPatient = getMonthDailyRehaUnitsByPatient(viewMonth.year, viewMonth.month);
  const coveredUntil = {};
  therapists.forEach((t) => {
    coveredUntil[t.id] = 0;
  });

  TIME_SLOTS.forEach((slot, index) => {
    const rowGridStyle = `display:contents;`;
    html += `<div class="time-slot-row" style="${rowGridStyle}"><div class="time-col">${slot.label}</div>`;

    therapists.forEach((t) => {
      const tId = t.id;
      const cellData = schedule[tId]?.[slot.id];
      const isLunch = isTherapistLunchSlot(t, slot.start);
      const lunchCls = isLunch ? ' cell-lunch-break' : '';
      const lunchTitle = isLunch
        ? ` title="昼休み ${resolveTherapistLunchBreak(t).start}〜${resolveTherapistLunchBreak(t).end}"`
        : '';

      if (coveredUntil[tId] > index) {
        html += `<div class="cell-slot slot-covered-placeholder${lunchCls}"${lunchTitle}></div>`;
        return;
      }

      if (cellData && isNonPatientBlock(cellData)) {
        const u = getSlotSpan(cellData);
        coveredUntil[tId] = index + u;
        html += buildTaskCardHtml(cellData, tId, slot.id, isLunch);
      } else if (cellData && cellData.patientId) {
        const p = getPatientById(cellData.patientId) || { name: '未登録', category: 'OUTPATIENT', diseaseType: 'LOCOMOTIVE' };
        const u = Math.min(4, Math.max(1, safeParseInt(cellData.units, 1)));
        coveredUntil[tId] = index + u;
        html += buildSlotCardHtml(
          p, u, cellData, tId, slot.id, isLunch,
          monthUnitsByPatient[normalizePatientId(cellData.patientId)] || {}
        );
      } else {
        html += `<div class="cell-slot${lunchCls}" data-therapist="${tId}" data-slot="${slot.id}"${lunchTitle}><button class="empty-slot-btn" data-therapist="${tId}" data-slot="${slot.id}">＋ 追加</button></div>`;
      }
    });

    const aPatients = getAnalgesiaSlotPatients(scheduleState.dateStr, slot.id);
    const aCount = aPatients.length;
    let bHtml = `<button class="badge-analgesia-count" data-analgesia-slot="${slot.id}" style="color:#94a3b8; font-size:0.75rem;">＋</button>`;
    if (aCount > 0) {
      const inC = aPatients.filter((p) => p.category === 'INPATIENT').length;
      bHtml = `<button class="badge-analgesia-count has-patients" data-analgesia-slot="${slot.id}"><span style="font-weight:800; font-size:0.85rem; color:#15803d;">${aCount}名</span><span style="font-size:0.65rem; color:#64748b; margin-left:4px;">入${inC}/外${aCount - inC}</span></button>`;
    }
    html += `<div class="cell-slot analgesia-slot-cell" data-analgesia-drop="${slot.id}">${bHtml}</div>`;

    if (showDialysisLane) {
      const dPatients = getDialysisSlotPatients(scheduleState.dateStr, slot.id);
      let dInner = `<button type="button" class="badge-dialysis-count" data-dialysis-slot="${slot.id}" style="color:#94a3b8; font-size:0.75rem;">＋</button>`;
      if (dPatients.length > 0) {
        const badges = dPatients.map((p) => (
          `<span class="dialysis-name-badge" title="${sanitizeHtml(p.id)}">${sanitizeHtml(p.name || p.id)}</span>`
        )).join('');
        dInner = `<button type="button" class="badge-dialysis-count has-patients" data-dialysis-slot="${slot.id}">
          <div class="dialysis-badge-stack">${badges}</div>
          <span style="font-size:0.65rem; color:#0369a1; font-weight:700;">${dPatients.length}名</span>
        </button>`;
      }
      html += `<div class="cell-slot cell-dialysis dialysis-slot-cell" data-slot-id="${slot.id}" data-dialysis-drop="${slot.id}">${dInner}</div>`;
    }

    html += '</div>';
  });

  gridEl.innerHTML = html;
  attachGridEventListeners(gridEl);
}

/**
 * パレットからの新規患者をモーダルなしで即配置する
 * @returns {boolean} 配置成功
 */
function placePatientInstant(targetTId, targetSId, patientId) {
  const patient = getPatientById(patientId);
  if (!patient) {
    showToast('患者マスタに登録がないため配置できません', 'error');
    return false;
  }

  const dateStr = scheduleState.dateStr;
  if (blockIfScheduleMonthLoading(dateStr, renderScheduleView)) return false;
  const { year, month } = monthOfDate(dateStr);
  const dailyMap = getPatientMonthDailyRehaUnitsMap(patientId, year, month);
  const suggestion = getSuggestedPlacementUnits(patient, dateStr, dailyMap);
  if (suggestion.blocked || suggestion.units < 1) {
    showToast(suggestion.message || '月13単位制限のため配置できません', 'error');
    return false;
  }

  const units = suggestion.units;
  const dailySchedule = getDailySchedule(dateStr);

  const overlap = slotRangeOverlaps(dailySchedule, targetTId, targetSId, units);
  if (overlap.blocked) {
    showToast(overlap.message, 'warn');
    return false;
  }

  const conflictCheck = validateTimeConflict(dailySchedule, targetTId, targetSId, patientId, units, null, null);
  if (!conflictCheck.valid) {
    showToast(conflictCheck.message, 'error');
    return false;
  }

  const dailyLimitCheck = validateDailyLimit(dailySchedule, patient, dateStr, units, 0);
  if (!dailyLimitCheck.valid) {
    showToast(dailyLimitCheck.message, 'error');
    return false;
  }

  const monthCheck = evaluateMonth13Placement(patient, {
    year, month, targetDateStr: dateStr, newUnits: units, dailyUnitsMap: dailyMap
  });
  if (!monthCheck.allowed) {
    showToast(monthCheck.message, 'error');
    return false;
  }

  const weeklyBefore = getTherapistWeeklyUnits(targetTId, dateStr);
  const workloadCheck = validateTherapistWorkload(dailySchedule, targetTId, units, 0, weeklyBefore);
  if (!workloadCheck.valid) {
    showToast(workloadCheck.message, 'error');
    return false;
  }
  if (workloadCheck.message) showToast(workloadCheck.message, 'warn');

  const saved = setScheduleSlot(dateStr, targetTId, targetSId, {
    itemType: 'PATIENT',
    patientId,
    units,
    note: '',
    billingPlan: ''
  });
  if (!saved) return false;

  if (suggestion.capped && suggestion.message) {
    showToast(`⚠️ ${suggestion.message}`, 'warn');
  } else if (!notifyMonth13Warning(monthCheck)) {
    showToast(`${patient.name} を ${units}単位で配置しました`, 'success');
  }
  warnLunchBreakPlacement(targetTId, targetSId);

  if (typeof window.triggerDailyBackup === 'function') {
    window.triggerDailyBackup();
  }
  return true;
}

/**
 * カード右端クイック単位ボタンによる単位変更
 * @returns {boolean}
 */
function changeSlotUnitsQuick(therapistId, slotId, newUnitsRaw) {
  const newUnits = Math.min(3, Math.max(1, safeParseInt(newUnitsRaw, 1)));
  const dateStr = scheduleState.dateStr;
  if (blockIfScheduleMonthLoading(dateStr, renderScheduleView)) return false;
  const dailySchedule = getDailySchedule(dateStr);
  const currentItem = dailySchedule[therapistId]?.[slotId];
  if (!currentItem?.patientId || isNonPatientBlock(currentItem)) return false;

  const currentUnits = Math.min(4, Math.max(1, safeParseInt(currentItem.units, 1)));
  if (newUnits === currentUnits) return true;

  const patient = getPatientById(currentItem.patientId);
  if (!patient) {
    showToast('患者情報が見つかりません', 'error');
    return false;
  }

  const overlap = slotRangeOverlaps(dailySchedule, therapistId, slotId, newUnits, slotId);
  if (overlap.blocked) {
    showToast(overlap.message, 'warn');
    return false;
  }

  const conflictCheck = validateTimeConflict(
    dailySchedule, therapistId, slotId, currentItem.patientId, newUnits, slotId, therapistId
  );
  if (!conflictCheck.valid) {
    showToast(conflictCheck.message, 'error');
    return false;
  }

  const dailyLimitCheck = validateDailyLimit(dailySchedule, patient, dateStr, newUnits, currentUnits);
  if (!dailyLimitCheck.valid) {
    showToast(dailyLimitCheck.message, 'error');
    return false;
  }

  const monthCheck = guardMonth13Placement(patient, currentItem.patientId, {
    targetDateStr: dateStr,
    newUnits,
    existingTargetUnits: safeParseInt(currentItem.units, 1)
  });
  if (!monthCheck.allowed) {
    showToast(monthCheck.message, 'error');
    return false;
  }

  const weeklyBefore = getTherapistWeeklyUnits(therapistId, dateStr);
  const workloadCheck = validateTherapistWorkload(dailySchedule, therapistId, newUnits, currentUnits, weeklyBefore);
  if (!workloadCheck.valid) {
    showToast(workloadCheck.message, 'error');
    return false;
  }
  if (workloadCheck.message) showToast(workloadCheck.message, 'warn');

  const saved = setScheduleSlot(dateStr, therapistId, slotId, {
    itemType: 'PATIENT',
    patientId: currentItem.patientId,
    units: newUnits,
    note: currentItem.note || '',
    billingPlan: currentItem.billingPlan || ''
  });
  if (!saved) return false;

  if (!notifyMonth13Warning(monthCheck)) showToast(`${newUnits}単位に変更しました`, 'success');
  if (typeof window.triggerDailyBackup === 'function') {
    window.triggerDailyBackup();
  }
  return true;
}

/**
 * ドラッグ移動・入れ替え時の月13単位判定
 */
function checkMonth13ForMove(item, fromDate) {
  if (!item?.patientId || isNonPatientBlock(item)) return true;
  const patient = getPatientById(item.patientId);
  if (!patient) return true;
  const units = safeParseInt(item.units, 1);
  const result = guardMonth13Placement(patient, item.patientId, {
    targetDateStr: scheduleState.dateStr,
    newUnits: units,
    sourceDateStr: fromDate,
    sourceUnits: units
  });
  if (!result.allowed) showToast(result.message, 'error');
  return result.allowed;
}

/**
 * 幅狭時ヘッダー: コンパクトバッジのクリックで単位内訳ポップオーバーを開閉
 * （展開は absolute オーバーレイのためグリッド行高を押し下げない）
 * @param {HTMLElement} gridEl
 */
function attachTherapistHeaderAccordion(gridEl) {
  const closeAll = () => {
    gridEl.querySelectorAll('.therapist-units-dropdown.is-open').forEach((el) => {
      el.classList.remove('is-open');
    });
    gridEl.querySelectorAll('.therapist-units-compact-btn[aria-expanded="true"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
    gridEl.querySelectorAll('.therapist-col-header.is-dropdown-open').forEach((h) => {
      h.classList.remove('is-dropdown-open');
    });
  };

  gridEl.querySelectorAll('.therapist-units-compact-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const header = btn.closest('.therapist-col-header');
      const dropdown = header?.querySelector('.therapist-units-dropdown');
      if (!dropdown) return;
      const willOpen = !dropdown.classList.contains('is-open');
      closeAll();
      if (willOpen) {
        dropdown.classList.add('is-open');
        btn.setAttribute('aria-expanded', 'true');
        header.classList.add('is-dropdown-open');
      }
    });
  });

  // ドロップダウン内クリックは閉じない
  gridEl.querySelectorAll('.therapist-units-dropdown').forEach((panel) => {
    panel.addEventListener('click', (e) => e.stopPropagation());
  });

  // グリッド外クリックで閉じる（多重登録防止のため一度だけ document に）
  if (!gridEl.dataset.unitsDropdownDocBound) {
    gridEl.dataset.unitsDropdownDocBound = '1';
    document.addEventListener('click', (e) => {
      if (e.target.closest?.('.therapist-col-header')) return;
      closeAll();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll();
    });
  }
}

function attachGridEventListeners(gridEl) {
  // 離れた月の読込前に、カード・ドロップ・消炎・透析の操作を止める
  if (!gridEl.dataset.monthLoadGuardBound) {
    gridEl.dataset.monthLoadGuardBound = '1';
    ['click', 'drop'].forEach((type) => {
      gridEl.addEventListener(type, (e) => {
        if (!e.target.closest?.('.cell-slot')) return;
        if (blockIfScheduleMonthLoading(scheduleState.dateStr, renderScheduleView)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }, true);
    });
  }
  attachTherapistHeaderAccordion(gridEl);

  gridEl.querySelectorAll('.empty-slot-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openSlotModal(btn.dataset.therapist, btn.dataset.slot, null);
    });
  });

  gridEl.querySelectorAll('.reha-slot-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn-quick-unit') || e.target.closest('.slot-quick-units')) {
        return;
      }
      e.stopPropagation();
      const tId = card.dataset.therapist;
      const sId = card.dataset.slot;
      openSlotModal(tId, sId, getDailySchedule(scheduleState.dateStr)[tId]?.[sId]);
    });
    card.addEventListener('dragstart', (e) => {
      if (e.target.closest('.btn-quick-unit')) {
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      const moveData = {
        type: 'MOVE_SLOT', fromTherapist: card.dataset.therapist, fromSlot: card.dataset.slot,
        fromDate: scheduleState.dateStr
      };
      e.dataTransfer.setData('application/json', JSON.stringify(moveData));
      e.dataTransfer.setData('text/plain', card.dataset.therapist + ':' + card.dataset.slot);
    });
  });

  gridEl.querySelectorAll('.btn-quick-unit').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const card = btn.closest('.reha-slot-card');
      if (!card) return;
      const tId = card.dataset.therapist;
      const sId = card.dataset.slot;
      const unit = btn.dataset.quickUnit;
      if (changeSlotUnitsQuick(tId, sId, unit)) {
        renderScheduleView();
      }
    });
    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
  });

  gridEl.querySelectorAll('.cell-slot[data-therapist]').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    cell.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetTId = cell.dataset.therapist;
      const targetSId = cell.dataset.slot;
      if (!targetTId || !targetSId) return;

      let rawData = null;
      try {
        rawData = JSON.parse(e.dataTransfer.getData('application/json'));
      } catch (_) {}

      if (rawData?.type === 'MOVE_SLOT') {
        const { fromTherapist, fromSlot } = rawData;
        const fromDate = rawData.fromDate || scheduleState.dateStr;
        if (fromDate !== scheduleState.dateStr) {
          showToast('別の日へはドラッグ移動できません', 'warn');
          return;
        }
        if (fromTherapist === targetTId && fromSlot === targetSId) return;

        const sched = getDailySchedule(scheduleState.dateStr);
        const sourceItem = sched[fromTherapist]?.[fromSlot];
        if (!sourceItem) return;

        const targetItem = sched[targetTId]?.[targetSId] || null;

        // ★予約済みコマ上へのドロップ → 患者同士なら SWAP、それ以外は衝突として拒否
        if (targetItem) {
          const canSwapPatients = sourceItem.patientId
            && targetItem.patientId
            && !isNonPatientBlock(sourceItem)
            && !isNonPatientBlock(targetItem);

          if (!canSwapPatients) {
            showToast('他の時間割と重複するため入れ替えできません', 'warn');
            return;
          }

          const conflict = checkSwapConflict(
            sched, fromTherapist, fromSlot, targetTId, targetSId
          );
          if (conflict.blocked) {
            showToast(conflict.message || '衝突するため入れ替えできません', 'warn');
            return;
          }

          if (!checkMonth13ForMove(sourceItem, fromDate) || !checkMonth13ForMove(targetItem, fromDate)) return;

          const swapped = swapScheduleSlots(
            scheduleState.dateStr, fromTherapist, fromSlot, targetTId, targetSId
          );
          if (!swapped) {
            showToast('他の時間割と重複するため入れ替えできません', 'warn');
            renderScheduleView();
            return;
          }

          const nameA = getPatientById(sourceItem.patientId)?.name || '患者A';
          const nameB = getPatientById(targetItem.patientId)?.name || '患者B';
          showToast(`${nameA} 様 と ${nameB} 様 の時間割を入れ替えました`, 'success');
          // 入れ替え先が昼休みの場合は双方の新位置を注意喚起（拒絶しない）
          warnLunchBreakPlacement(targetTId, targetSId);
          warnLunchBreakPlacement(fromTherapist, fromSlot);

          if (typeof window.triggerDailyBackup === 'function') {
            window.triggerDailyBackup();
          }

          // 本日・週108単位メーター再集計（renderScheduleView → ヘッダー再描画）
          renderScheduleView();
          return;
        }

        // ★空きセルへのドロップ → 従来の MOVE
        const units = getSlotSpan(sourceItem) || sourceItem.units || 1;
        const excludeSlotId = fromTherapist === targetTId ? fromSlot : null;
        const overlap = slotRangeOverlaps(sched, targetTId, targetSId, units, excludeSlotId);
        if (overlap.blocked) {
          showToast(overlap.message, 'warn');
          return;
        }

        if (!isNonPatientBlock(sourceItem)) {
          const confCheck = validateTimeConflict(
            sched, targetTId, targetSId, sourceItem.patientId, units, fromSlot, fromTherapist
          );
          if (!confCheck.valid) {
            showToast(confCheck.message, 'error');
            return;
          }
          if (!checkMonth13ForMove(sourceItem, fromDate)) return;
        }

        const moved = moveScheduleSlot(scheduleState.dateStr, fromTherapist, fromSlot, targetTId, targetSId);
        if (!moved) {
          renderScheduleView();
          return;
        }
        showToast('コマを移動しました', 'success');
        warnLunchBreakPlacement(targetTId, targetSId);

        if (typeof window.triggerDailyBackup === 'function') {
          window.triggerDailyBackup();
        }

        renderScheduleView();
        return;
      }

      // 占有セルへのパレット新規配置は不可（SWAP対象外）
      if (cell.dataset.occupied === '1') {
        showToast('空き枠にドロップしてください', 'warn');
        return;
      }

      // ★パレットからの NEW_PATIENT → モーダルなし即配置
      const patientId = (rawData?.type === 'NEW_PATIENT' && rawData.patientId)
        ? rawData.patientId
        : (rawData?.patientId || e.dataTransfer.getData('text/plain'));
      if (patientId && !String(patientId).includes(':')) {
        if (placePatientInstant(targetTId, targetSId, patientId)) {
          renderScheduleView();
        }
      }
    });
  });

  gridEl.querySelectorAll('.badge-analgesia-count').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openAnalgesiaModal(b.dataset.analgesiaSlot);
    });
  });

  gridEl.querySelectorAll('.cell-slot[data-analgesia-drop]').forEach((cell) => {
    cell.addEventListener('dragover', (e) => e.preventDefault());
    cell.addEventListener('drop', (e) => {
      e.preventDefault();
      let pId = e.dataTransfer.getData('text/plain');
      try {
        const d = JSON.parse(e.dataTransfer.getData('application/json'));
        if (d?.patientId) pId = d.patientId;
      } catch (_) {}
      const sId = cell.dataset.analgesiaDrop;
      if (pId && sId && !pId.includes(':')) {
        const added = addAnalgesiaPatient(scheduleState.dateStr, sId, pId);
        if (!added) {
          renderScheduleView();
          return;
        }
        showToast('消炎鎮痛に患者を追加しました', 'success');

        if (typeof window.triggerDailyBackup === 'function') {
          window.triggerDailyBackup();
        }

        renderScheduleView();
      }
    });
  });

  // 透析運動並行レーン（いとう腎クリニックのみ DOM が存在）
  gridEl.querySelectorAll('.badge-dialysis-count').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openDialysisModal(b.dataset.dialysisSlot);
    });
  });
  gridEl.querySelectorAll('.cell-slot[data-dialysis-drop]').forEach((cell) => {
    cell.addEventListener('click', (e) => {
      if (e.target.closest('.badge-dialysis-count')) return;
      const sId = cell.dataset.dialysisDrop || cell.dataset.slotId;
      if (sId) openDialysisModal(sId);
    });
    cell.addEventListener('dragover', (e) => e.preventDefault());
    cell.addEventListener('drop', (e) => {
      e.preventDefault();
      let pId = e.dataTransfer.getData('text/plain');
      try {
        const d = JSON.parse(e.dataTransfer.getData('application/json'));
        if (d?.patientId) pId = d.patientId;
      } catch (_) { /* ignore */ }
      const sId = cell.dataset.dialysisDrop;
      if (pId && sId && !pId.includes(':')) {
        const added = addDialysisPatient(scheduleState.dateStr, sId, pId);
        if (!added) {
          renderScheduleView();
          return;
        }
        showToast('透析運動加算に患者を追加しました', 'success');
        if (typeof window.triggerDailyBackup === 'function') {
          window.triggerDailyBackup();
        }
        renderScheduleView();
      }
    });
  });
}
