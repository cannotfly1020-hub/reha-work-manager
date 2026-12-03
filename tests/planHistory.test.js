/**
 * 計画書算定履歴（起算日以降限定）・planStatus 遷移・リセット確認判定のテスト
 * Node.js 標準: node:test / node:assert/strict のみ
 *
 * localStorage ポリフィルはテスト側のみ（本番コード非改変）。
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
  hasPatientPastPlan,
  hasPatientPlan2History,
  resolvePlanHistoryBaseDate
} = await import('../js/store/scheduleStore.js');
const {
  getPatientById,
  updatePatientPlanStatus,
  shouldOfferPlanStatusReset
} = await import('../js/store/patientStore.js');
const { evaluateRecommendedPlan } = await import('../js/core/deadlineCalc.js');

const PID = 'ZT001';

function seedPatient(overrides = {}) {
  const patient = {
    id: PID,
    name: '履歴テスト',
    category: 'INPATIENT',
    status: 'ACTIVE',
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'CARE',
    planStatus: 'NOT_YET',
    admissionDate: '2026-01-05',
    onsetDate: '2026-01-05',
    defaultUnits: 3,
    ...overrides
  };
  storageSet('reha_patients_master', JSON.stringify([patient]));
  return patient;
}

function seedPlan(dateStr, billingPlan) {
  const sched = {
    A: { am_1: { itemType: 'PATIENT', patientId: PID, units: 3, billingPlan } },
    B: {}, C: {}, analgesia: {}, dialysis: {}
  };
  storageSet(`reha_schedule_${dateStr}`, JSON.stringify(sched));
}

beforeEach(() => {
  // storageAdapter のメモリキャッシュも含めてスケジュール・患者を初期化
  storageRemoveByPrefix('reha_schedule_');
  storageRemoveByPrefix('reha_patients_master');
  lsStore.clear();
});

describe('resolvePlanHistoryBaseDate: onsetDate || admissionDate', () => {
  test('onsetDate 優先 / なければ admissionDate / 両方空なら空文字', () => {
    assert.equal(resolvePlanHistoryBaseDate({ onsetDate: '2026-09-01', admissionDate: '2026-01-05' }), '2026-09-01');
    assert.equal(resolvePlanHistoryBaseDate({ onsetDate: '', admissionDate: '2026-01-05' }), '2026-01-05');
    assert.equal(resolvePlanHistoryBaseDate({}), '');
    assert.equal(resolvePlanHistoryBaseDate(null), '');
  });
});

describe('hasPatientPastPlan / hasPatientPlan2History: 起算日より前の履歴は除外', () => {
  test('旧起算日側の評価1・評価2算定は、新起算日（onsetDate）以降の判定では無視される', () => {
    seedPatient({ onsetDate: '2026-09-01', admissionDate: '2026-01-05', planStatus: 'NOT_YET' });
    seedPlan('2026-02-10', 'PLAN_1_FIRST');
    seedPlan('2026-06-10', 'PLAN_2_FIRST');

    assert.equal(hasPatientPastPlan(PID, '2026-09-20'), false);
    assert.equal(hasPatientPlan2History(PID, '2026-09-20'), false);
  });

  test('起算日以降の算定のみ履歴として判定（評価1 / 評価2を区別）', () => {
    seedPatient({ onsetDate: '2026-09-01', planStatus: 'NOT_YET' });
    seedPlan('2026-06-10', 'PLAN_2_FOLLOW');
    seedPlan('2026-09-05', 'PLAN_1_FIRST');

    assert.equal(hasPatientPastPlan(PID, '2026-09-20'), true);
    assert.equal(hasPatientPlan2History(PID, '2026-09-20'), false);

    seedPlan('2026-09-12', 'PLAN_2_FIRST');
    assert.equal(hasPatientPlan2History(PID, '2026-09-20'), true);
  });

  test('起算日当日の算定は対象（datePart >= baseDate）／対象日以降は対象外', () => {
    seedPatient({ onsetDate: '2026-09-01' });
    seedPlan('2026-09-01', 'PLAN_1_FIRST');
    assert.equal(hasPatientPastPlan(PID, '2026-09-02'), true);
    assert.equal(hasPatientPastPlan(PID, '2026-09-01'), false);
  });

  test('台帳が PLAN_1_FOLLOW / PLAN_2_FOLLOW でも、実績がなければ false（台帳ショートカット廃止）', () => {
    seedPatient({ onsetDate: '2026-09-01', planStatus: 'PLAN_2_FOLLOW' });
    assert.equal(hasPatientPastPlan(PID, '2026-09-20'), false);
    seedPatient({ onsetDate: '2026-09-01', planStatus: 'PLAN_1_FOLLOW' });
    assert.equal(hasPatientPastPlan(PID, '2026-09-20'), false);
  });

  test('起算日が空のときのみ従来どおり全期間を対象', () => {
    seedPatient({ onsetDate: '', admissionDate: '' });
    seedPlan('2025-01-10', 'PLAN_1_FIRST');
    assert.equal(hasPatientPastPlan(PID, '2026-09-20'), true);
  });

  test('履歴検索 → 推奨: 旧疾患の評価2履歴は無視され PLAN_1_FIRST(300) が推奨される', () => {
    const patient = seedPatient({ onsetDate: '2026-09-01', planStatus: 'NOT_YET' });
    seedPlan('2026-03-01', 'PLAN_2_FOLLOW');
    const target = '2026-09-10';
    const r = evaluateRecommendedPlan(
      patient,
      target,
      hasPatientPastPlan(PID, target),
      hasPatientPlan2History(PID, target)
    );
    assert.equal(r.recommendedPlan, 'PLAN_1_FIRST');
    assert.equal(r.points, 300);
  });
});

describe('updatePatientPlanStatus: PLAN_1_FIRST 明示算定のフェイルセーフ', () => {
  test('台帳 PLAN_2_FOLLOW でも PLAN_1_FIRST 算定なら PLAN_1_FOLLOW へ更新', () => {
    seedPatient({ planStatus: 'PLAN_2_FOLLOW' });
    assert.equal(updatePatientPlanStatus(PID, 'PLAN_1_FIRST'), true);
    assert.equal(getPatientById(PID).planStatus, 'PLAN_1_FOLLOW');
  });

  test('通常のダウングレード防止は維持: PLAN_2_FOLLOW で PLAN_1_FOLLOW 算定は据え置き', () => {
    seedPatient({ planStatus: 'PLAN_2_FOLLOW' });
    updatePatientPlanStatus(PID, 'PLAN_1_FOLLOW');
    assert.equal(getPatientById(PID).planStatus, 'PLAN_2_FOLLOW');
  });

  test('NOT_YET → PLAN_1_FIRST で PLAN_1_FOLLOW、PLAN_2_* で PLAN_2_FOLLOW', () => {
    seedPatient({ planStatus: 'NOT_YET' });
    updatePatientPlanStatus(PID, 'PLAN_1_FIRST');
    assert.equal(getPatientById(PID).planStatus, 'PLAN_1_FOLLOW');
    updatePatientPlanStatus(PID, 'PLAN_2_FIRST');
    assert.equal(getPatientById(PID).planStatus, 'PLAN_2_FOLLOW');
  });
});

describe('shouldOfferPlanStatusReset: 起算日・疾患区分変更時のリセット確認判定', () => {
  const prev = { planStatus: 'PLAN_2_FOLLOW', onsetDate: '2026-01-05', diseaseType: 'LOCOMOTIVE' };

  test('起算日が変わった → 確認する', () => {
    assert.equal(shouldOfferPlanStatusReset(prev, {
      planStatus: 'PLAN_2_FOLLOW', onsetDate: '2026-09-01', diseaseType: 'LOCOMOTIVE'
    }), true);
  });

  test('疾患区分が変わった → 確認する', () => {
    assert.equal(shouldOfferPlanStatusReset(prev, {
      planStatus: 'PLAN_2_FOLLOW', onsetDate: '2026-01-05', diseaseType: 'CEREBROVASCULAR'
    }), true);
  });

  test('疾患名テキストのみ変更（起算日・疾患区分同一）→ 確認しない', () => {
    assert.equal(shouldOfferPlanStatusReset(prev, {
      planStatus: 'PLAN_2_FOLLOW', onsetDate: '2026-01-05', diseaseType: 'LOCOMOTIVE', diseaseName: '修正後'
    }), false);
  });

  test('起算日を空にした場合は起算日変更とみなさない', () => {
    assert.equal(shouldOfferPlanStatusReset(prev, {
      planStatus: 'PLAN_2_FOLLOW', onsetDate: '', diseaseType: 'LOCOMOTIVE'
    }), false);
  });

  test('変更前が NOT_YET / 今回すでに NOT_YET へ手動変更済み / 新規患者 → 確認しない', () => {
    assert.equal(shouldOfferPlanStatusReset({ ...prev, planStatus: 'NOT_YET' }, {
      planStatus: 'NOT_YET', onsetDate: '2026-09-01', diseaseType: 'LOCOMOTIVE'
    }), false);
    assert.equal(shouldOfferPlanStatusReset(prev, {
      planStatus: 'NOT_YET', onsetDate: '2026-09-01', diseaseType: 'LOCOMOTIVE'
    }), false);
    assert.equal(shouldOfferPlanStatusReset(null, {
      planStatus: 'PLAN_1_FOLLOW', onsetDate: '2026-09-01', diseaseType: 'LOCOMOTIVE'
    }), false);
  });
});
