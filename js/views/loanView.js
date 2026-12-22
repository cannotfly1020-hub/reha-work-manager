// js/views/loanView.js
// VIEW 4: リハビリ物品・装具貸出テーブル・返却・登録/編集モーダル制御層

import { sanitizeHtml } from '../core/dataNormalizer.js';
import { getLocalDateStr } from '../core/dateUtils.js';
import {
  filterLoans, registerLoan, updateLoan, markAsReturned, revertToActive, deleteLoan,
  getAllLoans, getLoanBillingType
} from '../store/loanStore.js';
import { getAllPatients } from '../store/patientStore.js';
import { printLoanList, printLoanNoticeSlip } from '../print/loanPrint.js';
import { showToast } from '../ui/toast.js';

function currentFilterOptions() {
  const keyword = document.getElementById('loanSearchInput')?.value || '';
  const status = document.getElementById('loanStatusFilter')?.value || 'ALL';
  const ownerType = document.getElementById('loanOwnerFilter')?.value || 'ALL';
  const billingOnly = Boolean(document.getElementById('loanPatientBillingOnly')?.checked);
  return {
    keyword,
    status,
    ownerType,
    billingType: billingOnly ? 'PATIENT_BILLING' : 'ALL'
  };
}

function currentFilterSummary() {
  const opts = currentFilterOptions();
  const statusLabel = { ALL: '全ステータス', ACTIVE: '貸出中', RETURNED: '返却済' }[opts.status] || opts.status;
  const ownerLabel = { ALL: '全所有区分', HOSPITAL: '院内備品', VENDOR: '業者借用' }[opts.ownerType] || opts.ownerType;
  const billing = opts.billingType === 'PATIENT_BILLING' ? '患者請求のみ' : '請求区分すべて';
  const kw = opts.keyword.trim() ? `検索「${opts.keyword.trim()}」` : '検索なし';
  return `${statusLabel} / ${ownerLabel} / ${billing} / ${kw}`;
}

function findLoan(loanId) {
  return getAllLoans().find((item) => item.id === loanId) || null;
}

function loanConfirmLabel(loan) {
  const name = loan?.patientName || '（氏名なし）';
  const item = loan?.itemName || '（品名なし）';
  return `${name} 様の「${item}」`;
}

function syncVendorBillingUi() {
  const ownerType = document.getElementById('loanOwnerType')?.value || 'HOSPITAL';
  const vendorGroup = document.getElementById('loanVendorGroup');
  const billingGroup = document.getElementById('loanBillingGroup');
  const feeGroup = document.getElementById('loanRentalFeeGroup');
  const billingSelect = document.getElementById('loanBillingType');
  const isVendor = ownerType === 'VENDOR';

  if (vendorGroup) vendorGroup.style.display = isVendor ? 'block' : 'none';
  if (billingGroup) billingGroup.style.display = isVendor ? 'block' : 'none';
  if (!isVendor && billingSelect) billingSelect.value = 'NONE';

  const billing = billingSelect?.value || 'NONE';
  const showFee = isVendor || billing === 'PATIENT_BILLING';
  if (feeGroup) feeGroup.style.display = showFee ? 'block' : 'none';
}

function fillPatientSelect(selectedId = '') {
  const patientSelect = document.getElementById('loanPatientSelect');
  if (!patientSelect) return;
  const patients = getAllPatients();
  patientSelect.innerHTML = '<option value="">-- 対象患者を選択してください --</option>' +
    patients.map((p) => `<option value="${p.id}" data-name="${sanitizeHtml(p.name)}">${p.id} - ${sanitizeHtml(p.name)} (${p.category === 'INPATIENT' ? '入院' : '外来'})</option>`).join('');
  if (selectedId) patientSelect.value = selectedId;
}

export function initLoanView() {
  const searchInput = document.getElementById('loanSearchInput');
  const statusFilter = document.getElementById('loanStatusFilter');
  const ownerFilter = document.getElementById('loanOwnerFilter');
  const billingOnly = document.getElementById('loanPatientBillingOnly');
  const btnNew = document.getElementById('btnNewLoan');
  const btnPrint = document.getElementById('btnPrintLoanList');

  searchInput?.addEventListener('input', () => renderLoanView());
  statusFilter?.addEventListener('change', () => renderLoanView());
  ownerFilter?.addEventListener('change', () => renderLoanView());
  billingOnly?.addEventListener('change', () => renderLoanView());

  btnNew?.addEventListener('click', openLoanRegisterModal);
  btnPrint?.addEventListener('click', () => {
    printLoanList(filterLoans(currentFilterOptions()), currentFilterSummary());
  });

  setupLoanModalListeners();
}

export function renderLoanView() {
  const container = document.getElementById('loanTableContainer');
  if (!container) return;

  const loans = filterLoans(currentFilterOptions());

  if (loans.length === 0) {
    container.innerHTML = '<div style="padding:32px; text-align:center; color:#94a3b8; font-size:0.85rem;">該当する貸出記録がありません</div>';
    return;
  }

  let html = `
    <table class="modern-table" style="width:100%; table-layout:auto; font-size:0.78rem;">
      <thead>
        <tr>
          <th style="padding:6px 6px;">No</th>
          <th style="padding:6px 8px;">対象患者</th>
          <th style="padding:6px 8px;">物品・装具名</th>
          <th style="padding:6px 6px; text-align:center;">区分 / 業者</th>
          <th style="padding:6px 6px;">貸出日 / 返却期日</th>
          <th style="padding:6px 6px; text-align:center; width:64px;">状態</th>
          <th style="padding:6px 6px;">備考</th>
          <th style="padding:6px 6px; text-align:center; width:168px;">操作</th>
        </tr>
      </thead>
      <tbody>
  `;

  const todayStr = getLocalDateStr();

  loans.forEach((item) => {
    const isActive = item.status === 'ACTIVE';
    const isOverdue = isActive && item.dueDate && item.dueDate < todayStr;
    const billingType = getLoanBillingType(item);

    let statusBadge = '<span style="background:#dcfce7; color:#15803d; padding:2px 6px; border-radius:3px; font-weight:700; font-size:0.72rem;">返却済</span>';
    if (isActive) {
      statusBadge = isOverdue
        ? '<span style="background:#ffe4e6; color:#e11d48; padding:2px 6px; border-radius:3px; font-weight:700; font-size:0.72rem;">期限超過</span>'
        : '<span style="background:#e0f2fe; color:#0369a1; padding:2px 6px; border-radius:3px; font-weight:700; font-size:0.72rem;">貸出中</span>';
    }

    const billingBadge = billingType === 'PATIENT_BILLING'
      ? `<br><span style="display:inline-block; margin-top:2px; background:#ffedd5; color:#c2410c; border:1px solid #fb923c; padding:1px 6px; border-radius:3px; font-weight:800; font-size:0.68rem;">患者請求</span>`
      : '';
    const feeLine = item.rentalFee
      ? `<br><span style="font-size:0.68rem; color:#9a3412;">${sanitizeHtml(item.rentalFee)}</span>`
      : '';

    const ownerDisplay = item.ownerType === 'VENDOR'
      ? `<span style="color:#7c3aed; font-weight:700;">業者借用</span><br><span style="font-size:0.68rem; color:#64748b;">${sanitizeHtml(item.vendorName || '-')}</span>${billingBadge}${feeLine}`
      : `<span style="color:#475569; font-weight:700;">院内備品</span>`;

    const dateDisplay = isActive
      ? `
      <div style="white-space:nowrap;">出: ${sanitizeHtml(item.loanDate || '-')}</div>
      <div style="white-space:nowrap; ${isOverdue ? 'color:#e11d48; font-weight:700;' : 'color:#64748b;'}">
        期: ${sanitizeHtml(item.dueDate || '指定なし')}
      </div>`
      : `
      <div style="white-space:nowrap;">貸出日: ${sanitizeHtml(item.loanDate || '-')}</div>
      <div style="white-space:nowrap; color:#64748b;">返却日: ${sanitizeHtml(item.returnDate || '—')}</div>`;

    const actionBtns = isActive
      ? `<button class="btn-return-loan" data-id="${sanitizeHtml(item.id)}" style="padding:2px 6px; font-size:0.72rem; background:#0284c7; color:#fff; border:none; border-radius:3px; cursor:pointer; margin:1px;">返却</button>`
      : `<button class="btn-revert-loan" data-id="${sanitizeHtml(item.id)}" style="padding:2px 6px; font-size:0.72rem; background:#0f766e; color:#fff; border:none; border-radius:3px; cursor:pointer; margin:1px;">戻す</button>`;

    html += `
      <tr>
        <td style="padding:6px 6px; font-size:0.72rem; color:#64748b;">${sanitizeHtml(item.id)}</td>
        <td style="padding:6px 8px; white-space:nowrap;">
          <strong>${sanitizeHtml(item.patientName)}</strong><br>
          <span style="font-size:0.68rem; color:#64748b;">ID: ${sanitizeHtml(item.patientId)}</span>
        </td>
        <td style="padding:6px 8px;">
          <strong style="color:#0f172a;">${sanitizeHtml(item.itemName)}</strong>
        </td>
        <td style="padding:6px 6px; text-align:center;">${ownerDisplay}</td>
        <td style="padding:6px 6px; font-size:0.73rem;">${dateDisplay}</td>
        <td style="padding:6px 6px; text-align:center;">${statusBadge}</td>
        <td style="padding:6px 6px; font-size:0.73rem; color:#64748b; max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${sanitizeHtml(item.notes || '')}">
          ${sanitizeHtml(item.notes || '-')}
        </td>
        <td style="padding:6px 6px; text-align:center; white-space:nowrap;">
          ${actionBtns}
          <button class="btn-edit-loan" data-id="${sanitizeHtml(item.id)}" style="padding:2px 6px; font-size:0.72rem; background:#fff; border:1px solid #94a3b8; color:#0f172a; border-radius:3px; cursor:pointer; margin:1px;">編集</button>
          <button class="btn-slip-loan" data-id="${sanitizeHtml(item.id)}" style="padding:2px 6px; font-size:0.72rem; background:#fff; border:1px solid #0284c7; color:#0369a1; border-radius:3px; cursor:pointer; margin:1px;">連絡票</button>
          <button class="btn-delete-loan" data-id="${sanitizeHtml(item.id)}" style="padding:2px 5px; font-size:0.72rem; background:#fff; border:1px solid #cbd5e1; color:#ef4444; border-radius:3px; cursor:pointer; margin:1px;">削除</button>
        </td>
      </tr>
    `;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;
  attachLoanTableEvents(container);
}

function attachLoanTableEvents(container) {
  container.querySelectorAll('.btn-return-loan').forEach((btn) => {
    btn.addEventListener('click', () => {
      const loan = findLoan(btn.dataset.id);
      if (!loan) return;
      if (!window.confirm(`${loanConfirmLabel(loan)}を返却済みにしますか？`)) return;
      const success = markAsReturned(btn.dataset.id);
      if (success) {
        showToast('物品を返却済みに更新しました', 'success');
        renderLoanView();
      }
    });
  });

  container.querySelectorAll('.btn-revert-loan').forEach((btn) => {
    btn.addEventListener('click', () => {
      const loan = findLoan(btn.dataset.id);
      if (!loan) return;
      if (!window.confirm(`${loanConfirmLabel(loan)}を貸出中に戻しますか？`)) return;
      const success = revertToActive(btn.dataset.id);
      if (success) {
        const statusFilter = document.getElementById('loanStatusFilter')?.value || 'ALL';
        if (statusFilter === 'RETURNED') {
          showToast('貸出中に戻しました（ステータスを『貸出中』に切り替えると表示されます）', 'success');
        } else {
          showToast('貸出中に戻しました', 'success');
        }
        renderLoanView();
      }
    });
  });

  container.querySelectorAll('.btn-edit-loan').forEach((btn) => {
    btn.addEventListener('click', () => openLoanEditModal(btn.dataset.id));
  });

  container.querySelectorAll('.btn-slip-loan').forEach((btn) => {
    btn.addEventListener('click', () => {
      const loan = findLoan(btn.dataset.id);
      printLoanNoticeSlip(loan);
    });
  });

  container.querySelectorAll('.btn-delete-loan').forEach((btn) => {
    btn.addEventListener('click', () => {
      const loan = findLoan(btn.dataset.id);
      if (!loan) return;
      if (!window.confirm(`${loanConfirmLabel(loan)}の貸出記録を削除しますか？`)) return;
      const success = deleteLoan(btn.dataset.id);
      if (success) {
        showToast('貸出レコードを削除しました', 'warn');
        renderLoanView();
      }
    });
  });
}

function setupLoanModalListeners() {
  const modal = document.getElementById('modalLoanRegister');
  const btnClose = document.getElementById('btnCloseLoanModal');
  const form = document.getElementById('loanRegisterForm');
  const ownerSelect = document.getElementById('loanOwnerType');
  const billingSelect = document.getElementById('loanBillingType');

  btnClose?.addEventListener('click', () => modal.classList.remove('active'));
  ownerSelect?.addEventListener('change', () => syncVendorBillingUi());
  billingSelect?.addEventListener('change', () => syncVendorBillingUi());

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const patientSelect = document.getElementById('loanPatientSelect');
    const selectedOption = patientSelect.options[patientSelect.selectedIndex];
    const editId = document.getElementById('loanEditId')?.value || '';
    const ownerType = document.getElementById('loanOwnerType').value;

    const rawData = {
      patientId: patientSelect.value,
      patientName: selectedOption ? selectedOption.dataset.name : '',
      itemName: document.getElementById('loanItemName').value,
      ownerType,
      vendorName: document.getElementById('loanVendorName')?.value || '',
      loanDate: document.getElementById('loanDate').value,
      dueDate: document.getElementById('loanDueDate').value,
      notes: document.getElementById('loanNotes').value,
      billingType: ownerType === 'VENDOR' ? (document.getElementById('loanBillingType')?.value || 'NONE') : 'NONE',
      rentalFee: document.getElementById('loanRentalFee')?.value || ''
    };

    const res = editId ? updateLoan(editId, rawData) : registerLoan(rawData);
    if (!res.success) {
      if (!res.storageFailed) showToast(res.message || (editId ? '貸出の更新に失敗しました' : '貸出登録に失敗しました'), 'error');
      return;
    }

    modal.classList.remove('active');
    showToast(editId ? `貸出を更新しました: ${res.loan.itemName}` : `貸出登録完了: ${res.loan.itemName}`, 'success');
    renderLoanView();
  });
}

function resetLoanFormFields() {
  const editId = document.getElementById('loanEditId');
  if (editId) editId.value = '';
  document.getElementById('loanItemName').value = '';
  document.getElementById('loanDate').value = getLocalDateStr();
  document.getElementById('loanDueDate').value = '';
  document.getElementById('loanNotes').value = '';
  const vendor = document.getElementById('loanVendorName');
  if (vendor) vendor.value = '';
  const fee = document.getElementById('loanRentalFee');
  if (fee) fee.value = '';
  const ownerSelect = document.getElementById('loanOwnerType');
  if (ownerSelect) ownerSelect.value = 'HOSPITAL';
  const billing = document.getElementById('loanBillingType');
  if (billing) billing.value = 'NONE';
  syncVendorBillingUi();
}

export function openLoanRegisterModal() {
  const modal = document.getElementById('modalLoanRegister');
  const title = document.getElementById('loanModalTitle');
  const submit = document.getElementById('btnSubmitLoanForm');
  fillPatientSelect('');
  resetLoanFormFields();
  if (title) title.textContent = '新規物品・装具貸出';
  if (submit) submit.textContent = '登録';
  modal.classList.add('active');
}

export function openLoanEditModal(loanId) {
  const loan = findLoan(loanId);
  if (!loan) {
    showToast('編集対象の貸出記録が見つかりません', 'warn');
    return;
  }
  const modal = document.getElementById('modalLoanRegister');
  const title = document.getElementById('loanModalTitle');
  const submit = document.getElementById('btnSubmitLoanForm');
  fillPatientSelect(loan.patientId || '');
  const editId = document.getElementById('loanEditId');
  if (editId) editId.value = loan.id;
  document.getElementById('loanItemName').value = loan.itemName || '';
  document.getElementById('loanDate').value = loan.loanDate || getLocalDateStr();
  document.getElementById('loanDueDate').value = loan.dueDate || '';
  document.getElementById('loanNotes').value = loan.notes || '';
  const ownerSelect = document.getElementById('loanOwnerType');
  if (ownerSelect) ownerSelect.value = loan.ownerType === 'VENDOR' ? 'VENDOR' : 'HOSPITAL';
  const vendor = document.getElementById('loanVendorName');
  if (vendor) vendor.value = loan.vendorName || '';
  const billing = document.getElementById('loanBillingType');
  if (billing) billing.value = getLoanBillingType(loan);
  const fee = document.getElementById('loanRentalFee');
  if (fee) fee.value = loan.rentalFee || '';
  syncVendorBillingUi();
  if (title) title.textContent = '物品・装具貸出の編集';
  if (submit) submit.textContent = '更新';
  modal.classList.add('active');
}
