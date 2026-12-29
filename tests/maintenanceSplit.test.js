/**
 * 維持期減算の内訳（calculateMaintenanceSplit）・APPLYING（介護保険 申請中）・13単位判定の統一
 * 実行: npm test
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  calculateMaintenanceSplit,
  checkMonth13UnitsViolation,
  formatMaintenanceBannerText,
  getDailyBasePoints,
  isCareInsuredPatient,
  isMonth13LimitActiveOnDate
} from '../js/core/deadlineCalc.js';
import { REHA_RULES } from '../js/config/rules.js';

// 運動器150日: onset から 150日目 = 2026-12-15 が満了日になるよう逆算
const LIMIT_1215 = '2026-12-15';
const ONSET_FOR_1215 = addDays(LIMIT_1215, -149);

function patient(overrides = {}) {
  return {
    id: 'M001',
    name: 'テスト患者',
    category: 'INPATIENT',
    diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'CARE',
    onsetDate: ONSET_FOR_1215,
    admissionDate: ONSET_FOR_1215,
    planStatus: 'NOT_YET',
    ...overrides
  };
}

/** 12/14〜12/18 に各3単位 */
function dailyAround1215() {
  return { 14: 3, 15: 3, 16: 3, 17: 3, 18: 3 };
}

describe('APPLYING（介護保険 申請中）', () => {
  test('rules に定義され、介護保険ありとして扱われる', () => {
    assert.equal(REHA_RULES.CARE_INSURANCE.APPLYING.code, 'APPLYING');
    assert.equal(isCareInsuredPatient({ careInsuranceType: 'APPLYING' }), true);
    assert.equal(isCareInsuredPatient({ careInsuranceType: 'CARE' }), true);
    assert.equal(isCareInsuredPatient({ careInsuranceType: 'SUPPORT' }), true);
    assert.equal(isCareInsuredPatient({ careInsuranceType: 'NONE' }), false);
  });

  test('getDailyBasePoints: 満了日まで通常、翌日から維持期点数（APPLYING も減算）', () => {
    const p = patient({ careInsuranceType: 'APPLYING' });
    const maint = REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.maintPoints;
    const normal = REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.defaultPoints;
    assert.equal(getDailyBasePoints(p, LIMIT_1215).points, normal);
    const after = getDailyBasePoints(p, addDays(LIMIT_1215, 1));
    assert.equal(after.points, maint);
    assert.equal(after.isCareReduced, true);
    assert.equal(after.isCareInsured, true);
  });

  test('getDailyBasePoints: NONE は満了後も通常点数のまま', () => {
    const p = patient({ careInsuranceType: 'NONE' });
    const r = getDailyBasePoints(p, addDays(LIMIT_1215, 10));
    assert.equal(r.points, REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.defaultPoints);
    assert.equal(r.isCareReduced, false);
  });
});

describe('checkMonth13UnitsViolation（13単位判定の統一）', () => {
  test('APPLYING / CARE / SUPPORT は当月内満了で翌日以降を対象にカウント', () => {
    for (const t of ['APPLYING', 'CARE', 'SUPPORT']) {
      const v = checkMonth13UnitsViolation(patient({ careInsuranceType: t }), 2026, 12, dailyAround1215());
      assert.equal(v.reason, 'EXPIRED_DURING_MONTH', t);
      assert.equal(v.applicableUnits, 9, t);
      assert.equal(v.isOver13, false, t);
    }
  });

  test('NONE（医療のみ）も維持期後は月13単位の対象だが、点数減算はされない', () => {
    const p = patient({ careInsuranceType: 'NONE' });
    const v = checkMonth13UnitsViolation(p, 2026, 12, { 16: 20 });
    assert.equal(v.reason, 'EXPIRED_DURING_MONTH');
    assert.equal(v.applicableUnits, 20);
    assert.equal(v.isOver13, true);
    assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-20'), true);
    assert.equal(isMonth13LimitActiveOnDate(patient({ careInsuranceType: 'APPLYING' }), '2026-12-20'), true);

    const rate = getDailyBasePoints(p, '2026-12-20');
    assert.equal(rate.isCareReduced, false);
    assert.equal(rate.points, REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.defaultPoints);
    assert.equal(calculateMaintenanceSplit(p, 2026, 12, { 16: 20 }).applicable, false);
  });

  test('force13Limit は介護区分に関わらず対象', () => {
    const v = checkMonth13UnitsViolation(patient({ careInsuranceType: 'NONE', force13Limit: true }), 2026, 12, { 1: 14 });
    assert.equal(v.reason, 'FORCE_13_LIMIT');
    assert.equal(v.isOver13, true);
  });

  test('起算日は onsetDate || admissionDate（onset 未設定でも入院日で判定）', () => {
    const v = checkMonth13UnitsViolation(
      patient({ onsetDate: '', admissionDate: ONSET_FOR_1215 }), 2026, 12, dailyAround1215()
    );
    assert.equal(v.reason, 'EXPIRED_DURING_MONTH');
    assert.equal(v.applicableUnits, 9);
  });

  test('満了前（WITHIN_LIMIT）と前月以前満了（EXPIRED_BEFORE_MONTH）', () => {
    assert.equal(checkMonth13UnitsViolation(patient(), 2026, 11, { 1: 5 }).reason, 'WITHIN_LIMIT');
    const before = checkMonth13UnitsViolation(patient(), 2027, 1, { 1: 5, 2: 5, 3: 5 });
    assert.equal(before.reason, 'EXPIRED_BEFORE_MONTH');
    assert.equal(before.isOver13, true);
  });
});

describe('calculateMaintenanceSplit（通常/減算の日割り内訳）', () => {
  test('当月途中満了: 12/15まで通常6単位・12/16〜減算9単位・102点', () => {
    const s = calculateMaintenanceSplit(patient(), 2026, 12, dailyAround1215());
    assert.equal(s.applicable, true);
    assert.equal(s.reason, 'MID_MONTH');
    assert.equal(s.limitDateStr, LIMIT_1215);
    assert.equal(s.reducedFromDay, 16);
    assert.equal(s.normalUnits, 6);
    assert.equal(s.reducedUnits, 9);
    assert.equal(s.maintPoints, 102);
  });

  test('境界: 満了日当日は通常、翌日から減算（満了日=月末は対象外）', () => {
    const p = patient({ onsetDate: addDays('2026-12-31', -149), admissionDate: addDays('2026-12-31', -149) });
    const s = calculateMaintenanceSplit(p, 2026, 12, { 30: 3, 31: 3 });
    assert.equal(s.applicable, false);
    const p2 = patient({ onsetDate: addDays('2026-12-30', -149), admissionDate: addDays('2026-12-30', -149) });
    const s2 = calculateMaintenanceSplit(p2, 2026, 12, { 30: 3, 31: 3 });
    assert.equal(s2.applicable, true);
    assert.equal(s2.reducedFromDay, 31);
    assert.equal(s2.normalUnits, 3);
    assert.equal(s2.reducedUnits, 3);
  });

  test('APPLYING / SUPPORT も CARE と同じ内訳になる', () => {
    for (const t of ['APPLYING', 'SUPPORT']) {
      const s = calculateMaintenanceSplit(patient({ careInsuranceType: t }), 2026, 12, dailyAround1215());
      assert.equal(s.applicable, true, t);
      assert.equal(s.normalUnits, 6, t);
      assert.equal(s.reducedUnits, 9, t);
    }
  });

  test('NONE（医療のみ）は期限超過でも対象外', () => {
    const s = calculateMaintenanceSplit(patient({ careInsuranceType: 'NONE' }), 2026, 12, dailyAround1215());
    assert.equal(s.applicable, false);
    assert.equal(formatMaintenanceBannerText(s, 12), '');
  });

  test('疼痛（ANALGESIA）・上限なし疾患は対象外', () => {
    assert.equal(calculateMaintenanceSplit(patient({ diseaseType: 'ANALGESIA' }), 2026, 12, dailyAround1215()).applicable, false);
  });

  test('前月以前に満了: 当月全日が減算。減算単位0なら対象外', () => {
    const p = patient();
    const s = calculateMaintenanceSplit(p, 2027, 1, { 5: 3, 6: 3 });
    assert.equal(s.applicable, true);
    assert.equal(s.reason, 'BEFORE_MONTH');
    assert.equal(s.reducedFromDay, 1);
    assert.equal(s.normalUnits, 0);
    assert.equal(s.reducedUnits, 6);
    assert.equal(calculateMaintenanceSplit(p, 2027, 1, {}).applicable, false);
  });

  test('満了前の月は対象外', () => {
    assert.equal(calculateMaintenanceSplit(patient(), 2026, 11, { 1: 3 }).applicable, false);
  });

  test('配列形式の日別マップでも集計できる', () => {
    const arr = [];
    arr[15] = 2;
    arr[16] = 4;
    const s = calculateMaintenanceSplit(patient(), 2026, 12, arr);
    assert.equal(s.normalUnits, 2);
    assert.equal(s.reducedUnits, 4);
  });
});

describe('formatMaintenanceBannerText', () => {
  test('当月途中満了の文言（要介護・申請中・要支援）', () => {
    const care = formatMaintenanceBannerText(calculateMaintenanceSplit(patient(), 2026, 12, dailyAround1215()), 12);
    assert.equal(care, '⚠️ 維持期減算対象（要介護・102点）：12/15満了 → 12/16〜 減算対象 9単位（12/15まで通常 6単位）');
    const applying = formatMaintenanceBannerText(
      calculateMaintenanceSplit(patient({ careInsuranceType: 'APPLYING' }), 2026, 12, dailyAround1215()), 12
    );
    assert.ok(applying.includes('申請中・102点'));
    const support = formatMaintenanceBannerText(
      calculateMaintenanceSplit(patient({ careInsuranceType: 'SUPPORT' }), 2026, 12, dailyAround1215()), 12
    );
    assert.ok(support.includes('要支援・102点'));
  });

  test('前月以前に満了済みの文言', () => {
    const t = formatMaintenanceBannerText(calculateMaintenanceSplit(patient(), 2027, 1, { 5: 3, 6: 3 }), 1);
    assert.equal(t, '⚠️ 維持期減算対象（要介護・102点）：12/15満了済 → 当月全 6単位が減算対象');
  });
});
