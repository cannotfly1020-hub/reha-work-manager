/**
 * Step 2B: 受付提出用Excelと getDailyStats の日別入院/外来判定
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../js/core/deadlineCalc.js';

const lsStore = new Map();
globalThis.localStorage = {
  getItem(key) { return lsStore.has(key) ? lsStore.get(key) : null; },
  setItem(key, value) { lsStore.set(String(key), String(value)); },
  removeItem(key) { lsStore.delete(key); },
  clear() { lsStore.clear(); },
  key(i) { return [...lsStore.keys()][i] ?? null; },
  get length() { return lsStore.size; }
};

function encodeCell({ r, c }) {
  let col = '';
  let n = c + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return `${col}${r + 1}`;
}

function decodeCell(addr) {
  const m = String(addr).match(/^([A-Z]+)(\d+)$/);
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}

globalThis.window = {
  XLSX: {
    utils: {
      encode_cell: encodeCell,
      decode_cell: decodeCell,
      encode_range(s, e) {
        return `${encodeCell(s)}:${encodeCell(e)}`;
      },
      book_new() {
        return { SheetNames: [], Sheets: {} };
      },
      book_append_sheet(wb, ws, name) {
        wb.SheetNames.push(name);
        wb.Sheets[name] = ws;
      }
    }
  }
};

const { storageSet, storageRemoveByPrefix } = await import('../js/core/storageAdapter.js');
const {
  aggregateFromAppSchedule,
  setScheduleSlot,
  addAnalgesiaPatient,
  getDailyStats
} = await import('../js/store/scheduleStore.js');
const { writeAnalgesiaDedicatedSheet } = await import('../js/excel/sheets/analgesiaSheet.js');
const { writeIndividualRehaSheets } = await import('../js/excel/sheets/individualRehaSheet.js');
const { writeExecutiveSummarySheet } = await import('../js/excel/sheets/summarySheet.js');
const { aggregateMonthTrendStats, writeYearlyTrendSheet } = await import('../js/excel/sheets/yearlyTrendSheet.js');
const { buildPatientMonthlyListSheet } = await import('../js/excel/sheets/patientMonthlyListSheet.js');
const { YEARLY_TREND_SHEET } = await import('../js/excel/sheetUtils.js');

const YEAR = 2026;
const MONTH = 11;

function cell(ws, r, c) {
  return ws[encodeCell({ r, c })];
}

function cellVal(ws, r, c) {
  const v = cell(ws, r, c)?.v;
  return v === undefined || v === null ? '' : v;
}

function findRowByValue(ws, col, value, startRow = 0, endRow = 80) {
  for (let r = startRow; r <= endRow; r += 1) {
    if (String(cellVal(ws, r, col)) === String(value)) return r;
  }
  return -1;
}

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
    id: 'P2B01',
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
    id: 'P2B02',
    name: '佐藤花子',
    diseaseType: 'ANALGESIA'
  });
}

function legacyInpatient() {
  return {
    id: 'P2B03',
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
});

describe('analgesiaSheet: 実施日の入外でタブ分割', () => {
  test('混在患者は両タブに載り、○・回数・入退院日が日別になる', () => {
    const analg = mixedAnalgesiaPatient();
    seedMixedMonth(null, analg);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    writeAnalgesiaDedicatedSheet(wb, agg);

    const inWs = wb.Sheets['消炎鎮痛(入院)'];
    const outWs = wb.Sheets['消炎鎮痛(外来)'];
    assert.ok(inWs, '入院タブ');
    assert.ok(outWs, '外来タブ');
    assert.equal(cellVal(inWs, 1, 3), '入退院日');

    const inRow = findRowByValue(inWs, 0, analg.id, 2);
    const outRow = findRowByValue(outWs, 0, analg.id, 2);
    assert.ok(inRow >= 2);
    assert.ok(outRow >= 2);
    assert.equal(cellVal(inWs, inRow, 2), '入');
    assert.equal(cellVal(outWs, outRow, 2), '外');
    assert.equal(cellVal(inWs, inRow, 3), '11/11〜11/20');
    assert.equal(cellVal(outWs, outRow, 3), '11/11〜11/20');

    const dayCol = (d) => 4 + (d - 1);
    assert.equal(cellVal(inWs, inRow, dayCol(11)), '○');
    assert.equal(cellVal(inWs, inRow, dayCol(20)), '○');
    assert.equal(cellVal(inWs, inRow, dayCol(5)), '');
    assert.equal(cellVal(inWs, inRow, dayCol(21)), '');
    assert.equal(cellVal(outWs, outRow, dayCol(5)), '○');
    assert.equal(cellVal(outWs, outRow, dayCol(21)), '○');
    assert.equal(cellVal(outWs, outRow, dayCol(11)), '');
    assert.equal(cellVal(outWs, outRow, dayCol(20)), '');
    assert.equal(Number(cellVal(inWs, inRow, 35)), 2);
    assert.equal(Number(cellVal(outWs, outRow, 35)), 2);
  });

  test('履歴未設定の既存入院患者は入院タブのみ', () => {
    const p = { ...legacyInpatient(), diseaseType: 'ANALGESIA', id: 'P2B04', name: '既存消炎' };
    seedPatients([p]);
    addAnalgesiaPatient('2026-11-05', 'A1', p.id);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    writeAnalgesiaDedicatedSheet(wb, agg);
    assert.ok(wb.Sheets['消炎鎮痛(入院)']);
    assert.equal(wb.Sheets['消炎鎮痛(外来)'], undefined);
    const ws = wb.Sheets['消炎鎮痛(入院)'];
    const row = findRowByValue(ws, 0, p.id, 2);
    assert.equal(cellVal(ws, row, 2), '入');
    assert.equal(cellVal(ws, row, 3), '-');
    assert.equal(cellVal(ws, row, 4 + 4), '○');
    assert.equal(Number(cellVal(ws, row, 35)), 1);
  });
});

describe('individualRehaSheet: 日割り行分割', () => {
  test('混在患者は両タブに展開し、入院日・退・早期加算が正しい', () => {
    const p = mixedRehaPatient();
    seedMixedMonth(p, null);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    writeIndividualRehaSheets(wb, agg);

    const inWs = wb.Sheets['入院_運動器(通常)'];
    const outWs = wb.Sheets['外来_運動器(通常)'];
    assert.ok(inWs);
    assert.ok(outWs);

    const inRow = findRowByValue(inWs, 0, p.id, 3);
    const outRow = findRowByValue(outWs, 0, p.id, 3);
    assert.ok(inRow >= 3);
    assert.ok(outRow >= 3);
    assert.match(String(cellVal(inWs, inRow, 3)), /11\/11〜11\/20/);

    const dayCol = (d) => 5 + (d - 1);
    assert.equal(String(cellVal(inWs, inRow, dayCol(11))), '2');
    assert.match(String(cellVal(inWs, inRow, dayCol(20))), /退/);
    assert.equal(cellVal(inWs, inRow, dayCol(5)), '');
    assert.equal(cellVal(inWs, inRow, dayCol(21)), '');
    assert.equal(String(cellVal(outWs, outRow, dayCol(5))), '2');
    assert.equal(String(cellVal(outWs, outRow, dayCol(21))), '2');
    assert.equal(cellVal(outWs, outRow, dayCol(11)), '');
    assert.equal(Number(cellVal(inWs, inRow, 38)) > 0, true);

    const afterDischargeOut = cell(outWs, outRow, dayCol(22));
    assert.notEqual(afterDischargeOut?.s?.fill?.fgColor?.rgb, 'F1F5F9');
  });

  test('通常/減算 SPLIT と日別入外が共存する', () => {
    const onset = addDays('2026-11-15', -149);
    const p = mixedRehaPatient({
      id: 'P2B05',
      name: '介護切替',
      careInsuranceType: 'CARE',
      onsetDate: onset,
      admissionDate: '2026-11-11'
    });
    seedPatients([p]);
    setScheduleSlot('2026-11-12', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-18', 'A', 'S1', { patientId: p.id, units: 2 });
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    writeIndividualRehaSheets(wb, agg);

    assert.ok(wb.Sheets['入院_運動器(通常)']);
    assert.ok(wb.Sheets['入院_運動器(減算)']);
    assert.ok(wb.Sheets['外来_運動器(通常)']);
    const inNormal = wb.Sheets['入院_運動器(通常)'];
    const inReduced = wb.Sheets['入院_運動器(減算)'];
    const dayCol = (d) => 5 + (d - 1);
    const nRow = findRowByValue(inNormal, 0, p.id, 3);
    const rRow = findRowByValue(inReduced, 0, p.id, 3);
    assert.equal(String(cellVal(inNormal, nRow, dayCol(12))), '2');
    assert.equal(cellVal(inNormal, nRow, dayCol(18)), '');
    assert.equal(String(cellVal(inReduced, rRow, dayCol(18))), '2');
    assert.equal(cellVal(inReduced, rRow, dayCol(12)), '');
  });

  test('履歴未設定の既存入院患者は従来どおり入院タブと短縮入院日', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-01', 'A', 'S1', { patientId: p.id, units: 2 });
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    writeIndividualRehaSheets(wb, agg);
    assert.ok(wb.Sheets['入院_運動器(通常)']);
    assert.equal(wb.Sheets['外来_運動器(通常)'], undefined);
    const ws = wb.Sheets['入院_運動器(通常)'];
    const row = findRowByValue(ws, 0, p.id, 3);
    assert.equal(cellVal(ws, row, 3), '11/01');
    assert.equal(String(cellVal(ws, row, 5)), '2');
  });
});

describe('summarySheet / yearlyTrendSheet: 日別集計', () => {
  test('単位・点数・早期加算が日別に分かれ、入院日の消炎は除外', () => {
    const reha = mixedRehaPatient();
    const analg = mixedAnalgesiaPatient();
    seedMixedMonth(reha, analg);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);

    const wb = window.XLSX.utils.book_new();
    writeExecutiveSummarySheet(wb, agg);
    const ws = wb.Sheets['レセプト収益サマリー'];
    const locoRows = [];
    const earlyRows = [];
    let analgesiaQty = null;
    for (let r = 0; r < 60; r += 1) {
      const label = String(cellVal(ws, r, 0));
      if (label === '運動器リハビリテーション(Ⅱ)') locoRows.push(Number(cellVal(ws, r, 1)));
      if (label.startsWith('早期加算(Ⅰ)')) earlyRows.push(Number(cellVal(ws, r, 1)));
      if (label.startsWith('消炎鎮痛等処置')) analgesiaQty = Number(cellVal(ws, r, 1));
    }
    assert.deepEqual(locoRows, [4, 4]);
    assert.equal(earlyRows[0], 2);
    assert.equal(analgesiaQty, 2);

    const trend = aggregateMonthTrendStats(agg);
    assert.equal(trend.in.LOCOMOTIVE.units, 4);
    assert.equal(trend.out.LOCOMOTIVE.units, 4);
    assert.equal(trend.early.units, 4);
    assert.equal(trend.early.points, 170);
    assert.equal(trend.out.ANALGESIA.count, 2);
  });

  test('透析除外と年間推移の列幅を維持する', () => {
    const onlyDialysis = aggregateMonthTrendStats({
      patientMap: {
        X1: {
          patient: { id: 'X1', category: 'OUTPATIENT', diseaseType: 'LOCOMOTIVE', hospitalizations: mixedHistory() },
          slots: [{ date: '2026-11-16', therapist: 'DIALYSIS', slotId: 'd1', units: 0, isDialysisReha: true }]
        }
      }
    });
    assert.equal(onlyDialysis.grandUnits, 0);

    const wb = window.XLSX.utils.book_new();
    writeYearlyTrendSheet(wb, 2026, 11);
    const cols = wb.Sheets[YEARLY_TREND_SHEET]['!cols'] || [];
    for (let c = 3; c <= 14; c += 1) {
      assert.ok((cols[c]?.wch || 0) >= 12, `D-O col ${c}`);
    }
    assert.ok((cols[15]?.wch || 0) >= 14, 'P列');
  });

  test('履歴未設定の既存外来患者は従来どおり外来集計', () => {
    const p = {
      id: 'P2B06',
      name: '既存外来',
      category: 'OUTPATIENT',
      diseaseType: 'LOCOMOTIVE',
      careInsuranceType: 'NONE',
      onsetDate: '2026-10-01',
      admissionDate: ''
    };
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const trend = aggregateMonthTrendStats(aggregateFromAppSchedule(YEAR, MONTH));
    assert.equal(trend.out.LOCOMOTIVE.units, 2);
    assert.equal(trend.in.LOCOMOTIVE.units, 0);
  });
});

describe('patientMonthlyListSheet: 入外混在の行分割', () => {
  test('混在患者は入院・外来セクションに分かれ、入退院期間が付く', () => {
    const reha = mixedRehaPatient();
    const analg = mixedAnalgesiaPatient();
    seedMixedMonth(reha, analg);
    const agg = aggregateFromAppSchedule(YEAR, MONTH);
    const wb = window.XLSX.utils.book_new();
    buildPatientMonthlyListSheet(wb, agg);
    const ws = wb.Sheets['実施患者一覧'];

    const hits = [];
    for (let r = 0; r < 80; r += 1) {
      if (String(cellVal(ws, r, 1)) === reha.id) hits.push(r);
    }
    assert.equal(hits.length, 2);
    hits.forEach((r) => {
      assert.match(String(cellVal(ws, r, 6)), /入退院 11\/11〜11\/20/);
    });

    let section = '';
    const sectionsForReha = [];
    for (let r = 0; r < 80; r += 1) {
      const a = String(cellVal(ws, r, 0));
      if (a.includes('入 院')) section = 'IN';
      if (a.includes('外 来')) section = 'OUT';
      if (a.includes('消炎鎮痛')) section = 'ANA';
      if (String(cellVal(ws, r, 1)) === reha.id) sectionsForReha.push(section);
      if (String(cellVal(ws, r, 1)) === analg.id) {
        assert.equal(section, 'ANA');
        assert.match(String(cellVal(ws, r, 6)), /入退院 11\/11〜11\/20/);
      }
    }
    assert.deepEqual(sectionsForReha, ['IN', 'OUT']);
  });

  test('履歴未設定の既存患者は1行のまま', () => {
    const p = legacyInpatient();
    seedPatients([p]);
    setScheduleSlot('2026-11-05', 'A', 'S1', { patientId: p.id, units: 2 });
    const wb = window.XLSX.utils.book_new();
    buildPatientMonthlyListSheet(wb, aggregateFromAppSchedule(YEAR, MONTH));
    const ws = wb.Sheets['実施患者一覧'];
    let count = 0;
    for (let r = 0; r < 60; r += 1) {
      if (String(cellVal(ws, r, 1)) === p.id) {
        count += 1;
        assert.equal(String(cellVal(ws, r, 6)).includes('入退院'), false);
      }
    }
    assert.equal(count, 1);
  });
});

describe('scheduleStore.getDailyStats: 消炎人数の日別判定', () => {
  test('混在患者の消炎人数が実施日の入院/外来で分かれる', () => {
    const analg = mixedAnalgesiaPatient();
    seedMixedMonth(null, analg);
    const d5 = getDailyStats('2026-11-05');
    const d11 = getDailyStats('2026-11-11');
    const d21 = getDailyStats('2026-11-21');
    assert.equal(d5.analgesia.outpatients, 1);
    assert.equal(d5.analgesia.inpatients, 0);
    assert.equal(d11.analgesia.inpatients, 1);
    assert.equal(d11.analgesia.outpatients, 0);
    assert.equal(d21.analgesia.outpatients, 1);
  });

  test('履歴未設定の既存入院患者は従来どおり入院人数', () => {
    const p = { ...legacyInpatient(), diseaseType: 'ANALGESIA', id: 'P2B07' };
    seedPatients([p]);
    addAnalgesiaPatient('2026-11-05', 'A1', p.id);
    const st = getDailyStats('2026-11-05');
    assert.equal(st.analgesia.inpatients, 1);
    assert.equal(st.analgesia.outpatients, 0);
  });
});
