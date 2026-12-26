/**
 * 入退院履歴ヘルパーと patientStore 保存の単体テスト
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeHospitalizations,
  validateHospitalizations,
  getCategoryOnDate,
  isInpatientOnDate,
  getHospitalizationOnDate,
  getEarlyBonusBaseDateOnDate,
  getHospitalizationsInMonth,
  getAdmissionsAndDischargesOnDate
} from '../js/core/hospitalizationUtils.js';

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
const { upsertPatient, getPatientById, getAllPatients } = await import('../js/store/patientStore.js');

beforeEach(() => {
  storageRemoveByPrefix('reha_patients_master');
  storageSet('reha_patients_master', JSON.stringify([]));
});

describe('normalizeHospitalizations', () => {
  test('配列以外は空配列', () => {
    assert.deepEqual(normalizeHospitalizations(null), []);
    assert.deepEqual(normalizeHospitalizations({}), []);
    assert.deepEqual(normalizeHospitalizations('x'), []);
  });

  test('不正日付・入院日空を除外し、スキーマへ正規化する', () => {
    const list = normalizeHospitalizations([
      { admissionDate: '', dischargeDate: '2026-11-20' },
      { admissionDate: '2026-13-01', dischargeDate: '' },
      { admissionDate: '2026-02-31', dischargeDate: '' },
      {
        id: 'HOSP-1',
        admissionDate: '2026/11/11',
        dischargeDate: '2026-11-20',
        priorAdmissionDate: '2026-11-01',
        note: '  転院  '
      },
      { admissionDate: '2026-11-21', dischargeDate: 'not-a-date' }
    ]);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      id: 'HOSP-1',
      admissionDate: '2026-11-11',
      dischargeDate: '2026-11-20',
      priorAdmissionDate: '2026-11-01',
      note: '転院'
    });
  });

  test('id 欠損は空文字で安全に扱う', () => {
    const list = normalizeHospitalizations([
      { admissionDate: '2026-11-11', dischargeDate: '2026-11-20' }
    ]);
    assert.equal(list[0].id, '');
  });

  test('入院日昇順、同日は退院日昇順、未退院は末尾', () => {
    const list = normalizeHospitalizations([
      { id: 'C', admissionDate: '2026-11-11', dischargeDate: '' },
      { id: 'B', admissionDate: '2026-11-11', dischargeDate: '2026-11-20' },
      { id: 'A', admissionDate: '2026-10-01', dischargeDate: '2026-10-05' },
      { id: 'D', admissionDate: '2026-11-11', dischargeDate: '2026-11-15' }
    ]);
    assert.deepEqual(list.map((h) => h.id), ['A', 'D', 'B', 'C']);
  });
});

describe('validateHospitalizations', () => {
  test('退院日 < 入院日はエラー', () => {
    const res = validateHospitalizations([
      { admissionDate: '2026-11-20', dischargeDate: '2026-11-11' }
    ]);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('退院日が入院日より前')));
  });

  test('入院日欠落・不正、退院日不正はエラー', () => {
    const missing = validateHospitalizations([{ admissionDate: '', dischargeDate: '' }]);
    assert.equal(missing.valid, false);
    const badAdm = validateHospitalizations([{ admissionDate: '2026-02-31' }]);
    assert.equal(badAdm.valid, false);
    const badDis = validateHospitalizations([{ admissionDate: '2026-11-11', dischargeDate: '2026-99-01' }]);
    assert.equal(badDis.valid, false);
  });

  test('期間重複・同日退院と再入院・未退院2件は警告', () => {
    const overlap = validateHospitalizations([
      { admissionDate: '2026-11-01', dischargeDate: '2026-11-20' },
      { admissionDate: '2026-11-20', dischargeDate: '2026-11-25' }
    ]);
    assert.equal(overlap.valid, true);
    assert.ok(overlap.warnings.some((w) => w.includes('重複')));

    const twoOpen = validateHospitalizations([
      { admissionDate: '2026-10-01', dischargeDate: '' },
      { admissionDate: '2026-11-01', dischargeDate: '' }
    ]);
    assert.equal(twoOpen.valid, true);
    assert.ok(twoOpen.warnings.some((w) => w.includes('未退院')));
  });
});

describe('getCategoryOnDate / isInpatientOnDate', () => {
  const mixed = {
    category: 'OUTPATIENT',
    hospitalizations: [
      { admissionDate: '2026-11-11', dischargeDate: '2026-11-20' }
    ]
  };

  test('同一月: 1-10日外来、11-20日入院（両端含む）、21日以降再外来', () => {
    assert.equal(getCategoryOnDate(mixed, '2026-11-01'), 'OUTPATIENT');
    assert.equal(getCategoryOnDate(mixed, '2026-11-10'), 'OUTPATIENT');
    assert.equal(getCategoryOnDate(mixed, '2026-11-11'), 'INPATIENT');
    assert.equal(getCategoryOnDate(mixed, '2026-11-20'), 'INPATIENT');
    assert.equal(getCategoryOnDate(mixed, '2026-11-21'), 'OUTPATIENT');
    assert.equal(isInpatientOnDate(mixed, '2026-11-11'), true);
    assert.equal(isInpatientOnDate(mixed, '2026-11-21'), false);
  });

  test('複数回の入退院と未退院（空 dischargeDate）', () => {
    const p = {
      category: 'INPATIENT',
      hospitalizations: [
        { admissionDate: '2026-09-01', dischargeDate: '2026-09-10' },
        { admissionDate: '2026-10-05', dischargeDate: '2026-10-08' },
        { admissionDate: '2026-11-15', dischargeDate: '' }
      ]
    };
    assert.equal(getCategoryOnDate(p, '2026-09-01'), 'INPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-09-10'), 'INPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-09-11'), 'OUTPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-10-05'), 'INPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-11-14'), 'OUTPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-11-15'), 'INPATIENT');
    assert.equal(getCategoryOnDate(p, '2026-12-31'), 'INPATIENT');
  });

  test('patient 無しは OUTPATIENT', () => {
    assert.equal(getCategoryOnDate(null, '2026-11-11'), 'OUTPATIENT');
  });

  test('dateStr 不正・空は既存 category 判定', () => {
    assert.equal(getCategoryOnDate({ category: 'INPATIENT' }, ''), 'INPATIENT');
    assert.equal(getCategoryOnDate({ category: 'OUTPATIENT' }, 'bad'), 'OUTPATIENT');
  });

  test('後方互換: hospitalizations 未設定・空配列は category で判定', () => {
    assert.equal(getCategoryOnDate({ category: 'INPATIENT' }, '2026-11-11'), 'INPATIENT');
    assert.equal(getCategoryOnDate({ category: 'OUTPATIENT' }, '2026-11-11'), 'OUTPATIENT');
    assert.equal(getCategoryOnDate({ category: 'INPATIENT', hospitalizations: [] }, '2026-11-01'), 'INPATIENT');
    assert.equal(getCategoryOnDate({ category: 'OUTPATIENT', hospitalizations: [] }, '2026-11-01'), 'OUTPATIENT');
  });
});

describe('getHospitalizationOnDate / getEarlyBonusBaseDateOnDate', () => {
  test('重複時は入院日が新しい方', () => {
    const p = {
      category: 'INPATIENT',
      hospitalizations: [
        { id: 'OLD', admissionDate: '2026-11-01', dischargeDate: '2026-11-20' },
        { id: 'NEW', admissionDate: '2026-11-15', dischargeDate: '2026-11-25' }
      ]
    };
    assert.equal(getHospitalizationOnDate(p, '2026-11-16').id, 'NEW');
  });

  test('履歴なしの既存入院患者は互換オブジェクト', () => {
    const p = {
      category: 'INPATIENT',
      admissionDate: '2026-11-11',
      priorAdmissionDate: '2026-11-01'
    };
    const h = getHospitalizationOnDate(p, '2026-11-12');
    assert.equal(h.isLegacyFallback, true);
    assert.equal(h.admissionDate, '2026-11-11');
    assert.equal(getHospitalizationOnDate(p, '2026-11-10'), null);
  });

  test('外来は空、入院中は priorAdmissionDate || admissionDate', () => {
    const p = {
      category: 'OUTPATIENT',
      hospitalizations: [
        {
          admissionDate: '2026-11-11',
          dischargeDate: '2026-11-20',
          priorAdmissionDate: '2026-11-01'
        }
      ]
    };
    assert.equal(getEarlyBonusBaseDateOnDate(p, '2026-11-10'), '');
    assert.equal(getEarlyBonusBaseDateOnDate(p, '2026-11-11'), '2026-11-01');
    assert.equal(getEarlyBonusBaseDateOnDate(p, '2026-11-21'), '');

    const noPrior = {
      category: 'OUTPATIENT',
      hospitalizations: [
        { admissionDate: '2026-11-11', dischargeDate: '2026-11-20', priorAdmissionDate: '' }
      ]
    };
    assert.equal(getEarlyBonusBaseDateOnDate(noPrior, '2026-11-15'), '2026-11-11');
  });
});

describe('getHospitalizationsInMonth / getAdmissionsAndDischargesOnDate', () => {
  test('月またぎ期間を含めて返す', () => {
    const p = {
      category: 'OUTPATIENT',
      hospitalizations: [
        { id: 'A', admissionDate: '2026-10-20', dischargeDate: '2026-11-05' },
        { id: 'B', admissionDate: '2026-11-11', dischargeDate: '2026-11-20' },
        { id: 'C', admissionDate: '2026-12-01', dischargeDate: '2026-12-03' }
      ]
    };
    const nov = getHospitalizationsInMonth(p, 2026, 11);
    assert.deepEqual(nov.map((h) => h.id), ['A', 'B']);
  });

  test('未退院は月末以降も当該月に重なる', () => {
    const p = {
      category: 'INPATIENT',
      hospitalizations: [
        { id: 'OPEN', admissionDate: '2026-10-01', dischargeDate: '' }
      ]
    };
    assert.equal(getHospitalizationsInMonth(p, 2026, 11).length, 1);
  });

  test('入院日・退院日フラグ', () => {
    const p = {
      category: 'OUTPATIENT',
      hospitalizations: [
        { admissionDate: '2026-11-11', dischargeDate: '2026-11-20' }
      ]
    };
    const adm = getAdmissionsAndDischargesOnDate(p, '2026-11-11');
    assert.equal(adm.isAdmissionDay, true);
    assert.equal(adm.isDischargeDay, false);
    const dis = getAdmissionsAndDischargesOnDate(p, '2026-11-20');
    assert.equal(dis.isAdmissionDay, false);
    assert.equal(dis.isDischargeDay, true);
    const mid = getAdmissionsAndDischargesOnDate(p, '2026-11-15');
    assert.equal(mid.isAdmissionDay, false);
    assert.equal(mid.isDischargeDay, false);
  });

  test('履歴未設定の既存入院患者は admissionDate だけ互換反映', () => {
    const p = { category: 'INPATIENT', admissionDate: '2026-11-11' };
    const hit = getAdmissionsAndDischargesOnDate(p, '2026-11-11');
    assert.equal(hit.isAdmissionDay, true);
    assert.equal(hit.isDischargeDay, false);
    assert.equal(hit.admissions[0].isLegacyFallback, true);
    const miss = getAdmissionsAndDischargesOnDate(p, '2026-11-12');
    assert.equal(miss.isAdmissionDay, false);
  });
});

describe('upsertPatient hospitalizations', () => {
  test('hospitalizations が cleanPatient で落ちない', () => {
    const res = upsertPatient({
      id: 'P-H1',
      name: '履歴保存',
      category: 'OUTPATIENT',
      hospitalizations: [
        { id: 'HOSP-1', admissionDate: '2026-11-11', dischargeDate: '2026-11-20', priorAdmissionDate: '', note: '' }
      ]
    });
    assert.equal(res.success, true);
    const saved = getPatientById('P-H1');
    assert.equal(saved.hospitalizations.length, 1);
    assert.equal(saved.hospitalizations[0].admissionDate, '2026-11-11');
    assert.equal(saved.category, 'OUTPATIENT');
  });

  test('hospitalizations 未指定の部分更新で既存履歴が消えない', () => {
    upsertPatient({
      id: 'P-H2',
      name: '履歴保持',
      category: 'INPATIENT',
      hospitalizations: [
        { id: 'HOSP-2', admissionDate: '2026-11-11', dischargeDate: '', priorAdmissionDate: '', note: 'keep' }
      ]
    });
    const res = upsertPatient({
      id: 'P-H2',
      name: '履歴保持・更新',
      category: 'INPATIENT',
      mainTherapistId: 'A'
    });
    assert.equal(res.success, true);
    const saved = getPatientById('P-H2');
    assert.equal(saved.hospitalizations.length, 1);
    assert.equal(saved.hospitalizations[0].note, 'keep');
    assert.equal(saved.mainTherapistId, 'A');
  });

  test('退院日 < 入院日は保存拒否', () => {
    const res = upsertPatient({
      id: 'P-H3',
      name: '不正履歴',
      hospitalizations: [
        { admissionDate: '2026-11-20', dischargeDate: '2026-11-11' }
      ]
    });
    assert.equal(res.success, false);
    assert.ok(String(res.message).includes('退院日が入院日より前'));
    assert.equal(getPatientById('P-H3'), null);
  });

  test('既存レコードに hospitalizations が無ければ読込時も付けない', () => {
    storageSet('reha_patients_master', JSON.stringify([
      { id: 'P-OLDH', name: '旧患者', status: 'ACTIVE', category: 'INPATIENT', admissionDate: '2026-11-01' }
    ]));
    const p = getAllPatients(true).find((x) => x.id === 'P-OLDH');
    assert.ok(p);
    assert.equal(Object.prototype.hasOwnProperty.call(p, 'hospitalizations'), false);
  });
});
