/**
 * reha-home-visit 起動URL生成（homeVisitLink.js）のテスト
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_VISIT_QUERY_KEYS,
  buildHomeVisitPayload,
  buildHomeVisitUrl,
  pickMainTherapistId,
  resolveExplicitTherapistId
} from '../js/core/homeVisitLink.js';

describe('buildHomeVisitUrl', () => {
  const patient = {
    id: 'A-001',
    name: '田中 太郎',
    nameKana: 'タナカ タロウ',
    diseaseName: '右大腿骨頸部骨折 術後 & 経過観察',
    careInsuranceType: 'CARE',
    admissionDate: '2026-09-01'
  };

  test('指定スキーム・パラメータ順で URL エンコードされる', () => {
    const url = buildHomeVisitUrl(buildHomeVisitPayload(patient, '山田 花子'));
    assert.ok(url.startsWith('reha-home-visit://open?'));
    const keys = url.split('?')[1].split('&').map((kv) => kv.split('=')[0]);
    assert.deepEqual(keys, [...HOME_VISIT_QUERY_KEYS]);
    assert.ok(url.includes(`patientName=${encodeURIComponent('田中 太郎')}`));
    assert.ok(url.includes(`diseaseName=${encodeURIComponent('右大腿骨頸部骨折 術後 & 経過観察')}`));
    assert.ok(url.includes('careType=CARE'));
    assert.ok(url.includes('admissionDate=2026-09-01'));
    assert.ok(url.includes(`therapistName=${encodeURIComponent('山田 花子')}`));
  });

  test('URLSearchParams で復元すると元の値に一致（& や空白で壊れない）', () => {
    const payload = buildHomeVisitPayload(patient, '山田 花子');
    const params = new URL(buildHomeVisitUrl(payload)).searchParams;
    HOME_VISIT_QUERY_KEYS.forEach((k) => assert.equal(params.get(k), payload[k]));
  });

  test('値が空でもキーは常に付与される', () => {
    const url = buildHomeVisitUrl(buildHomeVisitPayload({ id: 'X' }, ''));
    assert.equal(url.split('?')[1].split('&').length, HOME_VISIT_QUERY_KEYS.length);
    assert.ok(url.includes('therapistName='));
  });
});

describe('buildHomeVisitUrl autoPrint（現場調査票の自動印刷）', () => {
  const payload = buildHomeVisitPayload({ id: 'A-001', name: '田中 太郎', careInsuranceType: 'CARE' }, '山田 花子');

  test("autoPrint: 'fieldSheet' で末尾に &autoPrint=fieldSheet が付く（他クエリは従来どおり）", () => {
    const base = buildHomeVisitUrl(payload);
    const url = buildHomeVisitUrl(payload, { autoPrint: 'fieldSheet' });
    assert.ok(url.endsWith('&autoPrint=fieldSheet'));
    assert.equal(url, `${base}&autoPrint=fieldSheet`);
    const params = new URL(url).searchParams;
    assert.equal(params.get('autoPrint'), 'fieldSheet');
    HOME_VISIT_QUERY_KEYS.forEach((k) => assert.equal(params.get(k), payload[k]));
  });

  test('未指定・空オプション・未知の値では従来URLのまま（autoPrint なし）', () => {
    const base = buildHomeVisitUrl(payload);
    assert.ok(!base.includes('autoPrint'));
    assert.equal(buildHomeVisitUrl(payload, {}), base);
    assert.equal(buildHomeVisitUrl(payload, undefined), base);
    assert.equal(buildHomeVisitUrl(payload, null), base);
    assert.equal(buildHomeVisitUrl(payload, { autoPrint: 'unknown' }), base);
  });

  test('main.js の検証条件（プロトコル reha-home-visit: / ホスト open）を autoPrint 付きURLも満たす', () => {
    const parsed = new URL(buildHomeVisitUrl(payload, { autoPrint: 'fieldSheet' }));
    assert.equal(parsed.protocol, 'reha-home-visit:');
    assert.equal(parsed.hostname, 'open');
  });
});

describe('resolveExplicitTherapistId（スケジュール実績からの自動推定なし）', () => {
  test('台帳に明示登録された担当IDのみ返す（mainTherapistId > assignedTherapistId > primaryTherapistId > therapistId）', () => {
    assert.equal(resolveExplicitTherapistId({ mainTherapistId: 'T1', therapistId: 'T9' }), 'T1');
    assert.equal(resolveExplicitTherapistId({ assignedTherapistId: 'T2' }), 'T2');
    assert.equal(resolveExplicitTherapistId({ primaryTherapistId: ' T3 ' }), 'T3');
    assert.equal(resolveExplicitTherapistId({ therapistId: 'T4' }), 'T4');
  });

  test('未登録・NONE・ANALGESIA・null は空文字（通常の画面登録患者）', () => {
    assert.equal(resolveExplicitTherapistId({ id: 'P1', name: '田中' }), '');
    assert.equal(resolveExplicitTherapistId({ mainTherapistId: 'NONE' }), '');
    assert.equal(resolveExplicitTherapistId({ mainTherapistId: 'ANALGESIA' }), '');
    assert.equal(resolveExplicitTherapistId(null), '');
  });

  test('担当IDなしの患者では therapistName= が空のまま（キーは必ず付与・autoPrint 付きでも同様）', () => {
    const patient = { id: 'P1', name: '田中 太郎' };
    const payload = buildHomeVisitPayload(patient, '');
    const url = buildHomeVisitUrl(payload);
    assert.ok(url.includes('&therapistName='));
    assert.equal(new URL(url).searchParams.get('therapistName'), '');
    const sheet = buildHomeVisitUrl(payload, { autoPrint: 'fieldSheet' });
    assert.equal(new URL(sheet).searchParams.get('therapistName'), '');
    assert.equal(new URL(sheet).searchParams.get('autoPrint'), 'fieldSheet');
    assert.deepEqual(
      url.split('?')[1].split('&').map((kv) => kv.split('=')[0]),
      [...HOME_VISIT_QUERY_KEYS]
    );
  });
});

describe('pickMainTherapistId', () => {
  test('最多単位のセラピストを返し、消炎・透析・NONE は除外', () => {
    const slots = [
      { therapist: 'B', units: 2 },
      { therapist: 'A', units: 1 },
      { therapist: 'B', units: 1 },
      { therapist: 'DIALYSIS', units: 9 },
      { isAnalgesia: true, therapist: 'A', units: 9 }
    ];
    assert.equal(pickMainTherapistId(slots), 'B');
  });

  test('同数なら ID 昇順、該当なしは空文字', () => {
    assert.equal(pickMainTherapistId([{ therapist: 'B', units: 1 }, { therapist: 'A', units: 1 }]), 'A');
    assert.equal(pickMainTherapistId([]), '');
    assert.equal(pickMainTherapistId(null), '');
  });
});
