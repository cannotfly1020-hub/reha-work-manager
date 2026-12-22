// 物品貸出: 事務確認用一覧（A4横）と貸出/返却連絡票（A5横）

import { sanitizeHtml } from '../core/dataNormalizer.js';
import { getLoanBillingType } from '../store/loanStore.js';
import { formatOperatorLabel } from '../store/operatorStore.js';
import { showToast } from '../ui/toast.js';

function formatPrintedAt(date = new Date()) {
  const d = date instanceof Date && !isNaN(date.getTime()) ? date : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function ownerLabel(loan) {
  return loan?.ownerType === 'VENDOR' ? '業者借用' : '院内備品';
}

function statusLabel(loan) {
  return loan?.status === 'RETURNED' ? '返却済' : '貸出中';
}

function billingFeeText(loan) {
  const billing = getLoanBillingType(loan) === 'PATIENT_BILLING' ? '患者請求' : '請求なし';
  const fee = String(loan?.rentalFee || '').trim();
  return fee ? `${billing} / ${fee}` : billing;
}

function openPrintWindow(html, width, height) {
  const printWindow = window.open('', '_blank', `width=${width},height=${height}`);
  if (!printWindow) {
    showToast('印刷ポップアップがブロックされました。ブラウザ設定をご確認ください。', 'warn');
    return null;
  }
  printWindow.document.write(html);
  printWindow.document.close();
  return printWindow;
}

/**
 * 事務確認用一覧の HTML（純粋関数）
 * @param {Array<object>} loans
 * @param {string} [filterSummary]
 * @returns {string}
 */
export function buildLoanListHtml(loans, filterSummary = '') {
  const list = Array.isArray(loans) ? loans : [];
  const printedAt = formatPrintedAt();
  const operator = formatOperatorLabel();
  const rows = list.map((loan, idx) => {
    const patientBilling = getLoanBillingType(loan) === 'PATIENT_BILLING';
    const badge = patientBilling
      ? '<span class="bill-badge">患者請求</span>'
      : '<span class="bill-none">請求なし</span>';
    const fee = sanitizeHtml(loan?.rentalFee || '—');
    return `
      <tr class="${patientBilling ? 'row-bill' : ''}">
        <td class="c">${idx + 1}</td>
        <td>${sanitizeHtml(loan?.patientId || '')}<br><strong>${sanitizeHtml(loan?.patientName || '')}</strong></td>
        <td>${sanitizeHtml(loan?.itemName || '')}</td>
        <td>${sanitizeHtml(ownerLabel(loan))}${loan?.ownerType === 'VENDOR' ? `<br><span class="sub">${sanitizeHtml(loan?.vendorName || '—')}</span>` : ''}</td>
        <td>${badge}<br><span class="sub">${fee}</span></td>
        <td class="c">${sanitizeHtml(loan?.loanDate || '—')}</td>
        <td class="c">${sanitizeHtml(loan?.dueDate || '—')}</td>
        <td class="c">${sanitizeHtml(loan?.returnDate || '—')}</td>
        <td class="c">${sanitizeHtml(statusLabel(loan))}</td>
        <td>${sanitizeHtml(loan?.notes || '')}</td>
        <td class="c check">□</td>
      </tr>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>物品・装具 貸出管理一覧（事務確認用）</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Meiryo UI", Meiryo, sans-serif;
      color: #0f172a;
      margin: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    h1 { font-size: 16pt; margin: 0 0 4px; }
    .meta { font-size: 9pt; color: #334155; margin-bottom: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
    th, td { border: 1px solid #475569; padding: 3px 4px; vertical-align: top; }
    th { background: #e2e8f0; text-align: center; }
    .c { text-align: center; }
    .sub { color: #475569; font-size: 8pt; }
    .check { font-size: 12pt; }
    .bill-badge {
      display: inline-block;
      background: #ffedd5;
      color: #c2410c;
      border: 1px solid #fb923c;
      border-radius: 3px;
      padding: 0 5px;
      font-weight: 800;
    }
    .bill-none { color: #64748b; }
    .row-bill { background: #fff7ed; }
    .row-bill td { font-weight: 700; }
  </style>
</head>
<body>
  <h1>物品・装具 貸出管理一覧（事務確認用）</h1>
  <div class="meta">絞り込み: ${sanitizeHtml(filterSummary || '指定なし')} ／ 出力: ${sanitizeHtml(printedAt)} ／ 操作者: ${sanitizeHtml(operator)}</div>
  <table>
    <thead>
      <tr>
        <th>No</th>
        <th>患者ID・氏名</th>
        <th>物品名</th>
        <th>区分・業者</th>
        <th>請求・料金目安</th>
        <th>貸出日</th>
        <th>返却予定日</th>
        <th>返却日</th>
        <th>状態</th>
        <th>備考</th>
        <th>事務確認</th>
      </tr>
    </thead>
    <tbody>
      ${rows || '<tr><td colspan="11" class="c">該当する貸出記録がありません</td></tr>'}
    </tbody>
  </table>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;
}

/**
 * 貸出/返却連絡票の HTML（純粋関数）
 * @param {object} loan
 * @returns {string}
 */
export function buildLoanNoticeSlipHtml(loan) {
  const rec = loan && typeof loan === 'object' ? loan : {};
  const returned = rec.status === 'RETURNED';
  const title = returned ? '物品返却完了 連絡票（事務提出用）' : '物品貸出・請求 連絡票（事務提出用）';
  const patientBilling = getLoanBillingType(rec) === 'PATIENT_BILLING';
  const printedAt = formatPrintedAt();
  const billingBox = patientBilling
    ? `<div class="bill-box">※業者より病院が借り上げ → 患者様へレンタル料をご請求ください（返却時の請求終了確認用）</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>${sanitizeHtml(title)}</title>
  <style>
    @page { size: A5 landscape; margin: 8mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Meiryo UI", Meiryo, sans-serif;
      color: #0f172a;
      margin: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    h1 { font-size: 13pt; margin: 0 0 8px; text-align: center; }
    .row { display: flex; justify-content: space-between; border-bottom: 1px solid #cbd5e1; padding: 4px 0; font-size: 10pt; }
    .label { color: #475569; }
    .bill-box {
      margin-top: 8px;
      border: 2px solid #ea580c;
      background: #fff7ed;
      color: #9a3412;
      font-weight: 800;
      padding: 8px;
      font-size: 10pt;
    }
    .signs { display: flex; gap: 16px; margin-top: 14px; }
    .sign { flex: 1; border: 1px solid #334155; height: 52px; padding: 4px 8px; font-size: 9pt; }
    .foot { margin-top: 8px; font-size: 8.5pt; color: #475569; text-align: right; }
  </style>
</head>
<body>
  <h1>${sanitizeHtml(title)}</h1>
  <div class="row"><span class="label">患者</span><strong>${sanitizeHtml(rec.patientId || '')} ${sanitizeHtml(rec.patientName || '')}</strong></div>
  <div class="row"><span class="label">貸出物品名</span><strong>${sanitizeHtml(rec.itemName || '')}</strong></div>
  <div class="row"><span class="label">区分</span><span>${sanitizeHtml(ownerLabel(rec))}</span></div>
  <div class="row"><span class="label">業者名</span><span>${sanitizeHtml(rec.vendorName || '—')}</span></div>
  <div class="row"><span class="label">貸出日</span><span>${sanitizeHtml(rec.loanDate || '—')}</span></div>
  <div class="row"><span class="label">返却予定日</span><span>${sanitizeHtml(rec.dueDate || '—')}</span></div>
  ${returned ? `<div class="row"><span class="label">返却日</span><span>${sanitizeHtml(rec.returnDate || '—')}</span></div>` : ''}
  <div class="row"><span class="label">レンタル料目安</span><span>${sanitizeHtml(rec.rentalFee || '—')}</span></div>
  <div class="row"><span class="label">備考</span><span>${sanitizeHtml(rec.notes || '—')}</span></div>
  ${billingBox}
  <div class="signs">
    <div class="sign">担当セラピスト 印</div>
    <div class="sign">事務受付 印</div>
  </div>
  <div class="foot">出力: ${sanitizeHtml(printedAt)}</div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;
}

/**
 * @param {Array<object>} loans
 * @param {string} [filterSummary]
 */
export function printLoanList(loans, filterSummary = '') {
  openPrintWindow(buildLoanListHtml(loans, filterSummary), 1100, 780);
}

/**
 * @param {object} loan
 */
export function printLoanNoticeSlip(loan) {
  if (!loan) {
    showToast('連絡票の対象が見つかりません', 'warn');
    return;
  }
  openPrintWindow(buildLoanNoticeSlipHtml(loan), 780, 620);
}
