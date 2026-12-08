// js/views/modals/staffModal.js
// セラピストマスター設定モーダル制御層
// （スタッフ・助手・施設時間＝本日時間割 ＋ 外来カレンダー専用提供時間・独立保存）

import { sanitizeHtml } from '../../core/dataNormalizer.js';
import { getTherapistRole } from '../../core/therapistRoleUtil.js';
import {
  getAllTherapists, addTherapist, updateTherapistSettings,
  saveAllTherapists, THERAPIST_STATUS,
  DEFAULT_LUNCH_BREAK, LUNCH_BREAK_TIME_OPTIONS, resolveTherapistLunchBreak,
  applyFacilityLunchToAllTherapists
} from '../../store/therapistStore.js';
import { showToast } from '../../ui/toast.js';
import { getAssistantSettings, saveAssistantSettings } from '../../store/assistantStore.js';
import {
  getSavedFacilityHours,
  saveFacilityHours,
  validateFacilityHours,
  formatFacilityHoursSummary,
  getSavedOutpatientHours,
  saveOutpatientHours,
  validateOutpatientHours,
  formatOutpatientHoursSummary,
  getTotalSlotCount,
  DEFAULT_FACILITY_HOURS,
  DEFAULT_OUTPATIENT_HOURS
} from '../../core/timeSlotGenerator.js';
import {
  reloadFacilityTimeSlots,
  reloadOutpatientTimeSlots,
  TOTAL_SLOT_COUNT,
  HALF_DAY_LEAVE_SLOTS
} from '../../config/rules.js';
import { renderAppointmentCalendarView } from '../appointmentCalendarView.js';
import {
  getCurrentFacilityId,
  setFacilityProfile,
  reloadForFacilityProfileChange
} from '../../config/facilityConfig.js';
import { setupSystemFolderSettingsUi, refreshSystemFolderSettingsUi } from '../../ui/systemFolderSettingsUi.js';

let onStaffUpdatedCallback = null;

/**
 * select に候補が無い時刻を追加してから値をセット
 * @param {HTMLSelectElement|null} selectEl
 * @param {string} value
 */
function setLunchSelectValue(selectEl, value) {
  if (!selectEl) return;
  const v = String(value || '').trim();
  if (!v) return;
  if (![...selectEl.options].some((o) => o.value === v)) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    selectEl.appendChild(opt);
  }
  selectEl.value = v;
}

/**
 * フォームから施設時間オブジェクトを読み取る
 * @returns {{ amStart: string, amEnd: string, pmStart: string, pmEnd: string, defaultLunchStart: string, defaultLunchEnd: string }}
 */
function readFacilityHoursFromForm() {
  const lunch = resolveTherapistLunchBreak({
    lunchStart: document.getElementById('settingDefaultLunchStart')?.value,
    lunchEnd: document.getElementById('settingDefaultLunchEnd')?.value
  });
  return {
    amStart: document.getElementById('settingAmStartInput')?.value || '',
    amEnd: document.getElementById('settingAmEndInput')?.value || '',
    pmStart: document.getElementById('settingPmStartInput')?.value || '',
    pmEnd: document.getElementById('settingPmEndInput')?.value || '',
    defaultLunchStart: lunch.start,
    defaultLunchEnd: lunch.end
  };
}

/**
 * 保存済み（または引数）の施設時間をフォームへセット
 * @param {Partial<import('../../core/timeSlotGenerator.js').FacilityHours>|null|undefined} [hours]
 */
function fillFacilityHoursForm(hours) {
  const h = hours || getSavedFacilityHours();
  const amStart = document.getElementById('settingAmStartInput');
  const amEnd = document.getElementById('settingAmEndInput');
  const pmStart = document.getElementById('settingPmStartInput');
  const pmEnd = document.getElementById('settingPmEndInput');
  if (amStart) amStart.value = h.amStart || DEFAULT_FACILITY_HOURS.amStart;
  if (amEnd) amEnd.value = h.amEnd || DEFAULT_FACILITY_HOURS.amEnd;
  if (pmStart) pmStart.value = h.pmStart || DEFAULT_FACILITY_HOURS.pmStart;
  if (pmEnd) pmEnd.value = h.pmEnd || DEFAULT_FACILITY_HOURS.pmEnd;

  const lunch = resolveTherapistLunchBreak({
    lunchStart: h.defaultLunchStart || DEFAULT_FACILITY_HOURS.defaultLunchStart,
    lunchEnd: h.defaultLunchEnd || DEFAULT_FACILITY_HOURS.defaultLunchEnd
  });
  setLunchSelectValue(document.getElementById('settingDefaultLunchStart'), lunch.start);
  setLunchSelectValue(document.getElementById('settingDefaultLunchEnd'), lunch.end);
  updateFacilityHoursSlotSummaryBadge();
}

/**
 * 外来カレンダーの午前終了〜午後開始から昼休み帯を解決
 * （専用セレクトが無いため、提供時間のギャップ＝昼休み）
 * @param {string} amEnd
 * @param {string} pmStart
 * @returns {{ start: string, end: string }}
 */
function resolveOutpatientLunchFromGap(amEnd, pmStart) {
  const end = String(amEnd || '').trim();
  const startPm = String(pmStart || '').trim();
  if (end && startPm && end < startPm) {
    return { start: end, end: startPm };
  }
  // ギャップなし（連続）のときは開始＝終了として記録
  const fallback = end || startPm || DEFAULT_OUTPATIENT_HOURS.defaultLunchStart;
  return { start: fallback, end: fallback };
}

/**
 * 休診チェック群から closedPeriods を読む
 * @returns {Record<string, { am: boolean, pm: boolean }>}
 */
function readClosedPeriodsFromForm() {
  const base = {
    mon: { am: false, pm: false },
    tue: { am: false, pm: false },
    wed: { am: false, pm: false },
    thu: { am: false, pm: false },
    fri: { am: false, pm: false },
    sat: { am: false, pm: false },
    sun: { am: false, pm: false }
  };
  document.querySelectorAll('.apt-closed-chk').forEach((el) => {
    const day = el.getAttribute('data-day');
    const period = el.getAttribute('data-period');
    if (!day || !period || !base[day]) return;
    if (period === 'am' || period === 'pm') {
      base[day][period] = Boolean(el.checked);
    }
  });
  return base;
}

/**
 * 休診チェック群へセット
 * @param {Record<string, { am?: boolean, pm?: boolean }>|null|undefined} closedPeriods
 */
function fillClosedPeriodsForm(closedPeriods) {
  const periods = closedPeriods || DEFAULT_OUTPATIENT_HOURS.closedPeriods;
  document.querySelectorAll('.apt-closed-chk').forEach((el) => {
    const day = el.getAttribute('data-day');
    const period = el.getAttribute('data-period');
    if (!day || !period) return;
    el.checked = Boolean(periods?.[day]?.[period]);
  });
}

/**
 * フォームから外来専用時間を読み取る
 * @returns {typeof DEFAULT_OUTPATIENT_HOURS}
 */
function readOutpatientHoursFromForm() {
  const amStart = document.getElementById('settingAptAmStartInput')?.value || '';
  const amEnd = document.getElementById('settingAptAmEndInput')?.value || '';
  const pmStart = document.getElementById('settingAptPmStartInput')?.value || '';
  const pmEnd = document.getElementById('settingAptPmEndInput')?.value || '';
  const lunch = resolveOutpatientLunchFromGap(amEnd, pmStart);
  const intervalRaw = document.getElementById('settingAptSlotIntervalSelect')?.value;
  return {
    amStart,
    amEnd,
    pmStart,
    pmEnd,
    defaultLunchStart: lunch.start,
    defaultLunchEnd: lunch.end,
    slotIntervalMinutes: Number(intervalRaw) || DEFAULT_OUTPATIENT_HOURS.slotIntervalMinutes,
    closedPeriods: readClosedPeriodsFromForm()
  };
}

/**
 * 外来専用時間をフォームへセット（保存済み am/pm を確実に復元）
 * @param {Partial<typeof DEFAULT_OUTPATIENT_HOURS>|null|undefined} [hours]
 */
function fillOutpatientHoursForm(hours) {
  const h = hours || getSavedOutpatientHours();
  const amStart = document.getElementById('settingAptAmStartInput');
  const amEnd = document.getElementById('settingAptAmEndInput');
  const pmStart = document.getElementById('settingAptPmStartInput');
  const pmEnd = document.getElementById('settingAptPmEndInput');
  const intervalSelect = document.getElementById('settingAptSlotIntervalSelect');
  // time input は HH:MM 必須。保存値をそのまま復元（デフォルト補完は欠落時のみ）
  if (amStart) amStart.value = h.amStart || DEFAULT_OUTPATIENT_HOURS.amStart;
  if (amEnd) amEnd.value = h.amEnd || DEFAULT_OUTPATIENT_HOURS.amEnd;
  if (pmStart) pmStart.value = h.pmStart || DEFAULT_OUTPATIENT_HOURS.pmStart;
  if (pmEnd) pmEnd.value = h.pmEnd || DEFAULT_OUTPATIENT_HOURS.pmEnd;
  if (intervalSelect) {
    intervalSelect.value = String(h.slotIntervalMinutes || DEFAULT_OUTPATIENT_HOURS.slotIntervalMinutes);
  }
  fillClosedPeriodsForm(h.closedPeriods);
  updateOutpatientHoursSlotSummaryBadge();
}

/**
 * リアルタイムバッジ更新（時刻入力の都度）
 */
function updateFacilityHoursSlotSummaryBadge() {
  const badge = document.getElementById('facilityHoursSlotSummaryBadge');
  if (!badge) return;
  const hours = readFacilityHoursFromForm();
  const summary = formatFacilityHoursSummary(hours);
  const check = validateFacilityHours(hours);
  badge.textContent = summary;
  badge.style.background = check.ok ? '#ecfdf5' : '#fef2f2';
  badge.style.color = check.ok ? '#065f46' : '#b91c1c';
  badge.style.borderColor = check.ok ? '#a7f3d0' : '#fecaca';
}

/**
 * 外来専用時間バッジ更新
 */
function updateOutpatientHoursSlotSummaryBadge() {
  const badge = document.getElementById('outpatientHoursSlotSummaryBadge');
  if (!badge) return;
  const hours = readOutpatientHoursFromForm();
  const summary = formatOutpatientHoursSummary(hours);
  const check = validateOutpatientHours(hours);
  badge.textContent = summary;
  badge.style.background = check.ok ? '#fff' : '#fef2f2';
  badge.style.color = check.ok ? '#065f46' : '#b91c1c';
  badge.style.borderColor = check.ok ? '#a7f3d0' : '#fecaca';
}

/**
 * 終日プリセットの data-duration／option を総コマ数に同期。
 * 半日有休・半日公休は常に HALF_DAY_LEAVE_SLOTS（12）固定。
 * （施設時間変更後もワンタッチ休暇が破綻しないようにする）
 * @param {{ amStart?: string, amEnd?: string, pmStart?: string, pmEnd?: string }|null|undefined} [hours]
 */
function syncLeavePresetDurations(hours) {
  const h = hours || getSavedFacilityHours();
  // 半日有休・半日公休は施設午前コマ数に連動させず、常に固定12コマ（4時間）
  const half = HALF_DAY_LEAVE_SLOTS;
  const full = getTotalSlotCount(h) || TOTAL_SLOT_COUNT || 27;

  document.querySelectorAll('.btn-task-preset').forEach((btn) => {
    const title = btn.getAttribute('data-title') || '';
    if (title.includes('終日')) {
      btn.setAttribute('data-duration', String(full));
    } else if (title.includes('半日')) {
      btn.setAttribute('data-duration', String(half));
    }
  });

  const durationSelect = document.getElementById('slotTaskDurationSelect');
  if (durationSelect) {
    const halfOpt = durationSelect.querySelector('option[data-role="half-day"]');
    const fullOpt = durationSelect.querySelector('option[data-role="full-day"]');
    if (halfOpt) {
      halfOpt.value = String(half);
      halfOpt.textContent = `${half}コマ (半日ブロック・4時間)`;
    }
    if (fullOpt) {
      fullOpt.value = String(full);
      fullOpt.textContent = `${full}コマ (終日ブロック・全日)`;
    }
  }
}

/**
 * 施設時間変更後に時間割・外来予約をリロードなしで再描画
 */
function refreshViewsAfterFacilityHoursChange() {
  if (typeof onStaffUpdatedCallback === 'function') {
    onStaffUpdatedCallback();
  }
  try {
    renderAppointmentCalendarView();
  } catch (e) {
    console.warn('[staffModal] renderAppointmentCalendarView soft-fail:', e);
  }
}

/**
 * 設定モーダルのタブ切替（施設・時間帯 / スタッフ人事）
 * 保存ボタンもタブに合わせて物理表示切替する
 */
function switchSettingsTab(tabName) {
  const isFacility = tabName !== 'staff';
  const panelFacility = document.getElementById('panelFacilitySettings');
  const panelStaff = document.getElementById('panelStaffSettings');
  const tabFacility = document.getElementById('tabBtnFacility');
  const tabStaff = document.getElementById('tabBtnStaff');
  const btnSaveFacility = document.getElementById('btnSaveFacilitySettings');
  const btnSaveStaff = document.getElementById('btnSaveStaffSettings');

  if (panelFacility) {
    panelFacility.style.display = isFacility ? 'flex' : 'none';
  }
  if (panelStaff) {
    panelStaff.style.display = isFacility ? 'none' : 'flex';
  }

  const activeStyle = {
    borderBottom: '3px solid #0284c7',
    background: '#e0f2fe',
    color: '#0c4a6e',
    fontWeight: '800'
  };
  const inactiveStyle = {
    borderBottom: '3px solid transparent',
    background: 'transparent',
    color: '#64748b',
    fontWeight: '700'
  };

  if (tabFacility) {
    tabFacility.classList.toggle('active', isFacility);
    Object.assign(tabFacility.style, isFacility ? activeStyle : inactiveStyle);
  }
  if (tabStaff) {
    tabStaff.classList.toggle('active', !isFacility);
    Object.assign(tabStaff.style, isFacility ? inactiveStyle : activeStyle);
  }

  if (btnSaveFacility) btnSaveFacility.style.display = isFacility ? '' : 'none';
  if (btnSaveStaff) btnSaveStaff.style.display = isFacility ? 'none' : '';
  if (isFacility) {
    refreshSystemFolderSettingsUi().catch(() => { /* ignore */ });
  }
}

/**
 * Phase 1: 施設・時間帯のみ保存（セラピスト／助手は読まない・書かない）
 */
function saveFacilitySettings(closeModal) {
  const facilityHours = readFacilityHoursFromForm();
  const hoursCheck = validateFacilityHours(facilityHours);
  if (!hoursCheck.ok) {
    showToast(`【本日時間割】${hoursCheck.message}`, 'error');
    updateFacilityHoursSlotSummaryBadge();
    return false;
  }
  const hoursSave = saveFacilityHours(hoursCheck.hours);
  if (!hoursSave.success) {
    showToast(hoursSave.message || '施設時間の保存に失敗しました', 'error');
    return false;
  }
  const reloaded = reloadFacilityTimeSlots(hoursSave.hours);
  if (!reloaded.success) {
    showToast(reloaded.message || '施設時間の反映に失敗しました', 'error');
    return false;
  }
  syncLeavePresetDurations(hoursSave.hours);

  const aptHours = readOutpatientHoursFromForm();
  const aptCheck = validateOutpatientHours(aptHours);
  if (!aptCheck.ok) {
    showToast(`【外来カレンダー】${aptCheck.message}`, 'error');
    updateOutpatientHoursSlotSummaryBadge();
    return false;
  }
  const aptSave = saveOutpatientHours(aptCheck.hours);
  if (!aptSave.success) {
    showToast(aptSave.message || '外来専用時間の保存に失敗しました', 'error');
    return false;
  }
  const aptReloaded = reloadOutpatientTimeSlots(aptSave.hours);
  if (!aptReloaded.success) {
    showToast(aptReloaded.message || '外来専用時間の反映に失敗しました', 'error');
    return false;
  }

  const facilitySelect = document.getElementById('settingFacilityProfileSelect');
  const selectedFacilityId = facilitySelect?.value || 'HOSPITAL_A';
  const prevFacilityId = getCurrentFacilityId();
  const facilityChanged = selectedFacilityId !== prevFacilityId;

  console.info('[staffModal] facility profile check:', {
    prevFacilityId,
    selectedFacilityId,
    facilityChanged,
    isDesktop: Boolean(window.desktopApp?.isDesktop || window.electronBackup?.isDesktop),
    platform: window.desktopApp?.platform || window.electronBackup?.platform || navigator.platform
  });

  if (facilityChanged) {
    showToast(
      `診断: 施設切替 ${prevFacilityId} → ${selectedFacilityId}`,
      'info'
    );

    const saveOk = setFacilityProfile(selectedFacilityId);
    console.info('[staffModal] setFacilityProfile result:', {
      saveOk,
      selectedFacilityId,
      readBackNow: getCurrentFacilityId()
    });

    if (!saveOk) {
      showToast(
        `施設プロファイルの保存に失敗しました（${prevFacilityId} → ${selectedFacilityId}）。DevToolsログを確認してください。`,
        'error'
      );
      if (typeof closeModal === 'function') closeModal();
      showToast(
        `施設時間・外来時間は保存済みです（時間割: 計${reloaded.total}コマ／外来: 計${aptReloaded.total}コマ）`,
        'warn'
      );
      refreshViewsAfterFacilityHoursChange();
      return false;
    }

    showToast(
      `施設保存OK（検証済）: ${prevFacilityId} → ${selectedFacilityId}。再読込します…`,
      'success'
    );
    if (typeof closeModal === 'function') closeModal();
    reloadForFacilityProfileChange({ delayMs: 700, expectedId: selectedFacilityId });
    return true;
  }

  if (typeof closeModal === 'function') closeModal();
  showToast(
    `施設設定を保存しました（時間割: 計${reloaded.total}コマ／外来: 計${aptReloaded.total}コマ）`,
    'success'
  );
  refreshViewsAfterFacilityHoursChange();
  return true;
}

/**
 * Phase 1: スタッフ人事のみ保存（施設時間・外来時間・施設プロファイルは読まない・書かない）
 */
function saveStaffSettings(closeModal) {
  const panel = document.getElementById('panelStaffSettings') || document;
  const updateMap = {};

  panel.querySelectorAll('.staff-item-row').forEach((row) => {
    const tId = row.dataset.therapistId;
    const nameInput = row.querySelector('.staff-name-input');
    const statusSelect = row.querySelector('.staff-status-select');
    const roleSelect = row.querySelector('.therapist-role-select');
    const lunchStartSelect = row.querySelector('.staff-lunch-start');
    const lunchEndSelect = row.querySelector('.staff-lunch-end');
    if (tId && nameInput && statusSelect) {
      const lunch = resolveTherapistLunchBreak({
        lunchStart: lunchStartSelect?.value,
        lunchEnd: lunchEndSelect?.value
      });
      const roleRaw = String(roleSelect?.value || 'PT').toUpperCase();
      const role = (roleRaw === 'OT' || roleRaw === 'ST' || roleRaw === 'PT') ? roleRaw : 'PT';
      updateMap[tId] = {
        name: nameInput.value.trim(),
        status: statusSelect.value,
        role,
        lunchStart: lunch.start,
        lunchEnd: lunch.end
      };
    }
  });

  const staffSaved = updateTherapistSettings(updateMap);
  const assistant1Input = document.getElementById('assistant1NameInput');
  const assistant2Input = document.getElementById('assistant2NameInput');
  const a1Val = assistant1Input ? assistant1Input.value.trim() : '';
  const a2Val = assistant2Input ? assistant2Input.value.trim() : '';
  const assistantSaved = saveAssistantSettings(a1Val, a2Val);
  if (!staffSaved || !assistantSaved) return false;

  if (typeof closeModal === 'function') closeModal();
  showToast('スタッフ設定を保存しました', 'success');
  if (typeof onStaffUpdatedCallback === 'function') onStaffUpdatedCallback();
  return true;
}

export function setupStaffSettingsModalListeners(onUpdate) {
  onStaffUpdatedCallback = onUpdate;
  setupSystemFolderSettingsUi();

  const btnOpen = document.getElementById('btnOpenStaffSettings');
  const modal = document.getElementById('modalStaffSettings');
  const btnClose = document.getElementById('btnCloseStaffModal');
  const btnCloseX = document.getElementById('btnCloseStaffModalX');
  const btnReset = document.getElementById('btnResetStaffDefault');
  const btnSaveFacility = document.getElementById('btnSaveFacilitySettings');
  const btnSaveStaff = document.getElementById('btnSaveStaffSettings');
  const searchInput = document.getElementById('staffSearchInput');
  const btnAdd = document.getElementById('btnAddNewStaff');
  const newNameInput = document.getElementById('newStaffNameInput');
  const assistant1Input = document.getElementById('assistant1NameInput');
  const assistant2Input = document.getElementById('assistant2NameInput');

  const facilityTimeInputs = [
    document.getElementById('settingAmStartInput'),
    document.getElementById('settingAmEndInput'),
    document.getElementById('settingPmStartInput'),
    document.getElementById('settingPmEndInput'),
    document.getElementById('settingDefaultLunchStart'),
    document.getElementById('settingDefaultLunchEnd')
  ];
  facilityTimeInputs.forEach((el) => {
    el?.addEventListener('input', updateFacilityHoursSlotSummaryBadge);
    el?.addEventListener('change', updateFacilityHoursSlotSummaryBadge);
  });

  const outpatientTimeInputs = [
    document.getElementById('settingAptAmStartInput'),
    document.getElementById('settingAptAmEndInput'),
    document.getElementById('settingAptPmStartInput'),
    document.getElementById('settingAptPmEndInput'),
    document.getElementById('settingAptSlotIntervalSelect')
  ];
  outpatientTimeInputs.forEach((el) => {
    el?.addEventListener('input', updateOutpatientHoursSlotSummaryBadge);
    el?.addEventListener('change', updateOutpatientHoursSlotSummaryBadge);
  });
  document.querySelectorAll('.apt-closed-chk').forEach((el) => {
    el.addEventListener('change', updateOutpatientHoursSlotSummaryBadge);
  });

  // 施設標準昼休み → 全スタッフ一括適用
  document.getElementById('btnApplyDefaultLunchToAllStaff')?.addEventListener('click', () => {
    const lunchStart = document.getElementById('settingDefaultLunchStart')?.value || DEFAULT_LUNCH_BREAK.start;
    const lunchEnd = document.getElementById('settingDefaultLunchEnd')?.value || DEFAULT_LUNCH_BREAK.end;
    const overwriteCustom = Boolean(document.getElementById('chkOverwriteCustomLunch')?.checked);
    const resolved = resolveTherapistLunchBreak({ lunchStart, lunchEnd });
    if (resolved.end <= resolved.start) {
      showToast('標準昼休みの終了は開始より後にしてください', 'error');
      return;
    }
    const result = applyFacilityLunchToAllTherapists(resolved.start, resolved.end, { overwriteCustom });
    if (!result.success) {
      showToast(result.message || '一括適用に失敗しました', 'error');
      return;
    }
    fillFacilityHoursForm(getSavedFacilityHours());
    renderStaffSettingsFields();
    showToast(result.message, 'success');
    if (typeof onStaffUpdatedCallback === 'function') onStaffUpdatedCallback();
  });

  // 起動時にも休暇プリセットを現行コマ数へ同期
  syncLeavePresetDurations(getSavedFacilityHours());

  document.getElementById('tabBtnFacility')?.addEventListener('click', () => {
    switchSettingsTab('facility');
  });
  document.getElementById('tabBtnStaff')?.addEventListener('click', () => {
    switchSettingsTab('staff');
  });

  btnOpen?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    renderStaffSettingsFields();

    // ★保存済みのリハビリ助手氏名をフォームに反映
    const assistants = getAssistantSettings();
    if (assistant1Input) assistant1Input.value = assistants.assistant1;
    if (assistant2Input) assistant2Input.value = assistants.assistant2;

    // ★保存済み施設時間（本日時間割）＋外来専用時間をフォームに反映
    fillFacilityHoursForm(getSavedFacilityHours());
    fillOutpatientHoursForm(getSavedOutpatientHours());

    // ★施設プロファイル（未設定時は HOSPITAL_A）
    const facilitySelect = document.getElementById('settingFacilityProfileSelect');
    if (facilitySelect) {
      facilitySelect.value = getCurrentFacilityId() || 'HOSPITAL_A';
    }

    switchSettingsTab('facility');
    modal?.classList.add('active');
  });

  const closeModal = () => modal?.classList.remove('active');
  btnClose?.addEventListener('click', closeModal);
  btnCloseX?.addEventListener('click', closeModal);

  btnSaveFacility?.addEventListener('click', () => {
    saveFacilitySettings(closeModal);
  });
  btnSaveStaff?.addEventListener('click', () => {
    saveStaffSettings(closeModal);
  });

  searchInput?.addEventListener('input', () => {
    renderStaffSettingsFields();
  });

  const handleAddNewStaff = () => {
    const name = newNameInput ? newNameInput.value.trim() : '';
    if (!name) {
      showToast('セラピスト氏名を入力してください', 'warn');
      newNameInput?.focus();
      return;
    }

    const res = addTherapist(name, THERAPIST_STATUS.ACTIVE);
    if (res.success) {
      showToast(res.message, 'success');
      if (newNameInput) newNameInput.value = '';
      renderStaffSettingsFields();
      if (typeof onStaffUpdatedCallback === 'function') onStaffUpdatedCallback();
    } else if (!res.storageFailed) {
      showToast('セラピストの追加に失敗しました', 'error');
    }
  };

  btnAdd?.addEventListener('click', handleAddNewStaff);
  newNameInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddNewStaff();
    }
  });

  btnReset?.addEventListener('click', () => {
    const ok = window.confirm(
      '施設時間・外来時間・セラピスト・助手をすべて初期デフォルトに戻します。よろしいですか？'
    );
    if (!ok) return;

    const resetLunch = {
      lunchStart: DEFAULT_FACILITY_HOURS.defaultLunchStart || DEFAULT_LUNCH_BREAK.start,
      lunchEnd: DEFAULT_FACILITY_HOURS.defaultLunchEnd || DEFAULT_LUNCH_BREAK.end
    };
    const defaultList = [
      {
        id: 'A', name: 'PT A', color: '#0284c7', status: THERAPIST_STATUS.ACTIVE,
        lunchStart: resetLunch.lunchStart, lunchEnd: resetLunch.lunchEnd
      },
      {
        id: 'B', name: 'PT B', color: '#0d9488', status: THERAPIST_STATUS.ACTIVE,
        lunchStart: resetLunch.lunchStart, lunchEnd: resetLunch.lunchEnd
      },
      {
        id: 'C', name: 'PT C', color: '#7c3aed', status: THERAPIST_STATUS.ACTIVE,
        lunchStart: resetLunch.lunchStart, lunchEnd: resetLunch.lunchEnd
      }
    ];
    const staffReset = saveAllTherapists(defaultList);
    const assistantReset = saveAssistantSettings('', '');
    if (!staffReset || !assistantReset) return;
    if (assistant1Input) assistant1Input.value = '';
    if (assistant2Input) assistant2Input.value = '';

    // 施設時間（本日時間割）・外来専用時間・標準昼休みを初期デフォルトへ戻す
    const hoursSave = saveFacilityHours({ ...DEFAULT_FACILITY_HOURS });
    if (hoursSave.success) {
      reloadFacilityTimeSlots(hoursSave.hours);
      fillFacilityHoursForm(hoursSave.hours);
      syncLeavePresetDurations(hoursSave.hours);
    }
    const aptHoursSave = saveOutpatientHours({ ...DEFAULT_OUTPATIENT_HOURS });
    if (aptHoursSave.success) {
      reloadOutpatientTimeSlots(aptHoursSave.hours);
      fillOutpatientHoursForm(aptHoursSave.hours);
    }
    const overwriteChk = document.getElementById('chkOverwriteCustomLunch');
    if (overwriteChk) overwriteChk.checked = false;

    renderStaffSettingsFields();
    showToast('セラピスト・助手・施設時間・外来専用時間を初期デフォルトに戻しました', 'info');
    refreshViewsAfterFacilityHoursChange();
  });
}

export function renderStaffSettingsFields() {
  const activeContainer = document.getElementById('staffSettingsListContainer');
  const retiredContainer = document.getElementById('retiredStaffListContainer');
  const searchInput = document.getElementById('staffSearchInput');
  if (!activeContainer) return;

  const keyword = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const allTherapists = getAllTherapists();

  const matchesKeyword = (t) => {
    if (!keyword) return true;
    return t.name.toLowerCase().includes(keyword) || t.id.toLowerCase().includes(keyword);
  };

  const currentStaffList = allTherapists.filter((t) => t.status !== THERAPIST_STATUS.RETIRED && matchesKeyword(t));
  const retiredStaffList = allTherapists.filter((t) => t.status === THERAPIST_STATUS.RETIRED && matchesKeyword(t));

  const buildLunchOptionsHtml = (selectedValue) => {
    const selected = String(selectedValue || '');
    const opts = LUNCH_BREAK_TIME_OPTIONS.slice();
    if (selected && !opts.includes(selected)) opts.unshift(selected);
    return opts.map((tm) => (
      `<option value="${tm}" ${tm === selected ? 'selected' : ''}>${tm}</option>`
    )).join('');
  };

  const buildRowHtml = (t) => {
    const isRetired = t.status === THERAPIST_STATUS.RETIRED;
    const isLeave = t.status === THERAPIST_STATUS.LEAVE;
    const statusBg = isRetired ? '#f1f5f9' : (isLeave ? '#fffbeb' : '#f0fdf4');
    const statusCol = isRetired ? '#64748b' : (isLeave ? '#b45309' : '#15803d');
    const lunch = resolveTherapistLunchBreak(t);
    // role 未設定時は氏名推測フォールバック（therapistRoleUtil）で初期選択
    const resolvedRole = getTherapistRole(t.id, t.name, [t]);

    return `
      <div class="staff-item-row" data-therapist-id="${t.id}"
           style="display:flex; flex-direction:column; gap:6px; background:#fff; padding:8px 10px; border:1px solid #cbd5e1; border-radius:6px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:6px; min-width:56px;">
            <span style="width:10px; height:10px; border-radius:50%; background:${t.color || '#0284c7'}; display:inline-block;"></span>
            <strong style="font-size:0.82rem; color:#0f172a;">枠 ${t.id}</strong>
          </div>
          <div style="flex:1; min-width:120px;">
            <input type="text" class="staff-name-input" value="${sanitizeHtml(t.name)}"
                   placeholder="セラピスト氏名"
                   style="width:100%; padding:5px 8px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.82rem; font-weight:600;">
          </div>
          <div style="width:118px;">
            <select class="therapist-role-select" data-therapist-id="${sanitizeHtml(t.id)}" title="職種（Excel・印刷のPT/OT分離に使用）"
                    style="width:100%; padding:5px 4px; border:1px solid #93c5fd; border-radius:4px; font-size:0.78rem; font-weight:700; background:#eff6ff; color:#1d4ed8; cursor:pointer;">
              <option value="PT" ${resolvedRole === 'PT' ? 'selected' : ''}>PT（理学）</option>
              <option value="OT" ${resolvedRole === 'OT' ? 'selected' : ''}>OT（作業）</option>
              <option value="ST" ${resolvedRole === 'ST' ? 'selected' : ''}>ST（言語）</option>
            </select>
          </div>
          <div style="width:105px;">
            <select class="staff-status-select"
                    style="width:100%; padding:5px 6px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.78rem; font-weight:700; background:${statusBg}; color:${statusCol}; cursor:pointer;">
              <option value="${THERAPIST_STATUS.ACTIVE}" ${t.status === THERAPIST_STATUS.ACTIVE ? 'selected' : ''}>● 稼働中</option>
              <option value="${THERAPIST_STATUS.LEAVE}" ${t.status === THERAPIST_STATUS.LEAVE ? 'selected' : ''}>▲ 休職</option>
              <option value="${THERAPIST_STATUS.RETIRED}" ${t.status === THERAPIST_STATUS.RETIRED ? 'selected' : ''}>■ 退職</option>
            </select>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding-left:16px;">
          <span style="font-size:0.72rem; font-weight:700; color:#9a3412; white-space:nowrap;">🍽️ 昼休み</span>
          <select class="staff-lunch-start" title="昼休み開始"
                  style="padding:4px 6px; border:1px solid #fdba74; border-radius:4px; font-size:0.75rem; font-weight:700; background:#fff7ed; color:#9a3412; cursor:pointer;">
            ${buildLunchOptionsHtml(lunch.start)}
          </select>
          <span style="font-size:0.72rem; font-weight:700; color:#78716c;">〜</span>
          <select class="staff-lunch-end" title="昼休み終了"
                  style="padding:4px 6px; border:1px solid #fdba74; border-radius:4px; font-size:0.75rem; font-weight:700; background:#fff7ed; color:#9a3412; cursor:pointer;">
            ${buildLunchOptionsHtml(lunch.end)}
          </select>
          <span style="font-size:0.65rem; color:#a8a29e; font-weight:600;">個別上書き可（標準は施設設定から一括適用）</span>
        </div>
      </div>
    `;
  };

  if (currentStaffList.length === 0) {
    activeContainer.innerHTML = `<div style="font-size:0.75rem; color:#94a3b8; text-align:center; padding:12px;">該当するスタッフがいません</div>`;
  } else {
    activeContainer.innerHTML = currentStaffList.map(buildRowHtml).join('');
  }

  if (retiredContainer) {
    if (retiredStaffList.length === 0) {
      retiredContainer.innerHTML = `<div style="font-size:0.75rem; color:#94a3b8; text-align:center; padding:8px;">退職・非表示スタッフはいません</div>`;
    } else {
      retiredContainer.innerHTML = retiredStaffList.map(buildRowHtml).join('');
    }
  }

  document.querySelectorAll('.staff-status-select').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === THERAPIST_STATUS.ACTIVE) {
        e.target.style.background = '#f0fdf4';
        e.target.style.color = '#15803d';
      } else if (val === THERAPIST_STATUS.LEAVE) {
        e.target.style.background = '#fffbeb';
        e.target.style.color = '#b45309';
      } else {
        e.target.style.background = '#f1f5f9';
        e.target.style.color = '#64748b';
      }
    });
  });
}
