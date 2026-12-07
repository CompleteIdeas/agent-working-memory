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
 * The copy is one `VACUUM INTO` snapshot taken on a worker thread with its own read-only
 * connection, written to a `.partial` file, checked with `quick_check`, and only then renamed
 * into place. Not the page-by-page backup API: that restarts whenever another process writes,
 * and with several sessions writing it never finished (a real run sat at 50 MB for 11 minutes,
 * 2026-12-06). Not on the main thread: snapshot plus check of a 500 MB store takes 15-30 s,
 * which would stall every MCP call. Only
 * automatic copies (`<name>-auto-YYYYMMDD-HHMM.db`) are pruned; any other file in `backups/`
 * (a manual copy, a pre-repair copy) is never touched.
 *
 * Settings: AWM_BACKUP_INTERVAL_HOURS (default 24; 0 turns it off), AWM_BACKUP_KEEP (default 5).
 */
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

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
 * Worker body, run with `eval`: snapshot, then check the copy. Dynamic imports only, because an
 * eval'd worker is parsed as an ES module under the built package ("type": "module") but as
 * CommonJS under vitest; `require` exists only in the second (a real run failed on it).
 */
const WORKER_SOURCE = `
(async () => {
  const { workerData, parentPort } = await import('node:worker_threads');
  let out;
  try {
    const { createRequire } = await import('node:module');
    const Database = createRequire(workerData.driver)(workerData.driver);
    const src = new Database(workerData.src, { readonly: true, fileMustExist: true, timeout: 60000 });
    try { src.prepare('VACUUM INTO ?').run(workerData.dest); } finally { src.close(); }
    const copy = new Database(workerData.dest, { fileMustExist: true });
    try { out = { check: copy.pragma('quick_check', { simple: true }) }; } finally { copy.close(); }
  } catch (e) {
    out = { error: String((e && e.message) || e) };
  }
  parentPort.postMessage(out);
})();
`;

const SNAPSHOT_TIMEOUT_MS = 15 * 60_000;

function snapshotOnWorker(src: string, dest: string): Promise<{ check?: string; error?: string }> {
  const driver = createRequire(import.meta.url).resolve('better-sqlite3');
  return new Promise(resolvePromise => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { driver, src, dest } });
    let settled = false;
    const finish = (r: { check?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolvePromise(r);
    };
    const timer = setTimeout(() => finish({ error: 'snapshot timed out' }), SNAPSHOT_TIMEOUT_MS);
    timer.unref();
    worker.once('message', finish);
    worker.once('error', (err: Error) => finish({ error: err.message }));
    worker.once('exit', code => finish({ error: `worker exited (${code}) before reporting` }));
  });
}

/**
 * Take a backup if none younger than the interval exists. Never throws: a failure comes back
 * as `{ status: 'failed', reason }`, so a caller on a timer cannot be taken down by it.
 */
export async function runScheduledBackup(options: ScheduledBackupOptions): Promise<BackupOutcome> {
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
      if (existsSync(partial)) unlinkSync(partial);
      // VACUUM INTO writes a self-contained rollback-journal file: no -wal/-shm beside it.
      const snap = await snapshotOnWorker(resolve(options.dbPath), partial);
      if (snap.error) {
        try { if (existsSync(partial)) unlinkSync(partial); } catch { /* non-fatal */ }
        return { status: 'failed', reason: snap.error };
      }
      if (snap.check !== 'ok') {
        renameSync(partial, `${finalPath}.FAILED-CHECK`);
        return { status: 'failed', reason: `quick_check: ${snap.check}` };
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
