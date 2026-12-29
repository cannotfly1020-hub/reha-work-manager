// js/views/appointmentCalendarView.js
// 外来予約カレンダーの初期化・週/月の切り替え
// ★印刷: ①受付簿（午前・午後2枚）②紙予約用週間表（A4縦1枚）③デイリー — 画面マス目描画には非干渉
// ★先週の予約を一括コピー（既存枠保護・終了患者除外・営業時間外スキップ）

import { getJapaneseHolidayName } from '../core/holidayCalc.js';
import { formatDateYMD, getWeekDates } from '../core/dateUtils.js';
import { normalizeTimeHHmm } from '../core/timeSlotUtil.js';
import { APPOINTMENT_TIME_STRINGS } from '../config/rules.js';
import {
  getAppointmentsByDate,
  upsertAppointment,
  checkPatientAppointmentConflict
} from '../store/appointmentStore.js';
import { getPatientById, evaluatePatientStatus } from '../store/patientStore.js';
import { openAppointmentModal } from './modals/appointmentModal.js';
import { showToast } from '../ui/toast.js';
import { printDailyAppointmentChecklist } from '../print/dailyChecklistPrint.js';
import { printWeeklyReceptionBook } from '../print/printWeeklyReceptionBook.js';
import { openNextWeekBookingSheetPrintFlow } from '../print/printNextWeekBookingSheet.js';
import { calendarState } from './appointment/calendarState.js';
import { setupAptPaletteEvents, renderAptPalette } from './appointment/palette.js';
import { renderWeeklyTimetable } from './appointment/weeklyTimetable.js';
import { renderMonthlyCalendar } from './appointment/monthlyCalendar.js';

/** 指定月数ずらした月の1日を返す（月末日からの移動で月を飛ばさない） */
export function shiftCalendarMonth(date, deltaMonths) {
  return new Date(date.getFullYear(), date.getMonth() + deltaMonths, 1);
}

/** YYYY-MM-DD → M/D（確認ダイアログ用） */
function formatDateMD(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(dateStr || '');
  return `${Number(m[2])}/${Number(m[3])}`;
}

/**
 * 表示中の週（月〜土）へ、ちょうど7日前の同曜日予約を安全に一括コピーする。
 * - 既存枠（コピー開始時点で埋まっている date|startTime）は上書きせずスキップ
 * - 終了・退院済み／削除済み患者はスキップ
 * - 現行の外来提供時間スロット外はスキップ
 * - 新規IDで保存し、先週の元データは一切変更しない
 */
export function handleCopyPrevWeekAppointments() {
  const targetWeekDates = getWeekDates(calendarState.baseDate);
  const targetDateStrs = targetWeekDates.map(formatDateYMD);
  const sourceDateStrs = targetWeekDates.map((d) => {
    const prev = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    prev.setDate(prev.getDate() - 7);
    return formatDateYMD(prev);
  });

  /** @type {{ apt: object, targetDate: string }[]} */
  const sourcePairs = [];
  sourceDateStrs.forEach((srcDate, idx) => {
    getAppointmentsByDate(srcDate).forEach((apt) => {
      sourcePairs.push({ apt, targetDate: targetDateStrs[idx] });
    });
  });

  if (sourcePairs.length === 0) {
    showToast('先週の予約データがありません', 'warn');
    return;
  }

  const rangeLabel = `${formatDateMD(sourceDateStrs[0])}〜${formatDateMD(sourceDateStrs[sourceDateStrs.length - 1])}`;
  const ok = window.confirm(
    `先週（${rangeLabel}）の予約（全 ${sourcePairs.length}件）を今週の同じ曜日・時間帯にコピーしますか？\n`
    + '※すでに予約が入っている枠や、終了・退院済みの患者は自動的にスキップされます。'
  );
  if (!ok) return;

  // コピー開始前の「既存占有枠」スナップショット（並行コピーは空枠なら複数可）
  const occupiedPreexisting = new Set();
  targetDateStrs.forEach((dateStr) => {
    getAppointmentsByDate(dateStr).forEach((a) => {
      const t = normalizeTimeHHmm(a.startTime) || String(a.startTime || '');
      if (t) occupiedPreexisting.add(`${dateStr}|${t}`);
    });
  });

  const allowedSlots = Array.isArray(APPOINTMENT_TIME_STRINGS) ? APPOINTMENT_TIME_STRINGS : [];
  let copied = 0;
  let skipped = 0;

  for (const { apt, targetDate } of sourcePairs) {
    const startTime = normalizeTimeHHmm(apt.startTime) || String(apt.startTime || '');
    const durationMinutes = Number(apt.durationMinutes) || 30;

    // ルールC: 現行の外来提供時間（昼休み帯を含まないスロット表）の範囲外はスキップ
    if (!startTime || !allowedSlots.includes(startTime)) {
      skipped += 1;
      continue;
    }

    // ルールA: コピー開始時点で既に埋まっている枠は保護（上書きしない）
    if (occupiedPreexisting.has(`${targetDate}|${startTime}`)) {
      skipped += 1;
      continue;
    }

    // ルールB: 患者が削除済み、またはコピー先日付時点で終了・退院ならスキップ
    const patient = getPatientById(apt.patientId);
    if (!patient) {
      skipped += 1;
      continue;
    }
    const statusEv = evaluatePatientStatus(patient, targetDate);
    if (statusEv.isEffectiveDiscontinued) {
      skipped += 1;
      continue;
    }

    // 同一患者の同日時間帯重複（既存の二重予約ガード）
    const conflict = checkPatientAppointmentConflict(
      apt.patientId,
      targetDate,
      startTime,
      durationMinutes
    );
    if (conflict.hasConflict) {
      skipped += 1;
      continue;
    }

    // id を渡さない → 新規一意ID採番。先週レコードは変更しない
    const result = upsertAppointment({
      date: targetDate,
      startTime,
      durationMinutes,
      patientId: apt.patientId,
      therapistId: apt.therapistId || 'A',
      treatmentType: apt.treatmentType || 'INDIVIDUAL',
      status: 'CONFIRMED',
      notes: apt.notes || ''
    });

    if (result.success) copied += 1;
    else skipped += 1;
  }

  renderAppointmentCalendarView();
  showToast(
    `先週の予約から ${copied}件をコピーしました（重複・終了スキップ: ${skipped}件）`,
    copied > 0 ? 'success' : 'warn'
  );
}

/**
 * 週間予約受付簿（A4縦・午前／午後 2ページ）印刷
 */
export function handlePrintHandwritingWeeklySheet() {
  printWeeklyReceptionBook(calendarState.baseDate);
}

/**
 * 翌週予約受付表：対象週選択モーダル → 印刷（未来週予約自動反映）
 */
export function handlePrintWeeklyPaperBookingSheet() {
  openNextWeekBookingSheetPrintFlow(calendarState.baseDate);
}

/**
 * 印刷ボタン群を配置する（旧 A4横週間表は非表示）。
 * index.html は改変せず DOM 操作のみでツールバーを整理する。
 */
function ensureReceptionBookPrintToolbar() {
  const weeklyBtn = document.getElementById('btnAptPrintWeekly');
  const dailyBtn = document.getElementById('btnAptPrintDaily');
  const parent = weeklyBtn?.parentElement || dailyBtn?.parentElement;
  if (!parent) return;

  // 旧週間表印刷（空き行圧縮版）は専用2ボタンへ分離したためツールバーから外す
  if (weeklyBtn) {
    weeklyBtn.style.display = 'none';
    weeklyBtn.setAttribute('aria-hidden', 'true');
    weeklyBtn.tabIndex = -1;
  }

  const btnStyleGreen = [
    'display:flex',
    'align-items:center',
    'gap:4px',
    'padding:6px 12px',
    'background:#059669',
    'color:#fff',
    'border:1px solid #047857',
    'border-radius:6px',
    'font-size:0.82rem',
    'font-weight:700',
    'cursor:pointer',
    'white-space:nowrap'
  ].join(';');

  const btnStyleTeal = [
    'display:flex',
    'align-items:center',
    'gap:4px',
    'padding:6px 12px',
    'background:#0f766e',
    'color:#fff',
    'border:1px solid #0d9488',
    'border-radius:6px',
    'font-size:0.82rem',
    'font-weight:700',
    'cursor:pointer',
    'white-space:nowrap'
  ].join(';');

  // ① 週間予約受付簿（午前・午後 2枚）
  let btnBook = document.getElementById('btnAptPrintHandwritingWeekly');
  if (!btnBook) {
    btnBook = document.createElement('button');
    btnBook.id = 'btnAptPrintHandwritingWeekly';
    btnBook.type = 'button';
    btnBook.style.cssText = btnStyleGreen;
    btnBook.addEventListener('click', () => {
      handlePrintHandwritingWeeklySheet();
    });
    if (dailyBtn) parent.insertBefore(btnBook, dailyBtn);
    else if (weeklyBtn) parent.insertBefore(btnBook, weeklyBtn);
    else parent.appendChild(btnBook);
  }
  btnBook.innerHTML = '<span>📋</span><span>週間予約受付簿（午前・午後 2枚）</span>';
  btnBook.title = '当週の受付・誘導用。スタッフ設定の外来提供時間で午前／午後を分割し、A4縦2枚で印刷します（フルネーム・【⚡消炎】表示）';
  btnBook.style.display = 'flex';

  // ② 翌週以降の紙予約用・週間予約表（A4縦1枚）— 受付簿とは独立
  let btnPaper = document.getElementById('btnAptPrintWeeklyPaperBooking');
  if (!btnPaper) {
    btnPaper = document.createElement('button');
    btnPaper.id = 'btnAptPrintWeeklyPaperBooking';
    btnPaper.type = 'button';
    btnPaper.style.cssText = btnStyleTeal;
    btnPaper.addEventListener('click', () => {
      handlePrintWeeklyPaperBookingSheet();
    });
    // 受付簿の直後・デイリーの直前
    if (dailyBtn) parent.insertBefore(btnPaper, dailyBtn);
    else parent.insertBefore(btnPaper, btnBook.nextSibling);
  }
  btnPaper.innerHTML = '<span>📝</span><span>翌週予約受付表（次回予約受付用）</span>';
  btnPaper.title = '翌週〜4週先／一括印刷を選択。未来週の予約を自動印字し、空きは手書き枠。各週A4縦1枚（受付簿とは別）';
  btnPaper.style.display = 'flex';
}

/**
 * 外来予約カレンダー画面の初期化
 */
export function initAppointmentCalendarView() {
  const dateInput = document.getElementById('aptCalendarWeekDateInput');
  const btnPrev = document.getElementById('btnAptCalPrevWeek');
  const btnNext = document.getElementById('btnAptCalNextWeek');
  const btnToday = document.getElementById('btnAptCalThisWeek');
  const btnNew = document.getElementById('btnAptCalNew');
  const btnModeWeek = document.getElementById('btnAptViewModeWeek');
  const btnModeMonth = document.getElementById('btnAptViewModeMonth');
  const btnPrintDaily = document.getElementById('btnAptPrintDaily');
  const btnCopyPrevWeek = document.getElementById('btnCopyPrevWeekAppointments');

  syncDateInput();
  ensureReceptionBookPrintToolbar();

  dateInput?.addEventListener('change', (e) => {
    if (!e.target.value) return;
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (y && m && d) {
      calendarState.baseDate = new Date(y, m - 1, d);
      renderAppointmentCalendarView();
    }
  });

  btnPrev?.addEventListener('click', () => {
    if (calendarState.viewMode === 'WEEK') {
      calendarState.baseDate.setDate(calendarState.baseDate.getDate() - 7);
    } else {
      calendarState.baseDate = shiftCalendarMonth(calendarState.baseDate, -1);
    }
    syncDateInput();
    renderAppointmentCalendarView();
  });

  btnNext?.addEventListener('click', () => {
    if (calendarState.viewMode === 'WEEK') {
      calendarState.baseDate.setDate(calendarState.baseDate.getDate() + 7);
    } else {
      calendarState.baseDate = shiftCalendarMonth(calendarState.baseDate, 1);
    }
    syncDateInput();
    renderAppointmentCalendarView();
  });

  btnToday?.addEventListener('click', () => {
    calendarState.baseDate = new Date();
    syncDateInput();
    renderAppointmentCalendarView();
  });

  btnNew?.addEventListener('click', () => {
    const defaultDateStr = formatDateYMD(calendarState.baseDate);
    const holidayName = getJapaneseHolidayName(calendarState.baseDate);
    if (holidayName) {
      showToast(`⚠️ 選択中の日付は祝日（${holidayName}）です`, 'warn');
    }
    openAppointmentModal(null, defaultDateStr, '09:00');
  });

  // モード切替
  btnModeWeek?.addEventListener('click', () => switchViewMode('WEEK'));
  btnModeMonth?.addEventListener('click', () => switchViewMode('MONTH'));

  // ★印刷: 本日デイリー予約チェックリスト (A4縦)
  btnPrintDaily?.addEventListener('click', () => {
    printDailyAppointmentChecklist(calendarState.baseDate);
  });

  // ★先週の予約を表示中の週へ安全コピー
  btnCopyPrevWeek?.addEventListener('click', () => {
    handleCopyPrevWeekAppointments();
  });

  // 患者パレットの検索・ソート・区分切替イベント
  setupAptPaletteEvents();

  // 初回描画
  renderAppointmentCalendarView();
}

export function syncDateInput() {
  const dateInput = document.getElementById('aptCalendarWeekDateInput');
  if (dateInput) {
    dateInput.value = formatDateYMD(calendarState.baseDate);
  }
}

export function switchViewMode(mode) {
  calendarState.viewMode = mode;
  const btnWeek = document.getElementById('btnAptViewModeWeek');
  const btnMonth = document.getElementById('btnAptViewModeMonth');
  const weekContainer = document.getElementById('aptWeeklyViewContainer');
  const monthContainer = document.getElementById('aptMonthlyViewContainer');

  if (mode === 'WEEK') {
    btnWeek?.classList.add('active');
    if (btnWeek) { btnWeek.style.background = '#0284c7'; btnWeek.style.color = '#fff'; }
    btnMonth?.classList.remove('active');
    if (btnMonth) { btnMonth.style.background = '#fff'; btnMonth.style.color = '#475569'; }
    if (weekContainer) weekContainer.style.display = 'grid';
    if (monthContainer) monthContainer.style.display = 'none';
  } else {
    btnMonth?.classList.add('active');
    if (btnMonth) { btnMonth.style.background = '#0284c7'; btnMonth.style.color = '#fff'; }
    btnWeek?.classList.remove('active');
    if (btnWeek) { btnWeek.style.background = '#fff'; btnWeek.style.color = '#475569'; }
    if (weekContainer) weekContainer.style.display = 'none';
    if (monthContainer) monthContainer.style.display = 'block';
  }

  renderAppointmentCalendarView();
}

/**
 * 画面全体の再描画
 */
export function renderAppointmentCalendarView() {
  ensureReceptionBookPrintToolbar();
  renderAptPalette();

  if (calendarState.viewMode === 'WEEK') {
    renderWeeklyTimetable();
  } else {
    renderMonthlyCalendar();
  }
}
