/**
 * 既存超過患者の同日操作と、離れた月のキャッシュ保持の回帰テスト
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const lsStore = new Map();
globalThis.localStorage = {
  getItem(key) { return lsStore.has(key) ? lsStore.get(key) : null; },
  setItem(key, value) { lsStore.set(String(key), String(value)); },
  removeItem(key) { lsStore.delete(key); },
  clear() { lsStore.clear(); },
  key(i) { return [...lsStore.keys()][i] ?? null; },
  get length() { return lsStore.size; }
};

const { storageSet, storageMemoryHas, storageRemoveByPrefix } = await import('../js/core/storageAdapter.js');
const { addDays, evaluateMonth13Placement } = await import('../js/core/deadlineCalc.js');
const { addMonths, getArchiveStats, isMonthScheduleResident, loadMonthOnDemand } = await import('../js/store/archiveManager.js');
const { setScheduleSlot } = await import('../js/store/scheduleStore.js');
const { getLocalDateStr } = await import('../js/core/dateUtils.js');
const { monthlyState } = await import('../js/views/monthly/monthlyState.js');
const { renderMonthlyView } = await import('../js/views/monthlyView.js');
const { scheduleState } = await import('../js/views/schedule/scheduleState.js');
const { guardMonth13Placement, deferUntilScheduleMonthLoaded } = await import('../js/views/schedule/month13Guard.js');

const patient = {
  id: 'R13', name: '超過患者', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE',
  careInsuranceType: 'NONE', onsetDate: addDays('2026-12-04', -149), admissionDate: '', planStatus: 'NOT_YET'
};

function seedOver() {
  storageSet('reha_patients_master', JSON.stringify([patient]));
  setScheduleSlot('2026-12-04', 'A', 'S1', { patientId: patient.id, units: 2 });
  setScheduleSlot('2026-12-05', 'A', 'S1', { patientId: patient.id, units: 6 });
  setScheduleSlot('2026-12-06', 'A', 'S1', { patientId: patient.id, units: 6 });
  setScheduleSlot('2026-12-10', 'A', 'S1', { patientId: patient.id, units: 2 });
}

const guard = (options) => guardMonth13Placement(patient, patient.id, { targetDateStr: '2026-12-10', ...options });

beforeEach(() => {
  storageRemoveByPrefix('reha_schedule_');
  storageSet('reha_patients_master', JSON.stringify([]));
});

describe('既存超過患者の単位が増えない操作', () => {
  test('同日移動・入れ替えは許可', () => {
    seedOver();
    const r = guard({ newUnits: 2, sourceDateStr: '2026-12-10', sourceUnits: 2 });
    assert.equal(r.currentApplicable, 14);
    assert.equal(r.projected, 14);
    assert.equal(r.allowed, true);
  });

  test('メモのみの編集は許可、1単位増は拒否', () => {
    seedOver();
    assert.equal(guard({ newUnits: 2, existingTargetUnits: 2 }).allowed, true);
    const up = guard({ newUnits: 3, existingTargetUnits: 2 });
    assert.equal(up.allowed, false);
    assert.equal(up.code, 'EXCEEDS_13');
    assert.equal(guard({ newUnits: 2 }).allowed, false);
  });

  test('期限前から維持期への移動は拒否', () => {
    seedOver();
    const r = guard({ targetDateStr: '2026-12-05', newUnits: 2, sourceDateStr: '2026-12-04', sourceUnits: 2 });
    assert.equal(r.allowed, false);
    assert.equal(r.projected, 16);
  });

  test('13→14 は拒否、既存枠なしの0単位で例外を使わない', () => {
    const base = { year: 2026, month: 12, targetDateStr: '2026-12-10' };
    assert.equal(evaluateMonth13Placement(patient, { ...base, newUnits: 3, existingTargetUnits: 2, dailyUnitsMap: { 5: 11, 10: 2 } }).allowed, false);
    assert.equal(evaluateMonth13Placement(patient, { ...base, newUnits: 0, dailyUnitsMap: { 5: 14 } }).allowed, false);
  });
});

describe('離れた月のキャッシュ保持', () => {
  test('時間割で表示中の月は月間画面のパージで消えず、閉じた後に回収される', async () => {
    const now = new Date();
    const far = addMonths(now.getFullYear(), now.getMonth() + 1, -8);
    const ym = `${far.year}-${String(far.month).padStart(2, '0')}`;
    const key = `reha_schedule_${ym}-10`;
    storageSet(key, JSON.stringify({ A: { S1: { patientId: 'X', units: 1 } } }));

    globalThis.document = { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };
    try {
      scheduleState.dateStr = `${ym}-10`;
      monthlyState.year = now.getFullYear();
      monthlyState.month = now.getMonth() + 1;

      await new Promise((resolve) => assert.equal(deferUntilScheduleMonthLoaded(scheduleState.dateStr, resolve), true));
      assert.equal(isMonthScheduleResident(far.year, far.month), true);

      await renderMonthlyView();
      assert.equal(isMonthScheduleResident(far.year, far.month), true);
      assert.equal(storageMemoryHas(key), true);

      scheduleState.dateStr = getLocalDateStr();
      await loadMonthOnDemand(monthlyState.year, monthlyState.month);
      assert.equal(isMonthScheduleResident(far.year, far.month), false);
      assert.equal(getArchiveStats().onDemandMonths.includes(ym), false);
      assert.equal(storageMemoryHas(key), false);
    } finally {
      delete globalThis.document;
    }
  });
});
