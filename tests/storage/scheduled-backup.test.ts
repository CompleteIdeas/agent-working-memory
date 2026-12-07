import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupSettingsFromEnv, runScheduledBackup } from '../../src/storage/scheduled-backup.js';

let dir: string;
let dbPath: string;
let db: Database.Database;
const HOUR = 3_600_000;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'awm-backup-'));
  dbPath = join(dir, 'memory.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec('CREATE TABLE engrams (id TEXT PRIMARY KEY, concept TEXT)');
  db.prepare('INSERT INTO engrams VALUES (?, ?)').run('a', 'first memory');
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const backups = () => readdirSync(join(dir, 'backups')).sort();

describe('runScheduledBackup', () => {
  it('creates a verified, readable copy of the live store, leaving no partial or lock file', async () => {
    const out = await runScheduledBackup({ dbPath, intervalHours: 24, keep: 5 });
    expect(out.status).toBe('created');
    expect(backups()).toEqual([expect.stringMatching(/^memory-auto-\d{8}-\d{4}\.db$/)]);
    const copy = new Database(out.path!, { readonly: true });
    expect(copy.prepare('SELECT concept FROM engrams').get()).toEqual({ concept: 'first memory' });
    copy.close();
  });

  it('skips when an automatic backup younger than the interval exists (one copy for many sessions)', async () => {
    const t0 = Date.now();
    expect((await runScheduledBackup({ dbPath, now: () => t0 })).status).toBe('created');
    expect((await runScheduledBackup({ dbPath, now: () => t0 + 23 * HOUR })).status).toBe('skipped-recent');
    expect(backups()).toHaveLength(1);
  });

  it('backs up again once the newest automatic copy is older than the interval', async () => {
    const t0 = Date.now();
    await runScheduledBackup({ dbPath, now: () => t0 });
    const first = backups()[0];
    const old = new Date(t0 - 25 * HOUR);
    utimesSync(join(dir, 'backups', first), old, old);
    const out = await runScheduledBackup({ dbPath, now: () => t0 + 60_000 });
    expect(out.status).toBe('created');
    expect(backups()).toHaveLength(2);
  });

  it('prunes only its own automatic copies and never a manual or pre-repair copy', async () => {
    mkdirSync(join(dir, 'backups'), { recursive: true });
    for (const f of ['memory-manual-20261206-2045.db', 'memory.pre-retract-repair-20261117.db',
      'memory-auto-20261201-0315.db', 'memory-auto-20261202-0315.db', 'memory-auto-20261203-0315.db']) {
      writeFileSync(join(dir, 'backups', f), 'x');
      const old = new Date(Date.now() - 72 * HOUR);
      utimesSync(join(dir, 'backups', f), old, old);
    }
    const out = await runScheduledBackup({ dbPath, keep: 2 });
    expect(out.status).toBe('created');
    expect(out.removed).toEqual(['memory-auto-20261201-0315.db', 'memory-auto-20261202-0315.db']);
    const left = backups();
    expect(left).toContain('memory-manual-20261206-2045.db');
    expect(left).toContain('memory.pre-retract-repair-20261117.db');
    expect(left.filter(f => f.startsWith('memory-auto-'))).toHaveLength(2);
  });

  it('respects another process holding a fresh lock, and takes over a stale one', async () => {
    mkdirSync(join(dir, 'backups'), { recursive: true });
    const lock = join(dir, 'backups', '.auto-backup.lock');
    writeFileSync(lock, '');
    expect((await runScheduledBackup({ dbPath })).status).toBe('skipped-locked');
    const stale = new Date(Date.now() - 31 * 60_000);
    utimesSync(lock, stale, stale);
    expect((await runScheduledBackup({ dbPath })).status).toBe('created');
    expect(existsSync(lock)).toBe(false);
  });

  it('is off at interval 0 and reports a failure instead of throwing', async () => {
    expect((await runScheduledBackup({ dbPath, intervalHours: 0 })).status).toBe('disabled');
    writeFileSync(join(dir, 'backups'), 'a file where the folder should be');
    const out = await runScheduledBackup({ dbPath });
    expect(out.status).toBe('failed');
    expect(out.reason).toBeTruthy();
  });

  it('finishes while another connection keeps writing (the page-by-page backup API never did)', async () => {
    const insert = db.prepare('INSERT INTO engrams VALUES (?, ?)');
    db.transaction(() => { for (let i = 0; i < 20_000; i++) insert.run(`bulk-${i}`, 'x'.repeat(200)); })();
    let n = 0;
    const writer = setInterval(() => { insert.run(`live-${n++}`, 'written during the backup'); }, 2);
    try {
      const out = await runScheduledBackup({ dbPath });
      expect(out.status).toBe('created');
      const copy = new Database(out.path!, { readonly: true });
      expect((copy.prepare('SELECT count(*) AS c FROM engrams').get() as { c: number }).c).toBeGreaterThanOrEqual(20_001);
      copy.close();
    } finally {
      clearInterval(writer);
    }
    expect(n).toBeGreaterThan(0);
    expect(backups().filter(f => !f.endsWith('.db'))).toEqual([]);
  });
});

describe('backupSettingsFromEnv', () => {
  it('defaults to daily, keep 5; reads overrides; ignores junk', () => {
    expect(backupSettingsFromEnv({})).toEqual({ intervalHours: 24, keep: 5 });
    expect(backupSettingsFromEnv({ AWM_BACKUP_INTERVAL_HOURS: '0', AWM_BACKUP_KEEP: '3' })).toEqual({ intervalHours: 0, keep: 3 });
    expect(backupSettingsFromEnv({ AWM_BACKUP_INTERVAL_HOURS: 'soon', AWM_BACKUP_KEEP: '-1' })).toEqual({ intervalHours: 24, keep: 5 });
  });
});
