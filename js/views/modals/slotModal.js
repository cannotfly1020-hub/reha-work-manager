// js/views/modals/slotModal.js
// コマ配置モーダル制御層（患者リアルタイム検索・単位数選択・計画書チェックボックス連動・各種制約バリデーション・保存解除・日次自動バックアップ連携）
// ★検索デバウンス・先頭候補自動選択・Enterキー即確定対応

import { TIME_SLOTS } from '../../config/rules.js';
import { isFeatureEnabled } from '../../config/facilityConfig.js';
import { sanitizeHtml, safeParseInt } from '../../core/dataNormalizer.js';
import { getAllTherapists, getActiveTherapists } from '../../store/therapistStore.js';
import { getPatientById, searchPatients, updatePatientPlanStatus } from '../../store/patientStore.js';
import {
  getDailySchedule, setScheduleSlot, clearScheduleSlot,
  findPatientMonthlyPlanDate, hasPatientPastPlan, hasPatientPlan2History, isNonPatientBlock, slotRangeOverlaps,
  getPatientMonthDailyRehaUnitsMap
} from '../../store/scheduleStore.js';
import {
  evaluateRecommendedPlan, getSuggestedPlacementUnits, formatMonth13Window, describeMonth13Window
} from '../../core/deadlineCalc.js';
import {
  blockIfScheduleMonthLoading, guardMonth13Placement, notifyMonth13Warning,
  resolveMonth13OnDate, isSamePatientId
} from '../schedule/month13Guard.js';
import {
  validateTimeConflict, validateDailyLimit, validateTherapistWorkload, validateMonthlyPlanLimit
} from '../../core/validator.js';
import { getTherapistWeeklyUnits } from '../../core/therapistWeeklyUnits.js';
import { getLocalDateStr } from '../../core/dateUtils.js';
import { showToast } from '../../ui/toast.js';

const PATIENT_SEARCH_DEBOUNCE_MS = 120;

let activeModalSlot = null;
let onScheduleUpdatedCallback = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let patientSearchDebounceTimer = null;

export function setupSlotModalListeners(onUpdate) {
  onScheduleUpdatedCallback = onUpdate;

  const modal = document.getElementById('modalSlotEdit');
  const btnClose = document.getElementById('btnCloseSlotModal');
  const btnDelete = document.getElementById('btnDeleteSlot');
  const form = document.getElementById('slotEditForm');
  const patientSelect = document.getElementById('slotPatientSelect');
  const searchInput = document.getElementById('slotPatientSearchInput');
  const planCheck = document.getElementById('slotBillingPlanCheck');
  const planSelect = document.getElementById('slotBillingPlanSelect');

  btnClose?.addEventListener('click', () => modal?.classList.remove('active'));

  btnDelete?.addEventListener('click', () => {
    if (!activeModalSlot) return;
    const currentDateStr = activeModalSlot.dateStr || getCurrentDateContext();
    if (blockIfScheduleMonthLoading(currentDateStr, onScheduleUpdatedCallback)) return;
    const cleared = clearScheduleSlot(currentDateStr, activeModalSlot.therapistId, activeModalSlot.slotId);
    modal?.classList.remove('active');
    if (!cleared) {
      if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
      return;
    }
    showToast('コマの配置を解除しました', 'warn');

    // ★解除後の最新確定データを当日バックアップファイルへ自動上書きトリガー
    if (typeof window.triggerDailyBackup === 'function') {
      window.triggerDailyBackup();
    }

    if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
  });

  // モーダル内リアルタイム患者検索（軽量デバウンス）
  searchInput?.addEventListener('input', () => {
    if (patientSearchDebounceTimer) clearTimeout(patientSearchDebounceTimer);
    patientSearchDebounceTimer = setTimeout(() => {
      patientSearchDebounceTimer = null;
      const preferId = document.getElementById('slotPatientId')?.value || '';
      populateModalPatientSelect(searchInput.value, preferId);
    }, PATIENT_SEARCH_DEBOUNCE_MS);
  });

  // Enter: 先頭（または選択中）候補を即確定し、単位選択へフォーカス移動（フォーム送信は防止）
  searchInput?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();

    if (patientSearchDebounceTimer) {
      clearTimeout(patientSearchDebounceTimer);
      patientSearchDebounceTimer = null;
      populateModalPatientSelect(searchInput.value, document.getElementById('slotPatientId')?.value || '');
    }

    const confirmed = confirmModalPatientFromSelect();
    if (confirmed) {
      focusUnitSelectButtons();
    }
  });

  // モーダル内セレクトボックスから患者選択時のイベント連動
  patientSelect?.addEventListener('change', () => {
    applySelectedPatientId(patientSelect.value);
  });

  // 計画書チェックボックスの切り替えイベント（チェックONでのみセレクトボックス有効化）
  planCheck?.addEventListener('change', () => {
    const pId = document.getElementById('slotPatientId')?.value || '';
    const currentDateStr = getCurrentDateContext();

    if (planCheck.checked) {
      const [year, month] = currentDateStr.split('-').map(Number);
      const excludeSlot = activeModalSlot?.currentItem ? activeModalSlot.slotId : '';
      const existingDate = pId ? findPatientMonthlyPlanDate(pId, year, month, currentDateStr, excludeSlot) : null;

      if (existingDate) {
        showToast(`⚠ 総合計画評価料は当月 ${existingDate} に算定済みのためチェックできません`, 'warn');
        planCheck.checked = false;
        if (planSelect) {
          planSelect.value = '';
          planSelect.disabled = true;
          planSelect.style.background = '#f1f5f9';
        }
        return;
      }

      if (planSelect) {
        planSelect.disabled = false;
        planSelect.style.background = '#fff';
        planSelect.style.color = '#0f172a';

        // 期日到来・初回/継続を反映した最新推奨区分をセット（手動変更も可）
        const patient = getPatientById(pId);
        if (patient) {
          const hasPastPlan = hasPatientPastPlan(pId, currentDateStr);
          const hasPlan2History = hasPatientPlan2History(pId, currentDateStr);
          const recommendation = evaluateRecommendedPlan(patient, currentDateStr, hasPastPlan, hasPlan2History);
          planSelect.value = recommendation.recommendedPlan || 'PLAN_1_FIRST';
        } else {
          planSelect.value = 'PLAN_1_FIRST';
        }
      }
    } else {
      if (planSelect) {
        planSelect.value = '';
        planSelect.disabled = true;
        planSelect.style.background = '#f1f5f9';
        planSelect.style.color = '#64748b';
      }
    }
  });

  document.getElementById('btnSlotTypePatient')?.addEventListener('click', () => setSlotEditMode('PATIENT'));
  document.getElementById('btnSlotTypeTask')?.addEventListener('click', () => setSlotEditMode('TASK'));
  document.querySelectorAll('.btn-task-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const titleInput = document.getElementById('slotTaskTitleInput');
      const durationSelect = document.getElementById('slotTaskDurationSelect');
      if (titleInput) {
        titleInput.value = btn.dataset.title || '';
        titleInput.dataset.blockType = btn.dataset.type || 'TASK';
      }
      if (durationSelect && btn.dataset.duration) {
        durationSelect.value = String(btn.dataset.duration);
      }
    });
  });

  // 単位数ボタングループの選択
  document.querySelectorAll('.btn-unit-select').forEach((b) => {
    b.addEventListener('click', (e) => {
      document.querySelectorAll('.btn-unit-select').forEach((x) => (x.style.background = '#fff'));
      e.target.style.background = '#e0f2fe';
      const unitInput = document.getElementById('slotUnitsInput');
      if (unitInput) unitInput.value = e.target.dataset.unit;
      updateModalMonth13Info(document.getElementById('slotPatientId')?.value || '');
    });
  });

  // 病院B: 装具チェックONで詳細欄を表示
  document.getElementById('slotOrthoticsCheck')?.addEventListener('change', () => {
    syncOrthoticsDetailsVisibility();
  });

  // コマ保存処理
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleSlotFormSubmit();
  });
}

/**
 * 施設フラグに応じて病院B専用入力コンテナの表示を切替
 * ※透析加算は並行レーン（dialysisModal）へ一本化するため、個別スロット内チェックは常に非表示
 */
function applyFacilitySlotBillingUi() {
  const dialysisEl = document.getElementById('slotDialysisContainer');
  const orthoticsEl = document.getElementById('slotOrthoticsContainer');
  if (dialysisEl) {
    dialysisEl.style.display = 'none';
  }
  if (orthoticsEl) {
    orthoticsEl.style.display = isFeatureEnabled('hasOrthoticsBilling') ? 'block' : 'none';
  }
}

function syncOrthoticsDetailsVisibility() {
  const check = document.getElementById('slotOrthoticsCheck');
  const details = document.getElementById('slotOrthoticsDetails');
  if (!details) return;
  const show = Boolean(check?.checked) && isFeatureEnabled('hasOrthoticsBilling');
  details.style.display = show ? 'flex' : 'none';
}

/**
 * 既存コマから病院B専用加算UIを復元
 * @param {Object|null|undefined} currentItem
 */
function restoreFacilitySlotBillingFields(currentItem) {
  // 透析は専用レーン登録のため個別スロットでは常にオフ
  const dialysisCheck = document.getElementById('slotDialysisCheck');
  if (dialysisCheck) dialysisCheck.checked = false;

  const orthoticsCheck = document.getElementById('slotOrthoticsCheck');
  const typeSelect = document.getElementById('slotOrthoTypeSelect');
  const doctorInput = document.getElementById('slotOrthoDoctorInput');
  const ortho = currentItem?.orthoticsBilling;
  const hasOrtho = Boolean(ortho) && isFeatureEnabled('hasOrthoticsBilling');
  if (orthoticsCheck) orthoticsCheck.checked = hasOrtho;
  if (typeSelect) {
    typeSelect.value = hasOrtho && ortho?.typeCode
      ? String(ortho.typeCode)
      : 'ORTHO_SHORT_LIMB';
  }
  if (doctorInput) {
    doctorInput.value = hasOrtho && ortho?.doctorName ? String(ortho.doctorName) : '';
  }
  syncOrthoticsDetailsVisibility();
}

/**
 * 保存用: 装具のみ個別スロットへ格納（透析は dialysis レーン専用）
 * @returns {{ orthoticsBilling?: { typeCode: string, doctorName: string } }}
 */
function collectFacilitySlotBillingFields() {
  const out = {};
  if (isFeatureEnabled('hasOrthoticsBilling')) {
    const checked = Boolean(document.getElementById('slotOrthoticsCheck')?.checked);
    if (checked) {
      out.orthoticsBilling = {
        typeCode: document.getElementById('slotOrthoTypeSelect')?.value || 'ORTHO_SHORT_LIMB',
        doctorName: String(document.getElementById('slotOrthoDoctorInput')?.value || '').trim()
      };
    }
  }
  return out;
}

/**
 * セレクトの選択値を #slotPatientId と計画書レコメンドへ反映。
 * 新規配置（既存コマなし）時は患者既定単位＋月13ブレーキを単位ボタンへ反映する。
 * @param {string} selectedId
 */
function applySelectedPatientId(selectedId) {
  const targetInput = document.getElementById('slotPatientId');
  if (targetInput) targetInput.value = selectedId || '';

  const isNewPlacement = !activeModalSlot?.currentItem?.patientId;
  if (isNewPlacement && selectedId) {
    const patient = getPatientById(selectedId);
    if (patient) {
      const dateStr = getCurrentDateContext();
      const [year, month] = dateStr.split('-').map(Number);
      const dailyMap = getPatientMonthDailyRehaUnitsMap(selectedId, year, month);
      const suggestion = getSuggestedPlacementUnits(patient, dateStr, dailyMap);
      const units = suggestion.blocked ? 1 : Math.max(1, suggestion.units);
      const unitsInput = document.getElementById('slotUnitsInput');
      if (unitsInput) unitsInput.value = String(units);
      document.querySelectorAll('.btn-unit-select').forEach((b) => {
        b.style.background = String(b.dataset.unit) === String(units) ? '#e0f2fe' : '#fff';
      });
    }
  }

  updateModalPatientPlanRecommendation(selectedId || '');
}

/**
 * コマ編集モーダルの入力内容で月13単位を判定する。
 * 元のコマが同一患者のときだけ、その単位を差し引く（別日なら sourceDateStr で扱う）。
 */
function evaluateModalMonth13(patient, patientId, dateStr, units) {
  const orig = activeModalSlot?.currentItem;
  const origDate = activeModalSlot?.dateStr || dateStr;
  const samePatient = orig && !isNonPatientBlock(orig) && isSamePatientId(orig.patientId, patientId);
  const origUnits = samePatient ? safeParseInt(orig.units, 1) : 0;
  const options = { targetDateStr: dateStr, newUnits: units };
  if (origDate === dateStr) options.existingTargetUnits = origUnits;
  else if (samePatient) Object.assign(options, { sourceDateStr: origDate, sourceUnits: origUnits });
  return guardMonth13Placement(patient, patientId, options);
}

/** 維持期対象患者の対象期間・現在単位・残単位をモーダル内に表示する */
function updateModalMonth13Info(patientId) {
  const patientInfoEl = document.getElementById('slotPatientInfo');
  if (!patientInfoEl) return;
  patientInfoEl.querySelector('.slot-month13-info')?.remove();
  const patient = patientId ? getPatientById(patientId) : null;
  if (!patient) return;
  const dateStr = getCurrentDateContext();
  const status = resolveMonth13OnDate(patient, patientId, dateStr);
  if (!status?.windowStart) return;

  const units = Math.max(1, safeParseInt(document.getElementById('slotUnitsInput')?.value, 1));
  const check = evaluateModalMonth13(patient, patientId, dateStr, units);
  const current = status.applicableUnits;
  const remaining = Math.max(0, check.max - current);
  let tone = '';
  if (!check.allowed || current > check.max) tone = ' is-over';
  else if (check.projected === check.max) tone = ' is-limit';
  else if (check.projected >= 11) tone = ' is-near';
  const after = check.allowed
    ? `保存後 ${check.projected}/${check.max}`
    : `保存後 ${check.projected}/${check.max} は上限超過のため保存できません`;
  const text = `維持期 ${formatMonth13Window(status)}：現在 ${current}/${check.max}単位・残 ${remaining}単位（${after}）`;
  patientInfoEl.insertAdjacentHTML(
    'beforeend',
    `<div class="slot-month13-info${tone}" title="${sanitizeHtml(describeMonth13Window(status))}">${sanitizeHtml(text)}</div>`
  );
}

/**
 * セレクトから患者を確定（Enter用）。候補が無ければ false
 * @returns {boolean}
 */
function confirmModalPatientFromSelect() {
  const patientSelect = document.getElementById('slotPatientSelect');
  if (!patientSelect) return false;

  const options = Array.from(patientSelect.options).filter((o) => o.value && !o.disabled);
  if (options.length === 0) {
    showToast('該当する患者がいません', 'warn');
    return false;
  }

  if (patientSelect.selectedIndex < 0 || !patientSelect.value) {
    patientSelect.selectedIndex = options[0].index;
  }

  const selectedId = patientSelect.value;
  if (!selectedId) return false;

  applySelectedPatientId(selectedId);
  return true;
}

/**
 * 単位選択ボタン群へフォーカスを移し、キーボード操作を継続しやすくする
 */
function focusUnitSelectButtons() {
  const unitBtn = document.querySelector('.btn-unit-select');
  if (unitBtn && typeof unitBtn.focus === 'function') {
    unitBtn.focus();
  }
}

function setSlotEditMode(mode) {
  const isTask = mode === 'TASK';
  const patientSection = document.getElementById('slotPatientSection');
  const taskSection = document.getElementById('slotTaskSection');
  const patientBtn = document.getElementById('btnSlotTypePatient');
  const taskBtn = document.getElementById('btnSlotTypeTask');
  if (patientSection) patientSection.style.display = isTask ? 'none' : 'flex';
  if (taskSection) taskSection.style.display = isTask ? 'flex' : 'none';
  patientBtn?.classList.toggle('active', !isTask);
  taskBtn?.classList.toggle('active', isTask);
}

function handleSlotFormSubmit() {
  if (!activeModalSlot) return;
  const currentDateStr = getCurrentDateContext();
  if (blockIfScheduleMonthLoading(currentDateStr, onScheduleUpdatedCallback)) return;
  if (document.getElementById('btnSlotTypeTask')?.classList.contains('active')) {
    handleTaskSlotSubmit();
    return;
  }

  const modal = document.getElementById('modalSlotEdit');
  const planSelect = document.getElementById('slotBillingPlanSelect');
  const patientId = document.getElementById('slotPatientId')?.value || '';
  const units = Math.max(1, safeParseInt(document.getElementById('slotUnitsInput')?.value, 1));
  const origDateStr = activeModalSlot.dateStr || currentDateStr;
  const isDateChanged = origDateStr !== currentDateStr;
  const note = document.getElementById('slotNoteInput')?.value || '';

  // 厳格防御：チェックボックスがONの時のみ計画書区分を採用
  const isPlanChecked = Boolean(document.getElementById('slotBillingPlanCheck')?.checked);
  const billingPlan = isPlanChecked && planSelect ? planSelect.value : '';

  const newTherapistId = document.getElementById('slotModalTherapistSelect')?.value || activeModalSlot.therapistId;
  const newSlotId = document.getElementById('slotModalSlotSelect')?.value || activeModalSlot.slotId;

  if (!patientId) {
    showToast('患者が選択されていません。上部リストから患者を選択してください', 'error');
    return;
  }

  const dailySchedule = getDailySchedule(currentDateStr);
  const origTherapist = activeModalSlot.therapistId;
  const origSlot = activeModalSlot.slotId;
  const isRelocated = isDateChanged || origTherapist !== newTherapistId || origSlot !== newSlotId;
  const sameDayEdit = Boolean(activeModalSlot.currentItem) && !isDateChanged;

  const excludeSlotId = (sameDayEdit && origTherapist === newTherapistId) ? origSlot : null;
  const overlap = slotRangeOverlaps(dailySchedule, newTherapistId, newSlotId, units, excludeSlotId);
  if (overlap.blocked) {
    showToast(overlap.message, 'warn');
    return;
  }

  const currentUnits = sameDayEdit ? activeModalSlot.currentItem.units : 0;
  const patient = getPatientById(patientId);

  const excludeOrigTherapist = sameDayEdit ? origTherapist : null;
  const excludeOrigSlot = sameDayEdit ? origSlot : null;
  const conflictCheck = validateTimeConflict(
    dailySchedule,
    newTherapistId,
    newSlotId,
    patientId,
    units,
    excludeOrigSlot,
    excludeOrigTherapist
  );
  if (!conflictCheck.valid) {
    showToast(conflictCheck.message, 'error');
    return;
  }

  if (patient) {
    const dailyLimitCheck = validateDailyLimit(dailySchedule, patient, currentDateStr, units, currentUnits);
    if (!dailyLimitCheck.valid) {
      showToast(dailyLimitCheck.message, 'error');
      return;
    }
  }

  if (!patient) {
    // 未登録患者の既存枠は、患者・単位・位置を変えないメモ修正だけ許可する
    const orig = activeModalSlot.currentItem;
    const noteOnly = sameDayEdit && !isRelocated && !isNonPatientBlock(orig)
      && isSamePatientId(orig.patientId, patientId) && safeParseInt(orig.units, 1) === units;
    if (!noteOnly) {
      showToast('患者マスタに登録がないため保存できません（既存枠のメモ修正のみ可能です）', 'error');
      return;
    }
    const noteSaved = setScheduleSlot(currentDateStr, origTherapist, origSlot, {
      ...orig, itemType: 'PATIENT', note
    });
    if (noteSaved) {
      modal?.classList.remove('active');
      showToast('メモを保存しました', 'success');
      if (typeof window.triggerDailyBackup === 'function') window.triggerDailyBackup();
    }
    if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
    return;
  }
  const monthCheck = evaluateModalMonth13(patient, patientId, currentDateStr, units);
  if (!monthCheck.allowed) {
    updateModalMonth13Info(patientId);
    showToast(monthCheck.message, 'error');
    return;
  }

  if (billingPlan) {
    const [year, month] = currentDateStr.split('-').map(Number);
    const excludeSlot = sameDayEdit ? origSlot : '';
    const existingDate = findPatientMonthlyPlanDate(patientId, year, month, currentDateStr, excludeSlot);
    const planCheckRes = validateMonthlyPlanLimit(billingPlan, existingDate);
    if (!planCheckRes.valid) {
      showToast(planCheckRes.message, 'error');
      return;
    }
  }

  // 移動先セラピストの週累計（同一日内移動は currentUnits を差し引く前の週合計を渡す）
  const weeklyBefore = getTherapistWeeklyUnits(newTherapistId, currentDateStr);
  const workloadCheck = validateTherapistWorkload(
    dailySchedule,
    newTherapistId,
    units,
    isRelocated ? 0 : currentUnits,
    weeklyBefore
  );
  if (!workloadCheck.valid) {
    showToast(workloadCheck.message, 'error');
    return;
  }
  if (workloadCheck.message) showToast(workloadCheck.message, 'warn');

  if (isRelocated && activeModalSlot.currentItem) {
    clearScheduleSlot(origDateStr, origTherapist, origSlot);
  }

  const facilityBilling = collectFacilitySlotBillingFields();
  const saved = setScheduleSlot(currentDateStr, newTherapistId, newSlotId, {
    itemType: 'PATIENT', patientId, units, note, billingPlan, ...facilityBilling
  });
  if (!saved) {
    if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
    return;
  }

  // 台帳フェーズ自動昇格バックアップ:
  // PLAN_1_FIRST → PLAN_1_FOLLOW / PLAN_2_* → PLAN_2_FOLLOW（ダウングレード禁止）
  if (billingPlan) {
    updatePatientPlanStatus(patientId, billingPlan);
  }

  modal?.classList.remove('active');
  if (isRelocated && origTherapist !== newTherapistId) {
    showToast('担当セラピストを変更しました', 'success');
  } else {
    showToast('スケジュールを保存しました', 'success');
  }
  notifyMonth13Warning(monthCheck);

  // ★時間割保存後の最新データを当日バックアップファイルへ自動上書きトリガー
  if (typeof window.triggerDailyBackup === 'function') {
    window.triggerDailyBackup();
  }

  if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
}

function handleTaskSlotSubmit() {
  const currentDateStr = getCurrentDateContext();
  const modal = document.getElementById('modalSlotEdit');
  const taskTitle = document.getElementById('slotTaskTitleInput')?.value.trim() || '予定';
  const slotsCount = safeParseInt(document.getElementById('slotTaskDurationSelect')?.value, 1);
  const note = document.getElementById('slotNoteInput')?.value.trim() || '';
  const newTherapistId = document.getElementById('slotModalTherapistSelect')?.value || activeModalSlot.therapistId;
  const newSlotId = document.getElementById('slotModalSlotSelect')?.value || activeModalSlot.slotId;
  const origTherapist = activeModalSlot.therapistId;
  const origSlot = activeModalSlot.slotId;
  const isRelocated = origTherapist !== newTherapistId || origSlot !== newSlotId;
  const dailySchedule = getDailySchedule(currentDateStr);
  const excludeSlotId = (activeModalSlot.currentItem && origTherapist === newTherapistId) ? origSlot : null;
  const overlap = slotRangeOverlaps(dailySchedule, newTherapistId, newSlotId, slotsCount, excludeSlotId);
  if (overlap.blocked) {
    showToast(overlap.message, 'warn');
    return;
  }

  if (isRelocated && activeModalSlot.currentItem) {
    clearScheduleSlot(currentDateStr, origTherapist, origSlot);
  }

  const presetType = document.getElementById('slotTaskTitleInput')?.dataset.blockType || '';
  let itemType = 'TASK';
  if (taskTitle.includes('特別休暇') || presetType === 'SPECIAL_LEAVE') itemType = 'SPECIAL_LEAVE';
  else if (taskTitle.includes('有休') || taskTitle.includes('有給')) itemType = 'LEAVE';
  else if (taskTitle.includes('公休')) itemType = 'HOLIDAY';
  else if (presetType === 'LEAVE') itemType = 'LEAVE';
  else if (presetType === 'HOLIDAY') itemType = 'HOLIDAY';

  const saved = setScheduleSlot(currentDateStr, newTherapistId, newSlotId, {
    itemType,
    title: taskTitle,
    slotsCount,
    units: slotsCount,
    note,
    patientId: null,
    billingPlan: ''
  });
  if (!saved) {
    if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
    return;
  }

  modal?.classList.remove('active');
  const savedLabel = itemType === 'SPECIAL_LEAVE'
    ? '特別休暇'
    : (itemType === 'LEAVE' ? '有休' : (itemType === 'HOLIDAY' ? '公休' : '業務'));
  showToast(`${savedLabel}ブロックを保存しました`, 'success');
  if (typeof window.triggerDailyBackup === 'function') window.triggerDailyBackup();
  if (typeof onScheduleUpdatedCallback === 'function') onScheduleUpdatedCallback();
}

export function openSlotModal(therapistId, slotId, currentItem) {
  activeModalSlot = { therapistId, slotId, currentItem, dateStr: getCurrentDateContext() };
  const modal = document.getElementById('modalSlotEdit');
  const titleEl = document.getElementById('slotModalTitle');
  const btnDelete = document.getElementById('btnDeleteSlot');
  const therapistSelect = document.getElementById('slotModalTherapistSelect');
  const slotSelect = document.getElementById('slotModalSlotSelect');
  const searchInput = document.getElementById('slotPatientSearchInput');
  const planCheck = document.getElementById('slotBillingPlanCheck');
  const planSelect = document.getElementById('slotBillingPlanSelect');

  if (patientSearchDebounceTimer) {
    clearTimeout(patientSearchDebounceTimer);
    patientSearchDebounceTimer = null;
  }

  const allTherapists = getAllTherapists();
  const activeTherapists = getActiveTherapists();
  const currentTherapist = allTherapists.find((t) => t.id === therapistId);
  const tDisplayName = currentTherapist ? currentTherapist.name : `PT ${therapistId}`;

  if (titleEl) {
    titleEl.textContent = `コマ配置 (${tDisplayName} / ${TIME_SLOTS.find((s) => s.id === slotId)?.label || slotId})`;
  }
  if (btnDelete) btnDelete.style.display = currentItem ? 'block' : 'none';

  if (therapistSelect) {
    const selectCandidates = [...activeTherapists];
    if (currentTherapist && !selectCandidates.some((t) => t.id === currentTherapist.id)) {
      selectCandidates.push(currentTherapist);
    }
    therapistSelect.innerHTML = selectCandidates.map((t) => `<option value="${t.id}">${sanitizeHtml(t.name)}</option>`).join('');
    therapistSelect.value = therapistId;
  }
  if (slotSelect) {
    slotSelect.innerHTML = TIME_SLOTS.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
    slotSelect.value = slotId;
  }

  const pId = currentItem?.patientId || '';
  const pInput = document.getElementById('slotPatientId');
  const tInput = document.getElementById('slotTherapistId');
  const sInput = document.getElementById('slotId');
  if (pInput) pInput.value = pId;
  if (tInput) tInput.value = therapistId;
  if (sInput) sInput.value = slotId;

  if (searchInput) searchInput.value = '';
  populateModalPatientSelect('', pId);

  // 計画書チェックボックスの初期化：既存コマに billingPlan がある時のみチェックON
  const hasBillingPlan = Boolean(currentItem?.billingPlan);
  if (planCheck) {
    planCheck.checked = hasBillingPlan;
    planCheck.disabled = !pId;
  }
  if (planSelect) {
    planSelect.disabled = !hasBillingPlan;
    planSelect.style.background = hasBillingPlan ? '#fff' : '#f1f5f9';
    planSelect.style.color = hasBillingPlan ? '#0f172a' : '#64748b';
    planSelect.value = hasBillingPlan ? String(currentItem.billingPlan) : '';
  }

  updateModalPatientPlanRecommendation(pId);

  // 病院B専用加算UI（病院Aは display:none 維持）
  applyFacilitySlotBillingUi();
  restoreFacilitySlotBillingFields(currentItem);

  const units = currentItem?.units || 1;
  const unitsInput = document.getElementById('slotUnitsInput');
  if (unitsInput) unitsInput.value = units;
  document.querySelectorAll('.btn-unit-select').forEach((b) => {
    b.style.background = b.dataset.unit == units ? '#e0f2fe' : '#fff';
  });
  updateModalMonth13Info(pId);

  const noteInput = document.getElementById('slotNoteInput');
  if (noteInput) noteInput.value = currentItem?.note || '';

  const taskTitleInput = document.getElementById('slotTaskTitleInput');
  const taskDurationSelect = document.getElementById('slotTaskDurationSelect');
  if (isNonPatientBlock(currentItem)) {
    setSlotEditMode('TASK');
    if (taskTitleInput) {
      taskTitleInput.value = currentItem.title || '';
      taskTitleInput.dataset.blockType = currentItem.itemType || 'TASK';
    }
    if (taskDurationSelect) {
      const dur = String(currentItem.slotsCount || currentItem.units || 1);
      // 選択肢に無い値でも編集復元できるよう option を補完（1〜12・24以外のレガシー値対策）
      if (![...taskDurationSelect.options].some((o) => o.value === dur)) {
        const opt = document.createElement('option');
        opt.value = dur;
        opt.textContent = `${dur}コマ`;
        taskDurationSelect.appendChild(opt);
      }
      taskDurationSelect.value = dur;
    }
  } else {
    setSlotEditMode('PATIENT');
    if (taskTitleInput) {
      taskTitleInput.value = '';
      taskTitleInput.dataset.blockType = 'TASK';
    }
    if (taskDurationSelect) taskDurationSelect.value = '2';
  }

  modal?.classList.add('active');
}

/**
 * 検索結果をセレクトへ描画。候補がある場合は先頭を自動選択し hidden ID・計画書レコメンドを同期
 * @param {string} keyword
 * @param {string} selectId 優先選択ID（一覧に存在すれば維持）
 */
function populateModalPatientSelect(keyword = '', selectId = '') {
  const patientSelect = document.getElementById('slotPatientSelect');
  if (!patientSelect) return;

  const patients = searchPatients(keyword, 'ALL');
  if (patients.length === 0) {
    patientSelect.innerHTML = '<option value="" disabled>該当する患者がいません</option>';
    // 検索中に候補ゼロになった場合のみ選択をクリア（初期オープンの空一覧は selectId 優先）
    if (String(keyword || '').trim()) {
      applySelectedPatientId('');
    }
    return;
  }

  const hasPrefer = Boolean(selectId && patients.some((p) => p.id === selectId));
  const isSearching = Boolean(String(keyword || '').trim());
  // 検索中は先頭候補を自動選択。既存コマ編集時は selectId を維持。空キーワードの新規は未選択のまま
  const preferredId = hasPrefer
    ? selectId
    : (isSearching ? patients[0].id : '');

  patientSelect.innerHTML = patients
    .map((p) => {
      const cat = p.category === 'INPATIENT' ? '入' : '外';
      const isSel = preferredId && p.id === preferredId ? 'selected' : '';
      return `<option value="${p.id}" ${isSel}>${p.id} : ${sanitizeHtml(p.name)} (${cat} / ${sanitizeHtml(p.diseaseName || '未記入')})</option>`;
    })
    .join('');

  if (preferredId) {
    const idx = patients.findIndex((p) => p.id === preferredId);
    patientSelect.selectedIndex = idx >= 0 ? idx : 0;
    applySelectedPatientId(preferredId);
  } else {
    patientSelect.selectedIndex = -1;
  }
}

function updateModalPatientPlanRecommendation(pId) {
  renderModalPatientPlanRecommendation(pId);
  updateModalMonth13Info(pId);
}

function renderModalPatientPlanRecommendation(pId) {
  const currentDateStr = getCurrentDateContext();
  const patientInfoEl = document.getElementById('slotPatientInfo');
  const planCheck = document.getElementById('slotBillingPlanCheck');
  const planSelect = document.getElementById('slotBillingPlanSelect');
  const patient = pId ? getPatientById(pId) : null;

  if (!patient) {
    if (patientInfoEl) patientInfoEl.textContent = '患者が未選択です';
    if (planCheck) {
      planCheck.checked = false;
      planCheck.disabled = true;
    }
    if (planSelect) {
      planSelect.value = '';
      planSelect.disabled = true;
      planSelect.style.background = '#f1f5f9';
    }
    return;
  }

  const cat = patient.category === 'INPATIENT' ? '入院' : '外来';
  if (patientInfoEl) {
    patientInfoEl.innerHTML = `選択中: <strong>${sanitizeHtml(patient.name)}</strong> (${patient.id}) / ${cat} / ${sanitizeHtml(patient.diseaseName || '')}`;
  }

  const [year, month] = currentDateStr.split('-').map(Number);
  const excludeSlot = activeModalSlot?.currentItem ? activeModalSlot.slotId : '';
  const existingDate = findPatientMonthlyPlanDate(pId, year, month, currentDateStr, excludeSlot);

  if (existingDate) {
    if (planCheck) {
      planCheck.checked = false;
      planCheck.disabled = true;
    }
    if (planSelect) {
      planSelect.value = '';
      planSelect.disabled = true;
      planSelect.style.background = '#f1f5f9';
    }
    if (patientInfoEl) {
      patientInfoEl.innerHTML += `<div style="color:#e11d48; font-size:0.75rem; margin-top:4px; font-weight:700;">⚠ 総合計画評価料は当月 ${existingDate} に算定済みのため選択できません</div>`;
    }
  } else {
    if (planCheck) planCheck.disabled = false;
    const hasPastPlan = hasPatientPastPlan(pId, currentDateStr);
    // 台帳ベタ書きではなく evaluateRecommendedPlan（期日＋初回/継続）経由
    const hasPlan2History = hasPatientPlan2History(pId, currentDateStr);
    const recommendation = evaluateRecommendedPlan(patient, currentDateStr, hasPastPlan, hasPlan2History);

    if (planCheck && planCheck.checked) {
      if (planSelect) {
        planSelect.disabled = false;
        planSelect.style.background = '#fff';
        planSelect.style.color = '#0f172a';
        // 既存コマ編集時は保存済み区分を尊重。新規／未設定時のみ推奨を初期セット
        const existingPlan = activeModalSlot?.currentItem?.billingPlan
          ? String(activeModalSlot.currentItem.billingPlan)
          : '';
        if (existingPlan) {
          planSelect.value = existingPlan;
        } else {
          planSelect.value = recommendation.recommendedPlan || 'PLAN_1_FIRST';
        }
      }
    } else {
      if (planSelect) {
        planSelect.value = '';
        planSelect.disabled = true;
        planSelect.style.background = '#f1f5f9';
        planSelect.style.color = '#64748b';
      }
    }

    if (recommendation.recommendedPlan && patientInfoEl) {
      const reason = recommendation.reason
        ? ` <span style="font-weight:500;color:#64748b;">（${sanitizeHtml(recommendation.reason)}）</span>`
        : '';
      patientInfoEl.innerHTML += `<div style="color:#0284c7; font-size:0.75rem; margin-top:4px; font-weight:600; background:#f0f9ff; padding:3px 6px; border-radius:4px; border:1px solid #bae6fd;">💡 算定時の推奨: ${sanitizeHtml(recommendation.label)}${reason}</div>`;
    }
  }
}

function getCurrentDateContext() {
  const dateInput = document.getElementById('scheduleDateInput');
  return dateInput?.value || getLocalDateStr();
}
