// js/views/schedule/month13Guard.js
// 時間割の全入力経路で共通に使う月13単位ガード（当月集計の取得と窓外月の読込）

import { normalizeDateString, normalizePatientId } from '../../core/dataNormalizer.js';
import {
  checkMonth13UnitsViolation, isMonth13LimitActiveOnDate
} from '../../core/deadlineCalc.js';
import { evaluateMonth13Placement } from '../../core/validator.js';
import { getPatientMonthDailyRehaUnitsMap } from '../../store/scheduleStore.js';
import {
  isMonthScheduleResident, loadMonthOnDemand, registerProtectedScheduleMonth
} from '../../store/archiveManager.js';
import { showToast } from '../../ui/toast.js';
import { scheduleState } from './scheduleState.js';

registerProtectedScheduleMonth('schedule', () => scheduleState.dateStr);

const loadingMonths = new Map();

export function monthOfDate(dateStr) {
  const d = normalizeDateString(dateStr);
  return { year: Number(d.slice(0, 4)) || 0, month: Number(d.slice(5, 7)) || 0 };
}

export function isSamePatientId(a, b) {
  return Boolean(a && b) && normalizePatientId(a) === normalizePatientId(b);
}

/**
 * 起動窓外の月が未読込なら読込みを開始する。
 * @param {string} dateStr
 * @param {(ok: boolean) => void} [afterLoad]
 * @param {boolean} [notifyFailure] 失敗時も afterLoad(false) を呼ぶ
 * @returns {boolean} 読込待ちで処理を中断すべきとき true
 */
export function deferUntilScheduleMonthLoaded(dateStr, afterLoad, notifyFailure = false) {
  const { year, month } = monthOfDate(dateStr);
  if (!year || !month || isMonthScheduleResident(year, month)) return false;
  const key = `${year}-${month}`;
  let pending = loadingMonths.get(key);
  if (!pending) {
    pending = loadMonthOnDemand(year, month, { skipPurge: true })
      .finally(() => loadingMonths.delete(key));
    pending.catch((e) => {
      console.warn('[month13Guard] loadMonthOnDemand failed:', e);
      showToast('対象月の時間割を読み込めませんでした。再読み込みしてください', 'error');
    });
    loadingMonths.set(key, pending);
  }
  pending.then(
    () => { if (typeof afterLoad === 'function') afterLoad(true); },
    () => { if (notifyFailure && typeof afterLoad === 'function') afterLoad(false); }
  );
  return true;
}

/**
 * 表示月が未読込なら読込みを開始して通知し、操作を中断させる。
 * @param {string} dateStr
 * @param {() => void} [afterLoad]
 * @returns {boolean} 中断すべきとき true
 */
export function blockIfScheduleMonthLoading(dateStr, afterLoad) {
  const blocked = deferUntilScheduleMonthLoaded(dateStr, afterLoad);
  if (blocked) showToast('対象月の時間割を読み込み中です。数秒待って再操作してください', 'warn');
  return blocked;
}

/**
 * 保存データ上の当月単位を使って月13単位を事前判定する
 */
export function guardMonth13Placement(patient, patientId, options) {
  const targetDateStr = normalizeDateString(options.targetDateStr);
  const { year, month } = monthOfDate(targetDateStr);
  const dailyUnitsMap = options.dailyUnitsMap || (
    isMonth13LimitActiveOnDate(patient, targetDateStr)
      ? getPatientMonthDailyRehaUnitsMap(patientId, year, month)
      : {}
  );
  return evaluateMonth13Placement(patient, { ...options, year, month, targetDateStr, dailyUnitsMap });
}

/** 上限到達・超過中の是正時に警告トーストを出す */
export function notifyMonth13Warning(result) {
  if (!result?.allowed) return false;
  if (result.warning === 'REACHED_13' || result.warning === 'OVER_13') {
    showToast(`⚠️ ${result.message}`, 'warn');
    return true;
  }
  return false;
}

/** 表示日時点の月13単位状況。維持期前・対象外なら null */
export function resolveMonth13OnDate(patient, patientId, dateStr) {
  const d = normalizeDateString(dateStr);
  if (!d || !patientId || !isMonth13LimitActiveOnDate(patient, d)) return null;
  const { year, month } = monthOfDate(d);
  return checkMonth13UnitsViolation(patient, year, month, getPatientMonthDailyRehaUnitsMap(patientId, year, month));
}
