/**
 * Step 2C: 単位表・収益ダッシュボード・月間点検・年報の日別入院/外来判定
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml } from '../js/core/dataNormalizer.js';

const lsStore = new Map();
globalThis.localStorage = {
  getItem(key) { return lsStore.has(key) ? lsStore.get(key) : null; },
  setItem(key, value) { lsStore.set(String(key), String(value)); },
  removeItem(key) { lsStore.delete(key); },
  clear() { lsStore.clear(); },
  key(i) { return [...lsStore.keys()][i] ?? null; },
  get length() { return lsStore.size; }
};

const { storageSet, storageRemoveByPrefix } = await import('../js/core/storageAdapter.js');
const { aggregateFromAppSchedule, setScheduleSlot, addAnalgesiaPatient } = await import('../js/store/scheduleStore.js');
const { monthlyState, MONTHLY_QUICK_FILTERS } = await import('../js/views/monthly/monthlyState.js');
const {
  resolveUnitsTableCategoryBadge,
  matchesMonthlyQuickFilter,
  resolveUnitsTableExitGray,
  resolveUnitsTableStayMark
} = await import('../js/views/monthly/unitsTable.js');
const {
  resolveSlotEarlyBonusPoints,
  aggregateDashboardRevenue
} = await import('../js/views/monthly/revenueDashboard.js');
const {
  resolveAuditCategoryDisplay,
  collectEarlyAndPlanDatesFromSlots,
  resolveEarlyPhaseColumnLabel
} = await import('../js/print/monthlyAuditPrint.js');
const {
  patientCountsAsRehabDischargeInMonth,
  countRehabDischargesWithFiscalReha
} = await import('../js/core/annualStats.js');

const YEAR = 2026;
const MONTH = 11;

function mixedHistory() {
  return [{
    id: 'H1',
    admissionDate: '2026-11-11',
    dischargeDate: '2026-11-20',
    priorAdmissionDate: '',
    note: ''
  }];
}

function mixedRehaPatient(overrides = {}) {
  return {
    id: 'P2C01',
    name: '山田太郎',
    category: 'OUTPATIENT',
    status: 'ACTIVE',
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '2026-11-11',
    onsetDate: '2026-10-01',
    priorAdmissionDate: '',
    exitDate: '',
    defaultUnits: 2,
    hospitalizations: mixedHistory(),
    ...overrides
  };
}

function mixedAnalgesiaPatient() {
  return mixedRehaPatient({
    id: 'P2C02',
    name: '佐藤花子',
    diseaseType: 'ANALGESIA'
  });
}

function legacyInpatient(overrides = {}) {
  return {
    id: 'P2C03',
    name: '鈴木一郎',
    category: 'INPATIENT',
    status: 'ACTIVE',
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '2026-11-01',
    onsetDate: '2026-11-01',
    priorAdmissionDate: '',
    exitDate: '',
    defaultUnits: 2,
    ...overrides
  };
}

function seedPatients(list) {
  storageSet('reha_patients_master', JSON.stringify(list));
}

function seedMixedMonth(reha, analg) {
  seedPatients([reha, analg].filter(Boolean));
  if (reha) {
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-11', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-20', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-21', 'A', 'S1', { patientId: reha.id, units: 2 });
  }
  if (analg) {
    addAnalgesiaPatient('2026-11-05', 'A1', analg.id);
    addAnalgesiaPatient('2026-11-11', 'A1', analg.id);
    addAnalgesiaPatient('2026-11-20', 'A1', analg.id);
    addAnalgesiaPatient('2026-11-21', 'A1', analg.id);
  }
}

beforeEach(() => {
  storageRemoveByPrefix('reha_patients_master');
  storageRemoveByPrefix('reha_schedule_');
  storageSet('reha_patients_master', JSON.stringify([]));
  monthlyState.year = YEAR;
  monthlyState.month = MONTH;
});

describe('unitsTable: 区分・早期加算・グレーアウト', () => {
  test('混在患者は入外表記で、入院・外来の両フィルタにヒットする', () => {
    const p = mixedRehaPatient();
    seedMixedMonth(p, null);
    const item = aggregateFromAppSchedule(YEAR, MONTH).patientMap[p.id];
    const badge = resolveUnitsTableCategoryBadge(p, YEAR, MONTH);
    assert.equal(badge.label, '入外');
    assert.match(badge.title, /外→入→外/);
    assert.match(badge.title, /11\/11〜11\/20/);
    assert.equal(matchesMonthlyQuickFilter(item, MONTHLY_QUICK_FILTERS.INPATIENT, YEAR, MONTH), true);
    assert.equal(matchesMonthlyQuickFilter(item, MONTHLY_QUICK_FILTERS.OUTPATIENT, YEAR, MONTH), true);
  });

  test('入院期間日だけ早期加算が出て、退院翌日以降はグレーアウトしない', () => {
    const p = mixedRehaPatient();
    seedMixedMonth(p, null);
    const item = aggregateFromAppSchedule(YEAR, MONTH).patientMap[p.id];
    assert.equal(item.dailyEarlyUnits[5], 0);
    assert.ok(item.dailyEarlyUnits[11] > 0);
    assert.ok(item.dailyEarlyUnits[20] > 0);
    assert.equal(item.dailyEarlyUnits[21], 0);
    assert.equal(item.totalEarlyUnits > 0, true);
    assert.equal(resolveUnitsTableExitGray(p, YEAR, MONTH, 21).isAfterExit, false);
    assert.equal(resolveUnitsTableExitGray(p, YEAR, MONTH, 22).isAfterExit, false);
    assert.equal(resolveUnitsTableStayMark(p, '2026-11-11').mark, '入');
    assert.equal(resolveUnitsTableStayMark(p, '2026-11-20').mark, '退');
  });

  test('exitDate あり患者は従来どおり退院翌日以降をグレーアウトする', () => {
    const p = legacyInpatient({ exitDate: '2026-11-10' });
    assert.equal(resolveUnitsTableExitGray(p, YEAR, MONTH, 10).isExitDay, true);
    assert.equal(resolveUnitsTableExitGray(p, YEAR, MONTH, 11).isAfterExit, true);
  });

  test('履歴未設定の既存入院・外来は従来の区分とフィルタになる', () => {
    const inpatient = legacyInpatient();
    const outpatient = {
      ...legacyInpatient({ id: 'P2C04', name: '既存外来', category: 'OUTPATIENT', admissionDate: '' })
    };
    assert.equal(resolveUnitsTableCategoryBadge(inpatient, YEAR, MONTH).label, '入');
    assert.equal(resolveUnitsTableCategoryBadge(outpatient, YEAR, MONTH).label, '外');
    seedPatients([inpatient, outpatient]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: inpatient.id, units: 2 });
    setScheduleSlot('2026-11-06', 'A', 'S1', { patientId: outpatient.id, units: 2 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    assert.equal(matchesMonthlyQuickFilter(agg.patientMap[inpatient.id], MONTHLY_QUICK_FILTERS.INPATIENT, YEAR, MONTH), true);
    assert.equal(matchesMonthlyQuickFilter(agg.patientMap[inpatient.id], MONTHLY_QUICK_FILTERS.OUTPATIENT, YEAR, MONTH), false);
    assert.equal(matchesMonthlyQuickFilter(agg.patientMap[outpatient.id], MONTHLY_QUICK_FILTERS.OUTPATIENT, YEAR, MONTH), true);
    assert.equal(matchesMonthlyQuickFilter(agg.patientMap[outpatient.id], MONTHLY_QUICK_FILTERS.INPATIENT, YEAR, MONTH), false);
    assert.equal(resolveUnitsTableStayMark(inpatient, '2026-11-05').mark, '');
  });
});

describe('revenueDashboard: 日別早期加算収益', () => {
  test('再外来後でも入院期間の早期加算が計上され、外来日と消炎は 0', () => {
    const reha = mixedRehaPatient();
    const analg = mixedAnalgesiaPatient();
    seedMixedMonth(reha, analg);
    assert.equal(resolveSlotEarlyBonusPoints(reha, { date: '2026-11-05', units: 2 }), 0);
    assert.equal(resolveSlotEarlyBonusPoints(reha, { date: '2026-11-11', units: 2 }), 60);
    assert.equal(resolveSlotEarlyBonusPoints(reha, { date: '2026-11-20', units: 2 }), 25);
    assert.equal(resolveSlotEarlyBonusPoints(reha, { date: '2026-11-21', units: 2 }), 0);
    assert.equal(resolveSlotEarlyBonusPoints(analg, { date: '2026-11-11', isAnalgesia: true }), 0);

    const billed = aggregateDashboardRevenue(aggregateFromAppSchedule(YEAR, MONTH), '2026-11-11');
    assert.equal(billed.monthEarlyBonusYen, (60 * 2 + 25 * 2) * 10);
  });

  test('履歴未設定の既存入院患者は従来どおり早期加算が付く', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-01', 'A', 'S1', { patientId: p.id, units: 2 });
    assert.equal(resolveSlotEarlyBonusPoints(p, { date: '2026-11-01', units: 2 }), 60);
    const billed = aggregateDashboardRevenue(aggregateFromAppSchedule(YEAR, MONTH), '2026-11-01');
    assert.equal(billed.monthEarlyBonusYen, 60 * 2 * 10);
  });
});

describe('monthlyAuditPrint: 混在区分と早期列', () => {
  test('混在ラベルと入退院期間を出し、早期列が入院期間分を反映する', () => {
    const p = mixedRehaPatient({ name: '山田<太郎>' });
    seedMixedMonth(p, null);
    const item = aggregateFromAppSchedule(YEAR, MONTH).patientMap[p.id];
    const cat = resolveAuditCategoryDisplay(p, YEAR, MONTH);
    assert.equal(cat.label, '外→入→外');
    assert.equal(cat.stayText, '11/11〜11/20');
    assert.equal(sanitizeHtml(cat.label).includes('<'), false);

    const dates = collectEarlyAndPlanDatesFromSlots(item, { year: YEAR, month: MONTH, daysInMonth: 30 });
    const e1 = resolveEarlyPhaseColumnLabel(p, dates.early1Dates);
    const e2 = resolveEarlyPhaseColumnLabel(p, dates.early2Dates);
    assert.equal(e1.hasAny, true);
    assert.match(e1.label, /11\/11/);
    assert.equal(e2.hasAny, true);
    assert.match(e2.label, /11\/20/);
  });

  test('消炎の入外混在ラベルを判別できる', () => {
    const analg = mixedAnalgesiaPatient();
    const cat = resolveAuditCategoryDisplay(analg, YEAR, MONTH);
    assert.match(cat.label, /消/);
    assert.match(cat.label, /外→入→外/);
    assert.equal(cat.stayText, '11/11〜11/20');
    assert.equal(resolveEarlyPhaseColumnLabel(analg, ['2026-11-11']).label, '-');
  });

  test('履歴未設定の既存外来は早期列が従来どおり -', () => {
    const p = {
      id: 'P2C05',
      name: '既存外来',
      category: 'OUTPATIENT',
      diseaseType: 'LOCOMOTIVE',
      admissionDate: '',
      onsetDate: '2026-10-01'
    };
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const item = aggregateFromAppSchedule(YEAR, MONTH).patientMap[p.id];
    assert.equal(resolveAuditCategoryDisplay(p, YEAR, MONTH).label, '外');
    const dates = collectEarlyAndPlanDatesFromSlots(item, { year: YEAR, month: MONTH, daysInMonth: 30 });
    assert.equal(resolveEarlyPhaseColumnLabel(p, dates.early1Dates).label, '-');
  });
});

describe('annualStats: 退院数の履歴対応', () => {
  test('再外来で OUTPATIENT でも dischargeDate を数え、exitDate 併用でも二重計上しない', () => {
    const mixed = mixedRehaPatient();
    const both = mixedRehaPatient({ id: 'P2C06', exitDate: '2026-11-20' });
    const ids = new Set([mixed.id, both.id]);
    assert.equal(patientCountsAsRehabDischargeInMonth(mixed, YEAR, MONTH), true);
    assert.equal(patientCountsAsRehabDischargeInMonth(both, YEAR, MONTH), true);
    assert.equal(countRehabDischargesWithFiscalReha(YEAR, MONTH, ids, [mixed, both]), 2);
  });

  test('同一月の複数回退院は実人数で 1 と数える', () => {
    const p = mixedRehaPatient({
      hospitalizations: [
        { id: 'H1', admissionDate: '2026-11-02', dischargeDate: '2026-11-05', priorAdmissionDate: '', note: '' },
        { id: 'H2', admissionDate: '2026-11-18', dischargeDate: '2026-11-22', priorAdmissionDate: '', note: '' }
      ]
    });
    assert.equal(countRehabDischargesWithFiscalReha(YEAR, MONTH, new Set([p.id]), [p]), 1);
  });

  test('履歴空の既存入院 + exitDate は従来どおり計上する', () => {
    const legacy = legacyInpatient({ exitDate: '2026-11-15' });
    const outpatient = { ...legacyInpatient({ id: 'P2C07', category: 'OUTPATIENT', exitDate: '2026-11-15' }) };
    assert.equal(patientCountsAsRehabDischargeInMonth(legacy, YEAR, MONTH), true);
    assert.equal(patientCountsAsRehabDischargeInMonth(outpatient, YEAR, MONTH), false);
    assert.equal(
      countRehabDischargesWithFiscalReha(YEAR, MONTH, new Set([legacy.id, outpatient.id]), [legacy, outpatient]),
      1
    );
  });
});
