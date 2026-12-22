/**
 * 物品貸出ストア・印刷HTMLの回帰テスト
 * Node.js 標準: node:test / node:assert/strict のみ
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
const { getLocalDateStr } = await import('../js/core/dateUtils.js');
const {
  getAllLoans,
  registerLoan,
  updateLoan,
  markAsReturned,
  revertToActive,
  filterLoans,
  getLoanBillingType
} = await import('../js/store/loanStore.js');
const { buildLoanListHtml, buildLoanNoticeSlipHtml } = await import('../js/print/loanPrint.js');

const LEGACY = {
  id: 'LN-LEGACY-001',
  patientId: 'P001',
  patientName: '田中 太郎',
  itemName: '短下肢装具',
  ownerType: 'HOSPITAL',
  vendorName: '',
  loanDate: '2026-09-05',
  dueDate: '2026-10-05',
  returnDate: '',
  status: 'ACTIVE',
  notes: '既存11項目のみ'
};

function seedLoans(list) {
  storageSet('reha_loans_master', JSON.stringify(list));
}

beforeEach(() => {
  storageRemoveByPrefix('reha_loans_master');
  storageRemoveByPrefix('reha_audit_logs');
  lsStore.clear();
  seedLoans([]);
});

describe('既存11項目レコードの後方互換', () => {
  test('欠損なく読め、未設定 billingType/rentalFee でも例外が出ない', () => {
    seedLoans([LEGACY]);
    const list = getAllLoans();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, LEGACY.id);
    assert.equal(list[0].itemName, LEGACY.itemName);
    assert.equal(list[0].notes, LEGACY.notes);
    assert.equal(list[0].billingType, undefined);
    assert.equal(getLoanBillingType(list[0]), 'NONE');
    assert.doesNotThrow(() => filterLoans({ keyword: '装具' }));
    assert.equal(filterLoans({ keyword: '装具' }).length, 1);
  });
});

describe('registerLoan / updateLoan', () => {
  test('registerLoan は billingType と rentalFee を保存し、貸出日既定はローカル日付', () => {
    const res = registerLoan({
      patientId: 'P010',
      patientName: '山田',
      itemName: '車椅子',
      ownerType: 'VENDOR',
      vendorName: 'ケア業者',
      billingType: 'PATIENT_BILLING',
      rentalFee: '月額 3,000円',
      notes: '請求あり'
    });
    assert.equal(res.success, true);
    assert.equal(res.loan.billingType, 'PATIENT_BILLING');
    assert.equal(res.loan.rentalFee, '月額 3,000円');
    assert.equal(res.loan.loanDate, getLocalDateStr());
    assert.equal(res.loan.status, 'ACTIVE');
  });

  test('HOSPITAL 登録では billingType が NONE、vendorName が空', () => {
    const res = registerLoan({
      patientId: 'P011',
      patientName: '佐藤',
      itemName: '杖',
      ownerType: 'HOSPITAL',
      vendorName: '残ってはいけない',
      billingType: 'PATIENT_BILLING',
      rentalFee: '1日 100円'
    });
    assert.equal(res.success, true);
    assert.equal(res.loan.ownerType, 'HOSPITAL');
    assert.equal(res.loan.vendorName, '');
    assert.equal(res.loan.billingType, 'NONE');
  });

  test('updateLoan で VENDOR→HOSPITAL にすると vendorName と billingType をクリア', () => {
    seedLoans([{
      ...LEGACY,
      id: 'LN-EDIT-1',
      ownerType: 'VENDOR',
      vendorName: '旧業者',
      billingType: 'PATIENT_BILLING',
      rentalFee: '月額 3,000円'
    }]);
    const res = updateLoan('LN-EDIT-1', { ownerType: 'HOSPITAL', itemName: '杖に変更' });
    assert.equal(res.success, true);
    assert.equal(res.loan.ownerType, 'HOSPITAL');
    assert.equal(res.loan.vendorName, '');
    assert.equal(res.loan.billingType, 'NONE');
    assert.equal(res.loan.itemName, '杖に変更');
    assert.equal(res.loan.id, 'LN-EDIT-1');
    assert.equal(res.loan.status, 'ACTIVE');
  });

  test('updateLoan は存在しない ID を拒否する', () => {
    const res = updateLoan('NO-SUCH', { itemName: 'x' });
    assert.equal(res.success, false);
  });
});

describe('markAsReturned / revertToActive', () => {
  test('返却後に戻すと returnDate が空になり、状態不一致と不正IDは弾く', () => {
    seedLoans([{ ...LEGACY, id: 'LN-RET-1' }]);
    assert.equal(markAsReturned('LN-RET-1', '2026-12-01'), true);
    let rec = getAllLoans().find((l) => l.id === 'LN-RET-1');
    assert.equal(rec.status, 'RETURNED');
    assert.equal(rec.returnDate, '2026-12-01');

    assert.equal(markAsReturned('LN-RET-1', '2026-12-02'), false);
    rec = getAllLoans().find((l) => l.id === 'LN-RET-1');
    assert.equal(rec.returnDate, '2026-12-01');

    assert.equal(revertToActive('LN-RET-1'), true);
    rec = getAllLoans().find((l) => l.id === 'LN-RET-1');
    assert.equal(rec.status, 'ACTIVE');
    assert.equal(rec.returnDate, '');

    assert.equal(revertToActive('LN-RET-1'), false);
    assert.equal(revertToActive('NO-SUCH'), false);
    assert.equal(markAsReturned('NO-SUCH'), false);
  });
});

describe('filterLoans', () => {
  test('null/undefined フィールドを含んでも落ちず、患者請求フィルタが効く', () => {
    seedLoans([
      { id: 'LN-N1', status: 'ACTIVE', ownerType: 'VENDOR', billingType: 'PATIENT_BILLING', itemName: null, patientName: undefined, patientId: null, vendorName: null },
      { id: 'LN-N2', status: 'ACTIVE', ownerType: 'VENDOR', billingType: 'NONE', itemName: '車椅子', patientName: '花子', patientId: 'P2', vendorName: '業者A' },
      { ...LEGACY, id: 'LN-N3' }
    ]);
    assert.doesNotThrow(() => filterLoans({ keyword: '車' }));
    const billed = filterLoans({ billingType: 'PATIENT_BILLING' });
    assert.equal(billed.length, 1);
    assert.equal(billed[0].id, 'LN-N1');
  });
});

describe('印刷HTML', () => {
  test('一覧HTMLはエスケープし、患者請求行を強調する', () => {
    const html = buildLoanListHtml([
      {
        id: 'LN-P1',
        patientId: 'P1',
        patientName: '<script>alert(1)</script>',
        itemName: '車椅子',
        ownerType: 'VENDOR',
        vendorName: '業者&Co',
        billingType: 'PATIENT_BILLING',
        rentalFee: '月額 3,000円',
        loanDate: '2026-12-01',
        dueDate: '2026-12-20',
        status: 'ACTIVE',
        notes: '注意<>'
      }
    ], '患者請求のみ');
    assert.equal(html.includes('<script>alert(1)</script>'), false);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('業者&amp;Co'));
    assert.ok(html.includes('患者請求'));
    assert.ok(html.includes('物品・装具 貸出管理一覧（事務確認用）'));
    assert.ok(html.includes('患者請求のみ'));
  });

  test('連絡票は返却済見出しと患者請求枠を切り替える', () => {
    const activeHtml = buildLoanNoticeSlipHtml({
      patientId: 'P1',
      patientName: '太郎',
      itemName: '車椅子',
      ownerType: 'VENDOR',
      vendorName: '業者A',
      billingType: 'PATIENT_BILLING',
      rentalFee: '月額 3,000円',
      loanDate: '2026-12-01',
      dueDate: '2026-12-20',
      status: 'ACTIVE',
      notes: ''
    });
    assert.ok(activeHtml.includes('物品貸出・請求 連絡票（事務提出用）'));
    assert.equal(activeHtml.includes('物品返却完了 連絡票（事務提出用）'), false);
    assert.ok(activeHtml.includes('患者様へレンタル料をご請求ください'));

    const returnedHtml = buildLoanNoticeSlipHtml({
      patientId: 'P1',
      patientName: '太郎',
      itemName: '杖',
      ownerType: 'HOSPITAL',
      status: 'RETURNED',
      returnDate: '2026-12-10',
      loanDate: '2026-12-01'
    });
    assert.ok(returnedHtml.includes('物品返却完了 連絡票（事務提出用）'));
    assert.equal(returnedHtml.includes('患者様へレンタル料をご請求ください'), false);
    assert.ok(returnedHtml.includes('2026-12-10'));
  });
});
