// js/views/patientView.js
// VIEW 3: 患者台帳・算定期限管理・計画書2行表示・通院中/終了ステータス管理・患者登録編集モーダル制御層
// ★exitDate 到来で継続→終了を動的自動判定（evaluatePatientStatus）

import { sanitizeHtml, normalizeToKatakana } from '../core/dataNormalizer.js';
import { calculatePatientDeadlines } from '../core/deadlineCalc.js';
import {
  getPatientById, upsertPatient, deletePatient, searchPatients,
  PATIENT_STATUS, evaluatePatientStatus, shouldOfferPlanStatusReset
} from '../store/patientStore.js';
import { getTherapistById } from '../store/therapistStore.js';
import { aggregateFromAppSchedule } from '../store/scheduleStore.js';
import {
  buildHomeVisitPayload, buildHomeVisitUrl, pickMainTherapistId, formatHomeVisitPdfDate
} from '../core/homeVisitLink.js';
import { showToast } from '../ui/toast.js';
import { printInpatientDeadlineA6 } from '../print/inpatientDeadlineA6Print.js';

const HOME_VISIT_NOT_LAUNCHED_MESSAGE =
  '家屋調査報告書アプリを起動できませんでした。アプリがインストールされているか確認してください';

let editingPatientId = null;
let patientSortKey = 'ID_ASC';

export function initPatientView() {
  const searchInput = document.getElementById('patientSearchInput');
  const catFilter = document.getElementById('patientCategoryFilter');
  const statusFilter = document.getElementById('patientStatusFilter');
  const sortSelect = document.getElementById('patientSortSelect');
  const btnNew = document.getElementById('btnNewPatient');
  const btnPrintA6 = document.getElementById('btnPrintInpatientDeadlineA6');

  searchInput?.addEventListener('input', () => renderPatientView());
  catFilter?.addEventListener('change', () => renderPatientView());
  statusFilter?.addEventListener('change', () => renderPatientView());
  sortSelect?.addEventListener('change', (e) => {
    patientSortKey = e.target.value;
    renderPatientView();
  });
  btnNew?.addEventListener('click', () => openPatientModal(null));
  btnPrintA6?.addEventListener('click', () => {
    try {
      printInpatientDeadlineA6();
    } catch (err) {
      console.error('[patientView] printInpatientDeadlineA6 error:', err);
      showToast('リハ期限表の印刷に失敗しました', 'error');
    }
  });

  setupPatientModalListeners();
}

/** YYYY-MM-DD → YYYY/MM/DD */
function formatSlashDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}/${m[2]}/${m[3]}`;
  return dateStr.trim();
}

/** YYYY-MM-DD → M/D */
function formatShortMd(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return `${parseInt(m[2], 10)}/${parseInt(m[3], 10)}`;
}

/** 今日を YYYY-MM-DD で返す */
function todayYmd() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * 終了・退院日（正本 exitDate）。旧フィールドは下位互換で読取のみ
 * @param {Object} patient
 * @returns {string} YYYY-MM-DD
 */
function resolvePatientExitDate(patient) {
  return evaluatePatientStatus(patient).exitDateStr
    || (patient?.exitDate || patient?.discontinuedDate || patient?.endDate
      || patient?.dischargeDate || patient?.plannedDischargeDate || '').toString().slice(0, 10);
}

/**
 * 基準日時点で退院・終了済みか（exitDate 当日以降の動的判定）
 * @param {Object} patient
 * @param {Date|string} [asOf=new Date()]
 * @returns {boolean}
 */
export function isPatientDischarged(patient, asOf = new Date()) {
  return evaluatePatientStatus(patient, asOf).isEffectiveDiscontinued;
}

/**
 * 日付入力と状態セレクトを exitDate ルールで整合
 * - 未来日 → 継続（退院予定）
 * - 当日・過去 → 終了
 * - 空 → 継続
 */
function syncStatusFromExitDate(statusSelect, exitDateInput) {
  if (!statusSelect || !exitDateInput) return;
  const dateVal = exitDateInput.value || '';
  if (!dateVal) {
    statusSelect.value = PATIENT_STATUS.ACTIVE;
  } else if (todayYmd() >= dateVal) {
    statusSelect.value = PATIENT_STATUS.DISCONTINUED;
  } else {
    statusSelect.value = PATIENT_STATUS.ACTIVE;
  }
  syncStatusSelectStyle(statusSelect);
}

/**
 * 計画書フェーズ＋総合計画評価料2切替日セル
 * @param {Object} patient
 * @param {Object} deadlines
 * @returns {string}
 */
function getPlanPhaseCellHtml(patient, deadlines) {
  const isCare = patient.careInsuranceType === 'CARE';
  // 要介護かつ評価2切替日到達済み → 保存値が未更新でも計画2フェーズとして動的表示
  const reachedPlan2 = isCare && Boolean(deadlines?.isPlan2Required);
  const storedPlan2 = patient.planStatus === 'PLAN_2_FOLLOW';

  let badgeHtml = '<span style="color:#64748b; font-size:0.72rem;">未算定(初回)</span>';
  if (storedPlan2) {
    badgeHtml = '<span style="color:#7c3aed; font-weight:800; background:#f5f3ff; border:1px solid #ddd6fe; padding:2px 5px; border-radius:3px; font-size:0.72rem;">計2継続(196点)</span>';
  } else if (reachedPlan2) {
    // 台帳が未算定/計画1のままでも、期日到達で計画2へ動的反映（要支援・医療のみは対象外）
    badgeHtml = '<span style="color:#b45309; font-weight:800; background:#fffbeb; border:1px solid #fcd34d; padding:2px 5px; border-radius:3px; font-size:0.72rem;" title="評価2の初回算定（240点）のタイミングです">計2移行(初回240点)</span>';
  } else if (patient.planStatus === 'PLAN_1_FOLLOW') {
    badgeHtml = '<span style="color:#0369a1; font-weight:700; background:#e0f2fe; padding:2px 5px; border-radius:3px; font-size:0.72rem;">計1継続(240点)</span>';
  }

  let subTextHtml = '';
  // 評価2切替日は要介護（CARE）のみ表示。要支援は評価料2対象外
  if (isCare && deadlines.plan2TransitionDateStr) {
    const switchSlash = formatSlashDate(deadlines.plan2TransitionDateStr);
    if (reachedPlan2 || storedPlan2) {
      subTextHtml = `<div class="plan2-switch-date" style="font-size:0.68rem; color:#7c3aed; font-weight:700; margin-top:3px; line-height:1.3;">評価2切替日: ${switchSlash} <span style="font-weight:600;">(到達済)</span></div>`;
    } else {
      const remain = deadlines.plan2RemainingDays !== null ? ` <span style="color:#0284c7; font-weight:600;">(残${deadlines.plan2RemainingDays}日)</span>` : '';
      subTextHtml = `<div class="plan2-switch-date" style="font-size:0.68rem; color:#5b21b6; font-weight:700; margin-top:3px; line-height:1.3;">評価2切替日: ${switchSlash}${remain}</div>`;
    }
  }

  return `<div class="plan-phase-cell">${badgeHtml}${subTextHtml}</div>`;
}

/**
 * 早期加算セル（ステータス＋60点／25点満了日）
 * @param {Object} patient
 * @param {Object} deadlines
 * @returns {string}
 */
function getEarlyBonusCellHtml(patient, deadlines) {
  const isOut = patient.category === 'OUTPATIENT';
  if (isOut) {
    return '<span class="text-muted" style="color:#94a3b8; font-size:0.72rem;">- (外来対象外)</span>';
  }

  const earlyStart = deadlines.earlyStartDateStr
    || patient.priorAdmissionDate
    || patient.admissionDate
    || '';
  if (!earlyStart) {
    return '<span class="text-muted" style="color:#94a3b8; font-size:0.72rem;">入院日未設定</span>';
  }

  const eb = deadlines.earlyBonus || {};
  let badgeHtml = '';
  if (eb.phase === 'PHASE_1' && eb.points > 0) {
    badgeHtml = '<span class="early-badge early-badge-60" style="background:#d1fae5; color:#059669; padding:1px 5px; border-radius:3px; font-weight:700; font-size:0.72rem;">早60点</span>';
  } else if (eb.phase === 'PHASE_2' && eb.points > 0) {
    badgeHtml = '<span class="early-badge early-badge-25" style="background:#e0f2fe; color:#0284c7; padding:1px 5px; border-radius:3px; font-weight:700; font-size:0.72rem;">早25点</span>';
  } else {
    badgeHtml = '<span class="early-badge early-badge-done" style="background:#f1f5f9; color:#64748b; padding:1px 5px; border-radius:3px; font-weight:700; font-size:0.72rem;">満了</span>';
  }

  const p1Slash = formatSlashDate(deadlines.earlyPhase1EndDateStr || eb.phase1EndDateStr);
  const p2Slash = formatSlashDate(deadlines.earlyPhase2EndDateStr || eb.phase2EndDateStr);
  const datesHtml = (p1Slash || p2Slash)
    ? `<div class="early-bonus-dates" style="font-size:0.68rem; color:#475569; margin-top:3px; line-height:1.35; text-align:left;">
        <div><span style="color:#0284c7; font-weight:600;">60点満了:</span> ${p1Slash || '-'}</div>
        <div><span style="color:#64748b; font-weight:600;">25点満了:</span> ${p2Slash || '-'}</div>
      </div>`
    : '';

  return `<div class="early-bonus-cell" style="display:inline-flex; flex-direction:column; align-items:center;">${badgeHtml}${datesHtml}</div>`;
}

function comparePatientId(a, b) {
  return (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
}

function compareDateDesc(aDate, bDate) {
  const a = aDate || '';
  const b = bDate || '';
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return b.localeCompare(a);
}

function sortPatientList(list, sortKey) {
  const today = new Date();
  return [...list].sort((a, b) => {
    let diff = 0;
    if (sortKey === 'KANA_ASC') {
      const kanaA = normalizeToKatakana(a.nameKana || a.name || '');
      const kanaB = normalizeToKatakana(b.nameKana || b.name || '');
      diff = kanaA.localeCompare(kanaB, 'ja');
    } else if (sortKey === 'DEADLINE_URGENT') {
      const remainA = calculatePatientDeadlines(a, today).remainingDays;
      const remainB = calculatePatientDeadlines(b, today).remainingDays;
      const scoreA = typeof remainA === 'number' ? remainA : 9999;
      const scoreB = typeof remainB === 'number' ? remainB : 9999;
      diff = scoreA - scoreB;
    } else if (sortKey === 'ONSET_DESC') {
      diff = compareDateDesc(a.onsetDate, b.onsetDate);
    } else if (sortKey === 'ADMISSION_DESC') {
      diff = compareDateDesc(a.admissionDate, b.admissionDate);
    } else {
      diff = comparePatientId(a, b);
    }
    return diff || comparePatientId(a, b);
  });
}

export function renderPatientView() {
  const container = document.getElementById('patientTableContainer');
  if (!container) return;

  const keyword = document.getElementById('patientSearchInput')?.value || '';
  const category = document.getElementById('patientCategoryFilter')?.value || 'ALL';
  const statusFilter = document.getElementById('patientStatusFilter')?.value || 'ACTIVE';

  // 動的ステータス判定のため一旦全件取得し、フィルターで振り分け
  let patients = searchPatients(keyword, category, true);

  if (statusFilter === 'ACTIVE') {
    patients = patients.filter((p) => !evaluatePatientStatus(p).isEffectiveDiscontinued);
  } else if (statusFilter === 'DISCONTINUED') {
    patients = patients.filter((p) => evaluatePatientStatus(p).isEffectiveDiscontinued);
  }

  patients = sortPatientList(patients, patientSortKey);

  if (patients.length === 0) {
    container.innerHTML = '<div style="padding:32px; text-align:center; color:#94a3b8; font-size:0.85rem;">該当する患者データがありません</div>';
    return;
  }

  let html = `
    <table class="modern-table" style="width:100%; table-layout:auto; font-size:0.78rem;">
      <thead>
        <tr>
          <th style="padding:6px 6px; text-align:center; width:64px;">状態</th>
          <th style="padding:6px 6px;">ID</th>
          <th style="padding:6px 8px;">患者氏名</th>
          <th style="padding:6px 6px;">疾患名</th>
          <th style="padding:6px 4px; text-align:center;">区分</th>
          <th style="padding:6px 4px; text-align:center;">疾患区分</th>
          <th style="padding:6px 4px; text-align:center;">介護認定</th>
          <th style="padding:6px 6px;">入院日</th>
          <th style="padding:6px 6px;">起算日</th>
          <th style="padding:6px 6px; text-align:center;">早期加算</th>
          <th style="padding:6px 6px;">上限日(残日)</th>
          <th style="padding:6px 6px; text-align:center;">計画書フェーズ / 移行予定</th>
          <th style="padding:6px 6px; text-align:center; width:78px;">操作</th>
        </tr>
      </thead>
      <tbody>
  `;

  const today = new Date();
  patients.forEach((p) => {
    const dl = calculatePatientDeadlines(p, today);
    const isOut = p.category === 'OUTPATIENT';
    const ev = evaluatePatientStatus(p, today);
    const isDiscontinued = ev.isEffectiveDiscontinued;
    const exitDate = ev.exitDateStr || resolvePatientExitDate(p);

    let statusBadge = isDiscontinued
      ? (isOut
        ? '<span style="background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; padding:2px 5px; border-radius:3px; font-weight:700; font-size:0.68rem;">■ 終了</span>'
        : '<span class="badge-discharged" style="background:#ffedd5; color:#9a3412; border:1px solid #fdba74; padding:2px 5px; border-radius:3px; font-weight:700; font-size:0.68rem;">■ 退院済</span>')
      : '<span style="background:#dcfce7; color:#15803d; border:1px solid #86efac; padding:2px 5px; border-radius:3px; font-weight:700; font-size:0.68rem;">● 継続</span>';

    const catBadge = isOut ? '<span style="color:#2563eb; font-weight:700;">外</span>' : '<span style="color:#d97706; font-weight:700;">入</span>';

    // 氏名横バッジ: 到達済み＝退院済/終了、未来＝退院予定
    let nameSideBadge = '';
    if (exitDate) {
      const md = formatShortMd(exitDate);
      if (ev.isEffectiveDiscontinued) {
        nameSideBadge = `<span class="badge-discharge-date" title="終了・退院日">${md} ${isOut ? '終了' : '退院済'}</span>`;
      } else if (ev.isPlannedFuture) {
        nameSideBadge = `<span class="badge-discharge-planned" title="終了・退院予定日">${md} 退院予定</span>`;
      }
    }

    const earlyCellHtml = getEarlyBonusCellHtml(p, dl);

    let limitDisplay = '<span style="color:#94a3b8;">上限なし</span>';
    if (dl.limitDateStr) {
      if (dl.isLimitExceeded) {
        limitDisplay = `<span style="color:#e11d48; font-weight:700;">超過 (${dl.remainingDays}日)</span>`;
      } else {
        const warnStyle = (dl.remainingDays <= 30) ? 'color:#d97706; font-weight:700;' : 'color:#334155;';
        limitDisplay = `<span style="${warnStyle}">${formatSlashDate(dl.limitDateStr)} (${dl.remainingDays}日)</span>`;
      }
    }

    let careDisplay = '<span style="color:#94a3b8;">なし</span>';
    if (p.careInsuranceType === 'CARE') careDisplay = '<span style="color:#7c3aed; font-weight:700;">要介護</span>';
    else if (p.careInsuranceType === 'SUPPORT') careDisplay = '<span style="color:#059669; font-weight:700;">要支援</span>';
    else if (p.careInsuranceType === 'APPLYING') careDisplay = '<span style="color:#d97706; font-weight:700;">申請中</span>';

    const rowStyle = isDiscontinued ? 'opacity:0.68; background:#f8fafc;' : '';

    html += `
      <tr style="${rowStyle}">
        <td style="padding:6px 6px; text-align:center;">${statusBadge}</td>
        <td style="padding:6px 6px;"><strong>${p.id}</strong></td>
        <td style="padding:6px 8px; white-space:nowrap;"><strong>${sanitizeHtml(p.name)}</strong>${nameSideBadge ? ` ${nameSideBadge}` : ''}<br><span style="font-size:0.68rem; color:#64748b;">${sanitizeHtml(p.nameKana || '')}</span></td>
        <td style="padding:6px 6px; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${sanitizeHtml(p.diseaseName || '')}">${sanitizeHtml(p.diseaseName || '-')}</td>
        <td style="padding:6px 4px; text-align:center;">${catBadge}</td>
        <td style="padding:6px 4px; text-align:center;"><span style="font-size:0.72rem; background:#f1f5f9; padding:1px 4px; border-radius:3px;">${dl.diseaseLabel}</span></td>
        <td style="padding:6px 4px; text-align:center;">${careDisplay}</td>
        <td style="padding:6px 6px; font-size:0.75rem; white-space:nowrap;">${formatSlashDate(p.admissionDate) || '-'}</td>
        <td style="padding:6px 6px; font-size:0.75rem; white-space:nowrap;">${formatSlashDate(p.onsetDate || p.admissionDate) || '-'}</td>
        <td style="padding:6px 6px; text-align:center; vertical-align:middle;">${earlyCellHtml}</td>
        <td style="padding:6px 6px; font-size:0.75rem; white-space:nowrap;">${limitDisplay}</td>
        <td style="padding:6px 6px; text-align:center; vertical-align:middle;">${getPlanPhaseCellHtml(p, dl)}</td>
        <td style="padding:6px 6px; text-align:center;">
          <div style="display:flex; flex-direction:column; gap:3px; align-items:stretch;">
            <button class="btn-edit-patient" data-id="${p.id}" style="padding:2px 6px; font-size:0.72rem; border:1px solid #cbd5e1; background:#fff; border-radius:4px; cursor:pointer;">編集</button>
            <button class="btn-home-visit-report" data-id="${p.id}" title="家屋調査報告書を作成（reha-home-visit を起動）" style="padding:2px 6px; font-size:0.68rem; border:1px solid #99f6e4; background:#f0fdfa; color:#0f766e; border-radius:4px; cursor:pointer; white-space:nowrap;">🏠 家屋調査</button>
            <button class="btn-home-visit-field-sheet" data-id="${p.id}" title="家屋調査アプリを起動して手書き用の現場調査票を印刷" style="padding:2px 6px; font-size:0.68rem; border:1px solid #fcd34d; background:#fffbeb; color:#b45309; border-radius:4px; cursor:pointer; white-space:nowrap;">📋 現場調査票</button>
          </div>
        </td>
      </tr>`;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;

  container.querySelectorAll('.btn-edit-patient').forEach((btn) => {
    btn.addEventListener('click', () => openPatientModal(btn.dataset.id));
  });
  container.querySelectorAll('.btn-home-visit-report').forEach((btn) => {
    btn.addEventListener('click', () => launchHomeVisitReport(btn.dataset.id));
  });
  container.querySelectorAll('.btn-home-visit-field-sheet').forEach((btn) => {
    btn.addEventListener('click', () => launchHomeVisitReport(btn.dataset.id, { autoPrint: 'fieldSheet' }));
  });
}

/**
 * 患者の担当セラピスト名を解決（台帳の担当ID → 当月・前月の最多実施セラピスト）。不明なら空文字。
 * @param {object} patient
 * @returns {string}
 */
function resolveHomeVisitTherapistName(patient) {
  const masterId = String(
    patient.mainTherapistId || patient.assignedTherapistId || patient.primaryTherapistId || patient.therapistId || ''
  ).trim();
  if (masterId && masterId !== 'NONE' && masterId !== 'ANALGESIA') {
    const t = getTherapistById(masterId);
    if (t?.name) return t.name;
  }

  try {
    const now = new Date();
    for (let back = 0; back < 2; back += 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
      const agg = aggregateFromAppSchedule(d.getFullYear(), d.getMonth() + 1);
      const tid = pickMainTherapistId(agg?.patientMap?.[patient.id]?.slots);
      if (tid) return getTherapistById(tid)?.name || '';
    }
  } catch (error) {
    console.error('resolveHomeVisitTherapistName error:', error);
  }
  return '';
}

/**
 * 「家屋調査報告書を作成」「現場調査票」: 患者情報を URL エンコードして reha-home-visit を起動する
 * @param {string} patientId
 * @param {{ autoPrint?: 'fieldSheet' }} [options] autoPrint: 'fieldSheet' で手書き用現場調査票を自動印刷
 */
async function launchHomeVisitReport(patientId, options = {}) {
  const patient = patientId ? getPatientById(patientId) : null;
  if (!patient) {
    showToast('患者情報が見つかりません', 'error');
    return;
  }

  const payload = buildHomeVisitPayload(patient, resolveHomeVisitTherapistName(patient));
  const url = buildHomeVisitUrl(payload, options);

  try {
    const bridge = window.desktopApp || window.electronBackup;
    if (bridge && typeof bridge.openHomeVisitApp === 'function') {
      const res = await bridge.openHomeVisitApp(url);
      if (!res?.success) {
        showToast(res?.message || HOME_VISIT_NOT_LAUNCHED_MESSAGE, 'error');
        return;
      }
    } else {
      // ブラウザ実行時のフォールバック（OSに登録済みのカスタムURLスキームへ遷移）
      window.location.href = url;
    }
    showToast(
      options?.autoPrint === 'fieldSheet'
        ? `家屋調査アプリを起動して現場調査票を印刷します（${patient.name}）`
        : `家屋調査報告書アプリを起動します（${patient.name}）`,
      'success'
    );
  } catch (error) {
    console.error('launchHomeVisitReport error:', error);
    showToast(HOME_VISIT_NOT_LAUNCHED_MESSAGE, 'error');
  }
}

/** 現在表示中の家屋調査PDFの実パス（find-pdf の結果。クリック時に open-pdf へ渡す） */
let currentHomeVisitPdfPath = '';

/** 「PDF未作成」バッジ（グレー）/「PDF作成済み」バッジ（緑）の見た目を切り替える */
function setHomeVisitPdfStatusBadge(created, dateLabel = '') {
  const badge = document.getElementById('homeVisitPdfStatus');
  if (!badge) return;
  if (created) {
    badge.textContent = `✅ PDF作成済み${dateLabel ? `（最終更新: ${dateLabel}）` : ''}`;
    badge.style.background = '#dcfce7';
    badge.style.color = '#166534';
    badge.style.borderColor = '#86efac';
  } else {
    badge.textContent = 'PDF未作成';
    badge.style.background = '#f1f5f9';
    badge.style.color = '#64748b';
    badge.style.borderColor = '#cbd5e1';
  }
}

/** 「PDF未作成」表示へ戻し（報告書PDFを開くボタンは非表示）、作成ボタンの文言も初期化 */
function resetHomeVisitPdfButton() {
  currentHomeVisitPdfPath = '';
  const pdfBtn = document.getElementById('btnOpenHomeVisitPdf');
  const createBtn = document.getElementById('btnCreateHomeVisitReport');
  if (createBtn) createBtn.textContent = '🏠 家屋調査報告書を作成';
  setHomeVisitPdfStatusBadge(false);
  if (!pdfBtn) return;
  pdfBtn.disabled = true;
  pdfBtn.style.display = 'none';
  pdfBtn.title = '家屋調査報告書PDFが未作成です';
}

/** 参照フォルダ（カスタム）の保存先キー。パスのみ保存し、PDF本体は保存しない */
const HOME_VISIT_PDF_FOLDER_KEY = 'reha-work-manager:homeVisitPdfFolder';

/** @returns {string} 保存済みのカスタム参照フォルダ（未設定は ''＝初期フォルダ） */
function getHomeVisitPdfFolder() {
  try {
    return String(localStorage.getItem(HOME_VISIT_PDF_FOLDER_KEY) || '').trim();
  } catch (_) {
    return '';
  }
}

/** @param {string} folderPath 空文字で初期フォルダへ戻す */
function setHomeVisitPdfFolder(folderPath) {
  try {
    if (folderPath) localStorage.setItem(HOME_VISIT_PDF_FOLDER_KEY, folderPath);
    else localStorage.removeItem(HOME_VISIT_PDF_FOLDER_KEY);
  } catch (_) {
    // 保存不可の環境では初期フォルダのまま
  }
}

/** 参照先の表示（フォルダ名＋フルパスのツールチップ）と「初期に戻す」ボタンの表示切替 */
function refreshHomeVisitFolderLabel() {
  const label = document.getElementById('homeVisitFolderLabel');
  const resetBtn = document.getElementById('btnResetHomeVisitFolder');
  const custom = getHomeVisitPdfFolder();
  if (label) {
    if (custom) {
      const name = custom.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || custom;
      label.textContent = `参照先: ${name}`;
      label.title = custom;
    } else {
      label.textContent = '参照先: 初期フォルダ（家屋調査報告書PDF）';
      label.title = 'ドキュメント/家屋調査報告書PDF（旧 RehaHomeVisitReports も互換検索）';
    }
  }
  if (resetBtn) resetBtn.style.display = custom ? 'inline-block' : 'none';
}

/**
 * 連携PDFフォルダ内の家屋調査PDFの有無を確認して表示へ反映
 * （{patientId}_ で始まる .pdf、または {氏名}様_家屋調査報告書.pdf）
 * ブラウザ環境（desktopApp なし）や取得失敗時は「PDF未作成」のまま（エラーにしない）
 * @param {object} patient
 */
async function refreshHomeVisitPdfButton(patient) {
  const bridge = window.desktopApp || window.electronBackup;
  if (!bridge || typeof bridge.findHomeVisitPdf !== 'function') return;
  refreshHomeVisitFolderLabel();

  let res = { exists: false };
  try {
    res = await bridge.findHomeVisitPdf({
      patientId: patient.id,
      patientName: patient.name,
      customFolderPath: getHomeVisitPdfFolder()
    });
  } catch (_) {
    res = { exists: false };
  }

  // 非同期の間に別患者へ切り替わった・モーダルが閉じた場合は反映しない
  if (editingPatientId !== patient.id) return;
  if (!res?.exists || !res.filePath) {
    // 後からPDFが消えた場合（再検索時）も未作成表示へ戻す
    resetHomeVisitPdfButton();
    return;
  }

  currentHomeVisitPdfPath = res.filePath;
  const dateLabel = formatHomeVisitPdfDate(res.updatedAt);
  const createBtn = document.getElementById('btnCreateHomeVisitReport');
  const pdfBtn = document.getElementById('btnOpenHomeVisitPdf');
  setHomeVisitPdfStatusBadge(true, dateLabel);
  if (createBtn) createBtn.textContent = '🏠 家屋調査報告書を作成（編集）';
  if (pdfBtn) {
    pdfBtn.disabled = false;
    pdfBtn.style.display = 'block';
    pdfBtn.textContent = '📄 報告書PDFを開く';
    pdfBtn.title = res.fileName || '家屋調査報告書PDFを開く';
    pdfBtn.style.background = '#eff6ff';
    pdfBtn.style.borderColor = '#93c5fd';
    pdfBtn.style.color = '#1d4ed8';
    pdfBtn.style.cursor = 'pointer';
  }
}

/** 編集中の患者について家屋調査PDFを再検索（更新ボタン・ウィンドウ再アクティブ時） */
function rescanHomeVisitPdfForEditingPatient() {
  const modal = document.getElementById('modalPatientEdit');
  if (!editingPatientId || !modal?.classList.contains('active')) return;
  const p = getPatientById(editingPatientId);
  if (p) refreshHomeVisitPdfButton(p);
}

/** 「📂 参照先変更」: フォルダ選択 → 保存 → 即座に再検索 / 「🔄 初期に戻す」: 保存値を削除して再検索 */
async function changeHomeVisitFolder(reset = false) {
  if (reset) {
    setHomeVisitPdfFolder('');
  } else {
    const bridge = window.desktopApp || window.electronBackup;
    if (!bridge || typeof bridge.selectHomeVisitPdfFolder !== 'function') {
      showToast('参照先の変更はデスクトップ版でのみ利用できます', 'warn');
      return;
    }
    try {
      const res = await bridge.selectHomeVisitPdfFolder(getHomeVisitPdfFolder());
      if (!res || res.canceled || !res.folderPath) return;
      setHomeVisitPdfFolder(res.folderPath);
    } catch (error) {
      console.error('changeHomeVisitFolder error:', error);
      showToast('フォルダを変更できませんでした', 'error');
      return;
    }
  }
  refreshHomeVisitFolderLabel();
  rescanHomeVisitPdfForEditingPatient();
}

async function openHomeVisitPdf() {
  if (!currentHomeVisitPdfPath) return;
  const bridge = window.desktopApp || window.electronBackup;
  if (!bridge || typeof bridge.openHomeVisitPdf !== 'function') {
    showToast('PDFを開く機能はデスクトップ版でのみ利用できます', 'warn');
    return;
  }
  try {
    const res = await bridge.openHomeVisitPdf(currentHomeVisitPdfPath, getHomeVisitPdfFolder());
    if (!res?.success) {
      showToast(res?.message || 'PDFを開けませんでした', 'error');
    }
  } catch (error) {
    console.error('openHomeVisitPdf error:', error);
    showToast('PDFを開けませんでした', 'error');
  }
}

function setupPatientModalListeners() {
  const modal = document.getElementById('modalPatientEdit');
  const btnClose = document.getElementById('btnClosePatientModal');
  const btnDelete = document.getElementById('btnDeletePatient');
  const form = document.getElementById('patientEditForm');
  const statusSelect = document.getElementById('patientFormStatus');
  const exitDateInput = document.getElementById('patientFormExitDate');

  btnClose?.addEventListener('click', () => modal.classList.remove('active'));

  document.getElementById('btnCreateHomeVisitReport')?.addEventListener('click', () => {
    if (editingPatientId) launchHomeVisitReport(editingPatientId);
  });
  document.getElementById('btnOpenHomeVisitPdf')?.addEventListener('click', openHomeVisitPdf);
  document.getElementById('btnPrintHomeVisitFieldSheet')?.addEventListener('click', () => {
    if (editingPatientId) launchHomeVisitReport(editingPatientId, { autoPrint: 'fieldSheet' });
  });
  document.getElementById('btnRefreshHomeVisitPdf')?.addEventListener('click', rescanHomeVisitPdfForEditingPatient);
  document.getElementById('btnChangeHomeVisitFolder')?.addEventListener('click', () => changeHomeVisitFolder(false));
  document.getElementById('btnResetHomeVisitFolder')?.addEventListener('click', () => changeHomeVisitFolder(true));
  // 家屋調査アプリで保存後にこのウィンドウへ戻ったとき、自動で再検索する
  window.addEventListener('focus', rescanHomeVisitPdfForEditingPatient);

  btnDelete?.addEventListener('click', () => {
    if (!editingPatientId) return;
    if (!deletePatient(editingPatientId)) return;
    modal.classList.remove('active');
    showToast('患者レコードを削除しました', 'warn');

    if (typeof window.triggerDailyBackup === 'function') {
      window.triggerDailyBackup();
    }

    renderPatientView();
  });

  // ★状態 ↔ 終了・退院日の双方向連動（未来日は継続＋退院予定、当日以降は終了）
  statusSelect?.addEventListener('change', (e) => {
    const isDisc = e.target.value === PATIENT_STATUS.DISCONTINUED;
    if (exitDateInput) {
      if (isDisc) {
        // 終了にした際、日付が空なら今日をセット
        if (!exitDateInput.value) {
          exitDateInput.value = todayYmd();
        }
      } else {
        // 継続へ戻す: 到達済み日付はクリア。未来の退院予定日は残す
        const dateVal = exitDateInput.value || '';
        if (dateVal && todayYmd() >= dateVal) {
          exitDateInput.value = '';
        }
      }
    }
    syncStatusSelectStyle(e.target);
  });

  exitDateInput?.addEventListener('input', () => {
    syncStatusFromExitDate(statusSelect, exitDateInput);
  });

  exitDateInput?.addEventListener('change', () => {
    syncStatusFromExitDate(statusSelect, exitDateInput);
  });

  ['patientFormCareType', 'patientFormDiseaseType', 'patientFormAdmissionDate', 'patientFormOnsetDate'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', updatePlan2GuidePreview);
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const category = document.getElementById('patientFormCategory').value;
    const exitDate = document.getElementById('patientFormExitDate')?.value || '';
    // 保存時も動的判定で status を正規化（未来日＝ACTIVE、到達済＝DISCONTINUED）
    const draft = {
      status: document.getElementById('patientFormStatus')?.value || PATIENT_STATUS.ACTIVE,
      exitDate,
      category
    };
    const ev = evaluatePatientStatus(draft);
    const status = ev.isEffectiveDiscontinued
      ? PATIENT_STATUS.DISCONTINUED
      : PATIENT_STATUS.ACTIVE;

    const rawData = {
      id: document.getElementById('patientFormId').value,
      name: document.getElementById('patientFormName').value,
      nameKana: document.getElementById('patientFormKana').value,
      diseaseName: document.getElementById('patientFormDiseaseName').value,
      category,
      status,
      diseaseType: document.getElementById('patientFormDiseaseType').value,
      careInsuranceType: document.getElementById('patientFormCareType').value,
      planStatus: document.getElementById('patientFormPlanStatus')?.value || 'NOT_YET',
      admissionDate: document.getElementById('patientFormAdmissionDate').value,
      priorAdmissionDate: document.getElementById('patientFormPriorAdmissionDate')?.value || '',
      onsetDate: document.getElementById('patientFormOnsetDate').value,
      exitDate,
      force13Limit: document.getElementById('patientFormForce13').checked,
      defaultUnits: document.getElementById('patientFormDefaultUnits')?.value || 3,
      notes: document.getElementById('patientFormNotes').value
    };

    // 既存患者で起算日・疾患区分が変わった場合: 総合実施計画書の算定状態を未算定（評価1初回）へリセットするか確認
    if (shouldOfferPlanStatusReset(editingPatientId ? getPatientById(editingPatientId) : null, rawData)) {
      const doReset = window.confirm(
        '起算日（または疾患区分）が変更されました。\n'
        + '新しい疾患・起算日として、総合実施計画書の算定状態を「未算定（評価1・初回 300点対象）」にリセットしますか？\n\n'
        + '・OK：未算定（初回300点）にリセットする\n'
        + '・キャンセル：現在の算定フェーズを維持する（入力ミス修正時など）'
      );
      if (doReset) rawData.planStatus = 'NOT_YET';
    }

    const res = upsertPatient(rawData);
    if (!res.success) {
      if (!res.storageFailed) showToast(res.message || '患者情報の登録に失敗しました', 'error');
      return;
    }

    modal.classList.remove('active');
    showToast(`患者情報(${res.patient.name})を保存しました`, 'success');

    if (typeof window.triggerDailyBackup === 'function') {
      window.triggerDailyBackup();
    }

    renderPatientView();
  });
}

function syncStatusSelectStyle(selectEl) {
  if (!selectEl) return;
  const isDisc = selectEl.value === PATIENT_STATUS.DISCONTINUED;
  selectEl.style.background = isDisc ? '#f1f5f9' : '#f0fdf4';
  selectEl.style.color = isDisc ? '#64748b' : '#15803d';
}

function openPatientModal(patientId) {
  editingPatientId = patientId;
  const modal = document.getElementById('modalPatientEdit');
  const titleEl = document.getElementById('patientModalTitle');
  const btnDelete = document.getElementById('btnDeletePatient');
  const idInput = document.getElementById('patientFormId');
  const statusSelect = document.getElementById('patientFormStatus');

  titleEl.textContent = patientId ? `患者台帳編集 (${patientId})` : '新規患者登録';
  btnDelete.style.display = patientId ? 'block' : 'none';
  const homeVisitRow = document.getElementById('homeVisitButtonsRow');
  if (homeVisitRow) homeVisitRow.style.display = patientId ? 'flex' : 'none';
  idInput.readOnly = Boolean(patientId);

  const p = patientId ? getPatientById(patientId) : null;
  // 既存患者のみ: 家屋調査報告書PDFの有無を確認してボタン状態を更新（新規は非表示）
  resetHomeVisitPdfButton();
  refreshHomeVisitFolderLabel();
  if (p) refreshHomeVisitPdfButton(p);
  idInput.value = p ? p.id : '';
  document.getElementById('patientFormName').value = p ? p.name : '';
  document.getElementById('patientFormKana').value = p ? (p.nameKana || '') : '';
  document.getElementById('patientFormDiseaseName').value = p ? (p.diseaseName || '') : '';
  document.getElementById('patientFormCategory').value = p ? p.category : 'INPATIENT';

  document.getElementById('patientFormDiseaseType').value = p ? p.diseaseType : 'LOCOMOTIVE';
  document.getElementById('patientFormCareType').value = p ? p.careInsuranceType : 'NONE';

  const planSelect = document.getElementById('patientFormPlanStatus');
  if (planSelect) {
    // 保存済み planStatus をそのまま表示（移行日到達による PLAN_2_FOLLOW への自動上書きはしない）。
    // PLAN_2_FOLLOW へ進むのは時間割で評価2を保存したとき、またはここで明示選択したときのみ。
    planSelect.value = p ? (p.planStatus || 'NOT_YET') : 'NOT_YET';
  }

  document.getElementById('patientFormAdmissionDate').value = p ? (p.admissionDate || '') : '';
  const priorAdmissionInput = document.getElementById('patientFormPriorAdmissionDate');
  if (priorAdmissionInput) {
    priorAdmissionInput.value = p ? (p.priorAdmissionDate || '') : '';
  }
  document.getElementById('patientFormOnsetDate').value = p ? (p.onsetDate || '') : '';
  const exitInput = document.getElementById('patientFormExitDate');
  if (exitInput) {
    exitInput.value = p ? resolvePatientExitDate(p) : '';
  }
  // 動的判定に合わせてステータス表示を整合（未来日＝継続、到達済＝終了）
  if (statusSelect) {
    if (p) {
      const ev = evaluatePatientStatus(p);
      statusSelect.value = ev.isEffectiveDiscontinued
        ? PATIENT_STATUS.DISCONTINUED
        : PATIENT_STATUS.ACTIVE;
    } else {
      statusSelect.value = PATIENT_STATUS.ACTIVE;
    }
    syncStatusSelectStyle(statusSelect);
  }
  document.getElementById('patientFormForce13').checked = Boolean(p?.force13Limit);
  const defaultUnitsSelect = document.getElementById('patientFormDefaultUnits');
  if (defaultUnitsSelect) {
    const du = Number(p?.defaultUnits);
    defaultUnitsSelect.value = String(
      Number.isFinite(du) ? Math.min(4, Math.max(1, Math.round(du))) : 3
    );
  }
  document.getElementById('patientFormNotes').value = p ? (p.notes || '') : '';

  updatePlan2GuidePreview();
  modal.classList.add('active');
}

function updatePlan2GuidePreview() {
  const guideEl = document.getElementById('patientPlan2Guide');
  if (!guideEl) return;

  const careType = document.getElementById('patientFormCareType').value;
  const diseaseType = document.getElementById('patientFormDiseaseType').value;
  const onset = document.getElementById('patientFormOnsetDate').value;
  const admin = document.getElementById('patientFormAdmissionDate').value;
  const base = onset || admin;

  // 要介護（CARE）のみガイド表示（要支援 SUPPORT は評価料2対象外のため非表示）
  if (careType === 'CARE' && base) {
    const dummyPatient = { diseaseType, careInsuranceType: 'CARE', onsetDate: onset, admissionDate: admin };
    const res = calculatePatientDeadlines(dummyPatient, new Date());
    guideEl.style.display = 'block';
    guideEl.innerHTML = `💡 要介護認定：3分の1経過予定日は <strong>${res.plan2TransitionDateStr}</strong> です（到達後「計画書料2」へ移行）。`;
  } else {
    guideEl.style.display = 'none';
    guideEl.innerHTML = '';
  }
}
