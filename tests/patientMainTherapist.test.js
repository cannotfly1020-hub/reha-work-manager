/**
 * 患者台帳の主担当セラピスト（mainTherapistId）正規化・保存テスト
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

const { storageSet, storageRemoveByPrefix } = await import('../js/core/storageAdapter.js');
const {
  upsertPatient,
  getPatientById,
  getAllPatients,
  normalizeMainTherapistId,
  resolveMainTherapistIdFromPatient
} = await import('../js/store/patientStore.js');

beforeEach(() => {
  storageRemoveByPrefix('reha_patients_master');
  storageSet('reha_patients_master', JSON.stringify([]));
});

describe('normalizeMainTherapistId / resolveMainTherapistIdFromPatient', () => {
  test('NONE / ANALGESIA / 空白は空文字', () => {
    assert.equal(normalizeMainTherapistId('NONE'), '');
    assert.equal(normalizeMainTherapistId('ANALGESIA'), '');
    assert.equal(normalizeMainTherapistId('  '), '');
    assert.equal(normalizeMainTherapistId('T1'), 'T1');
  });

  test('旧キーから mainTherapistId を解決', () => {
    assert.equal(resolveMainTherapistIdFromPatient({ assignedTherapistId: 'A' }), 'A');
    assert.equal(resolveMainTherapistIdFromPatient({ primaryTherapistId: 'B', therapistId: 'C' }), 'B');
    assert.equal(resolveMainTherapistIdFromPatient({ therapistId: 'D' }), 'D');
    assert.equal(resolveMainTherapistIdFromPatient({ mainTherapistId: 'M', assignedTherapistId: 'A' }), 'M');
  });
});

describe('upsertPatient mainTherapistId', () => {
  test('mainTherapistId を保存・再読込できる', () => {
    const res = upsertPatient({
      id: 'P-MT-1',
      name: '担当テスト',
      careInsuranceType: 'NONE',
      diseaseType: 'LOCOMOTIVE',
      mainTherapistId: 'A'
    });
    assert.equal(res.success, true);
    assert.equal(getPatientById('P-MT-1').mainTherapistId, 'A');
  });

  test('旧キー assignedTherapistId 等から mainTherapistId へ正規化して保存', () => {
    upsertPatient({
      id: 'P-MT-2',
      name: '旧キー患者',
      assignedTherapistId: 'B'
    });
    assert.equal(getPatientById('P-MT-2').mainTherapistId, 'B');

    upsertPatient({
      id: 'P-MT-3',
      name: '旧キー2',
      primaryTherapistId: 'C',
      therapistId: 'Z'
    });
    assert.equal(getPatientById('P-MT-3').mainTherapistId, 'C');
  });

  test('NONE / ANALGESIA は未設定（空）として保存', () => {
    upsertPatient({ id: 'P-MT-4', name: '除外', mainTherapistId: 'NONE' });
    assert.equal(getPatientById('P-MT-4').mainTherapistId, '');
    upsertPatient({ id: 'P-MT-5', name: '除外2', therapistId: 'ANALGESIA' });
    assert.equal(getPatientById('P-MT-5').mainTherapistId, '');
  });

  test('再保存でも mainTherapistId が維持される', () => {
    upsertPatient({ id: 'P-MT-6', name: '維持', mainTherapistId: 'A' });
    upsertPatient({ id: 'P-MT-6', name: '維持・更新', mainTherapistId: 'A', notes: 'x' });
    assert.equal(getPatientById('P-MT-6').mainTherapistId, 'A');
    assert.equal(getPatientById('P-MT-6').notes, 'x');
  });

  test('明示的に空文字で未設定へクリアできる', () => {
    upsertPatient({ id: 'P-MT-7', name: 'クリア', mainTherapistId: 'A' });
    upsertPatient({ id: 'P-MT-7', name: 'クリア', mainTherapistId: '' });
    assert.equal(getPatientById('P-MT-7').mainTherapistId, '');
  });

  test('getAllPatients は旧キーのみのデータに mainTherapistId を補完する', () => {
    storageSet('reha_patients_master', JSON.stringify([
      {
        id: 'P-OLD',
        name: '旧データ',
        status: 'ACTIVE',
        diseaseType: 'LOCOMOTIVE',
        careInsuranceType: 'NONE',
        assignedTherapistId: 'B',
        defaultUnits: 3
      }
    ]));
    const p = getAllPatients(true).find((x) => x.id === 'P-OLD');
    assert.ok(p);
    assert.equal(p.mainTherapistId, 'B');
  });
});
