/**
 * 家屋調査報告書PDF（main/homeVisitPdf.js）の検索・パス検証テスト
 * 一時ディレクトリのみ使用（実環境のドキュメントフォルダには触れない）
 */
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { formatHomeVisitPdfDate } from '../js/core/homeVisitLink.js';

const require = createRequire(import.meta.url);
const {
  REPORTS_DIR_NAME,
  LEGACY_REPORTS_DIR_NAME,
  getReportsDir,
  getLegacyReportsDir,
  loadCustomReportsDir,
  saveCustomReportsDir,
  resolveReportsDir,
  sanitizeFileNamePart,
  findHomeVisitPdf,
  isAllowedPdfPath
} = require('../main/homeVisitPdf.js');

let tmpRoot;
let reportsDir;

function touch(name, content = '%PDF-1.4', mtime) {
  const p = path.join(reportsDir, name);
  fs.writeFileSync(p, content);
  if (mtime) fs.utimesSync(p, mtime, mtime);
  return p;
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reha-hv-'));
  reportsDir = getReportsDir(tmpRoot);
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('getReportsDir', () => {
  test('最新標準は Documents 配下の 家屋調査報告書PDF、旧互換は RehaHomeVisitReports', () => {
    assert.equal(path.basename(reportsDir), REPORTS_DIR_NAME);
    assert.equal(REPORTS_DIR_NAME, '家屋調査報告書PDF');
    assert.equal(LEGACY_REPORTS_DIR_NAME, 'RehaHomeVisitReports');
    assert.equal(path.basename(getLegacyReportsDir(tmpRoot)), 'RehaHomeVisitReports');
  });
});

describe('findHomeVisitPdf', () => {
  test('フォルダが存在しない → { exists: false }', () => {
    assert.deepEqual(findHomeVisitPdf(reportsDir, { patientId: 'A1', patientName: '田中' }), { exists: false });
  });

  test('patientId_ で始まる .pdf を見つけ、filePath と updatedAt を返す', () => {
    fs.mkdirSync(reportsDir);
    const expected = touch('A-001_田中太郎_家屋調査報告書.pdf');
    touch('A-0011_別患者.pdf');
    touch('memo.txt', 'x');
    const res = findHomeVisitPdf(reportsDir, { patientId: 'A-001', patientName: '田中 太郎' });
    assert.equal(res.exists, true);
    assert.equal(res.filePath, expected);
    assert.ok(!Number.isNaN(new Date(res.updatedAt).getTime()));
  });

  test('ID一致がなければ「氏名_家屋調査報告書.pdf」（空白除去・記号置換も許容）', () => {
    fs.mkdirSync(reportsDir);
    const expected = touch('田中太郎_家屋調査報告書.pdf');
    const res = findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '田中 太郎' });
    assert.equal(res.exists, true);
    assert.equal(res.filePath, expected);
    assert.equal(sanitizeFileNamePart('a/b:c'), 'a_b_c');
  });

  test('複数該当は更新日時が最新のもの', () => {
    fs.mkdirSync(reportsDir);
    touch('A-001_old.pdf', '%PDF', new Date('2026-01-01T00:00:00Z'));
    const newer = touch('A-001_new.pdf', '%PDF', new Date('2026-06-01T00:00:00Z'));
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'A-001' }).filePath, newer);
  });

  test('該当なし・PDF以外のみ → { exists: false }', () => {
    fs.mkdirSync(reportsDir);
    touch('A-001_memo.txt', 'x');
    assert.deepEqual(findHomeVisitPdf(reportsDir, { patientId: 'A-001', patientName: '他人' }), { exists: false });
  });
});

describe('isAllowedPdfPath: パストラバーサル防止', () => {
  test('共有フォルダ配下の実在する .pdf のみ許可', () => {
    fs.mkdirSync(reportsDir);
    const ok = touch('A-001_x.pdf');
    assert.equal(isAllowedPdfPath(reportsDir, ok), true);
  });

  test('フォルダ外・.. 経由・非PDF・存在しないファイル・不正値は拒否', () => {
    fs.mkdirSync(reportsDir);
    const outside = path.join(tmpRoot, 'secret.pdf');
    fs.writeFileSync(outside, '%PDF');
    touch('note.txt', 'x');
    assert.equal(isAllowedPdfPath(reportsDir, outside), false);
    assert.equal(isAllowedPdfPath(reportsDir, path.join(reportsDir, '..', 'secret.pdf')), false);
    assert.equal(isAllowedPdfPath(reportsDir, path.join(reportsDir, 'note.txt')), false);
    assert.equal(isAllowedPdfPath(reportsDir, path.join(reportsDir, 'none.pdf')), false);
    assert.equal(isAllowedPdfPath(reportsDir, ''), false);
    assert.equal(isAllowedPdfPath(reportsDir, null), false);
  });

  test('共有フォルダ名が前方一致するだけの兄弟ディレクトリは拒否', () => {
    fs.mkdirSync(reportsDir);
    const sibling = `${reportsDir}_evil`;
    fs.mkdirSync(sibling);
    const p = path.join(sibling, 'x.pdf');
    fs.writeFileSync(p, '%PDF');
    assert.equal(isAllowedPdfPath(reportsDir, p), false);
  });
});

describe('formatHomeVisitPdfDate', () => {
  test('ISO日時 → YYYY/MM/DD、不正値は空文字', () => {
    assert.match(formatHomeVisitPdfDate('2026-12-04T05:00:00.000Z'), /^2026\/12\/0[4-5]$/);
    assert.equal(formatHomeVisitPdfDate(''), '');
    assert.equal(formatHomeVisitPdfDate('invalid'), '');
    assert.equal(formatHomeVisitPdfDate(undefined), '');
  });
});

describe('氏名＋様の表記・連携フォルダ設定', () => {
  test('{氏名}様_家屋調査報告書.pdf を氏名（空白除去）で検出できる', () => {
    fs.mkdirSync(reportsDir, { recursive: true });
    touch('田中太郎様_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '田中 太郎' }).fileName, '田中太郎様_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '田中　太郎' }).exists, true);
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '山田花子' }).exists, false);
  });

  test('{patientId}_ 始まりの日本語名PDFも検出（P001_田中太郎様_家屋調査報告書.pdf）', () => {
    fs.mkdirSync(reportsDir, { recursive: true });
    touch('P001_田中太郎様_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'P001', patientName: '' }).exists, true);
  });

  test('連携フォルダ: 未設定なら既定（最新→旧の2フォルダ）、設定後はそのフォルダのみ', () => {
    const userData = path.join(tmpRoot, 'userData');
    const def = resolveReportsDir(tmpRoot, userData);
    assert.equal(def.dir, getReportsDir(tmpRoot));
    assert.equal(def.isCustom, false);
    assert.deepEqual(def.dirs, [getReportsDir(tmpRoot), getLegacyReportsDir(tmpRoot)]);

    const shared = path.join(tmpRoot, 'shared');
    fs.mkdirSync(shared, { recursive: true });
    assert.equal(saveCustomReportsDir(userData, shared), true);
    assert.equal(loadCustomReportsDir(userData), shared);
    const custom = resolveReportsDir(tmpRoot, userData);
    assert.equal(custom.dir, shared);
    assert.equal(custom.isCustom, true);
    assert.equal(custom.exists, true);
    assert.deepEqual(custom.dirs, [shared]);

    fs.writeFileSync(path.join(shared, 'P009_x.pdf'), '%PDF');
    assert.equal(findHomeVisitPdf(custom.dir, { patientId: 'P009' }).exists, true);
    assert.equal(isAllowedPdfPath(custom.dir, path.join(shared, 'P009_x.pdf')), true);
    assert.equal(isAllowedPdfPath(getReportsDir(tmpRoot), path.join(shared, 'P009_x.pdf')), false);

    assert.equal(saveCustomReportsDir(userData, ''), true);
    assert.equal(resolveReportsDir(tmpRoot, userData).isCustom, false);
  });

  test('連携フォルダ: 相対パス・壊れた設定ファイルは無視して既定に戻る', () => {
    const userData = path.join(tmpRoot, 'userData2');
    assert.equal(saveCustomReportsDir(userData, 'relative/dir'), false);
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'home-visit-config.json'), '{broken');
    assert.equal(loadCustomReportsDir(userData), '');
    assert.equal(resolveReportsDir(tmpRoot, userData).isCustom, false);
  });
});

describe('最新仕様（家屋調査報告書PDF フォルダ・新命名規則）', () => {
  let legacyDir;
  beforeEach(() => {
    legacyDir = getLegacyReportsDir(tmpRoot);
    fs.mkdirSync(reportsDir, { recursive: true });
  });

  test('患者IDあり: P001_田中太郎様_家屋調査報告書.pdf / P001_家屋調査報告書.pdf のどちらもヒット', () => {
    touch('P001_田中太郎様_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'P001', patientName: '田中 太郎' }).fileName, 'P001_田中太郎様_家屋調査報告書.pdf');
    fs.rmSync(path.join(reportsDir, 'P001_田中太郎様_家屋調査報告書.pdf'));
    touch('P001_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'P001', patientName: '' }).fileName, 'P001_家屋調査報告書.pdf');
    // 別ID（P0011）は前方一致しない
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'P00', patientName: '' }).exists, false);
  });

  test('患者IDなし: 田中太郎様_家屋調査報告書_20261207.pdf（日付付き）を氏名（空白除去）で検出', () => {
    touch('田中太郎様_家屋調査報告書_20261207.pdf');
    for (const name of ['田中太郎', '田中 太郎', '田中　太郎']) {
      assert.equal(
        findHomeVisitPdf(reportsDir, { patientId: '', patientName: name }).fileName,
        '田中太郎様_家屋調査報告書_20261207.pdf', name
      );
    }
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: '', patientName: '田中次郎' }).exists, false);
  });

  test('ID一致なし → 氏名で日付付き/様付き/旧形式にフォールバック、複数なら更新日時が最新', () => {
    const old = new Date('2026-01-01T00:00:00Z');
    const mid = new Date('2026-06-01T00:00:00Z');
    const latest = new Date('2026-12-07T00:00:00Z');
    touch('田中太郎_家屋調査報告書.pdf', '%PDF', old);
    touch('田中太郎様_家屋調査報告書.pdf', '%PDF', mid);
    touch('田中太郎様_家屋調査報告書_20261207.pdf', '%PDF', latest);
    const res = findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '田中太郎' });
    assert.equal(res.fileName, '田中太郎様_家屋調査報告書_20261207.pdf');
    fs.rmSync(res.filePath);
    assert.equal(findHomeVisitPdf(reportsDir, { patientId: 'ZZZ', patientName: '田中太郎' }).fileName, '田中太郎様_家屋調査報告書.pdf');
  });

  test('最新フォルダを優先し、見つからない場合のみ旧フォルダ RehaHomeVisitReports を検索', () => {
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'P001_旧.pdf'), '%PDF');
    const dirs = [reportsDir, legacyDir];
    // 最新フォルダに無い → 旧フォルダのPDF
    assert.equal(findHomeVisitPdf(dirs, { patientId: 'P001' }).filePath, path.join(legacyDir, 'P001_旧.pdf'));
    // 両方にある → 最新フォルダ側
    touch('P001_田中太郎様_家屋調査報告書.pdf');
    assert.equal(findHomeVisitPdf(dirs, { patientId: 'P001' }).filePath, path.join(reportsDir, 'P001_田中太郎様_家屋調査報告書.pdf'));
    // どちらにも無い
    assert.equal(findHomeVisitPdf(dirs, { patientId: 'P999', patientName: '' }).exists, false);
  });

  test('open検証: 最新・旧フォルダ配下のPDFは許可、許可外フォルダ・..・前方一致の別フォルダは拒否', () => {
    fs.mkdirSync(legacyDir, { recursive: true });
    const latestPdf = touch('P001_田中太郎様_家屋調査報告書.pdf');
    const legacyPdf = path.join(legacyDir, 'P002_旧.pdf');
    fs.writeFileSync(legacyPdf, '%PDF');
    const allowed = [reportsDir, legacyDir];
    assert.equal(isAllowedPdfPath(allowed, latestPdf), true);
    assert.equal(isAllowedPdfPath(allowed, legacyPdf), true);

    // 許可外フォルダ
    const outside = path.join(tmpRoot, 'other');
    fs.mkdirSync(outside);
    const outsidePdf = path.join(outside, 'P003.pdf');
    fs.writeFileSync(outsidePdf, '%PDF');
    assert.equal(isAllowedPdfPath(allowed, outsidePdf), false);

    // 前方一致だけの別フォルダ（家屋調査報告書PDF_evil）
    const evil = `${reportsDir}_evil`;
    fs.mkdirSync(evil);
    const evilPdf = path.join(evil, 'P004.pdf');
    fs.writeFileSync(evilPdf, '%PDF');
    assert.equal(isAllowedPdfPath(allowed, evilPdf), false);

    // .. による脱出・PDF以外・存在しないファイル
    assert.equal(isAllowedPdfPath(allowed, path.join(reportsDir, '..', 'other', 'P003.pdf')), false);
    touch('note.txt', 'x');
    assert.equal(isAllowedPdfPath(allowed, path.join(reportsDir, 'note.txt')), false);
    assert.equal(isAllowedPdfPath(allowed, path.join(reportsDir, 'none.pdf')), false);

    // シンボリックリンクで許可外PDFを指す → 実体パスで拒否
    const link = path.join(reportsDir, 'link.pdf');
    try {
      fs.symlinkSync(outsidePdf, link);
      assert.equal(isAllowedPdfPath(allowed, link), false);
    } catch (_) {
      // シンボリックリンク作成不可の環境ではスキップ
    }
    // 空の許可リスト
    assert.equal(isAllowedPdfPath([], latestPdf), false);
  });
});
