/**
 * 月13単位制限: 全患者対象・維持期境界・14単位目ブロック・警告表示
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
const { REHA_RULES } = await import('../js/config/rules.js');
const { normalizeDateString } = await import('../js/core/dataNormalizer.js');
const {
  addDays, calculatePatientDeadlines, checkMonth13UnitsViolation, isMonth13LimitActiveOnDate,
  evaluateMonth13Placement, getSuggestedPlacementUnits, getDailyBasePoints, calculateMaintenanceSplit
} = await import('../js/core/deadlineCalc.js');
const validator = await import('../js/core/validator.js');
const { upsertPatient, getPatientById } = await import('../js/store/patientStore.js');
const {
  aggregateFromAppSchedule, setScheduleSlot, addAnalgesiaPatient, addDialysisPatient,
  getPatientMonthDailyRehaUnitsMap
} = await import('../js/store/scheduleStore.js');
const { monthlyState, MONTHLY_QUICK_FILTERS } = await import('../js/views/monthly/monthlyState.js');
const { buildMaint13MeterHtml, matchesMonthlyQuickFilter } = await import('../js/views/monthly/unitsTable.js');
const {
  collectMonth13Alerts, buildMonth13AlertPanelHtml, aggregateDashboardRevenue
} = await import('../js/views/monthly/revenueDashboard.js');
const { getMonth13Badge, buildMonth13BadgeHtml } = await import('../js/views/schedule/deadlineUrgencyUi.js');

const onsetFor = (limit) => addDays(limit, -(REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.days - 1));

function patient(overrides = {}) {
  return {
    id: 'B13', name: '境界花子', category: 'OUTPATIENT', status: 'ACTIVE', diseaseType: 'LOCOMOTIVE',
    careInsuranceType: 'NONE', onsetDate: onsetFor('2026-12-04'), admissionDate: '', planStatus: 'NOT_YET',
    ...overrides
  };
}

const check = (p, map) => checkMonth13UnitsViolation(p, 2026, 12, map);
const place = (p, day, newUnits, dailyUnitsMap, extra = {}) => evaluateMonth13Placement(p, {
  year: 2026, month: 12, targetDateStr: `2026-12-${String(day).padStart(2, '0')}`, newUnits, dailyUnitsMap, ...extra
});
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

function seed(list) { storageSet('reha_patients_master', JSON.stringify(list)); }

beforeEach(() => {
  storageRemoveByPrefix('reha_patients_master');
  storageRemoveByPrefix('reha_schedule_');
  seed([]);
  monthlyState.year = 2026;
  monthlyState.month = 12;
});

describe('全患者対象化', () => {
  const variants = {
    NONE: patient(),
    unset: (() => { const p = patient(); delete p.careInsuranceType; return p; })(),
    empty: patient({ careInsuranceType: '' }),
    lower: patient({ careInsuranceType: 'care' }),
    careLevelOnly: (() => { const p = patient({ careLevel: '要介護2' }); delete p.careInsuranceType; return p; })(),
    CARE: patient({ careInsuranceType: 'CARE' }),
    SUPPORT: patient({ careInsuranceType: 'SUPPORT' }),
    APPLYING: patient({ careInsuranceType: 'APPLYING' })
  };
  for (const [label, p] of Object.entries(variants)) {
    test(`${label} も維持期後は対象・ブロック`, () => {
      const map = { 5: 6, 6: 6, 7: 2 };
      const v = check(p, map);
      assert.equal(v.reason, 'EXPIRED_DURING_MONTH');
      assert.equal(v.applicableUnits, 14);
      assert.equal(v.isOver13, true);
      assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-05'), true);
      const r = place(p, 10, 1, { 5: 6, 6: 6, 7: 1 });
      assert.equal(r.allowed, false);
      assert.equal(r.code, 'EXCEEDS_13');
    });
  }

  test('NONE の点数は減算されない', () => {
    const p = patient();
    const rate = getDailyBasePoints(p, '2026-12-05');
    assert.equal(rate.points, REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.defaultPoints);
    assert.equal(rate.isCareReduced, false);
    assert.equal(calculateMaintenanceSplit(p, 2026, 12, { 5: 3 }).applicable, false);
    assert.equal(getDailyBasePoints(patient({ careInsuranceType: 'CARE' }), '2026-12-05').isCareReduced, true);
  });

  test('validator からも同じ判定関数を使える', () => {
    assert.equal(validator.evaluateMonth13Placement, evaluateMonth13Placement);
  });
});

describe('12/4満了・12/5維持期開始の境界', () => {
  const p = patient();

  test('期限最終日と対象期間', () => {
    assert.equal(calculatePatientDeadlines(p, '2026-12-04').limitDateStr, '2026-12-04');
    assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-04'), false);
    assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-05'), true);
    const v = check(p, { 1: 3, 2: 3, 3: 2, 4: 2 });
    assert.equal(v.applicableUnits, 0);
    assert.equal(v.windowStart, '2026-12-05');
    assert.equal(v.windowEnd, '2026-12-31');
    assert.equal(v.excludedBeforeDate, '2026-12-04');
    assert.equal(v.status, 'WITHIN');
  });

  test('12/4 への新規追加・増量は止めない', () => {
    const map = { 1: 3, 2: 3, 3: 3, 4: 1, 10: 5 };
    for (const r of [place(p, 4, 3, map), place(p, 4, 4, map, { existingTargetUnits: 1 })]) {
      assert.equal(r.allowed, true);
      assert.equal(r.reason, 'BEFORE_MAINTENANCE');
    }
    assert.equal(place(p, 4, 3, { 5: 13 }).allowed, true);
  });

  test('13単位ちょうどは許可＋到達警告', () => {
    const r = place(p, 31, 3, { 1: 6, 5: 5, 6: 5 });
    assert.equal(r.allowed, true);
    assert.equal(r.warning, 'REACHED_13');
    assert.equal(r.projected, 13);
    assert.equal(r.currentApplicable, 10);
    assert.equal(place(p, 31, 1, { 5: 10 }).warning, 'NEAR_13');
    assert.equal(place(p, 31, 1, { 5: 2 }).warning, '');
  });

  test('14単位目は12/31でも12/5への遡及でもブロック', () => {
    const late = place(p, 31, 1, { 5: 6, 6: 6, 7: 1 });
    assert.equal(late.allowed, false);
    assert.equal(late.code, 'EXCEEDS_13');
    assert.equal(late.projected, 14);
    assert.equal(late.currentApplicable, 13);
    assert.equal(late.max, 13);
    assert.equal(late.windowStart, '2026-12-05');
    assert.equal(late.windowEnd, '2026-12-31');
    assert.equal(late.excludedBeforeDate, '2026-12-04');
    const early = place(p, 5, 1, { 6: 5, 15: 4, 31: 4 });
    assert.equal(early.allowed, false);
  });

  test('既存枠の 2→3 変更', () => {
    const ok = place(p, 10, 3, { 5: 5, 6: 5, 10: 2 }, { existingTargetUnits: 2 });
    assert.equal(ok.allowed, true);
    assert.equal(ok.projected, 13);
    const ng = place(p, 10, 3, { 5: 6, 6: 5, 10: 2 }, { existingTargetUnits: 2 });
    assert.equal(ng.allowed, false);
    assert.equal(ng.projected, 14);
  });

  test('期限前からの移動は純増、維持期内の移動は増えない', () => {
    const cross = place(p, 5, 2, { 4: 2, 10: 6, 11: 6 }, { sourceDateStr: '2026-12-04', sourceUnits: 2 });
    assert.equal(cross.allowed, false);
    assert.equal(cross.projected, 14);
    const inside = place(p, 20, 3, { 5: 3, 10: 5, 11: 5 }, { sourceDateStr: '2026-12-05', sourceUnits: 3 });
    assert.equal(inside.allowed, true);
    assert.equal(inside.projected, 13);
    const otherMonth = place(p, 20, 3, { 10: 6, 11: 6 }, { sourceDateStr: '2027-01-05', sourceUnits: 3 });
    assert.equal(otherMonth.allowed, false);
  });

  test('既存超過は減量と同日・同単位の操作だけ許可', () => {
    const map = { 5: 6, 6: 6, 10: 4 };
    assert.equal(place(p, 10, 3, map, { existingTargetUnits: 4 }).allowed, true);
    // 同日・同単位は許可、別日への移動による維持は拒否
    assert.equal(place(p, 10, 4, map, { existingTargetUnits: 4 }).allowed, true);
    assert.equal(place(p, 11, 4, map, { sourceDateStr: '2026-12-10', sourceUnits: 4 }).allowed, false);
    assert.equal(place(p, 10, 5, map, { existingTargetUnits: 4 }).allowed, false);
  });

  test('ドロップ配置の推奨単位', () => {
    const capped = getSuggestedPlacementUnits(p, '2026-12-10', { 5: 6, 6: 6 });
    assert.equal(capped.units, 1);
    assert.match(capped.message, /維持期 12\/5〜12\/31：残1単位のため1単位で配置しました。13単位上限到達/);
    const blocked = getSuggestedPlacementUnits(p, '2026-12-10', { 5: 13 });
    assert.equal(blocked.blocked, true);
    assert.match(blocked.message, /12\/5〜12\/31／現在 13単位／上限 13単位/);
    assert.equal(getSuggestedPlacementUnits(p, '2026-12-04', { 5: 13 }).units, 3);
  });

  test('status 一覧', () => {
    assert.equal(check(p, { 5: 11 }).status, 'NEAR_13');
    assert.equal(check(p, { 5: 13 }).status, 'REACHED_13');
    assert.equal(check(p, { 5: 14 }).status, 'OVER_13');
    assert.equal(checkMonth13UnitsViolation(p, 2026, 11, {}).status, 'BEFORE_MAINTENANCE');
    assert.equal(check(patient({ onsetDate: '' }), {}).status, 'NO_START_DATE');
  });
});

describe('月末満了', () => {
  test('前月末満了は当月全日が対象', () => {
    const p = patient({ onsetDate: onsetFor('2026-11-30') });
    const v = check(p, { 1: 2, 31: 2 });
    assert.equal(v.reason, 'EXPIRED_BEFORE_MONTH');
    assert.equal(v.applicableUnits, 4);
    assert.equal(v.windowStart, '2026-12-01');
    assert.equal(v.windowEnd, '2026-12-31');
    assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-01'), true);
    assert.equal(place(p, 1, 1, { 31: 13 }).allowed, false);
  });

  test('当月末満了は当月対象外', () => {
    const p = patient({ onsetDate: onsetFor('2026-12-31') });
    const v = check(p, { 1: 9, 31: 9 });
    assert.equal(v.reason, 'WITHIN_LIMIT');
    assert.equal(v.status, 'BEFORE_MAINTENANCE');
    assert.equal(v.applicableUnits, 0);
    assert.equal(v.windowStart, '');
    const r = place(p, 31, 3, { 1: 20 });
    assert.equal(r.allowed, true);
    assert.equal(r.reason, 'BEFORE_MAINTENANCE');
    assert.match(buildMaint13MeterHtml(v).html, /当月対象なし/);
  });
});

describe('消炎・透析', () => {
  test('ANALGESIA は対象外', () => {
    for (const p of [patient({ diseaseType: 'ANALGESIA' }), patient({ diseaseType: 'ANALGESIA', force13Limit: true })]) {
      const v = check(p, { 10: 20 });
      assert.equal(v.reason, 'NOT_APPLICABLE');
      assert.equal(v.status, 'NOT_APPLICABLE');
      assert.equal(v.isOver13, false);
      assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-10'), false);
      assert.equal(place(p, 10, 3, { 10: 20 }).allowed, true);
    }
    for (const lane of ['ANALGESIA', 'DIALYSIS']) {
      assert.equal(place(patient(), 10, 3, { 5: 13 }, { lane }).allowed, true);
    }
  });

  test('消炎枠・透析枠はカウントしない', () => {
    const p = patient();
    seed([p]);
    for (let d = 5; d <= 25; d += 1) {
      const date = `2026-12-${String(d).padStart(2, '0')}`;
      addAnalgesiaPatient(date, 'S1', p.id);
      addDialysisPatient(date, 'S1', p.id);
    }
    assert.deepEqual(getPatientMonthDailyRehaUnitsMap(p.id, 2026, 12), {});
    const agg = aggregateFromAppSchedule(2026, 12);
    assert.equal(check(p, agg.patientMap[p.id].dailyRehaUnits).applicableUnits, 0);
    assert.equal(collectMonth13Alerts(agg).alerts.length, 0);
    assert.equal(place(p, 10, 3, getPatientMonthDailyRehaUnitsMap(p.id, 2026, 12)).allowed, true);
  });
});

describe('force13 互換', () => {
  test('force13Limit / force13UnitsLimit は当月全日対象', () => {
    for (const flag of [{ force13Limit: true }, { force13UnitsLimit: true }]) {
      const p = patient(flag);
      const v = check(p, { 1: 14 });
      assert.equal(v.reason, 'FORCE_13_LIMIT');
      assert.equal(v.windowStart, '2026-12-01');
      assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-01'), true);
      assert.equal(place(p, 1, 1, { 2: 13 }).allowed, false);
    }
  });

  test('upsertPatient が旧キーを force13Limit へ引き継ぐ', () => {
    const legacy = patient({ force13UnitsLimit: true });
    assert.equal(upsertPatient(legacy).patient.force13Limit, true);
    seed([legacy]);
    assert.equal(getPatientById(legacy.id).force13Limit, true);
    assert.equal(upsertPatient(patient()).patient.force13Limit, true);
    assert.equal(getPatientById(legacy.id).force13Limit, true);
    // フォームで外した場合は解除できる
    seed([legacy]);
    assert.equal(upsertPatient(patient({ force13Limit: false })).patient.force13Limit, false);
  });
});

describe('ISO 日時文字列', () => {
  test('normalizeDateString と境界判定', () => {
    assert.equal(normalizeDateString('2026-01-10T00:00:00.000Z'), '2026-01-10');
    const onset = onsetFor('2026-12-04');
    for (const p of [
      patient({ onsetDate: `${onset}T00:00:00.000Z` }),
      patient({ onsetDate: '', admissionDate: `${onset}T00:00:00+09:00` })
    ]) {
      const dl = calculatePatientDeadlines(p, '2026-12-05');
      assert.equal(dl.startDateStr, onset);
      assert.equal(dl.limitDateStr, '2026-12-04');
      assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-04'), false);
      assert.equal(isMonth13LimitActiveOnDate(p, '2026-12-05'), true);
      const v = check(p, { 4: 3, 5: 2 });
      assert.equal(v.applicableUnits, 2);
      assert.equal(v.windowStart, '2026-12-05');
    }
  });
});

describe('警告表示', () => {
  const p = patient();

  test('月間単位表メーター', () => {
    const near = text(buildMaint13MeterHtml(check(p, { 5: 12 })).html);
    assert.match(near, /12\/13 残1/);
    assert.match(near, /12\/5〜12\/31/);
    assert.match(near, /12\/4以前 非合算/);
    const limit = buildMaint13MeterHtml(check(p, { 5: 13 }));
    assert.match(text(limit.html), /13\/13 上限/);
    assert.match(limit.rowClass, /row-maint13-limit/);
    assert.match(limit.html, /対象期間: 12\/5〜12\/31（12\/4以前は非合算）/);
    const over = buildMaint13MeterHtml(check(p, { 5: 14 }));
    assert.match(text(over.html), /⚠️14\/13 超過/);
    assert.match(over.rowClass, /row-maint13-over/);
    assert.match(text(buildMaint13MeterHtml(check(patient({ onsetDate: '' }), {})).html), /起算日未設定/);
    assert.equal(buildMaint13MeterHtml(check(patient({ onsetDate: '2026-12-01' }), { 5: 3 })).html, '');
  });

  test('時間割カードバッジは維持期対象日だけ', () => {
    assert.equal(getMonth13Badge(p, '2026-12-04', { 5: 14 }), null);
    assert.equal(getMonth13Badge(p, '2026-12-05', { 5: 10 }), null);
    assert.equal(getMonth13Badge(p, '2026-12-05', { 5: 12 }).text, '維持 12/13');
    const limit = getMonth13Badge(p, '2026-12-05', { 5: 13 });
    assert.equal(limit.text, '13/13 上限');
    assert.match(buildMonth13BadgeHtml(limit), /対象期間: 12\/5〜12\/31（12\/4以前は非合算）/);
    assert.equal(getMonth13Badge(p, '2026-12-05', { 5: 14 }).text, '⚠️14/13 超過');
  });

  test('収益ダッシュボードのアラート抽出', () => {
    const mk = (id, name, extra) => patient({ id, name, ...extra });
    const a = mk('A1', '上限');
    const b = mk('B1', '超過', { careInsuranceType: '' });
    const c = mk('C1', '注意');
    const d = mk('D1', '期限前多め');
    seed([a, b, c, d]);
    const put = (who, day, units) => setScheduleSlot(
      `2026-12-${String(day).padStart(2, '0')}`, who.id, 'S1', { patientId: who.id, units }
    );
    put(a, 1, 4); put(a, 5, 5); put(a, 6, 5); put(a, 7, 3);
    put(b, 5, 5); put(b, 6, 5); put(b, 7, 4);
    put(c, 5, 6); put(c, 6, 6);
    put(d, 1, 6); put(d, 2, 6); put(d, 3, 6); put(d, 5, 2);
    const agg = aggregateFromAppSchedule(2026, 12);
    const result = collectMonth13Alerts(agg);
    assert.deepEqual(result.alerts.map((r) => [r.patientId, r.applicableUnits, r.status]), [
      ['B1', 14, 'OVER_13'], ['A1', 13, 'REACHED_13']
    ]);
    assert.equal(result.alerts[1].totalUnits, 17);
    assert.equal(result.alerts[1].windowStart, '2026-12-05');
    assert.deepEqual(result.near.map((r) => r.patientId), ['C1']);
    const html = text(buildMonth13AlertPanelHtml(result));
    assert.match(html, /月総17・期限前4は対象外/);
    assert.match(text(buildMonth13AlertPanelHtml({ alerts: [], near: [] })), /上限到達・超過患者なし/);

    // 維持期フィルタの全行にメーターがある
    for (const item of Object.values(agg.patientMap)) {
      assert.equal(matchesMonthlyQuickFilter(item, MONTHLY_QUICK_FILTERS.MAINT_ALL, 2026, 12), true);
      assert.equal(buildMaint13MeterHtml(check(item.patient, item.dailyRehaUnits)).isSubject, true);
    }
    // 医療のみは収益も減算されない
    const billed = aggregateDashboardRevenue(agg, '2026-12-29');
    assert.equal(billed.monthRevenue, billed.monthUnits * REHA_RULES.LIMIT_DAYS.LOCOMOTIVE.defaultPoints * REHA_RULES.POINT_RATE);
  });
});
