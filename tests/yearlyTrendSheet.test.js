/**
 * 年間推移シート: 履歴確定月・ライブ集計・未来月空欄・透析除外・セル書き込み
 * Node.js 標準: node:test / node:assert/strict のみ
 */

import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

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

const { storageSet, storageRemoveByPrefix, storageMemoryHas, storagePurgeFromMemory } = await import('../js/core/storageAdapter.js');
const { ANNUAL_HISTORICAL_DATA_2026 } = await import('../js/fy2026_annual_historical_score_data.js');
const {
  buildCalendarYearStats,
  aggregateMonthTrendStats,
  writeYearlyTrendSheet
} = await import('../js/excel/sheets/yearlyTrendSheet.js');
const { loadYearOnDemand, loadMonthOnDemand } = await import('../js/store/archiveManager.js');
const { YEARLY_TREND_SHEET } = await import('../js/excel/sheetUtils.js');

const PID = 'YT001';
const NOW_DEC_2026 = new Date(2026, 11, 21);

function seedPatient() {
  storageSet('reha_patients_master', JSON.stringify([{
    id: PID,
    name: '年間推移テスト',
    category: 'OUTPATIENT',
    status: 'ACTIVE',
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'NONE',
    planStatus: 'NOT_YET',
    admissionDate: '',
    onsetDate: '2026-10-01',
    defaultUnits: 2
  }]));
}

function seedRehaDay(dateStr, units = 2) {
  storageSet(`reha_schedule_${dateStr}`, JSON.stringify({
    A: { am_1: { itemType: 'PATIENT', patientId: PID, units } },
    B: {},
    C: {},
    analgesia: {},
    dialysis: {}
  }));
}

beforeEach(() => {
  storageRemoveByPrefix('reha_schedule_');
  storageRemoveByPrefix('reha_patients_master');
  lsStore.clear();
});

describe('buildCalendarYearStats: 2026年1〜9月は履歴確定値', () => {
  test('1〜9月は historical かつ isBlank: false、総点数は確定値と一致', () => {
    const stats = buildCalendarYearStats(2026, NOW_DEC_2026);
    for (let month = 1; month <= 9; month += 1) {
      const st = stats[month - 1];
      assert.equal(st.source, 'historical', `${month}月は履歴`);
      assert.equal(st.isBlank, false, `${month}月は空欄ではない`);
      assert.equal(st.grandPoints, ANNUAL_HISTORICAL_DATA_2026.grandTotalPoints[month]);
    }
  });
});

describe('buildCalendarYearStats: 2026年10〜12月はライブ集計', () => {
  test('10・11・12月に実績があれば数値が入り isBlank: false', () => {
    seedPatient();
    seedRehaDay('2026-10-15', 2);
    seedRehaDay('2026-11-16', 2);
    seedRehaDay('2026-12-17', 2);

    const stats = buildCalendarYearStats(2026, NOW_DEC_2026);
    for (const month of [10, 11, 12]) {
      const st = stats[month - 1];
      assert.equal(st.source, 'live', `${month}月はライブ`);
      assert.equal(st.isBlank, false, `${month}月は空欄固定されない`);
      assert.ok(st.grandPoints > 0, `${month}月の総点数`);
      assert.ok(st.grandUnits > 0, `${month}月の単位`);
    }
  });
});

describe('buildCalendarYearStats: 未実績の未来月は空欄', () => {
  test('基準日より後で実績0の月は isBlank: true', () => {
    const stats = buildCalendarYearStats(2027, NOW_DEC_2026);
    for (let month = 1; month <= 12; month += 1) {
      const st = stats[month - 1];
      assert.equal(st.isBlank, true, `2027年${month}月は未来かつ実績なし`);
      assert.equal(st.source, 'blank');
    }
  });

  test('未来月でも実績があればライブ値を表示する', () => {
    seedPatient();
    seedRehaDay('2027-01-12', 2);
    const stats = buildCalendarYearStats(2027, NOW_DEC_2026);
    assert.equal(stats[0].isBlank, false);
    assert.equal(stats[0].source, 'live');
    assert.ok(stats[0].grandPoints > 0);
    assert.equal(stats[1].isBlank, true);
  });
});

describe('aggregateMonthTrendStats: 透析スロット除外', () => {
  test('isDialysisReha: true, units: 0 は通常リハ1単位として加算されない', () => {
    const onlyDialysis = aggregateMonthTrendStats({
      patientMap: {
        [PID]: {
          patient: {
            id: PID,
            category: 'OUTPATIENT',
            diseaseType: 'LOCOMOTIVE',
            careInsuranceType: 'NONE',
            onsetDate: '2026-10-01'
          },
          slots: [{
            date: '2026-11-16',
            therapist: 'DIALYSIS',
            slotId: 'd1',
            units: 0,
            isDialysisReha: true
          }]
        }
      }
    });
    assert.equal(onlyDialysis.grandUnits, 0);
    assert.equal(onlyDialysis.grandPoints, 0);
    assert.equal(onlyDialysis.out.LOCOMOTIVE.units, 0);

    const mixed = aggregateMonthTrendStats({
      patientMap: {
        [PID]: {
          patient: {
            id: PID,
            category: 'OUTPATIENT',
            diseaseType: 'LOCOMOTIVE',
            careInsuranceType: 'NONE',
            onsetDate: '2026-10-01'
          },
          slots: [
            { date: '2026-11-16', therapist: 'A', slotId: 'am_1', units: 2 },
            {
              date: '2026-11-16',
              therapist: 'DIALYSIS',
              slotId: 'd1',
              units: 0,
              isDialysisReha: true
            }
          ]
        }
      }
    });
    assert.equal(mixed.grandUnits, 2);
    assert.equal(mixed.out.LOCOMOTIVE.units, 2);
  });
});

describe('writeYearlyTrendSheet: 11月・12月セル書き込み', () => {
  test('N列（11月）・O列（12月）にライブ集計値が書き出される', () => {
    seedPatient();
    seedRehaDay('2026-10-15', 2);
    seedRehaDay('2026-11-16', 2);
    seedRehaDay('2026-12-17', 2);

    const wb = window.XLSX.utils.book_new();
    writeYearlyTrendSheet(wb, 2026, 10);
    const ws = wb.Sheets[YEARLY_TREND_SHEET];
    assert.ok(ws, '年間推移シートがある');

    // 運動器行（ヘッダー直後）: D=1月 … N=11月 O=12月
    const locoNov = ws.N4;
    const locoDec = ws.O4;
    assert.equal(locoNov?.t, 'n');
    assert.equal(locoDec?.t, 'n');
    assert.ok(Number(locoNov.v) > 0, '11月の運動器点数');
    assert.ok(Number(locoDec.v) > 0, '12月の運動器点数');

    const grandNov = ws.N8;
    const grandDec = ws.O8;
    assert.equal(grandNov?.t, 'n');
    assert.equal(grandDec?.t, 'n');
    assert.ok(Number(grandNov.v) > 0, '11月の請求総点数');
    assert.ok(Number(grandDec.v) > 0, '12月の請求総点数');
  });
});

describe('loadYearOnDemand: 年一括読込中は途中パージしない', () => {
  test('アクティブ窓外の1月キーが12月ロード後もメモリに残る', async () => {
    const janKey = 'reha_schedule_2020-01-15';
    const decKey = 'reha_schedule_2020-12-15';
    storageSet(janKey, JSON.stringify({ A: {}, B: {}, C: {}, analgesia: {}, dialysis: {} }));
    storageSet(decKey, JSON.stringify({ A: {}, B: {}, C: {}, analgesia: {}, dialysis: {} }));

    await loadYearOnDemand(2020);
    assert.equal(storageMemoryHas(janKey), true);
    assert.equal(storageMemoryHas(decKey), true);

    storagePurgeFromMemory(janKey);
    await loadMonthOnDemand(2020, 1);
    await loadMonthOnDemand(2020, 2);
    assert.equal(storageMemoryHas(janKey), false, '通常の月切替では窓外の前月をパージする');
  });
});

function assertNumberCellDisplayStyle(cell, label) {
  assert.ok(cell, `${label} セルがある`);
  assert.equal(cell.s?.alignment?.shrinkToFit, true, `${label} shrinkToFit`);
  assert.notEqual(cell.s?.alignment?.wrapText, true, `${label} wrapText は無効`);
}

describe('writeYearlyTrendSheet: ### 防止（列幅・縮小表示）', () => {
  test('運動器・総点数の月別／年間合計セルに shrinkToFit があり wrapText ではない', () => {
    seedPatient();
    seedRehaDay('2026-10-15', 2);
    seedRehaDay('2026-11-16', 2);
    seedRehaDay('2026-12-17', 2);

    const wb = window.XLSX.utils.book_new();
    writeYearlyTrendSheet(wb, 2026, 12);
    const ws = wb.Sheets[YEARLY_TREND_SHEET];

    // 行4=運動器, 行8=請求総点数。D=1月, I=6月, N=11月, O=12月, P=年間合計
    for (const addr of ['D4', 'I4', 'N4', 'O4', 'P4', 'D8', 'I8', 'N8', 'O8', 'P8']) {
      assertNumberCellDisplayStyle(ws[addr], addr);
    }
    assert.equal(ws.D4.v, ANNUAL_HISTORICAL_DATA_2026.diseaseTotals.locomotive.units[1]);
    assert.equal(ws.D8.v, ANNUAL_HISTORICAL_DATA_2026.grandTotalPoints[1]);
    assert.ok(Number(ws.P4.f) || String(ws.P4.f).startsWith('SUM('));
  });

  test('月別列と年間合計列は6〜7桁カンマ数値が収まる幅である', () => {
    const wb = window.XLSX.utils.book_new();
    writeYearlyTrendSheet(wb, 2026, 12);
    const ws = wb.Sheets[YEARLY_TREND_SHEET];
    const cols = ws['!cols'] || [];
    for (let c = 3; c <= 14; c += 1) {
      assert.ok((cols[c]?.wch || 0) >= 11, `月列 index ${c} の幅`);
    }
    assert.ok((cols[15]?.wch || 0) >= 13, '年間合計列の幅');
  });

  test('実xlsxの列幅が書き出され、数値表示に十分な幅がある', () => {
    const bundlePath = join(dirname(fileURLToPath(import.meta.url)), '../js/vendor/xlsx.bundle.js');
    const sandbox = {
      console,
      Uint8Array,
      ArrayBuffer,
      Buffer,
      setTimeout,
      clearTimeout
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(bundlePath, 'utf8'), sandbox);
    const RealXLSX = sandbox.XLSX || sandbox.window.XLSX;
    assert.ok(RealXLSX?.write, 'vendor xlsx をブラウザ相当で読み込める');
    const mockXlsx = window.XLSX;
    const tmpDir = mkdtempSync(join(tmpdir(), 'yearly-trend-'));
    const xlsxPath = join(tmpDir, 'yearly-trend.xlsx');
    try {
      window.XLSX = RealXLSX;
      const wb = RealXLSX.utils.book_new();
      writeYearlyTrendSheet(wb, 2026, 12);
      const out = RealXLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });
      writeFileSync(xlsxPath, Buffer.from(out));

      const sheetXml = execFileSync('unzip', ['-p', xlsxPath, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' });
      const stylesXml = execFileSync('unzip', ['-p', xlsxPath, 'xl/styles.xml'], { encoding: 'utf8' });

      const colWidths = [...sheetXml.matchAll(/<col\b[^>]*\bmin="(\d+)"[^>]*\bmax="(\d+)"[^>]*\bwidth="([\d.]+)"/g)];
      assert.ok(colWidths.length > 0, '列幅定義がある');
      const widthByCol = {};
      for (const m of colWidths) {
        const min = Number(m[1]);
        const max = Number(m[2]);
        const width = Number(m[3]);
        for (let c = min; c <= max; c += 1) widthByCol[c] = width;
      }
      // Excel列番号は1始まり。D=4 … O=15 が月、P=16 が年間合計
      for (let c = 4; c <= 15; c += 1) {
        assert.ok((widthByCol[c] || 0) >= 11, `xlsx 月列 ${c} width=${widthByCol[c]}`);
      }
      assert.ok((widthByCol[16] || 0) >= 13, `xlsx 年間合計列 width=${widthByCol[16]}`);

      // 同梱 xlsx-js-style 1.2.0 は alignment.shrinkToFit を styles.xml へ出力しない
      assert.equal(stylesXml.includes('shrinkToFit'), false);
      assert.ok(stylesXml.includes('wrapText'), 'ラベル用 wrapText は出力される');
    } finally {
      window.XLSX = mockXlsx;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
