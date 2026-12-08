/**
 * 日次自動バックアップ保存先（main/backupFolderConfig.js）のテスト
 */
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  BACKUP_DIR_NAME,
  BACKUP_CONFIG_FILE,
  getDefaultBackupDirectoryPath,
  loadCustomBackupDirectory,
  saveCustomBackupDirectory,
  resolveBackupDirectory,
  ensureBackupDirectory
} = require('../main/backupFolderConfig.js');

let tmpRoot;
let documentsPath;
let userDataPath;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reha-bak-'));
  documentsPath = path.join(tmpRoot, 'Documents');
  userDataPath = path.join(tmpRoot, 'userData');
  fs.mkdirSync(documentsPath, { recursive: true });
  fs.mkdirSync(userDataPath, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('backupFolderConfig', () => {
  test('未設定時は Documents/リハ業務管理_自動バックアップ が既定', () => {
    const def = getDefaultBackupDirectoryPath(documentsPath);
    assert.equal(path.basename(def), BACKUP_DIR_NAME);
    assert.equal(BACKUP_DIR_NAME, 'リハ業務管理_自動バックアップ');
    const resolved = resolveBackupDirectory(documentsPath, userDataPath);
    assert.equal(resolved.dir, def);
    assert.equal(resolved.defaultDir, def);
    assert.equal(resolved.isCustom, false);
  });

  test('カスタム設定を保存するとそのフォルダを優先し、リセットで既定に戻る', () => {
    const shared = path.join(tmpRoot, 'hospital-backup');
    fs.mkdirSync(shared, { recursive: true });
    assert.equal(saveCustomBackupDirectory(userDataPath, shared), true);
    assert.equal(loadCustomBackupDirectory(userDataPath), shared);
    assert.equal(fs.existsSync(path.join(userDataPath, BACKUP_CONFIG_FILE)), true);

    const custom = resolveBackupDirectory(documentsPath, userDataPath);
    assert.equal(custom.dir, shared);
    assert.equal(custom.isCustom, true);
    assert.equal(custom.exists, true);

    assert.equal(saveCustomBackupDirectory(userDataPath, ''), true);
    assert.equal(loadCustomBackupDirectory(userDataPath), '');
    const back = resolveBackupDirectory(documentsPath, userDataPath);
    assert.equal(back.isCustom, false);
    assert.equal(back.dir, getDefaultBackupDirectoryPath(documentsPath));
  });

  test('相対パスは拒否し、壊れた設定は未設定扱い', () => {
    assert.equal(saveCustomBackupDirectory(userDataPath, 'relative/dir'), false);
    fs.writeFileSync(path.join(userDataPath, BACKUP_CONFIG_FILE), '{broken');
    assert.equal(loadCustomBackupDirectory(userDataPath), '');
    assert.equal(resolveBackupDirectory(documentsPath, userDataPath).isCustom, false);
  });

  test('ensureBackupDirectory は有効パスを作成して返す', () => {
    const dir = ensureBackupDirectory(documentsPath, userDataPath);
    assert.equal(dir, getDefaultBackupDirectoryPath(documentsPath));
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.statSync(dir).isDirectory(), true);
  });
});
