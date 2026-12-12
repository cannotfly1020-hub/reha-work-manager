/**
 * 週間予約受付簿（午前・午後）の患者ID印字と氏名フル出力
 * Node.js 標準: node:test / node:assert/strict のみ
 *
 * 実行: npm test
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

/** @type {string} */
let printedHtml = '';
globalThis.window = {
  open() {
    printedHtml = '';
    return {
      document: {
        write(chunk) { printedHtml += String(chunk); },
        close() {}
      }
    };
  }
};

const { storageSet } = await import('../js/core/storageAdapter.js');
const { printWeeklyReceptionBook } = await import('../js/print/printWeeklyReceptionBook.js');

const WEEK_MONDAY = new Date(2026, 11, 7); // 2026-12-07 月
const SLOT_DATE = '2026-12-07';

function appointment(id, patientId, startTime) {
  return {
    id,
    date: SLOT_DATE,
    startTime,
    durationMinutes: 20,
    patientId,
    therapistId: 'A',
    treatmentType: 'INDIVIDUAL',
    status: 'CONFIRMED',
    notes: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z'
  };
}

function seedAndPrint(patients, appointments) {
  storageSet('reha_patients_master', JSON.stringify(patients));
  const map = Object.create(null);
  appointments.forEach((apt) => { map[apt.id] = apt; });
  storageSet('reha_outpatient_appointments', JSON.stringify(map));
  printedHtml = '';
  printWeeklyReceptionBook(WEEK_MONDAY);
  return printedHtml;
}

beforeEach(() => {
  printedHtml = '';
});

describe('printWeeklyReceptionBook 患者ID印字', () => {
  test('マスタにある予約は ID とフルネームの両方を出す', () => {
    const html = seedAndPrint(
      [{ id: 'P001', name: '山田 太郎', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE' }],
      [appointment('apt-p001', 'P001', '09:00')]
    );

    assert.match(html, /class="patient-id-tag">ID:P001</);
    assert.match(html, /class="name-text">山田 太郎 様</);
    assert.match(html, /white-space:\s*normal/);
    assert.match(html, /word-break:\s*break-word/);
    assert.match(html, /overflow-wrap:\s*anywhere/);
    assert.doesNotMatch(html, /text-overflow:\s*ellipsis/);
    assert.doesNotMatch(html, /\.name-text\s*\{[^}]*white-space:\s*nowrap/);
  });

  test('マスタに無い予約は ID タグを出さず、氏名欄のフォールバックだけにする', () => {
    const html = seedAndPrint(
      [{ id: 'P001', name: '山田 太郎', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE' }],
      [
        appointment('apt-p001', 'P001', '09:00'),
        appointment('apt-ghost', 'GHOST1', '09:20')
      ]
    );

    assert.match(html, /class="patient-id-tag">ID:P001</);
    assert.match(html, /GHOST1 様/);
    assert.doesNotMatch(html, /ID:GHOST1/);
    assert.equal((html.match(/class="patient-id-tag"/g) || []).length, 1);
  });

  test('同一時間帯の2名は is-multi になり、全員のIDとフルネームを省略しない', () => {
    const html = seedAndPrint(
      [
        { id: 'P001', name: '山田 太郎', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE' },
        { id: 'P002', name: '佐藤 花子', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE' }
      ],
      [
        appointment('apt-p001', 'P001', '09:00'),
        appointment('apt-p002', 'P002', '09:00')
      ]
    );

    assert.match(html, /slot-patients-container is-multi/);
    assert.match(html, /ID:P001/);
    assert.match(html, /山田 太郎 様/);
    assert.match(html, /ID:P002/);
    assert.match(html, /佐藤 花子 様/);
    assert.equal((html.match(/class="patient-id-tag"/g) || []).length, 2);
    assert.doesNotMatch(html, /text-overflow:\s*ellipsis/);
    assert.doesNotMatch(html, /山田 太[^郎]/);
    assert.doesNotMatch(html, /佐藤 花[^子]/);
  });
});
