/**
 * Scheduled hot backup of a SQLite store, for the MCP server.
 *
 * Why this exists: until 0.22.6 only the HTTP server (`awm serve`, src/index.ts) took backups,
 * and that is not how most installs run. A Claude Code install runs the MCP server only, so its
 * store went unbacked: on one real install the last backup was a month old (found 2026-12-06).
 *
 * Every MCP process may call this; several share one store. So it is idempotent across
 * processes: it does nothing when an automatic backup younger than the interval exists, and a
 * lock file keeps two processes from copying at the same moment.
 *
 * The copy uses SQLite's online backup API (consistent while the store is in use), is written
 * to a `.partial` file, checked with `quick_check`, and only then renamed into place. Only
 * automatic copies (`<name>-auto-YYYYMMDD-HHMM.db`) are pruned; any other file in `backups/`
 * (a manual copy, a pre-repair copy) is never touched.
 *
 * Settings: AWM_BACKUP_INTERVAL_HOURS (default 24; 0 turns it off), AWM_BACKUP_KEEP (default 5).
 */
import Database from 'better-sqlite3';
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

export interface BackupSettings {
  intervalHours: number;
  keep: number;
}

export interface ScheduledBackupOptions extends Partial<BackupSettings> {
  /** Path of the live store; backups go to `<its folder>/backups/`. */
  dbPath: string;
  /** Clock, for tests. */
  now?: () => number;
}

export type BackupStatus = 'created' | 'skipped-recent' | 'skipped-locked' | 'disabled' | 'failed';

export interface BackupOutcome {
  status: BackupStatus;
  path?: string;
  reason?: string;
  removed?: string[];
}

const DEFAULTS: BackupSettings = { intervalHours: 24, keep: 5 };
/** A lock older than this was left by a process that died mid-copy. */
const STALE_LOCK_MS = 30 * 60_000;

function num(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function backupSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): BackupSettings {
  return {
    intervalHours: num(env.AWM_BACKUP_INTERVAL_HOURS, DEFAULTS.intervalHours),
    keep: Math.max(1, Math.floor(num(env.AWM_BACKUP_KEEP, DEFAULTS.keep))),
  };
}

export function backupDirFor(dbPath: string): string {
  return resolve(dirname(resolve(dbPath)), 'backups');
}

export function autoBackupPrefix(dbPath: string): string {
  return `${basename(dbPath, '.db')}-auto-`;
}

/** Local time, sortable: 20261206-2050. */
function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function listAutoBackups(dir: string, prefix: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.db')).sort();
}

function newestMtime(dir: string, files: string[]): number | null {
  let newest: number | null = null;
  for (const f of files) {
    try {
      const m = statSync(resolve(dir, f)).mtimeMs;
      if (newest === null || m > newest) newest = m;
    } catch { /* vanished between list and stat */ }
  }
  return newest;
}

function takeLock(lockPath: string, now: number): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      closeSync(openSync(lockPath, 'wx'));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        if (now - statSync(lockPath).mtimeMs > STALE_LOCK_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch { /* lock released meanwhile: try again */ continue; }
      return false;
    }
  }
  return false;
}

/**
 * Take a backup if none younger than the interval exists. Never throws: a failure comes back
 * as `{ status: 'failed', reason }`, so a caller on a timer cannot be taken down by it.
 */
export async function runScheduledBackup(
  db: Database.Database,
  options: ScheduledBackupOptions,
): Promise<BackupOutcome> {
  const intervalHours = options.intervalHours ?? DEFAULTS.intervalHours;
  const keep = Math.max(1, options.keep ?? DEFAULTS.keep);
  const now = (options.now ?? Date.now)();
  if (!(intervalHours > 0)) return { status: 'disabled' };

  const dir = backupDirFor(options.dbPath);
  const prefix = autoBackupPrefix(options.dbPath);
  try {
    mkdirSync(dir, { recursive: true });
    const newest = newestMtime(dir, listAutoBackups(dir, prefix));
    if (newest !== null && now - newest < intervalHours * 3_600_000) {
      return { status: 'skipped-recent' };
    }
    const lockPath = resolve(dir, '.auto-backup.lock');
    if (!takeLock(lockPath, now)) return { status: 'skipped-locked' };
    try {
      const finalPath = resolve(dir, `${prefix}${stamp(now)}.db`);
      const partial = `${finalPath}.partial`;
      await db.backup(partial);
      let check = 'unknown';
      // The copy inherits the live store's WAL mode; a WAL file opened even read-only leaves
      // -wal/-shm files beside it. Switch the copy to a plain rollback journal (it is ours,
      // and a backup should be one self-contained file), then check it.
      const copy = new Database(partial, { fileMustExist: true });
      try {
        copy.pragma('journal_mode = DELETE');
        check = (copy.pragma('quick_check', { simple: true }) as string) ?? 'unknown';
      } finally {
        copy.close();
      }
      if (check !== 'ok') {
        renameSync(partial, `${finalPath}.FAILED-CHECK`);
        return { status: 'failed', reason: `quick_check: ${check}` };
      }
      renameSync(partial, finalPath);
      const removed: string[] = [];
      const autos = listAutoBackups(dir, prefix);
      for (const old of autos.slice(0, Math.max(0, autos.length - keep))) {
        try { unlinkSync(resolve(dir, old)); removed.push(old); } catch { /* non-fatal */ }
      }
      return { status: 'created', path: finalPath, removed };
    } finally {
      try { unlinkSync(lockPath); } catch { /* already gone */ }
    }
  } catch (err) {
    return { status: 'failed', reason: (err as Error).message };
  }
}
