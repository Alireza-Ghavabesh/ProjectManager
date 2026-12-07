#!/usr/bin/env node

/**
 * SQLite Database Backup Inspection & Restoration Script
 *
 * Usage:
 * 1. Inspect active DBs & list available backups with row counts:
 *    npm run restore:db -- --list
 *
 * 2. Restore the latest backup automatically (updates both council.db and build-data/council.db / DB_PATH):
 *    npm run restore:db
 *
 * 3. Restore a specific backup file:
 *    npm run restore:db -- council.db.backup-1794076647710
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

for (const envName of ['.env', '.env.local']) {
  const envPath = path.join(projectRoot, envName);
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: true });
  }
}

const rootDbPath = path.join(projectRoot, 'council.db');
const buildDataDir = path.join(projectRoot, 'build-data');
const buildDbPath = path.join(buildDataDir, 'council.db');
const customDbEnv = process.env.DB_PATH?.trim();
const customDbPath = customDbEnv
  ? (path.isAbsolute(customDbEnv) ? customDbEnv : path.resolve(projectRoot, customDbEnv))
  : null;

function isBackupFileName(name) {
  if (name.endsWith('-wal') || name.endsWith('-shm') || name.endsWith('-journal')) return false;
  return (
    name.includes('.backup-') ||
    name.includes('.safety-before-restore-') ||
    /\.backup(\.|$)/i.test(name) ||
    name.endsWith('.bak')
  );
}

function inspectSqliteSummary(dbFilePath) {
  if (!fs.existsSync(dbFilePath)) return null;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-inspect-'));
  try {
    const tempDb = path.join(tempDir, 'inspect.db');
    fs.copyFileSync(dbFilePath, tempDb);
    if (fs.existsSync(`${dbFilePath}-wal`)) fs.copyFileSync(`${dbFilePath}-wal`, `${tempDb}-wal`);
    if (fs.existsSync(`${dbFilePath}-shm`)) fs.copyFileSync(`${dbFilePath}-shm`, `${tempDb}-shm`);

    const db = new DatabaseSync(tempDb);
    try {
      const safeCount = (table) => {
        try {
          const row = db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get();
          return Number(row?.c ?? 0);
        } catch {
          return null;
        }
      };
      return {
        users: safeCount('users'),
        projects: safeCount('projects'),
        forms: safeCount('custom_forms'),
        workflows: safeCount('workflows'),
      };
    } finally {
      db.close();
    }
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

function formatSummary(summary) {
  if (!summary) return 'unreadable';
  const parts = [];
  if (summary.users !== null) parts.push(`users:${summary.users}`);
  if (summary.projects !== null) parts.push(`records:${summary.projects}`);
  if (summary.forms !== null) parts.push(`forms:${summary.forms}`);
  if (summary.workflows !== null) parts.push(`workflows:${summary.workflows}`);
  return parts.join(', ') || 'empty';
}

function createCleanMergedSnapshot(sourceDbPath, destFilePath) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-stage-'));
  try {
    const stagedDb = path.join(tempDir, 'staged.db');
    fs.copyFileSync(sourceDbPath, stagedDb);
    if (fs.existsSync(`${sourceDbPath}-wal`)) fs.copyFileSync(`${sourceDbPath}-wal`, `${stagedDb}-wal`);
    if (fs.existsSync(`${sourceDbPath}-shm`)) fs.copyFileSync(`${sourceDbPath}-shm`, `${stagedDb}-shm`);

    const db = new DatabaseSync(stagedDb);
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      const escaped = destFilePath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
    } finally {
      db.close();
    }
    return true;
  } catch {
    fs.copyFileSync(sourceDbPath, destFilePath);
    return false;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

// Collect backups across root, build-data, and DB_PATH parent dir
const searchDirs = Array.from(
  new Set(
    [projectRoot, buildDataDir, customDbPath ? path.dirname(customDbPath) : null].filter(
      (dir) => dir && fs.existsSync(dir)
    )
  )
);

const backupFiles = [];
for (const dir of searchDirs) {
  for (const entry of fs.readdirSync(dir)) {
    if (!isBackupFileName(entry)) continue;
    const fullPath = path.join(dir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      backupFiles.push({
        name: path.relative(projectRoot, fullPath),
        path: fullPath,
        sizeKb: (stat.size / 1024).toFixed(1) + ' KB',
        hasWal: fs.existsSync(`${fullPath}-wal`),
        mtime: stat.mtime,
      });
    } catch {}
  }
}
backupFiles.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

const args = process.argv.slice(2);

console.log('======================================================');
console.log('📦 SQLite Database Backup Inspection & Restore Utility');
console.log('======================================================\n');

if (args.includes('--list') || args.includes('-l') || args.includes('--inspect')) {
  console.log('🔍 Current Active Database Locations:');
  const activeCandidates = [
    { label: 'Dev DB (council.db)', filePath: rootDbPath },
    { label: 'Prod DB (build-data/council.db)', filePath: buildDbPath },
    ...(customDbPath ? [{ label: `Custom DB_PATH (${customDbPath})`, filePath: customDbPath }] : []),
  ];
  for (const c of activeCandidates) {
    if (fs.existsSync(c.filePath)) {
      const stat = fs.statSync(c.filePath);
      const walMark = fs.existsSync(`${c.filePath}-wal`) ? ' +WAL' : '';
      const summary = formatSummary(inspectSqliteSummary(c.filePath));
      console.log(
        `  • ${c.label}: ${(stat.size / 1024).toFixed(1)} KB${walMark} | ${stat.mtime.toISOString()} | [${summary}]`
      );
    } else {
      console.log(`  • ${c.label}: (not present)`);
    }
  }
  console.log('');

  if (backupFiles.length === 0) {
    console.log('⚠️ No backup or safety-snapshot files found.');
  } else {
    console.log(`📋 Available backups & snapshots (${backupFiles.length} files found):`);
    backupFiles.forEach((b, idx) => {
      const walNote = b.hasWal ? ' +WAL' : '';
      const summary = formatSummary(inspectSqliteSummary(b.path));
      console.log(
        `  [${idx + 1}] ${b.name} (${b.sizeKb}${walNote}) - ${b.mtime.toISOString()} | [${summary}]`
      );
    });
    console.log('\n💡 To restore any file (including safety snapshots), run:');
    console.log(`   npm run restore:db -- ${backupFiles[0].name}`);
  }
  process.exit(0);
}

// Select source file (backup or explicit db path)
let selectedBackup = null;
const specificFile = args.find((a) => !a.startsWith('-'));

if (specificFile) {
  const customPath = path.isAbsolute(specificFile)
    ? specificFile
    : path.resolve(process.cwd(), specificFile);
  const rootRelativePath = path.resolve(projectRoot, specificFile);
  const resolvedSource = fs.existsSync(customPath)
    ? customPath
    : fs.existsSync(rootRelativePath)
    ? rootRelativePath
    : null;

  if (resolvedSource) {
    selectedBackup = {
      name: path.relative(projectRoot, resolvedSource),
      path: resolvedSource,
    };
  } else {
    console.error(`❌ Specified backup file not found: ${specificFile}`);
    console.log('💡 To list available backups and inspect row counts, run:');
    console.log('   npm run restore:db -- --list');
    process.exit(1);
  }
} else {
  if (backupFiles.length === 0) {
    console.error('❌ No backup files found!');
    console.log('Please check if any council.db.backup-* or safety-before-restore-* file exists.');
    process.exit(1);
  }
  selectedBackup = backupFiles[0];
}

const sourceSummary = formatSummary(inspectSqliteSummary(selectedBackup.path));
console.log(`🎯 Selected source for restoration: ${selectedBackup.name} [${sourceSummary}]`);

// Stage a clean WAL-merged copy of the selected backup before touching any live DB
const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-restore-'));
const cleanBackupPath = path.join(stageDir, 'clean-restore.db');
const mergedCleanly = createCleanMergedSnapshot(selectedBackup.path, cleanBackupPath);
console.log(
  mergedCleanly
    ? '🧹 Merged backup & WAL transactions into a clean self-contained SQLite snapshot.'
    : '📄 Copied backup snapshot cleanly.'
);

// Determine all active target DBs to update consistently (dev + prod build-data + DB_PATH)
const targets = new Set([path.resolve(rootDbPath)]);
if (fs.existsSync(buildDataDir) || fs.existsSync(buildDbPath)) {
  targets.add(path.resolve(buildDbPath));
}
if (customDbPath) {
  targets.add(path.resolve(customDbPath));
}

const timestamp = Date.now();
for (const targetPath of targets) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (fs.existsSync(targetPath)) {
    const emergencyBackup = `${targetPath}.safety-before-restore-${timestamp}`;
    createCleanMergedSnapshot(targetPath, emergencyBackup);
    console.log(
      `🛡️ Safety snapshot of previous ${path.relative(projectRoot, targetPath)} saved to:\n   ${path.relative(projectRoot, emergencyBackup)}`
    );
  }

  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${targetPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      try {
        fs.unlinkSync(sidecar);
      } catch {}
    }
  }

  fs.copyFileSync(cleanBackupPath, targetPath);
  console.log(`✅ Restored target: ${path.relative(projectRoot, targetPath) || targetPath}`);
}

try {
  fs.rmSync(stageDir, { recursive: true, force: true });
} catch {}

console.log('\n🎉 Database successfully restored across active dev & production targets!');
console.log('🚀 Stop and start your server again so the app reloads the restored database:');
console.log('   npm run start   (or npm run dev for development)\n');
