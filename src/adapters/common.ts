// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared utilities for CLI adapters.
 *
 * Extracted from the original setup() in cli.ts — path resolution, secrets,
 * environment variables, MCP command building, and the AWM instruction snippet.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, realpathSync, readdirSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { homedir as osHomedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { SetupContext } from './types.js';
import { deriveAgentFromDir } from '../core/agent-id.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Resolve the AWM package root (where src/ and dist/ live). */
export function resolvePackageRoot(): string {
  // __dirname is src/adapters/ at dev time, dist/adapters/ at build time
  return resolve(__dirname, '..', '..');
}

/** A store inside the installed package is destroyed by the next `npm install -g`. */
export function isInsidePackage(dbPath: string): boolean {
  return /[\\/]node_modules[\\/]/.test(dbPath);
}

/**
 * Resolve the database path — default `~/.awm/memory.db`.
 *
 * It used to default to `<packageRoot>/data/memory.db`, i.e. INSIDE the installed npm
 * package. That is a data-loss bug, not an untidiness: `npm install -g
 * agent-working-memory@latest` renames the package directory aside and deletes it, so an
 * upgrade takes every memory with it, and `npm uninstall -g` does the same silently.
 *
 * Reported from a real machine: the upgrade failed with EBUSY because a running AWM
 * process held memory.db open. That failure was the LUCKY outcome — with Claude Code
 * closed, the upgrade would have succeeded and the store would have gone with it.
 *
 * `~/.awm/memory.db` is what the plugin and Desktop launchers already used, so until now
 * the same product had two different defaults depending on how it was installed.
 */
export function resolveDbPath(packageRoot: string, explicit?: string | null): string {
  const dbPath = explicit ?? join(homedir(), '.awm', 'memory.db');
  const dbDir = dirname(dbPath);
  if (!existsSync(dbDir)) {
    mkdirSync(dbDir, { recursive: true });
  }
  return dbPath;
}

/** The default live store, i.e. what a path resolves to when nothing was specified. */
export function isLiveStorePath(dbPath: string): boolean {
  const target = canonicalPath(dbPath);
  return [join(homedir(), '.awm', 'memory.db'), join(homedir(), '.awm', 'memory-pglite')]
    .some(live => canonicalPath(live) === target);
}

/**
 * A path in the form two spellings of the same file share: real path when it exists
 * (junctions, symlinks, 8.3 short names), no `\\?\` prefix, and case-folded on
 * Windows, whose file system ignores case (`c:\Users` and `C:\users` are one file).
 */
function canonicalPath(p: string): string {
  let out = resolve(p.replace(/^\\\\\?\\/, ''));
  try { out = realpathSync.native(out); } catch {
    // Not there yet (a fresh machine): resolve the folder, which may itself be a junction.
    try { out = join(realpathSync.native(dirname(out)), basename(out)); } catch { /* compare as given */ }
  }
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

/**
 * True when this process is a test or benchmark run.
 *
 * `VITEST` is set by the runner itself, so it needs no cooperation from the test.
 * `AWM_BENCH=1` is for a bench or eval script to set; nothing sets it automatically.
 * Both are absent in every production path: the MCP server, the HTTP server, the CLI
 * and the hook sidecars.
 *
 * Not `NODE_ENV=test`: a developer shell that exports it would hand it to the MCP server
 * Claude Code starts from there, and the server would refuse its own store and exit,
 * which shows up only as "Connection closed".
 */
export function isTestOrBenchContext(): boolean {
  return process.env.VITEST === 'true' || process.env.VITEST === '1'
    || process.env.AWM_BENCH === '1';
}

/**
 * Refuse to open the LIVE store from a test or benchmark process (A-3, 2026-10-12).
 *
 * Every launcher defaults `AWM_DB_PATH` to `~/.awm/memory.db` — correct for the product
 * and wrong for a harness that forgot to override it, because the harness writes.
 * 4,745 LoCoMo benchmark fixture engrams were found in the live store across 51 unpinned
 * UUID agent spaces and purged on 2026-10-11; nine real memories sat among them and a
 * naive filter would have destroyed those too.
 *
 * The current eval path is not the offender — `tests/realstore-eval/` reads
 * `snapshot/store-backfilled.db` and the newest fixture found was dated 2026-06-17, four
 * months earlier. So this is a guard against the DEFAULT, placed where the default is
 * produced, not a fix for a live bug.
 *
 * Escape hatch: `AWM_ALLOW_LIVE_STORE=1`, for the deliberate case of measuring against
 * the real store (which `docs/eval-gap-2026-10-11.md` does want, read-only). Loud and
 * opt-in beats a silent default.
 */
export function assertNotLiveStoreUnderTest(dbPath: string): void {
  if (process.env.AWM_ALLOW_LIVE_STORE === '1') return;
  if (!isTestOrBenchContext()) return;
  if (!isLiveStorePath(dbPath)) return;
  throw new Error(
    `AWM refused to open the live store from a test/bench process.\n`
    + `  path:    ${dbPath}\n`
    + `  because: this process looks like a harness (VITEST or AWM_BENCH=1) and\n`
    + `           a harness that writes to the live store contaminates it — 4,745 fixture\n`
    + `           engrams were purged from it on 2026-10-11 for exactly this reason.\n`
    + `  fix:     set AWM_DB_PATH to a scratch file, or AWM_ALLOW_LIVE_STORE=1 if you mean it.`,
  );
}

/** Read or generate the hook secret token. */
export function resolveHookSecret(dbPath: string): string {
  const secretPath = join(dirname(dbPath), '.awm-hook-secret');
  if (existsSync(secretPath)) {
    const existing = readFileSync(secretPath, 'utf-8').trim();
    if (existing) return existing;
  }
  const secret = randomBytes(32).toString('hex');
  mkdirSync(dirname(secretPath), { recursive: true });
  writeFileSync(secretPath, secret + '\n');
  return secret;
}

/**
 * Retrieval settings `awm setup` turns on for a new install (0.14.6).
 *
 * All three have been engine defaults since 0.18, so writing them is now redundant
 * but harmless: it pins the measured configuration in the config file where an
 * operator can see it, and keeps older engines on the same setting. Second-stage
 * rerank by the cross-encoder, a 400-char rerank window on the densest query-term
 * region (25% → 87.5% on long memories when it shipped), and tags in the rerank
 * passage (+7.4pp). A value the user already has in their config wins.
 */
export const RECOMMENDED_ENV: Readonly<Record<string, string>> = {
  AWM_RERANK2: '1',
  AWM_RERANK_WINDOW: 'query',
  AWM_RERANK_TAGS: '1',
};

/** Keys `awm setup` owns outright; everything else in an existing env block is the user's. */
export const OWNED_ENV_KEYS = ['AWM_DB_PATH', 'AWM_AGENT_ID', 'AWM_HOOK_PORT', 'AWM_HOOK_PORT_RANGE', 'AWM_HOOK_SECRET', 'AWM_CLIENT'] as const;

/**
 * Build environment variables for the MCP server process.
 *
 * Layering, lowest to highest: recommended defaults → whatever the user's current
 * entry already carries (rerank flags they tuned, AWM_WORKSPACE, backend choice…)
 * → the keys setup owns. Before 0.14.6 the entry was replaced wholesale, which
 * dropped hand-set flags on every re-run.
 */
export function buildEnvVars(
  dbPath: string,
  agentId: string,
  hookPort: string,
  hookSecret: string,
  isWindows: boolean,
  opts: { hookPortRange?: string; existing?: Record<string, string> | null; client?: string } = {},
): Record<string, string> {
  const owned: Record<string, string> = {
    AWM_DB_PATH: isWindows ? dbPath.split('\\').join('/') : dbPath,
    AWM_AGENT_ID: agentId,
    AWM_HOOK_PORT: hookPort,
    AWM_HOOK_SECRET: hookSecret,
  };
  if (opts.hookPortRange && opts.hookPortRange !== '10') owned.AWM_HOOK_PORT_RANGE = opts.hookPortRange;
  return { ...RECOMMENDED_ENV, ...(opts.existing ?? {}), ...owned };
}

/**
 * Resolve the MCP server command + args.
 *
 * Prefers absolute path to dist/mcp.js (works from any cwd).
 * Falls back to npx tsx src/mcp.ts for dev mode.
 */
export function resolveMcpCommand(ctx: SetupContext): {
  command: string;
  args: string[];
} {
  if (ctx.hasDist) {
    return {
      command: 'node',
      args: [ctx.mcpDist.replace(/\\/g, '/')],
    };
  }
  // Dev fallback
  if (ctx.isWindows) {
    return {
      command: 'cmd',
      args: ['/c', 'npx', 'tsx', ctx.mcpScript.replace(/\\/g, '/')],
    };
  }
  return {
    command: 'npx',
    args: ['tsx', ctx.mcpScript],
  };
}

/**
 * Build a full SetupContext from parsed CLI flags.
 *
 * Precedence for every owned value: an explicit flag → the value in the entry a
 * previous `awm setup` wrote (`existingEnv`) → the default. So re-running setup to
 * pick up new hooks or guidance never repoints the database, renames the agent or
 * moves the sidecar port underneath a working install.
 *
 * Global default agent id is `work` (was `claude` before 0.14.6): it matches what
 * the server itself resolves to when AWM_AGENT_ID is unset (see core/agent-id.ts),
 * so a config with and without the key name the same pool.
 */
export function buildSetupContext(opts: {
  agentId?: string;
  dbPath?: string | null;
  isGlobal: boolean;
  hookPort?: string;
  hookPortRange?: string;
  installPrime?: boolean;
  /** `--force`: replace a legacy unmarked instruction section rather than refusing. */
  forceInstructions?: boolean;
  existingEnv?: Record<string, string> | null;
  /** Which surface this install is for — stamped onto every write as a `client=` tag. */
  client?: string;
}): SetupContext {
  const cwd = process.cwd();
  const projectName = basename(cwd).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const packageRoot = resolvePackageRoot();
  const mcpScript = join(packageRoot, 'src', 'mcp.ts');
  const mcpDist = join(packageRoot, 'dist', 'mcp.js');
  const hasDist = existsSync(mcpDist);
  const isWindows = process.platform === 'win32';
  const existing = opts.existingEnv ?? null;

  const agentId = opts.agentId
    ?? existing?.AWM_AGENT_ID
    ?? (opts.isGlobal ? deriveAgentFromDir('') : projectName);
  // An existing AWM_DB_PATH is normally preserved — that is what makes re-running setup an
  // upgrade rather than a reset. There is one exception: a store INSIDE the installed
  // package is deleted by the next `npm install -g`, so preserving it would be preserving a
  // data-loss bug. Move it to the safe default, copying the file rather than pointing at an
  // empty one, and leave the original where it is so nothing is destroyed by the rescue.
  const requested = opts.dbPath ?? existing?.AWM_DB_PATH ?? null;
  let dbPath: string;
  let rescuedFrom: string | null = null;
  if (!opts.dbPath && requested && isInsidePackage(requested)) {
    const safe = resolveDbPath(packageRoot, null);
    if (existsSync(requested) && !existsSync(safe)) {
      mkdirSync(dirname(safe), { recursive: true });
      copyFileSync(requested, safe);
      for (const side of ['-wal', '-shm']) {
        if (existsSync(requested + side)) copyFileSync(requested + side, safe + side);
      }
      rescuedFrom = requested;
    }
    dbPath = safe;
  } else {
    dbPath = resolveDbPath(packageRoot, requested);
  }
  const hookPort = opts.hookPort ?? existing?.AWM_HOOK_PORT ?? '8401';
  const hookPortRange = opts.hookPortRange ?? existing?.AWM_HOOK_PORT_RANGE ?? '10';
  const hookSecret = resolveHookSecret(dbPath);
  const envVars = buildEnvVars(dbPath, agentId, hookPort, hookSecret, isWindows, { hookPortRange, existing, client: opts.client });

  return {
    rescuedDbFrom: rescuedFrom,
    cwd,
    projectName,
    agentId,
    dbPath,
    packageRoot,
    mcpDist,
    mcpScript,
    hasDist,
    hookSecret,
    hookPort,
    hookPortRange,
    installPrime: opts.installPrime ?? true,
    forceInstructions: opts.forceInstructions ?? false,
    isGlobal: opts.isGlobal,
    isWindows,
    envVars,
  };
}

/**
 * Home directory. `AWM_SETUP_HOME` overrides it so `awm setup` / `awm doctor` can be
 * exercised against a scratch tree (tests do this; so does a cautious upgrade).
 */
export function homedir(): string {
  return process.env.AWM_SETUP_HOME || osHomedir();
}

// ─── Instruction content ────────────────────────────────

/**
 * Core AWM instruction snippet — shared across all adapters.
 * Each adapter wraps this in the appropriate file format.
 */
/**
 * Upsert the AWM section into an instruction file (CLAUDE.md, AGENTS.md, .cursorrules).
 *
 * Behavior:
 *   - File doesn't exist  -> create with title + AWM_INSTRUCTION_CONTENT
 *   - Section absent      -> append
 *   - Section present + identical  -> skip
 *   - Section present + stale      -> REPLACE in place, preserve content above/below
 *
 * Section is bounded by `## Memory (AWM)` (with optional trailing modifier) at the
 * start, and the next `## ` heading or EOF at the end.
 *
 * Returns a short human-readable status string for the setup command output.
 */
/** Opening marker for the generated block. Everything between the markers is replaced
 *  on upgrade; anything outside them is preserved. The text is deliberately addressed to
 *  whoever opens the file, because that is who needs to know. */
export const AWM_GEN_BEGIN =
  '<!-- AWM:GENERATED:BEGIN — this block is REPLACED by `awm setup`. ' +
  'Put your own notes OUTSIDE these markers and they will survive upgrades. -->';
export const AWM_GEN_END = '<!-- AWM:GENERATED:END -->';

/** Wrap generated content in the markers. */
function wrapGenerated(content: string): string {
  return `${AWM_GEN_BEGIN}\n${content.trim()}\n${AWM_GEN_END}`;
}

export function upsertAwmSection(
  filePath: string,
  newContent: string,
  options: { titleIfNew?: string; suffix?: string; force?: boolean } = {},
): string {
  const fname = basename(filePath);
  const suffix = options.suffix ?? '';
  const force = options.force ?? false;

  if (!existsSync(filePath)) {
    const title = options.titleIfNew ?? `# ${basename(dirname(filePath))}`;
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${title}\n\n${wrapGenerated(newContent)}${suffix}`);
    return `${fname}: created with AWM workflow section`;
  }

  const existing = readFileSync(filePath, 'utf-8');

  // ---- Preferred path: the file already carries generated markers, so the boundary
  // between "ours" and "theirs" is explicit and only our block is touched.
  const gb = existing.indexOf(AWM_GEN_BEGIN);
  const ge = existing.indexOf(AWM_GEN_END);
  if (gb !== -1 && ge > gb) {
    const current = existing.slice(gb, ge + AWM_GEN_END.length);
    const desired = wrapGenerated(newContent);
    if (current.trimEnd() === desired.trimEnd()) {
      return `${fname}: AWM section already up-to-date (skipped)`;
    }
    writeFileSync(filePath, existing.slice(0, gb) + desired + existing.slice(ge + AWM_GEN_END.length));
    return `${fname}: AWM generated block updated (content outside the markers preserved)`;
  }

  // Find section bounds: `## Memory (AWM)` (possibly with ` — MANDATORY` etc.) until next `## ` or EOF
  const startRegex = /^## Memory \(AWM\)[^\n]*$/m;
  const startMatch = startRegex.exec(existing);

  if (!startMatch) {
    // Section not present — append
    writeFileSync(filePath, existing.trimEnd() + '\n\n' + wrapGenerated(newContent) + suffix);
    return `${fname}: appended AWM workflow section`;
  }

  // Find end: next `## ` heading after the section start, or EOF
  const afterStart = startMatch.index + startMatch[0].length;
  const nextHeadingRegex = /^## (?!Memory \(AWM\))/m;
  nextHeadingRegex.lastIndex = afterStart;
  const tail = existing.slice(afterStart);
  const nextMatch = nextHeadingRegex.exec(tail);
  const sectionEnd = nextMatch ? afterStart + nextMatch.index : existing.length;

  const currentSection = existing.slice(startMatch.index, sectionEnd).trimEnd();
  const desiredSection = (newContent + suffix).trimEnd();

  if (currentSection === desiredSection) {
    return `${fname}: AWM section already up-to-date (skipped)`;
  }

  // ---- LEGACY, UNMARKED SECTION.
  // Written before generated markers existed, so hand-added notes inside it are
  // indistinguishable from generated text. Replacing would silently delete them — on a
  // real install this measured 169 of 381 lines (44%), every one an operational finding
  // that cost real debugging. Back up and refuse; the caller opts in explicitly.
  if (!force) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '');
    const backup = `${filePath}.awm-backup-${stamp}`;
    try {
      writeFileSync(backup, existing);
    } catch {
      return `${fname}: AWM section is out of date, but it has no generated markers and the ` +
             `backup could not be written — REFUSING to touch it. Copy the file yourself, then re-run.`;
    }
    return `${fname}: NOT updated — the AWM section predates generated markers, so your own ` +
           `notes inside it cannot be told apart from generated text and would be lost. ` +
           `Backup written to ${basename(backup)}. To upgrade: move any notes you want to keep ` +
           `ABOVE the '## Memory (AWM)' heading (content outside the section is always preserved), ` +
           `then re-run with --force. Nothing has been changed.`;
  }

  const before = existing.slice(0, startMatch.index).trimEnd();
  const after = existing.slice(sectionEnd).replace(/^\s*\n/, '');
  const rebuilt =
    (before ? before + '\n\n' : '') +
    wrapGenerated(newContent) + suffix +
    (after ? '\n\n' + after : '\n');
  writeFileSync(filePath, rebuilt);
  return `${fname}: AWM section replaced with a marked generated block (force)`;
}

/**
 * The agent guidance `awm setup` writes into CLAUDE.md / AGENTS.md / Cursor rules, and the plugin's
 * SKILL.md. It is loaded on every turn, so it carries everyday use only; the full text (tuning, hive
 * mode, recipes, backends, env vars) lives in docs/agent-guide-reference.md. 0.22.6: cut from 33 KB
 * to about 5 KB after 36 recovery sessions on two real projects scored the same at half the tokens.
 */
export const AWM_INSTRUCTION_CONTENT = `
## Memory (AWM) — MANDATORY

AWM is your memory across sessions, through the \`agent-working-memory\` MCP tools. If they are
not loaded, load them with ToolSearch
\`select:mcp__agent-working-memory__memory_recall,mcp__agent-working-memory__memory_write\`; if the
server does not answer, restart it with \`/mcp\` (HTTP \`http://127.0.0.1:8400\` works only where
\`awm serve\` runs). Never write memory to markdown files instead: files drift, while AWM is shared
by every agent and kept current.

AWM holds what the files can't tell you (decisions and their reasons, rules the owner set, what is
live, what is waiting on whom, lessons from failures) and **pointers** to where the detail lives
(a file path, a doc section, a command). It is not a copy of the repo. When a memory names a file,
read the file for the detail.

### Every session
1. **Start:** \`memory_restore\` with \`project\` and \`capabilities: ["questions"]\`. It returns your
   checkpoint, the newest decisions, rules and status for the project as one-line pointers, and
   the last session's working notes. Recall the ones you need by their title. A reply carrying a
   \`questions@1\` job: do it as a separate short pass and answer with \`memory_set_questions\`.
2. **Empty or new store:** warm-start it with \`onboard_scan\`, or learn a whole repo or folder
   with the \`awm-learn\` skill (\`/awm-learn\`; confirm its token estimate with the owner first).
3. **New task:** \`memory_task_begin\`. **Done:** \`memory_task_end\` with a summary.
4. **Before stating a fact, deciding, or searching the filesystem:** \`memory_recall\` first
   (~300 ms). If memory doesn't have it, read the code. Never guess and present it as fact.
5. **Rules in force are separate recalls.** A broad "status" query will not bring back every rule.
   Before acting on a project, recall its rules by name: "<project> freeze", "<project> approval
   rules", "<project> lesson", plus the area you are touching.
6. **Hooks** recall against each prompt and add what clears confidence, labelled \`[class · age]\`:
   that is memory, not the user. A turn with nothing primed means: recall before asserting.

### Recalling
- Use the words a domain expert would use, and exact identifiers when you have them.
- **One hop per call.** A question that names something by its role ("the project my scheduler
  owns") is a chain: recall the name, then recall with that name. Answering from the first recall
  of a blended query returns the most salient memory, not the right one.
- If a recall misses, rephrase once or twice with different nouns; after three misses, read the source.
- \`RECALL ABSTAINED\` means withheld for low confidence; an empty result without it is absence.
  \`⚠ LOW SIGNAL\`, \`⚠ POSSIBLE CONFLICT\`, \`⚠ EXPIRED\`, \`⚠ SUPERSEDED\`: verify against the source
  before stating the value, then correct the memory.
- Recall finds memories by meaning and keywords, not by date. For "what is current", use
  \`memory_restore\`'s list or put the date or version in the query.
- A memory you expected is missing: \`memory_whoami\` shows which store and agent you are on.

### Writing (\`memory_write\`, as you learn, not batched at the end)
Write when a decision is made or changed, a root cause is found, the owner states a rule or
preference, an assumption proves wrong, or significant work completes.
- **The owner drops in something off the current task** (a note, a reminder, an issue from
  another project): switch to it at once. Write it now with \`origin_class: "user-stated"\`
  (kept, not scored as trivia) and the \`project\` it is about, not this session's; recall on it
  if it is a question or touches something you know; then return to the task.
- **Lead with the rule or fact**, then the why. The first sentence is what search sees most.
- **One decision per memory**, titled with what was decided, its date and \`intent: "decision"\`.
  A list of the owner's answers becomes one memory per answer: a bundle ("decisions 08-02:
  FIX-20 approved, #38 ..., #167 ...") is not found by a question about any one of them.
- **Name 2+ identifiers and the category words**: \`docs/DEPLOY.md\`, \`railway up --service rowos-app\`,
  *and* "production deploy", "Railway". A word that is only in a tag is invisible to the embedding.
- **Point, don't copy:** for a procedure that lives in a doc, write the decision, the gotcha and
  where the doc is, not the doc. A status or release memory ends with where its detail lives
  ("what changed and the figures: \`CHANGELOG.md\`, 0.22.4"), or the next agent never looks.
- **Fields:** \`project\` (one short word), \`topic\` (specific: \`deploy-migrations\`, not \`deploy\`),
  \`intent\` (decision / finding / todo / question / context), \`confidence_level\` (verified /
  observed / assumed), and 2-5 \`questions\` someone would ask later in their own words.
  Tag identifiers: \`ticket=\`, \`person=\`, \`date=YYYY-MM-DD\`, \`version=\`.
- \`memory_class: "canonical"\` for decisions, owner rules and verified facts; otherwise leave the
  default. Check the reply: a write that comes back staged will not be recalled normally.
- A value that changes (a status, a version, a date): give it a \`slot\` (\`rosterkeep.live-commit\`)
  so the next write replaces it, or write with \`correction: true\`. Use \`valid_to\` on facts with a
  shelf life.
- Mid-task notes (a port, a step, an intermediate result): \`scope: "session"\`. They survive
  compaction and show up in the next session's \`memory_restore\`.
- Secrets: write where a secret lives (the env var), never its value.
- Work items: \`memory_task_add\`, \`memory_task_update\`, \`memory_task_list\`, \`memory_task_next\`.

### Keeping it true
When what you observe differs from a memory: \`memory_supersede\` it. When a memory is false,
\`memory_retract\` it; when you wrote one by mistake, \`memory_retract\` with \`mistake: true\`.
Stale memory that nobody corrects is the main way this fails.

Reference (recall tuning, abstention, hive mode, recipes, content fade, backends, environment
variables): \`docs/agent-guide-reference.md\` in the AWM package, also at
https://github.com/CompleteIdeas/agent-working-memory/blob/master/docs/agent-guide-reference.md
`.trimStart();

/**
 * Skills `awm setup` installs for clients that read a skills folder (Claude Code).
 * The source is the copy the plugin ships (plugin/skills/<name>/), which build:plugin
 * keeps byte-identical to skills/<name>/, so the npm tarball carries it already.
 */
export const BUNDLED_SKILLS = ['awm-learn'];

const SKILL_RECORD = '.awm-skill.json';

function listFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else if (e.name !== SKILL_RECORD) out.push(r);
  }
  return out;
}

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const fwd = (p: string) => p.split('\\').join('/');

/**
 * Install (or upgrade) one bundled skill into `skillsDir/<name>/`.
 *
 * A skill folder is the user's to edit, so this never overwrites a change it did not make:
 * a record of what it wrote last time (`.awm-skill.json`, file → sha256) tells "we wrote it
 * and it is now stale" (replace) apart from "the owner edited it" (leave it, say so). A
 * folder with no record whose files already match is adopted; one that differs is left.
 */
export function installBundledSkill(skillsDir: string, name: string, version: string, sourceRoot = join(resolvePackageRoot(), 'plugin', 'skills')): string {
  const src = join(sourceRoot, name);
  if (!existsSync(join(src, 'SKILL.md'))) return `${name}: not in this package (${fwd(src)})`;
  const dest = join(skillsDir, name);
  const files = listFiles(src);
  const recordPath = join(dest, SKILL_RECORD);
  let record: { version?: string; files?: Record<string, string> } | null = null;
  try { record = JSON.parse(readFileSync(recordPath, 'utf-8')); } catch { record = null; }

  const edited: string[] = [];
  for (const f of files) {
    const p = join(dest, f);
    if (!existsSync(p)) continue;
    const have = sha(readFileSync(p));
    const ours = record?.files?.[f];
    const shipped = sha(readFileSync(join(src, f)));
    if (have === shipped) continue;
    if (!ours || have !== ours) edited.push(f);
  }
  if (edited.length) {
    return `${name}: left as it is — ${edited.join(', ')} changed locally (delete ${fwd(dest)} to reinstall)`;
  }

  const hashes: Record<string, string> = {};
  let changed = 0;
  for (const f of files) {
    const buf = readFileSync(join(src, f));
    hashes[f] = sha(buf);
    const p = join(dest, f);
    if (existsSync(p) && sha(readFileSync(p)) === hashes[f]) continue;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, buf);
    changed++;
  }
  writeFileSync(recordPath, JSON.stringify({ version, installedBy: 'awm setup', files: hashes }, null, 2) + '\n');
  return `${name}: ${changed ? `${changed} file(s) written` : 'up to date'} in ${fwd(dest)}`;
}
