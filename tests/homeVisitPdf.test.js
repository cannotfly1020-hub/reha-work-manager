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
  getReportsDir,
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
  test('Documents 配下の RehaHomeVisitReports', () => {
    assert.equal(path.basename(reportsDir), REPORTS_DIR_NAME);
    assert.equal(REPORTS_DIR_NAME, 'RehaHomeVisitReports');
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

  test('連携フォルダ: 未設定なら既定 RehaHomeVisitReports、設定後はそのフォルダを優先', () => {
    const userData = path.join(tmpRoot, 'userData');
    const def = resolveReportsDir(tmpRoot, userData);
    assert.equal(def.dir, getReportsDir(tmpRoot));
    assert.equal(def.isCustom, false);

    const shared = path.join(tmpRoot, 'shared');
    fs.mkdirSync(shared, { recursive: true });
    assert.equal(saveCustomReportsDir(userData, shared), true);
    assert.equal(loadCustomReportsDir(userData), shared);
    const custom = resolveReportsDir(tmpRoot, userData);
    assert.equal(custom.dir, shared);
    assert.equal(custom.isCustom, true);
    assert.equal(custom.exists, true);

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
