/**
 * Step 2A: 入退院履歴の日別判定（算定・月間集計・個人実績表・業務日誌）
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calculatePatientDeadlines } from '../js/core/deadlineCalc.js';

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
const {
  resolvePatientMonthlyCategoryLabel,
  formatPatientMonthlyAdmissionDisplay,
  collectLocalPlanAndEarlySplit,
  buildPatientMonthlyReportHtml
} = await import('../js/print/patientMonthlyReportPrint.js');
const {
  summarizeDiaryDayCategories,
  buildDiaryAdmissionDischargeNote,
  buildDiaryNoteBodyRows
} = await import('../js/excel/diaryWriter.js');

const YEAR = 2026;
const MONTH = 11;

function mixedHistory() {
  return [
    {
      id: 'H1',
      admissionDate: '2026-11-11',
      dischargeDate: '2026-11-20',
      priorAdmissionDate: '',
      note: ''
    },
    {
      id: 'H2',
      admissionDate: '2026-11-25',
      dischargeDate: '2026-11-28',
      priorAdmissionDate: '2026-11-23',
      note: '再入院'
    }
  ];
}

function mixedPatient(overrides = {}) {
  return {
    id: 'P2A01',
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

function analgesiaPatient() {
  return mixedPatient({
    id: 'P2A02',
    name: '佐藤花子',
    diseaseType: 'ANALGESIA'
  });
}

function legacyInpatient() {
  return {
    id: 'P2A03',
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
    defaultUnits: 2
  };
}

function seedPatients(list) {
  storageSet('reha_patients_master', JSON.stringify(list));
}

beforeEach(() => {
  storageRemoveByPrefix('reha_patients_master');
  storageRemoveByPrefix('reha_schedule_');
  storageSet('reha_patients_master', JSON.stringify([]));
});

describe('calculatePatientDeadlines: 入退院履歴の日別早期加算', () => {
  test('入院日のみ早期加算、外来日は 0。2回目は priorAdmissionDate 起算', () => {
    const p = mixedPatient();
    assert.equal(calculatePatientDeadlines(p, '2026-11-05').earlyBonus.points, 0);
    assert.equal(calculatePatientDeadlines(p, '2026-11-11').earlyStartDateStr, '2026-11-11');
    assert.equal(calculatePatientDeadlines(p, '2026-11-11').earlyBonus.points, 60);
    assert.equal(calculatePatientDeadlines(p, '2026-11-20').earlyBonus.points, 25);
    assert.equal(calculatePatientDeadlines(p, '2026-11-21').earlyBonus.points, 0);
    assert.equal(calculatePatientDeadlines(p, '2026-11-25').earlyStartDateStr, '2026-11-23');
    assert.equal(calculatePatientDeadlines(p, '2026-11-25').earlyBonus.points, 60);
    assert.equal(calculatePatientDeadlines(p, '2026-11-29').earlyBonus.points, 0);
  });

  test('履歴が空の既存入院患者は従来どおり admissionDate 起算', () => {
    const p = legacyInpatient();
    const d = calculatePatientDeadlines(p, '2026-11-01');
    assert.equal(d.earlyStartDateStr, '2026-11-01');
    assert.equal(d.earlyBonus.points, 60);
    assert.equal(d.limitDateStr, calculatePatientDeadlines({ ...p, hospitalizations: [] }, '2026-11-01').limitDateStr);
  });

  test('標準算定は onsetDate のまま', () => {
    const p = mixedPatient();
    const d = calculatePatientDeadlines(p, '2026-11-11');
    assert.equal(d.startDateStr, '2026-10-01');
  });
});

describe('aggregateFromAppSchedule: 日別入院/外来', () => {
  test('同一月の外来・入院・再外来で単位と消炎件数を分ける', () => {
    const reha = mixedPatient();
    const analg = analgesiaPatient();
    seedPatients([reha, analg]);

    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-11', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-20', 'A', 'S1', { patientId: reha.id, units: 2 });
    setScheduleSlot('2026-11-21', 'A', 'S1', { patientId: reha.id, units: 2 });
    addAnalgesiaPatient('2026-11-05', 'A1', analg.id);
    addAnalgesiaPatient('2026-11-11', 'A1', analg.id);
    addAnalgesiaPatient('2026-11-21', 'A1', analg.id);

    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    assert.equal(agg.dailyBreakdown[5].outpatients, 2);
    assert.equal(agg.dailyBreakdown[5].inpatients, 0);
    assert.equal(agg.dailyBreakdown[11].inpatients, 2);
    assert.equal(agg.dailyBreakdown[11].outpatients, 0);
    assert.equal(agg.dailyBreakdown[20].inpatients, 2);
    assert.equal(agg.dailyBreakdown[21].outpatients, 2);
    assert.equal(agg.dailyBreakdown[5].analgesiaOutpatients, 1);
    assert.equal(agg.dailyBreakdown[11].analgesiaInpatients, 1);
    assert.equal(agg.dailyBreakdown[21].analgesiaOutpatients, 1);

    const entry = agg.patientMap[reha.id];
    assert.equal(entry.slots.every((s) => typeof s.date === 'string' && s.date.length === 10), true);
    assert.equal(entry.dailyEarlyUnits[5], 0);
    assert.equal(entry.dailyEarlyUnits[11], 2);
    assert.equal(entry.dailyEarlyUnits[21], 0);
  });

  test('履歴未設定の既存入院患者は全日入院単位', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 3 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    assert.equal(agg.dailyBreakdown[5].inpatients, 3);
    assert.equal(agg.dailyBreakdown[5].outpatients, 0);
    assert.equal(agg.patientMap[p.id].dailyEarlyUnits[5], 3);
  });
});

describe('個人実施実績表 HTML', () => {
  test('入退院期間・混在ラベル・早期加算が反映される', () => {
    const p = mixedPatient({
      hospitalizations: [{
        id: 'H1',
        admissionDate: '2026-11-11',
        dischargeDate: '2026-11-20',
        priorAdmissionDate: '',
        note: ''
      }]
    });
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-11', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-21', 'A', 'S1', { patientId: p.id, units: 2 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const html = buildPatientMonthlyReportHtml(p, YEAR, MONTH, agg);

    assert.equal(resolvePatientMonthlyCategoryLabel(p, YEAR, MONTH), '外来 → 入院 → 外来');
    assert.equal(formatPatientMonthlyAdmissionDisplay(p, YEAR, MONTH), '2026/11/11〜2026/11/20');
    assert.match(html, /外来 → 入院 → 外来/);
    assert.match(html, /2026\/11\/11〜2026\/11\/20/);
    assert.match(html, /hosp-mark">入/);
    assert.match(html, /hosp-mark dis">退/);
    assert.doesNotMatch(html, /対象外（外来\/消炎）/);
    const split = collectLocalPlanAndEarlySplit(p, agg.patientMap[p.id].slots, agg.daysInMonth);
    assert.equal(split.totalEarly1Units, 2);
    assert.match(html, /<span class="k-num">2<\/span>/);
  });

  test('消炎鎮痛患者も入外混在ラベルになる', () => {
    const p = analgesiaPatient();
    p.hospitalizations = [{
      id: 'H1',
      admissionDate: '2026-11-11',
      dischargeDate: '2026-11-20',
      priorAdmissionDate: '',
      note: ''
    }];
    assert.equal(
      resolvePatientMonthlyCategoryLabel(p, YEAR, MONTH),
      '消炎鎮痛（外来 → 入院 → 外来）'
    );
    seedPatients([p]);
    addAnalgesiaPatient('2026-11-11', 'A1', p.id);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const html = buildPatientMonthlyReportHtml(p, YEAR, MONTH, agg);
    assert.match(html, /消炎鎮痛（外来 → 入院 → 外来）/);
    assert.match(html, /対象外（外来\/消炎）/);
  });

  test('履歴が空の既存患者は admissionDate と保存区分を使う', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const html = buildPatientMonthlyReportHtml(p, YEAR, MONTH, agg);
    assert.equal(resolvePatientMonthlyCategoryLabel(p, YEAR, MONTH), '入院');
    assert.equal(formatPatientMonthlyAdmissionDisplay(p, YEAR, MONTH), '2026/11/01');
    assert.match(html, /入院 \//);
    assert.match(html, /2026\/11\/01/);
    assert.doesNotMatch(html, /hosp-mark">入/);
    assert.doesNotMatch(html, /hosp-mark dis">退/);
  });
});

describe('diaryWriter: 日別集計と記事欄', () => {
  test('入院日・退院日・再外来日で単位が分かれ、入院/退院が印字される', () => {
    const p = mixedPatient({
      hospitalizations: [{
        id: 'H1',
        admissionDate: '2026-11-11',
        dischargeDate: '2026-11-20',
        priorAdmissionDate: '',
        note: ''
      }]
    });
    const other = mixedPatient({
      id: 'P2A04',
      name: '高橋次郎',
      hospitalizations: [{
        id: 'H9',
        admissionDate: '2026-11-11',
        dischargeDate: '2026-11-22',
        priorAdmissionDate: '',
        note: ''
      }]
    });
    seedPatients([p, other]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-11', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-20', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-21', 'A', 'S1', { patientId: p.id, units: 2 });

    const d5 = summarizeDiaryDayCategories('2026-11-05');
    const d11 = summarizeDiaryDayCategories('2026-11-11');
    const d20 = summarizeDiaryDayCategories('2026-11-20');
    const d21 = summarizeDiaryDayCategories('2026-11-21');
    assert.equal(d5.outUnits, 2);
    assert.equal(d5.inUnits, 0);
    assert.equal(d5.earlyYen, 0);
    assert.equal(d11.inUnits, 2);
    assert.equal(d11.earlyYen, 1200);
    assert.equal(d20.inUnits, 2);
    assert.equal(d20.earlyYen, 500);
    assert.equal(d21.outUnits, 2);
    assert.equal(d21.earlyYen, 0);

    assert.equal(buildDiaryAdmissionDischargeNote('2026-11-11'), '入院: 山田太郎、高橋次郎');
    assert.equal(buildDiaryAdmissionDischargeNote('2026-11-20'), '退院: 山田太郎');
    assert.equal(buildDiaryAdmissionDischargeNote('2026-11-21'), '');

    const rows = buildDiaryNoteBodyRows({
      autoNoteText: '※ 本日は外来患者来院なし（配置・待機・院内リハ業務実施）',
      hospNoteText: buildDiaryAdmissionDischargeNote('2026-11-11'),
      orthoticsNoteLines: ['※ 【装具採型採寸】山田太郎 様（テスト）']
    });
    assert.equal(rows[0].text, '※ 本日は外来患者来院なし（配置・待機・院内リハ業務実施）');
    assert.equal(rows[1].text, '入院: 山田太郎、高橋次郎');
    assert.equal(rows[2].text, '※ 【装具採型採寸】山田太郎 様（テスト）');
  });

  test('履歴未設定の既存入院患者は従来どおり入院単位', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const d = summarizeDiaryDayCategories('2026-11-05');
    assert.equal(d.inUnits, 2);
    assert.equal(d.outUnits, 0);
    assert.equal(d.earlyYen, 500);
  });
});
