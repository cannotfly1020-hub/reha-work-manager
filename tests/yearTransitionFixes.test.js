/**
 * 年またぎ関連の修正: 年報の一括読込・退院数、IDB読込失敗、月末満了、予約カレンダーの月移動
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// localStorage ミラーが使えない環境
globalThis.localStorage = {
  getItem() { return null; },
  setItem() { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; },
  removeItem() {},
  clear() {},
  key() { return null; },
  get length() { return 0; }
};

const db = new Map();
let failPrefix = '';
const idb = {
  objectStoreNames: { contains: () => true },
  transaction() {
    const tx = {};
    const later = (fn) => queueMicrotask(fn);
    const store = {
      getAll() {
        const r = { result: [...db].map(([key, value]) => ({ key, value })) };
        later(() => r.onsuccess());
        return r;
      },
      get(key) {
        const r = { result: db.has(key) ? { key, value: db.get(key) } : undefined, error: new Error('idb read failed') };
        later(() => (failPrefix && key.startsWith(failPrefix) ? r.onerror() : r.onsuccess()));
        return r;
      },
      put(o) { db.set(o.key, o.value); later(() => tx.oncomplete?.()); },
      delete(key) { db.delete(key); later(() => tx.oncomplete?.()); }
    };
    tx.objectStore = () => store;
    return tx;
  }
};
globalThis.indexedDB = {
  open() {
    const r = { result: idb };
    queueMicrotask(() => r.onsuccess());
    return r;
  }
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
      encode_range: (s, e) => `${encodeCell(s)}:${encodeCell(e)}`,
      book_new: () => ({ SheetNames: [], Sheets: {} }),
      book_append_sheet(wb, ws, name) { wb.SheetNames.push(name); wb.Sheets[name] = ws; }
    }
  }
};

const storage = await import('../js/core/storageAdapter.js');
const archive = await import('../js/store/archiveManager.js');
archive.registerArchiveHydrationFilter();
db.set('reha_patients_master', '[]');
await storage.initStorage();

const { REHA_RULES } = await import('../js/config/rules.js');
const { addDays, checkMonth13UnitsViolation, evaluateMonth13Placement } = await import('../js/core/deadlineCalc.js');
const { formatDateYMD } = await import('../js/core/dateUtils.js');
const { computeAnnualStats, listFiscalYearMonths, countRehabDischargesWithFiscalReha } = await import('../js/core/annualStats.js');
const { aggregateFromAppSchedule } = await import('../js/store/scheduleStore.js');
const { writeIndividualRehaSheets } = await import('../js/excel/sheets/individualRehaSheet.js');
const { buildPatientMonthlyListSheet } = await import('../js/excel/sheets/patientMonthlyListSheet.js');
const { buildCalendarYearStats } = await import('../js/excel/sheets/yearlyTrendSheet.js');
const { shiftCalendarMonth } = await import('../js/views/appointmentCalendarView.js');

const onsetFor = (limit) => addDays(limit, -(REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.days - 1));

function patient(overrides = {}) {
  return {
    id: 'YX01', name: '年越太郎', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'NONE', onsetDate: '2026-01-01', admissionDate: '', planStatus: 'NOT_YET',
    ...overrides
  };
}

const seedPatients = (list) => storage.storageSet('reha_patients_master', JSON.stringify(list));

function seedDay(dateStr, { cold = false, units = 2, id = 'YX01' } = {}) {
  const key = `reha_schedule_${dateStr}`;
  storage.storageSet(key, JSON.stringify({
    A: { am_1: { itemType: 'PATIENT', patientId: id, units } }, B: {}, C: {}, analgesia: {}, dialysis: {}
  }));
  if (cold) storage.storagePurgeFromMemory(key);
}

function sheetValues(ws) {
  return Object.entries(ws || {}).filter(([k]) => k[0] !== '!').map(([, c]) => String(c?.v ?? ''));
}

async function withNow(date, fn) {
  const RealDate = globalThis.Date;
  const now = date.getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  };
  try { return await fn(); } finally { globalThis.Date = RealDate; }
}

beforeEach(() => {
  failPrefix = '';
  storage.storageRemoveByPrefix('reha_schedule_');
  seedPatients([]);
});

describe('annualStats', () => {
  test('ミラーなしでも年度の過去月を破棄せずに集計する', async () => {
    await withNow(new Date(2027, 11, 20), async () => {
      seedPatients([patient()]);
      for (const m of listFiscalYearMonths(2026)) seedDay(`${m.key}-10`, { cold: true });
      const stats = await computeAnnualStats(2026);
      assert.deepEqual(stats.months.map((m) => m.totalUnits), Array(12).fill(2));
      assert.deepEqual(stats.failedLoadMonths, []);
    });
  });

  test('読込に失敗した年月を返す', async () => {
    await withNow(new Date(2027, 11, 20), async () => {
      seedPatients([patient()]);
      seedDay('2026-05-10', { cold: true });
      failPrefix = 'reha_schedule_2026-05-';
      const stats = await computeAnnualStats(2026);
      assert.deepEqual(stats.failedLoadMonths, ['2026-05']);
      assert.equal(stats.months.length, 12);
    });
  });

  test('履歴あり患者は履歴の退院月だけを数え、別月の exitDate を無視する', () => {
    const p = patient({
      exitDate: '2026-12-25',
      plannedDischargeDate: '2026-12-20',
      hospitalizations: [{ id: 'h1', admissionDate: '2026-12-20', dischargeDate: '2027-01-10' }]
    });
    const planned = patient({
      id: 'YX02', plannedDischargeDate: '2026-12-28',
      hospitalizations: [{ id: 'h2', admissionDate: '2026-12-20', dischargeDate: '' }]
    });
    const ids = new Set(['YX01', 'YX02']);
    assert.equal(countRehabDischargesWithFiscalReha(2026, 12, ids, [p, planned]), 0);
    assert.equal(countRehabDischargesWithFiscalReha(2027, 1, ids, [p, planned]), 1);
  });

  test('履歴のない既存入院患者は exitDate で数える', () => {
    const legacy = patient({ category: 'INPATIENT', exitDate: '2026-12-25' });
    const empty = patient({ id: 'YX02', category: 'INPATIENT', hospitalizations: [], exitDate: '2026-12-26' });
    const ids = new Set(['YX01', 'YX02']);
    assert.equal(countRehabDischargesWithFiscalReha(2026, 12, ids, [legacy, empty]), 2);
    assert.equal(countRehabDischargesWithFiscalReha(2027, 1, ids, [legacy, empty]), 0);
  });
});

describe('IDB読込失敗と年間推移の警告', () => {
  test('失敗したキーを通知し、その月を常駐扱いにせず次回再試行する', async () => {
    seedPatients([patient()]);
    seedDay('2020-03-10', { cold: true });
    failPrefix = 'reha_schedule_2020-03-10';

    const failed = [];
    const loaded = await storage.storageHydrateKeys(['reha_schedule_2020-03-10'], { onError: (k) => failed.push(k) });
    assert.equal(loaded, 0);
    assert.deepEqual(failed, ['reha_schedule_2020-03-10']);

    await assert.rejects(archive.loadMonthOnDemand(2020, 3), (e) => e.failedMonth === '2020-03');
    assert.equal(archive.getArchiveStats().onDemandMonths.includes('2020-03'), false);
    assert.equal(archive.isMonthScheduleResident(2020, 3), false);

    const batch = await archive.loadYearOnDemand(2020);
    assert.deepEqual(batch.failedMonths, ['2020-03']);
    const warnings = [];
    buildCalendarYearStats(2020, new Date(2021, 0, 1), warnings);
    assert.deepEqual(warnings.map((w) => w.yearMonth), ['2020-03']);

    failPrefix = '';
    await archive.loadMonthOnDemand(2020, 3);
    assert.equal(archive.isMonthScheduleResident(2020, 3), true);
    assert.equal(storage.storageMemoryHas('reha_schedule_2020-03-10'), true);
  });

  test('集計例外を警告リストへ記録して残りの月を続ける', () => {
    const original = Date.prototype.getDate;
    const warnings = [];
    let stats;
    Date.prototype.getDate = function getDate() {
      if (this.getFullYear() === 2027 && this.getMonth() === 2 && original.call(this) === 31) {
        throw new Error('boom');
      }
      return original.call(this);
    };
    try {
      stats = buildCalendarYearStats(2027, new Date(2027, 11, 1), warnings);
    } finally {
      Date.prototype.getDate = original;
    }
    assert.equal(stats.length, 12);
    assert.deepEqual(warnings, [{ yearMonth: '2027-03', message: 'boom' }]);
  });
});

describe('月末満了の受付Excel', () => {
  function render(limit, extra = {}) {
    seedPatients([patient({ careInsuranceType: 'CARE', onsetDate: onsetFor(limit), ...extra })]);
    seedDay('2026-12-10');
    seedDay('2026-12-20');
    const agg = aggregateFromAppSchedule(2026, 12);
    const wb = window.XLSX.utils.book_new();
    writeIndividualRehaSheets(wb, agg);
    buildPatientMonthlyListSheet(wb, agg);
    return {
      names: wb.SheetNames,
      normal: sheetValues(wb.Sheets['外来_運動器(通常)']),
      reduced: sheetValues(wb.Sheets['外来_運動器(減算)']),
      list: sheetValues(wb.Sheets['実施患者一覧']).join('\n')
    };
  }

  test('12/31満了は通常のみで、空の減算行と翌月開始の切替表記を出さない', () => {
    for (const extra of [{}, { force13Limit: true }]) {
      const r = render('2026-12-31', extra);
      assert.ok(r.normal.includes('YX01'));
      assert.equal(r.names.includes('外来_運動器(減算)'), false);
      assert.doesNotMatch(r.list, /1\/1〜維持期減算/);
    }
    assert.match(render('2026-12-31').list, /通常算定/);
  });

  test('12/15満了は従来どおり日割りする', () => {
    const r = render('2026-12-15');
    assert.ok(r.normal.includes('YX01'));
    assert.ok(r.reduced.some((v) => v.includes('12/16〜維持')));
    assert.match(r.list, /12\/16〜維持期減算/);
  });

  test('11/30満了は当月全日減算する', () => {
    const r = render('2026-11-30');
    assert.equal(r.names.includes('外来_運動器(通常)'), false);
    assert.ok(r.reduced.includes('YX01'));
    assert.match(r.list, /維持期減算 \(/);
  });
});

describe('年またぎの操作', () => {
  test('予約カレンダーの月移動で2月を飛ばさない', () => {
    assert.equal(formatDateYMD(shiftCalendarMonth(new Date(2027, 0, 31), 1)), '2027-02-01');
    assert.equal(formatDateYMD(shiftCalendarMonth(new Date(2027, 2, 31), -1)), '2027-02-01');
    assert.equal(formatDateYMD(shiftCalendarMonth(new Date(2026, 11, 31), 1)), '2027-01-01');
    assert.equal(formatDateYMD(shiftCalendarMonth(new Date(2027, 0, 1), -1)), '2026-12-01');
  });

  test('2026-12-31満了の月13単位は2027年1月全日が対象', () => {
    const p = patient({ onsetDate: onsetFor('2026-12-31') });
    const v = checkMonth13UnitsViolation(p, 2027, 1, { 1: 2, 31: 2 });
    assert.equal(v.reason, 'EXPIRED_BEFORE_MONTH');
    assert.equal(v.windowStart, '2027-01-01');
    assert.equal(v.windowEnd, '2027-01-31');
    assert.equal(v.applicableUnits, 4);
    const r = evaluateMonth13Placement(p, {
      year: 2027, month: 1, targetDateStr: '2027-01-01', newUnits: 1, dailyUnitsMap: { 31: 13 }
    });
    assert.equal(r.allowed, false);
  });
});
