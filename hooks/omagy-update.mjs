// Plugin release checker, 6-topology install gate, hardened tag-pinned self-updater,
// CLI runner, and HUD offload helpers (zero external npm dependencies, Node.js >= 18).
// Acyclic DAG invariant: loads omagy-hook.mjs & omagy-host.mjs (never statically imported by omagy-hook.mjs).

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  canonicalizePath,
  redactSecrets,
  stripUtf8Bom,
} from './omagy-hook.mjs';
import {
  checkHostBundleDrift,
  cleanGitEnv,
  defaultPluginDataDir,
  execGitSafe,
  resolveGitBin,
  writeFileAtomicWithMode,
} from './omagy-host.mjs';

export const OFFICIAL_REPO_SLUG = 'Yomudogly/oh-my-agy';
export const OFFICIAL_ORIGIN_RE = /^(?:https:\/\/github\.com\/Yomudogly\/oh-my-agy(?:\.git)?|git@github\.com:Yomudogly\/oh-my-agy(?:\.git)?)$/i;
export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
export const RELEASE_TAG_URL_RE = /^https:\/\/github\.com\/Yomudogly\/oh-my-agy\/releases\/tag\/v(\d+\.\d+\.\d+)$/i;
export const DEFAULT_RELEASE_LATEST_URL = 'https://github.com/Yomudogly/oh-my-agy/releases/latest';
export const DEFAULT_RELEASE_NOTES_API_BASE = 'https://api.github.com/repos/Yomudogly/oh-my-agy/releases/tags/';
export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_RELEASE_NOTES_BYTES = 128 * 1024;

const GITHUB_API_VERSION = '2026-03-10';
const DEFAULT_CHECK_TIMEOUT_MS = 3_000;
const DEFAULT_NOTES_TIMEOUT_MS = 5_000;
const DEFAULT_GIT_TIMEOUT_MS = 15_000;
const DEFAULT_GIT_MUTATE_TIMEOUT_MS = 30_000;
const DEFAULT_GIT_MAX_BUFFER = 2 * 1024 * 1024;
const RELEASE_TAG_REF_RE = /^refs\/tags\/v(\d+\.\d+\.\d+)$/;
const TAG_NAME_SEMVER_RE = /^v(\d+\.\d+\.\d+)$/;
const HUD_OR_MCP_EXACT = new Set([
  'sidecars/hud/main.mjs',
  'sidecars/hud/catalog-meta.mjs',
  'sidecars/hud/dispatch.mjs',
  'sidecars/hud/sidecar.json',
  'hooks.json',
  'mcp_config.json',
  'plugin.json',
]);
const SKILLS_UI_EXACT = new Set([
  'sidecars/hud/ui.mjs',
  'sidecars/hud/client.mjs',
]);

const IN_FLIGHT_UPDATES = new Set();
const SELF_MODULE_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function nowUtcIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function sameCanonicalPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function isSameOrInsideCanon(target, base) {
  if (!target || !base) return false;
  const t = process.platform === 'win32' ? target.toLowerCase() : target;
  const b = process.platform === 'win32' ? base.toLowerCase() : base;
  if (t === b) return true;
  const prefix = b.endsWith(path.sep) ? b : `${b}${path.sep}`;
  return t.startsWith(prefix);
}

function uriToFsPath(raw) {
  const s = String(raw || '').trim();
  if (!s || s.includes('\0')) return '';
  if (s.startsWith('file://')) {
    try { return fileURLToPath(s); } catch { /* fail open: malformed file URI */ return ''; }
  }
  return s;
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath, { throwIfNoEntry: false }) || null;
  } catch { /* fail open: inaccessible path */
    return null;
  }
}

function readJsonFileStrict(filePath) {
  const st = lstatSafe(filePath);
  if (!st || st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'missing_or_invalid_file', data: null };
  try {
    const raw = stripUtf8Bom(fs.readFileSync(filePath, 'utf8'));
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return { ok: false, error: 'json_not_object', data: null };
    return { ok: true, error: null, data: parsed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), data: null };
  }
}

function readPluginVersion(pluginRoot) {
  if (!pluginRoot) return null;
  const res = readJsonFileStrict(path.join(pluginRoot, 'plugin.json'));
  if (!res.ok) return null;
  const ver = String(res.data.version || '').trim();
  return SEMVER_RE.test(ver) ? ver : null;
}

// ---------- SemVer helpers ----------

/** Parse strict MAJOR.MINOR.PATCH (with optional leading `v`). Returns null if malformed. */
export function parseSemver(v) {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim().replace(/^v/i, '');
  const m = SEMVER_RE.exec(trimmed);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  return { major, minor, patch, raw: `${major}.${minor}.${patch}` };
}

/** Compare two strict SemVer strings. Returns -1, 0, 1, or null if either is malformed. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

// ---------- Kill-switches & PLUGIN_DATA atomic 0o600 JSON storage ----------

function isTruthyFlag(val) {
  const s = String(val ?? '').trim().toLowerCase();
  return s === '1' || s === 'true';
}

/** Check environment kill-switches that suppress automatic/unforced update checks. */
export function isUpdateCheckDisabled(env = process.env) {
  const e = env || {};
  if (isTruthyFlag(e.OMAGY_DISABLE_UPDATE_CHECK)) return { disabled: true, reason: 'OMAGY_DISABLE_UPDATE_CHECK' };
  if (isTruthyFlag(e.OMAGY_SELFTEST)) return { disabled: true, reason: 'OMAGY_SELFTEST' };
  if (isTruthyFlag(e.CI)) return { disabled: true, reason: 'CI' };
  if (isTruthyFlag(e.DO_NOT_TRACK)) return { disabled: true, reason: 'DO_NOT_TRACK' };
  return { disabled: false, reason: null };
}

function resolveDataDir(pluginDataDir, env = process.env) {
  const raw = typeof pluginDataDir === 'string' ? pluginDataDir.trim() : '';
  return raw ? path.resolve(raw) : defaultPluginDataDir(env);
}

function readPluginDataJson(filePath) {
  const st = lstatSafe(filePath);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  try {
    const parsed = JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, 'utf8')));
    return isPlainObject(parsed) ? parsed : null;
  } catch { /* fail open: malformed plugin data JSON */
    return null;
  }
}

function writePluginDataJson(dirPath, fileName, payload) {
  const resolvedDir = path.resolve(dirPath);
  const st = lstatSafe(resolvedDir);
  if (st) {
    if (st.isSymbolicLink()) throw new Error(`refusing_symlink_plugin_data_dir:${resolvedDir}`);
    if (!st.isDirectory()) throw new Error(`plugin_data_dir_not_directory:${resolvedDir}`);
  } else {
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  }
  const dest = path.join(resolvedDir, fileName);
  writeFileAtomicWithMode(dest, `${JSON.stringify(payload, null, 2)}\n`, { defaultMode: 0o600 });
  return payload;
}

export function readUpdateCache(pluginDataDir = '', env = process.env) {
  const dir = resolveDataDir(pluginDataDir, env);
  const raw = readPluginDataJson(path.join(dir, 'update-cache.json'));
  if (!raw) return null;
  return {
    schemaVersion: 1,
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt : null,
    latestVersion: typeof raw.latestVersion === 'string' && SEMVER_RE.test(raw.latestVersion.trim()) ? raw.latestVersion.trim() : null,
    releaseUrl: typeof raw.releaseUrl === 'string' ? raw.releaseUrl : null,
    source: typeof raw.source === 'string' ? raw.source : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    rateLimitResetAt: typeof raw.rateLimitResetAt === 'string' ? raw.rateLimitResetAt : null,
  };
}

export function writeUpdateCache(pluginDataDir, data, env = process.env) {
  const isSwap = isPlainObject(pluginDataDir);
  const dir = resolveDataDir(isSwap ? '' : pluginDataDir, isSwap ? (data || env) : env);
  const src = isPlainObject(isSwap ? pluginDataDir : data) ? (isSwap ? pluginDataDir : data) : {};
  const normalized = {
    schemaVersion: 1,
    checkedAt: typeof src.checkedAt === 'string' ? src.checkedAt : nowUtcIso(),
    latestVersion: typeof src.latestVersion === 'string' && SEMVER_RE.test(src.latestVersion.trim()) ? src.latestVersion.trim() : null,
    releaseUrl: typeof src.releaseUrl === 'string' ? src.releaseUrl : null,
    source: typeof src.source === 'string' ? src.source : null,
    lastError: typeof src.lastError === 'string' ? redactSecrets(src.lastError) : null,
    rateLimitResetAt: typeof src.rateLimitResetAt === 'string' ? src.rateLimitResetAt : null,
  };
  return writePluginDataJson(dir, 'update-cache.json', normalized);
}

export function readUpdateSettings(pluginDataDir = '', env = process.env) {
  const dir = resolveDataDir(pluginDataDir, env);
  const raw = readPluginDataJson(path.join(dir, 'update-settings.json'));
  if (!raw) {
    return { schemaVersion: 1, autoCheckOnRestart: true, updatedAt: null };
  }
  return {
    schemaVersion: 1,
    autoCheckOnRestart: typeof raw.autoCheckOnRestart === 'boolean' ? raw.autoCheckOnRestart : true,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function writeUpdateSettings(pluginDataDir, data, env = process.env) {
  const isSwap = isPlainObject(pluginDataDir);
  const dir = resolveDataDir(isSwap ? '' : pluginDataDir, isSwap ? (data || env) : env);
  const src = isPlainObject(isSwap ? pluginDataDir : data) ? (isSwap ? pluginDataDir : data) : {};
  const normalized = {
    schemaVersion: 1,
    autoCheckOnRestart: typeof src.autoCheckOnRestart === 'boolean' ? src.autoCheckOnRestart : true,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : nowUtcIso(),
  };
  return writePluginDataJson(dir, 'update-settings.json', normalized);
}

export function readUpdateHistory(pluginDataDir = '', env = process.env) {
  const dir = resolveDataDir(pluginDataDir, env);
  const raw = readPluginDataJson(path.join(dir, 'update-history.json'));
  if (!raw) return null;
  return {
    schemaVersion: 1,
    lastUpdate: isPlainObject(raw.lastUpdate) ? raw.lastUpdate : null,
  };
}

export function writeUpdateHistory(pluginDataDir, data, env = process.env) {
  const isSwap = isPlainObject(pluginDataDir);
  const dir = resolveDataDir(isSwap ? '' : pluginDataDir, isSwap ? (data || env) : env);
  const src = isPlainObject(isSwap ? pluginDataDir : data) ? (isSwap ? pluginDataDir : data) : {};
  const lu = isPlainObject(src.lastUpdate) ? src.lastUpdate : null;
  const normalized = {
    schemaVersion: 1,
    lastUpdate: lu ? {
      at: typeof lu.at === 'string' ? lu.at : nowUtcIso(),
      fromVersion: typeof lu.fromVersion === 'string' ? lu.fromVersion : null,
      toVersion: typeof lu.toVersion === 'string' ? lu.toVersion : null,
      previousSha: typeof lu.previousSha === 'string' ? lu.previousSha : null,
      newSha: typeof lu.newSha === 'string' ? lu.newSha : null,
      previousRef: typeof lu.previousRef === 'string' ? lu.previousRef : null,
      rolledBack: Boolean(lu.rolledBack),
      inProgress: Boolean(lu.inProgress),
      startedAt: typeof lu.startedAt === 'string' ? lu.startedAt : null,
      changedFilesCount: Number.isInteger(lu.changedFilesCount) ? lu.changedFilesCount : 0,
    } : null,
  };
  return writePluginDataJson(dir, 'update-history.json', normalized);
}

// ---------- Hardened async git runner ----------

/** Execute git asynchronously with isolated config, windowsHide, optional read-only locks, and file:// block by default. */
export function execGitSafeAsync(args, opts = {}) {
  const {
    env = process.env,
    extraEnv = null,
    readOnly = false,
    allowFileProtocol = false,
    cwd = process.cwd(),
    timeout = DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer = DEFAULT_GIT_MAX_BUFFER,
  } = opts || {};
  const baseEnv = env || process.env;
  const hasPathKey = Object.keys(baseEnv).some((k) => k.toLowerCase() === 'path' && baseEnv[k]);
  const gitBin = resolveGitBin({ env: hasPathKey ? baseEnv : process.env, cwd });
  const mergedExtra = {
    GIT_TERMINAL_PROMPT: '0',
    ...(readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
    ...(extraEnv && typeof extraEnv === 'object' ? extraEnv : {}),
  };
  const prefixArgs = [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    ...(allowFileProtocol === true ? [] : ['-c', 'protocol.file.allow=never']),
  ];
  const fullArgs = [...prefixArgs, ...(Array.isArray(args) ? args.map(String) : [])];
  return new Promise((resolve) => {
    execFile(
      gitBin,
      fullArgs,
      {
        cwd,
        env: cleanGitEnv(baseEnv, mergedExtra),
        timeout,
        maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            ok: true,
            code: 0,
            signal: null,
            timedOut: false,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
            error: null,
            gitArgs: fullArgs,
          });
          return;
        }
        resolve({
          ok: false,
          code: typeof err.code === 'number' ? err.code : 1,
          signal: err.signal || null,
          timedOut: Boolean(err.killed && err.signal === 'SIGTERM'),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: redactSecrets(err.message || String(err)),
          gitArgs: fullArgs,
        });
      },
    );
  });
}

// ---------- Depth-aware un-dereferenced launch-root & 6-topology detection ----------

function inferRootFromLogicalArgv1(argv1) {
  const raw = typeof argv1 === 'string' ? argv1.trim() : '';
  if (!raw || raw.includes('\0')) return { resolvedArgv1: '', launchRoot: '' };
  const resolvedArgv1 = path.resolve(raw);
  const dir = path.dirname(resolvedArgv1);
  const base1 = path.basename(dir).toLowerCase();
  const parent1 = path.dirname(dir);
  const base2 = path.basename(parent1).toLowerCase();

  // Exact known plugin entrypoint depths (purely logical, NEVER calling realpathSync)
  if (base2 === 'sidecars' && base1 === 'hud') {
    return { resolvedArgv1, launchRoot: path.resolve(dir, '..', '..') };
  }
  if (base1 === 'hooks') {
    return { resolvedArgv1, launchRoot: path.resolve(dir, '..') };
  }

  // Fallback: walk upward <= 3 logical parent directories stopping at first host-bundle.json or plugin.json
  let cur = dir;
  for (let depth = 0; depth <= 3; depth += 1) {
    if (lstatSafe(path.join(cur, 'host-bundle.json')) || lstatSafe(path.join(cur, 'plugin.json'))) {
      return { resolvedArgv1, launchRoot: cur };
    }
    const next = path.dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  return { resolvedArgv1, launchRoot: '' };
}

/** Resolve logical launch root from argv1 and env vars without EVER dereferencing symlinks via realpathSync. */
export function resolveLogicalLaunchRoot(argv1 = '', env = process.env) {
  const e = env || {};
  const fromArgv = inferRootFromLogicalArgv1(argv1);
  const envCandidates = [];
  for (const raw of [e.OMAGY_BUNDLE_DIR, e.OMAGY_PLUGIN_ROOT, e.PLUGIN_ROOT]) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (s && !s.includes('\0')) envCandidates.push(path.resolve(s));
  }

  const ordered = [];
  if (typeof e.OMAGY_BUNDLE_DIR === 'string' && e.OMAGY_BUNDLE_DIR.trim()) {
    ordered.push(path.resolve(e.OMAGY_BUNDLE_DIR.trim()));
  }
  if (fromArgv.launchRoot) ordered.push(fromArgv.launchRoot);
  for (const c of envCandidates) {
    if (!ordered.includes(c)) ordered.push(c);
  }
  return ordered[0] || '';
}

function candidateRelatesToPlugin(cand, selfCanon, resolvedArgv1) {
  if (!cand || !selfCanon) return false;
  if (sameCanonicalPath(canonicalizePath(cand), selfCanon)) return true;
  if (resolvedArgv1) {
    const rel = path.relative(cand, resolvedArgv1);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      if (isSameOrInsideCanon(canonicalizePath(resolvedArgv1), selfCanon)) return true;
    }
  }
  for (const sub of ['sidecars', path.join('hooks', 'omagy-hook.mjs'), path.join('hooks', 'omagy-update.mjs')]) {
    const p = path.join(cand, sub);
    if (lstatSafe(p) && isSameOrInsideCanon(canonicalizePath(p), selfCanon)) return true;
  }
  const bundleMeta = readJsonFileStrict(path.join(cand, 'host-bundle.json'));
  if (bundleMeta.ok && typeof bundleMeta.data.pluginRoot === 'string' && bundleMeta.data.pluginRoot.trim()) {
    if (sameCanonicalPath(canonicalizePath(bundleMeta.data.pluginRoot.trim()), selfCanon)) return true;
  }
  return false;
}

function collectLaunchCandidates(selfPluginRoot, opts = {}) {
  const explicitArgv1 = opts.argv1 !== undefined;
  const rawArgv1 = explicitArgv1 ? String(opts.argv1 || '') : String(process.argv[1] || '');
  const explicitEnv = opts.env !== undefined;
  const env = explicitEnv ? (opts.env || {}) : process.env;

  const logicalSelf = selfPluginRoot ? path.resolve(String(selfPluginRoot)) : SELF_MODULE_PLUGIN_ROOT;
  const selfCanon = canonicalizePath(logicalSelf);
  const fromArgv = inferRootFromLogicalArgv1(rawArgv1);

  const candidates = [];
  const addCandidate = (rootPath, { argv1Path = '', forceInclude = false } = {}) => {
    if (!rootPath || rootPath.includes('\0')) return;
    const resolved = path.resolve(rootPath);
    if (!forceInclude && !candidateRelatesToPlugin(resolved, selfCanon, argv1Path)) return;
    const existing = candidates.find((c) => c.root === resolved);
    if (existing) {
      if (argv1Path && !existing.argv1Path) existing.argv1Path = argv1Path;
      return;
    }
    candidates.push({ root: resolved, argv1Path });
  };

  // Explicit argv1 and explicit env candidates take precedence
  if (fromArgv.launchRoot) {
    addCandidate(fromArgv.launchRoot, { argv1Path: fromArgv.resolvedArgv1, forceInclude: explicitArgv1 });
  }
  for (const envKey of ['OMAGY_BUNDLE_DIR', 'OMAGY_PLUGIN_ROOT', 'PLUGIN_ROOT']) {
    const raw = typeof env[envKey] === 'string' ? env[envKey].trim() : '';
    if (raw) {
      addCandidate(raw, { forceInclude: explicitEnv && envKey === 'OMAGY_BUNDLE_DIR' });
    }
  }
  addCandidate(logicalSelf, { forceInclude: true });

  return { logicalSelf, selfCanon, resolvedArgv1: fromArgv.resolvedArgv1, candidates };
}

/** Check lstat strictly from argv1 up to and including launchRoot (NEVER walking above launchRoot into e.g. /var). */
function hasSymlinkAtOrBelowLaunchRoot(launchRoot, argv1Resolved = '') {
  const rootSt = lstatSafe(launchRoot);
  if (rootSt?.isSymbolicLink()) return true;

  for (const child of ['sidecars', 'hooks']) {
    const st = lstatSafe(path.join(launchRoot, child));
    if (st?.isSymbolicLink()) return true;
  }

  if (argv1Resolved) {
    const rel = path.relative(launchRoot, argv1Resolved);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const parts = rel.split(path.sep).filter(Boolean);
      let cur = launchRoot;
      for (const part of parts) {
        cur = path.join(cur, part);
        const st = lstatSafe(cur);
        if (st?.isSymbolicLink()) return true;
      }
    }
  }
  return false;
}

function classifyStaticTopology(selfPluginRoot, opts = {}) {
  const { logicalSelf, selfCanon, candidates } = collectLaunchCandidates(selfPluginRoot, opts);
  const primaryLaunchRoot = candidates[0]?.root || logicalSelf;
  const baseGit = {
    isGitRepo: false,
    originUrl: null,
    originAllowed: false,
    branch: null,
    detached: false,
    headSha: null,
    headTag: null,
    dirty: false,
    dirtyCount: 0,
  };

  // 1. Inspect <launchRoot>/host-bundle.json FIRST (catches both copy and --symlink host bundles)
  for (const cand of candidates) {
    const bundlePath = path.join(cand.root, 'host-bundle.json');
    if (lstatSafe(bundlePath)) {
      const metaRes = readJsonFileStrict(bundlePath);
      const hostName = metaRes.ok && (metaRes.data.host === 'codex' || metaRes.data.host === 'claude')
        ? metaRes.data.host
        : 'claude';
      return {
        decided: true,
        result: {
          topology: 'copied-host-bundle',
          canSelfUpdate: false,
          blockedReason: 'copied_host_bundle',
          guidance: `Installed as a ${hostName} host bundle. Update the canonical oh-my-agy repo, then run: sh hooks/run.sh host-setup ${hostName}`,
          launchRoot: cand.root,
          pluginRoot: logicalSelf,
          canonicalRoot: selfCanon,
          git: baseGit,
        },
      };
    }
  }

  // 2. Inspect lstat strictly on segments from argv1 up to and including <launchRoot> (never above launchRoot)
  for (const cand of candidates) {
    if (hasSymlinkAtOrBelowLaunchRoot(cand.root, cand.argv1Path)) {
      return {
        decided: true,
        result: {
          topology: 'dev-symlink',
          canSelfUpdate: false,
          blockedReason: 'dev_symlink',
          guidance: 'Running from a symlinked development checkout. Pull updates manually in your source repository.',
          launchRoot: cand.root,
          pluginRoot: logicalSelf,
          canonicalRoot: selfCanon,
          git: baseGit,
        },
      };
    }
  }

  // 3. Active workspace matches or is inside plugin root
  const activeList = Array.isArray(opts.activeWorkspaces) ? opts.activeWorkspaces : [];
  for (const rawWs of activeList) {
    const fsWs = uriToFsPath(rawWs);
    if (!fsWs) continue;
    if (isSameOrInsideCanon(canonicalizePath(fsWs), selfCanon)) {
      return {
        decided: true,
        result: {
          topology: 'active-workspace-is-plugin',
          canSelfUpdate: false,
          blockedReason: 'active_workspace_is_plugin',
          guidance: 'Plugin repository is open as an active workspace. Update manually via git to avoid disrupting local work.',
          launchRoot: primaryLaunchRoot,
          pluginRoot: logicalSelf,
          canonicalRoot: selfCanon,
          git: baseGit,
        },
      };
    }
  }

  // 4. Non-git-managed install (no .git dir or worktree file)
  const dotGitSt = lstatSafe(path.join(selfCanon, '.git'));
  if (!dotGitSt || (!dotGitSt.isDirectory() && !dotGitSt.isFile())) {
    return {
      decided: true,
      result: {
        topology: 'non-git-managed',
        canSelfUpdate: false,
        blockedReason: 'non_git_managed',
        guidance: 'Not a git-managed install. Manage updates via [oh-my-agy](customization://oh-my-agy) or reinstall from GitHub.',
        launchRoot: primaryLaunchRoot,
        pluginRoot: logicalSelf,
        canonicalRoot: selfCanon,
        git: baseGit,
      },
    };
  }

  return {
    decided: false,
    primaryLaunchRoot,
    logicalSelf,
    selfCanon,
    baseGit,
  };
}

/** Pure-FS synchronous fallback topology classifier (zero git spawn, zero writes, fail-closed on git clones). */
export function detectInstallTopologySyncFallback(selfPluginRoot = SELF_MODULE_PLUGIN_ROOT, opts = {}) {
  const staticCheck = classifyStaticTopology(selfPluginRoot, opts);
  if (staticCheck.decided) return staticCheck.result;

  const { primaryLaunchRoot, logicalSelf, selfCanon, baseGit } = staticCheck;
  let branch = null;
  let detached = false;
  try {
    const headPath = path.join(selfCanon, '.git', 'HEAD');
    const st = lstatSafe(headPath);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      const headRaw = fs.readFileSync(headPath, 'utf8').trim();
      const refM = /^ref:\s*refs\/heads\/(.+)$/.exec(headRaw);
      if (refM) branch = refM[1].trim();
      else if (/^[0-9a-f]{40}$/i.test(headRaw)) detached = true;
    }
  } catch { /* fail open: unable to read .git/HEAD synchronously */ }

  if (branch && branch !== 'main') {
    return {
      topology: 'git-clone-dirty',
      canSelfUpdate: false,
      blockedReason: 'non_main_branch',
      guidance: `Checked out on branch "${branch}" (expected main or a release tag). Switch to main before self-updating.`,
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      pending: false,
      git: { ...baseGit, isGitRepo: true, branch, detached: false },
    };
  }

  return {
    topology: 'git-clone-clean',
    canSelfUpdate: false,
    blockedReason: 'probe_pending',
    guidance: 'Checking repository status...',
    launchRoot: primaryLaunchRoot,
    pluginRoot: logicalSelf,
    canonicalRoot: selfCanon,
    pending: true,
    git: { ...baseGit, isGitRepo: true, branch, detached },
  };
}

/** Async 6-topology install detector using read-only git probes (GIT_OPTIONAL_LOCKS=0). */
export async function detectInstallTopology(selfPluginRoot = SELF_MODULE_PLUGIN_ROOT, opts = {}) {
  const staticCheck = classifyStaticTopology(selfPluginRoot, opts);
  if (staticCheck.decided) return staticCheck.result;

  const { primaryLaunchRoot, logicalSelf, selfCanon, baseGit } = staticCheck;
  const env = opts.env !== undefined ? opts.env : process.env;
  const originAllowlistRe = opts.originAllowlistRe instanceof RegExp ? opts.originAllowlistRe : OFFICIAL_ORIGIN_RE;
  const gitOpts = {
    cwd: selfCanon,
    env,
    readOnly: true,
    allowFileProtocol: opts.allowFileProtocol === true,
    timeout: opts.timeoutMs ?? 5_000,
  };

  const [headRes, statusRes, symRefRes, tagRes, originRes] = await Promise.all([
    execGitSafeAsync(['rev-parse', 'HEAD'], gitOpts),
    execGitSafeAsync(['status', '--porcelain'], gitOpts),
    execGitSafeAsync(['symbolic-ref', '--short', '-q', 'HEAD'], gitOpts),
    execGitSafeAsync(['tag', '--points-at', 'HEAD'], gitOpts),
    execGitSafeAsync(['remote', 'get-url', 'origin'], gitOpts),
  ]);

  if (!headRes.ok || !/^[0-9a-f]{40}$/i.test(headRes.stdout.trim())) {
    return {
      topology: 'non-git-managed',
      canSelfUpdate: false,
      blockedReason: 'non_git_managed',
      guidance: 'Not a valid git checkout. Manage updates via [oh-my-agy](customization://oh-my-agy) or reinstall from GitHub.',
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      git: baseGit,
    };
  }

  const headSha = headRes.stdout.trim();
  const dirtyLines = statusRes.ok
    ? statusRes.stdout.split(/\r?\n/).filter((line) => line.length > 0)
    : ['status_probe_failed'];
  const dirty = dirtyLines.length > 0;
  const detached = !symRefRes.ok || !symRefRes.stdout.trim();
  const branch = detached ? null : symRefRes.stdout.trim();
  const matchingTags = tagRes.ok
    ? tagRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter((t) => TAG_NAME_SEMVER_RE.test(t))
    : [];
  matchingTags.sort((a, b) => (compareSemver(b, a) ?? 0));
  const headTag = matchingTags[0] || null;
  const originUrl = originRes.ok ? originRes.stdout.trim() : null;
  const originAllowed = Boolean(originUrl && originAllowlistRe.test(originUrl));

  const gitInfo = {
    isGitRepo: true,
    originUrl,
    originAllowed,
    branch,
    detached,
    headSha,
    headTag,
    dirty,
    dirtyCount: dirtyLines.length,
  };

  if (dirty) {
    return {
      topology: 'git-clone-dirty',
      canSelfUpdate: false,
      blockedReason: 'dirty_worktree',
      guidance: 'Local uncommitted or untracked changes detected. Commit or stash changes before self-updating.',
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      git: gitInfo,
    };
  }

  if (!detached && branch !== 'main') {
    return {
      topology: 'git-clone-dirty',
      canSelfUpdate: false,
      blockedReason: 'non_main_branch',
      guidance: `Checked out on branch "${branch}" (expected main or a release tag). Switch to main before self-updating.`,
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      git: gitInfo,
    };
  }

  if (detached && !headTag) {
    return {
      topology: 'git-clone-dirty',
      canSelfUpdate: false,
      blockedReason: 'detached_non_tag',
      guidance: 'Detached HEAD is not on a release tag. Switch to main or a release tag before self-updating.',
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      git: gitInfo,
    };
  }

  if (!originAllowed) {
    return {
      topology: 'git-clone-clean',
      canSelfUpdate: false,
      blockedReason: 'forbidden_origin_url',
      guidance: `Git remote origin does not match official repository (${OFFICIAL_REPO_SLUG}). Self-update is disabled.`,
      launchRoot: primaryLaunchRoot,
      pluginRoot: logicalSelf,
      canonicalRoot: selfCanon,
      git: gitInfo,
    };
  }

  return {
    topology: 'git-clone-clean',
    canSelfUpdate: true,
    blockedReason: null,
    guidance: '',
    launchRoot: primaryLaunchRoot,
    pluginRoot: logicalSelf,
    canonicalRoot: selfCanon,
    git: gitInfo,
  };
}

// ---------- Zero-quota release checker ----------

function extractBestStableTagFromLsRemote(stdout) {
  const versions = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const tabIdx = line.indexOf('\t');
    if (tabIdx < 0) continue;
    const ref = line.slice(tabIdx + 1).trim();
    const m = RELEASE_TAG_REF_RE.exec(ref);
    if (m) versions.push(m[1]);
  }
  if (!versions.length) return null;
  versions.sort((a, b) => (compareSemver(b, a) ?? 0));
  return versions[0];
}

function drainResponseQuietly(res) {
  try {
    const p = res?.body?.cancel?.();
    if (p && typeof p.catch === 'function') p.catch(() => { /* fail open: ignore body cancel rejection */ });
  } catch { /* fail open: response body already closed or locked */ }
}

/** Zero-quota release check via HEAD /releases/latest 302 Location, falling back to async git ls-remote --tags --refs. */
export async function checkLatestRelease(opts = {}) {
  const pluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const env = opts.env !== undefined ? opts.env : process.env;
  const pluginDataDir = resolveDataDir(opts.pluginDataDir, env);
  const installedVersion = typeof opts.installedVersion === 'string' && opts.installedVersion.trim()
    ? opts.installedVersion.trim()
    : readPluginVersion(pluginRoot);
  const settings = readUpdateSettings(pluginDataDir, env);
  const cached = readUpdateCache(pluginDataDir, env);
  const force = Boolean(opts.force);
  const ttlMs = Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) >= 0
    ? Number(opts.ttlMs)
    : UPDATE_CACHE_TTL_MS;

  if (!force) {
    const dis = isUpdateCheckDisabled(env);
    if (dis.disabled) {
      return {
        ok: true,
        offline: false,
        skipped: true,
        disabledReason: dis.reason,
        installedVersion,
        latestVersion: cached?.latestVersion || null,
        updateAvailable: Boolean(cached?.latestVersion && installedVersion && compareSemver(cached.latestVersion, installedVersion) > 0),
        releaseUrl: cached?.releaseUrl || null,
        checkedAt: cached?.checkedAt || null,
        source: 'skipped',
        lastError: cached?.lastError || null,
        autoCheckOnRestart: settings.autoCheckOnRestart,
      };
    }

    if (cached && cached.checkedAt && cached.latestVersion && !cached.lastError) {
      const checkedMs = Date.parse(cached.checkedAt);
      const ageMs = Date.now() - checkedMs;
      if (Number.isFinite(checkedMs) && ageMs >= 0 && ageMs < ttlMs) {
        return {
          ok: true,
          offline: false,
          skipped: false,
          disabledReason: null,
          installedVersion,
          latestVersion: cached.latestVersion,
          updateAvailable: Boolean(installedVersion && compareSemver(cached.latestVersion, installedVersion) > 0),
          releaseUrl: cached.releaseUrl || null,
          checkedAt: cached.checkedAt,
          source: 'cache',
          lastError: null,
          autoCheckOnRestart: settings.autoCheckOnRestart,
        };
      }
    }
  }

  const releaseLatestUrl = String(opts.releaseLatestUrl || DEFAULT_RELEASE_LATEST_URL);
  const releaseTagUrlRe = opts.releaseTagUrlRe instanceof RegExp ? opts.releaseTagUrlRe : RELEASE_TAG_URL_RE;
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : DEFAULT_CHECK_TIMEOUT_MS;
  const fetchFn = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const checkedAt = nowUtcIso();
  const persistCache = (entry) => {
    if (opts.writeCache === false) return;
    try {
      writeUpdateCache(pluginDataDir, {
        ...entry,
        rateLimitResetAt: cached?.rateLimitResetAt || null,
      }, env);
    } catch { /* fail open: cache persistence failure must not break release check */ }
  };

  let needsLsRemoteFallback = false;
  let primaryError = null;
  try {
    const res = await fetchFn(releaseLatestUrl, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': `oh-my-agy/${installedVersion || '0.0.0'}`,
      },
    });
    drainResponseQuietly(res);

    if (res.status >= 300 && res.status < 400) {
      const rawLoc = res.headers.get('location') || '';
      let resolvedLoc = '';
      if (rawLoc) {
        try { resolvedLoc = new URL(rawLoc, releaseLatestUrl).href; } catch { resolvedLoc = rawLoc; }
      }
      const match = resolvedLoc ? releaseTagUrlRe.exec(resolvedLoc) : null;
      if (match && SEMVER_RE.test(match[1])) {
        const latestVersion = match[1];
        const releaseUrl = resolvedLoc;
        persistCache({
          checkedAt,
          latestVersion,
          releaseUrl,
          source: 'github-302',
          lastError: null,
        });
        return {
          ok: true,
          offline: false,
          skipped: false,
          disabledReason: null,
          installedVersion,
          latestVersion,
          updateAvailable: Boolean(installedVersion && compareSemver(latestVersion, installedVersion) > 0),
          releaseUrl,
          checkedAt,
          source: 'github-302',
          lastError: null,
          autoCheckOnRestart: settings.autoCheckOnRestart,
        };
      }
      needsLsRemoteFallback = true;
    } else {
      needsLsRemoteFallback = true;
      primaryError = `http_${res.status}`;
    }
  } catch (err) {
    primaryError = redactSecrets(err instanceof Error ? err.message : String(err));
  }

  if (needsLsRemoteFallback) {
    const originAllowlistRe = opts.originAllowlistRe instanceof RegExp ? opts.originAllowlistRe : OFFICIAL_ORIGIN_RE;
    let origin = typeof opts.gitOrigin === 'string' && opts.gitOrigin.trim() ? opts.gitOrigin.trim() : '';
    if (!origin && lstatSafe(path.join(pluginRoot, '.git'))) {
      const originProbe = await execGitSafeAsync(['remote', 'get-url', 'origin'], {
        cwd: pluginRoot,
        env,
        readOnly: true,
        allowFileProtocol: opts.allowFileProtocol === true,
        timeout: timeoutMs,
      });
      if (originProbe.ok && originProbe.stdout.trim()) origin = originProbe.stdout.trim();
    }
    if (!origin) origin = `https://github.com/${OFFICIAL_REPO_SLUG}.git`;

    if (originAllowlistRe.test(origin)) {
      const lsRes = await execGitSafeAsync(
        ['ls-remote', '--tags', '--refs', '--sort=-v:refname', origin],
        {
          cwd: pluginRoot,
          env,
          readOnly: true,
          allowFileProtocol: opts.allowFileProtocol === true,
          timeout: Math.max(timeoutMs, 5_000),
        },
      );
      if (lsRes.ok) {
        const best = extractBestStableTagFromLsRemote(lsRes.stdout);
        if (best) {
          const releaseUrl = `https://github.com/${OFFICIAL_REPO_SLUG}/releases/tag/v${best}`;
          persistCache({
            checkedAt,
            latestVersion: best,
            releaseUrl,
            source: 'git-ls-remote',
            lastError: null,
          });
          return {
            ok: true,
            offline: false,
            skipped: false,
            disabledReason: null,
            installedVersion,
            latestVersion: best,
            updateAvailable: Boolean(installedVersion && compareSemver(best, installedVersion) > 0),
            releaseUrl,
            checkedAt,
            source: 'git-ls-remote',
            lastError: null,
            autoCheckOnRestart: settings.autoCheckOnRestart,
          };
        }
        primaryError = primaryError || 'no_stable_release_tags';
      } else {
        primaryError = redactSecrets(lsRes.stderr || lsRes.error || 'git_ls_remote_failed');
      }
    } else {
      primaryError = primaryError || 'forbidden_origin_url';
    }
  }

  const lastError = primaryError || 'release_check_failed';
  persistCache({
    checkedAt,
    latestVersion: cached?.latestVersion || null,
    releaseUrl: cached?.releaseUrl || null,
    source: cached?.source || null,
    lastError,
  });
  return {
    ok: true,
    offline: true,
    skipped: false,
    disabledReason: null,
    installedVersion,
    latestVersion: cached?.latestVersion || null,
    updateAvailable: Boolean(cached?.latestVersion && installedVersion && compareSemver(cached.latestVersion, installedVersion) > 0),
    releaseUrl: cached?.releaseUrl || null,
    checkedAt,
    source: cached?.source || null,
    lastError,
    autoCheckOnRestart: settings.autoCheckOnRestart,
  };
}

// ---------- On-demand release notes (<= 128 KB cap + rate-limit persistence) ----------

function truncateUtf8Bytes(str, maxBytes) {
  const s = String(str || '');
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return { text: s, truncated: false };
  const buf = Buffer.from(s, 'utf8');
  let end = maxBytes;
  // Walk back from UTF-8 continuation bytes (10xxxxxx) to avoid splitting a codepoint
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

async function readBoundedResponseBytes(res, wireCapBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const ab = await res.arrayBuffer();
    const full = Buffer.from(ab);
    if (full.length > wireCapBytes) {
      return { buf: full.subarray(0, wireCapBytes), exceeded: true, totalBytes: full.length };
    }
    return { buf: full, exceeded: false, totalBytes: full.length };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let exceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (total + chunk.length > wireCapBytes) {
        const remaining = wireCapBytes - total;
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        total += chunk.length;
        exceeded = true;
        try { await reader.cancel(); } catch { /* fail open: stream reader already cancelled */ }
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    try { reader.releaseLock(); } catch { /* fail open: stream reader lock already released */ }
  }
  return { buf: Buffer.concat(chunks), exceeded, totalBytes: total };
}

function extractPartialJsonStringField(raw, key) {
  const needle = new RegExp(`"${key}"\\s*:\\s*"`, 'g');
  const m = needle.exec(raw);
  if (!m) return null;
  let i = m.index + m[0].length;
  let out = '';
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') {
      if (i + 1 >= raw.length) break;
      const next = raw[i + 1];
      if (next === '"') { out += '"'; i += 2; continue; }
      if (next === '\\') { out += '\\'; i += 2; continue; }
      if (next === '/') { out += '/'; i += 2; continue; }
      if (next === 'n') { out += '\n'; i += 2; continue; }
      if (next === 'r') { out += '\r'; i += 2; continue; }
      if (next === 't') { out += '\t'; i += 2; continue; }
      if (next === 'b') { out += '\b'; i += 2; continue; }
      if (next === 'f') { out += '\f'; i += 2; continue; }
      if (next === 'u') {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        break;
      }
      out += next;
      i += 2;
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i += 1;
  }
  return out;
}

function parseRateLimitHeaders(headers) {
  const retryAfterRaw = String(headers?.get?.('retry-after') || '').trim();
  const resetRaw = String(headers?.get?.('x-ratelimit-reset') || '').trim();
  const remainingRaw = String(headers?.get?.('x-ratelimit-remaining') || '').trim();

  let retryAfterSec = null;
  let rateLimitResetAt = null;
  if (/^\d+$/.test(retryAfterRaw)) {
    retryAfterSec = Math.max(1, Number(retryAfterRaw));
    rateLimitResetAt = new Date(Date.now() + retryAfterSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  } else if (retryAfterRaw) {
    const dt = Date.parse(retryAfterRaw);
    if (Number.isFinite(dt)) {
      retryAfterSec = Math.max(1, Math.ceil((dt - Date.now()) / 1000));
      rateLimitResetAt = new Date(dt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
  }
  if (retryAfterSec === null && /^\d+$/.test(resetRaw)) {
    const resetMs = Number(resetRaw) * 1000;
    retryAfterSec = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
    rateLimitResetAt = new Date(resetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return {
    remainingZero: remainingRaw === '0',
    hasRetryHeader: Boolean(retryAfterRaw),
    retryAfterSec: retryAfterSec ?? 60,
    rateLimitResetAt: rateLimitResetAt || new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
}

/** Fetch on-demand GitHub release notes for strict X.Y.Z version with <= 128 KB cap and rate-limit tracking. */
export async function fetchReleaseNotes(version, opts = {}) {
  const cleanVer = typeof version === 'string' ? version.trim() : '';
  if (!SEMVER_RE.test(cleanVer)) {
    return { ok: false, status: 400, error: 'invalid_version', rateLimited: false, retryAfterSec: null };
  }

  const pluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const env = opts.env !== undefined ? opts.env : process.env;
  const pluginDataDir = resolveDataDir(opts.pluginDataDir, env);
  const installedVersion = typeof opts.installedVersion === 'string' && opts.installedVersion.trim()
    ? opts.installedVersion.trim()
    : readPluginVersion(pluginRoot);
  const baseRaw = String(opts.releaseNotesApiBase || DEFAULT_RELEASE_NOTES_API_BASE);
  const baseUrl = baseRaw.endsWith('/') ? baseRaw : `${baseRaw}/`;
  const url = `${baseUrl}v${cleanVer}`;
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : DEFAULT_NOTES_TIMEOUT_MS;
  const maxBytes = Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
    ? Math.floor(Number(opts.maxBytes))
    : MAX_RELEASE_NOTES_BYTES;
  const fetchFn = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const releaseTagUrlRe = opts.releaseTagUrlRe instanceof RegExp ? opts.releaseTagUrlRe : RELEASE_TAG_URL_RE;
  const allowedApiRedirectPrefix = `https://api.github.com/repos/${OFFICIAL_REPO_SLUG}/`;
  const reqHeaders = {
    'User-Agent': `oh-my-agy/${installedVersion || '0.0.0'}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
  };

  let res;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: reqHeaders,
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: 'release_notes_offline',
      detail: redactSecrets(err instanceof Error ? err.message : String(err)),
      rateLimited: false,
      retryAfterSec: null,
    };
  }

  if (res.status >= 300 && res.status < 400) {
    const locRaw = String(res.headers?.get?.('location') || '').trim();
    drainResponseQuietly(res);
    let safeRedirectUrl = '';
    if (locRaw) {
      try {
        const resolved = new URL(locRaw, url);
        if (resolved.protocol === 'https:' && resolved.href.startsWith(allowedApiRedirectPrefix)) {
          safeRedirectUrl = resolved.href;
        }
      } catch {
        safeRedirectUrl = '';
      }
    }
    if (!safeRedirectUrl) {
      return {
        ok: false,
        status: res.status || 502,
        error: `unexpected_redirect_${res.status || 502}`,
        rateLimited: false,
        retryAfterSec: null,
      };
    }
    try {
      res = await fetchFn(safeRedirectUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: reqHeaders,
      });
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error: 'release_notes_offline',
        detail: redactSecrets(err instanceof Error ? err.message : String(err)),
        rateLimited: false,
        retryAfterSec: null,
      };
    }
    if (res.status >= 300 && res.status < 400) {
      drainResponseQuietly(res);
      return {
        ok: false,
        status: res.status || 502,
        error: `unexpected_redirect_${res.status || 502}`,
        rateLimited: false,
        retryAfterSec: null,
      };
    }
  }

  const rl = parseRateLimitHeaders(res.headers);
  if (res.status === 429 || (res.status === 403 && (rl.remainingZero || rl.hasRetryHeader))) {
    drainResponseQuietly(res);
    if (opts.writeCache !== false) {
      try {
        const existing = readUpdateCache(pluginDataDir, env);
        writeUpdateCache(pluginDataDir, {
          checkedAt: existing?.checkedAt || nowUtcIso(),
          latestVersion: existing?.latestVersion || null,
          releaseUrl: existing?.releaseUrl || null,
          source: existing?.source || null,
          lastError: 'rate_limited',
          rateLimitResetAt: rl.rateLimitResetAt,
        }, env);
      } catch { /* fail open: cache write error */ }
    }
    return {
      ok: false,
      status: 429,
      error: 'rate_limited',
      rateLimited: true,
      retryAfterSec: rl.retryAfterSec,
      rateLimitResetAt: rl.rateLimitResetAt,
    };
  }

  if (res.status === 404) {
    drainResponseQuietly(res);
    return { ok: false, status: 404, error: 'release_not_found', rateLimited: false, retryAfterSec: null };
  }

  if (!res.ok) {
    drainResponseQuietly(res);
    return { ok: false, status: res.status || 502, error: `http_${res.status || 502}`, rateLimited: false, retryAfterSec: null };
  }

  // Allow small JSON envelope headroom above maxBytes while strictly bounding wire memory
  const wireCap = maxBytes + 16 * 1024;
  let readOut;
  try {
    readOut = await readBoundedResponseBytes(res, wireCap);
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: 'release_notes_read_failed',
      detail: redactSecrets(err instanceof Error ? err.message : String(err)),
      rateLimited: false,
      retryAfterSec: null,
    };
  }

  const rawText = readOut.buf.toString('utf8');
  let parsed = null;
  if (!readOut.exceeded) {
    try { parsed = JSON.parse(rawText); } catch { parsed = null; }
  }

  let tag = `v${cleanVer}`;
  let title = tag;
  let publishedAt = null;
  let releaseUrl = `https://github.com/${OFFICIAL_REPO_SLUG}/releases/tag/${tag}`;
  let bodyRaw = '';
  let truncated = Boolean(readOut.exceeded);

  if (isPlainObject(parsed)) {
    tag = typeof parsed.tag_name === 'string' && parsed.tag_name.trim() ? parsed.tag_name.trim() : tag;
    title = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : tag;
    publishedAt = typeof parsed.published_at === 'string' ? parsed.published_at : null;
    const candUrl = typeof parsed.html_url === 'string' ? parsed.html_url.trim() : '';
    if (candUrl && releaseTagUrlRe.test(candUrl)) releaseUrl = candUrl;
    bodyRaw = typeof parsed.body === 'string' ? parsed.body : '';
  } else {
    tag = extractPartialJsonStringField(rawText, 'tag_name') || tag;
    title = extractPartialJsonStringField(rawText, 'name') || tag;
    publishedAt = extractPartialJsonStringField(rawText, 'published_at') || null;
    const candUrl = (extractPartialJsonStringField(rawText, 'html_url') || '').trim();
    if (candUrl && releaseTagUrlRe.test(candUrl)) releaseUrl = candUrl;
    const partialBody = extractPartialJsonStringField(rawText, 'body');
    bodyRaw = partialBody !== null ? partialBody : rawText;
    truncated = true;
  }

  const capped = truncateUtf8Bytes(redactSecrets(bodyRaw), maxBytes);
  return {
    ok: true,
    status: 200,
    version: cleanVer,
    tag,
    title: redactSecrets(title),
    publishedAt,
    releaseUrl,
    body: capped.text,
    truncated: Boolean(truncated || capped.truncated),
    rateLimited: false,
    retryAfterSec: null,
  };
}

// ---------- Reload boundary & injectable sibling host-bundle drift ----------

/** Classify post-update reload boundary from git diff changed file paths. */
export function classifyReloadBoundary(changedFiles = []) {
  const list = Array.isArray(changedFiles)
    ? changedFiles.map((f) => String(f || '').replace(/\\/g, '/').replace(/^\.\//, '').trim()).filter(Boolean)
    : [];
  if (list.length === 0) {
    return {
      reloadBoundary: 'none',
      reloadRequired: false,
      reloadInstructions: 'No files changed.',
    };
  }
  const touchesHudOrMcp = list.some((f) => HUD_OR_MCP_EXACT.has(f) || f.startsWith('mcp/'));
  if (touchesHudOrMcp) {
    return {
      reloadBoundary: 'hud-or-mcp',
      reloadRequired: true,
      reloadInstructions: 'Toggle [oh-my-agy](customization://oh-my-agy) off and on (or reload Antigravity) so the updated HUD sidecar and MCP server take effect.',
    };
  }
  const touchesHooks = list.some((f) => f.startsWith('hooks/'));
  if (touchesHooks) {
    return {
      reloadBoundary: 'hooks',
      reloadRequired: false,
      reloadInstructions: 'Updated hooks reload automatically on the next hook invocation.',
    };
  }
  const touchesSkills = list.some((f) => (
    f.startsWith('skills/')
    || f.startsWith('rules/')
    || f.startsWith('agents/')
    || SKILLS_UI_EXACT.has(f)
  ));
  if (touchesSkills) {
    return {
      reloadBoundary: 'skills',
      reloadRequired: false,
      reloadInstructions: 'Updated skills, rules, and UI assets take effect on the next turn or HUD refresh.',
    };
  }
  return {
    reloadBoundary: 'none',
    reloadRequired: false,
    reloadInstructions: 'Documentation or metadata updated; no reload required.',
  };
}

/** Discover stale sibling Claude/Codex host bundles using injectable discovery roots (never reads $HOME when injected). */
export function collectSiblingHostBundleDrift(canonicalRoot, opts = {}) {
  const canon = canonicalizePath(path.resolve(canonicalRoot || SELF_MODULE_PLUGIN_ROOT));
  const env = opts.env !== undefined ? opts.env : process.env;
  const hasExplicitRoots = opts.claudeConfigDir !== undefined
    || opts.codexHome !== undefined
    || opts.codexCacheDir !== undefined
    || opts.workspaceDirs !== undefined
    || opts.homeDir !== undefined;
  const fallbackHome = opts.homeDir
    ? path.resolve(opts.homeDir)
    : ((hasExplicitRoots || isTruthyFlag(env?.OMAGY_SELFTEST)) ? '' : (String(env?.HOME || '').trim() || os.homedir()));

  const candidates = [];
  const pushBundleCandidates = (baseDir, relSubpaths = []) => {
    if (!baseDir || typeof baseDir !== 'string' || !baseDir.trim()) return;
    const abs = path.resolve(baseDir.trim());
    for (const rel of relSubpaths) {
      candidates.push(rel ? path.join(abs, ...rel) : abs);
    }
  };
  const pushCodexCacheDir = (cachePkgDir) => {
    if (!cachePkgDir || typeof cachePkgDir !== 'string' || !cachePkgDir.trim()) return;
    const abs = path.resolve(cachePkgDir.trim());
    candidates.push(abs);
    const st = lstatSafe(abs);
    if (!st || st.isSymbolicLink() || !st.isDirectory() || lstatSafe(path.join(abs, 'host-bundle.json'))) return;
    try {
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        if (ent.isDirectory() && !ent.isSymbolicLink()) candidates.push(path.join(abs, ent.name));
      }
    } catch { /* fail open: unreadable codex cache directory */ }
  };

  if (opts.claudeConfigDir !== undefined) {
    pushBundleCandidates(opts.claudeConfigDir, [['plugins', 'oh-my-agy'], null]);
  } else if (fallbackHome) {
    const claudeDir = String(env?.CLAUDE_CONFIG_DIR || '').trim() || path.join(fallbackHome, '.claude');
    pushBundleCandidates(claudeDir, [['plugins', 'oh-my-agy']]);
  }

  if (opts.codexHome !== undefined) {
    pushBundleCandidates(opts.codexHome, [['plugins', 'oh-my-agy'], null]);
    if (opts.codexCacheDir === undefined && typeof opts.codexHome === 'string' && opts.codexHome.trim()) {
      pushCodexCacheDir(path.join(path.resolve(opts.codexHome.trim()), 'plugins', 'cache', 'oh-my-agy-local', 'oh-my-agy'));
    }
  } else if (fallbackHome) {
    const codexDir = String(env?.CODEX_HOME || '').trim() || path.join(fallbackHome, '.codex');
    pushBundleCandidates(codexDir, [['plugins', 'oh-my-agy']]);
    if (opts.codexCacheDir === undefined) {
      pushCodexCacheDir(path.join(codexDir, 'plugins', 'cache', 'oh-my-agy-local', 'oh-my-agy'));
    }
  }

  if (opts.codexCacheDir !== undefined && opts.codexCacheDir) {
    const absCache = path.resolve(String(opts.codexCacheDir).trim());
    pushCodexCacheDir(path.join(absCache, 'oh-my-agy-local', 'oh-my-agy'));
    pushCodexCacheDir(absCache);
  }

  if (Array.isArray(opts.workspaceDirs)) {
    for (const rawWs of opts.workspaceDirs) {
      const fsWs = uriToFsPath(rawWs);
      if (!fsWs) continue;
      pushBundleCandidates(fsWs, [
        ['.claude', 'plugins', 'oh-my-agy'],
        ['.codex', 'plugins', 'oh-my-agy'],
      ]);
    }
  }

  const canonicalVersion = readPluginVersion(canon) || '';
  const seen = new Set();
  const isCacheBundleDir = (dir) => /[/\\]plugins[/\\]cache[/\\]/.test(String(dir || ''));
  const byHostRefresh = new Map();
  for (const candDir of candidates) {
    const st = lstatSafe(candDir);
    if (!st || !st.isDirectory()) continue;
    const candCanon = canonicalizePath(candDir);
    if (sameCanonicalPath(candCanon, canon)) continue;
    const dedupKey = process.platform === 'win32' ? candCanon.toLowerCase() : candCanon;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const metaPath = path.join(candDir, 'host-bundle.json');
    const metaRes = readJsonFileStrict(metaPath);
    if (!metaRes.ok) continue;

    const warning = checkHostBundleDrift(canon, {
      bundleRoot: candDir,
      canonicalRoot: canon,
      env,
    });
    if (!warning) continue;

    const host = metaRes.data.host === 'codex' ? 'codex' : 'claude';
    const refreshCommand = `sh hooks/run.sh host-setup ${host}`;
    const entry = {
      host,
      bundleDir: candDir,
      bundleDirs: [candDir],
      bundleVersion: String(metaRes.data.sourceVersion || '').trim(),
      canonicalVersion,
      refreshCommand,
      message: warning,
    };
    const groupKey = `${host}|${refreshCommand}`;
    const existing = byHostRefresh.get(groupKey);
    if (!existing) {
      byHostRefresh.set(groupKey, entry);
      continue;
    }
    const existingIsCache = isCacheBundleDir(existing.bundleDir);
    const candIsCache = isCacheBundleDir(entry.bundleDir);
    const preferCandidate = (existingIsCache && !candIsCache)
      || (existingIsCache === candIsCache && (compareSemver(entry.bundleVersion, existing.bundleVersion) ?? 0) > 0);
    if (preferCandidate) {
      entry.bundleDirs = [entry.bundleDir, ...existing.bundleDirs];
      byHostRefresh.set(groupKey, entry);
    } else {
      existing.bundleDirs.push(entry.bundleDir);
    }
  }
  return [...byHostRefresh.values()];
}

// ---------- Safe tag-pinned self-updater ----------

/** Execute a tag-pinned, fast-forward/detached plugin self-update with strict topology, anti-downgrade, and rollback gates. */
export async function executePluginUpdate(opts = {}) {
  if (opts.confirm !== true) {
    return { ok: false, status: 400, error: 'confirmation_required' };
  }
  const targetVersion = typeof opts.targetVersion === 'string' ? opts.targetVersion.trim() : '';
  if (!SEMVER_RE.test(targetVersion)) {
    return { ok: false, status: 400, error: 'invalid_target_version' };
  }

  const selfPluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const canonRoot = canonicalizePath(selfPluginRoot);
  const env = opts.env !== undefined ? opts.env : process.env;
  const pluginDataDir = resolveDataDir(opts.pluginDataDir, env);

  if (IN_FLIGHT_UPDATES.has(canonRoot)) {
    return { ok: false, status: 409, error: 'update_in_progress' };
  }

  IN_FLIGHT_UPDATES.add(canonRoot);
  try {
    const topo = await detectInstallTopology(selfPluginRoot, {
      argv1: opts.argv1,
      env,
      activeWorkspaces: opts.activeWorkspaces,
      originAllowlistRe: opts.originAllowlistRe,
      allowFileProtocol: opts.allowFileProtocol === true,
      timeoutMs: opts.timeoutMs,
    });

    if (topo.blockedReason === 'forbidden_origin_url') {
      return {
        ok: false,
        status: 403,
        error: 'forbidden_origin_url',
        topology: topo.topology,
        blockedReason: topo.blockedReason,
        guidance: topo.guidance,
      };
    }
    if (!topo.canSelfUpdate) {
      return {
        ok: false,
        status: 409,
        error: 'topology_blocked',
        topology: topo.topology,
        blockedReason: topo.blockedReason,
        guidance: topo.guidance,
      };
    }

    const installedVersion = readPluginVersion(canonRoot);
    const cmp = installedVersion ? compareSemver(targetVersion, installedVersion) : null;
    if (cmp === null || cmp <= 0) {
      return {
        ok: false,
        status: 409,
        error: 'downgrade_blocked',
        installedVersion,
        targetVersion,
      };
    }

    const previousSha = topo.git.headSha;
    const previousRef = topo.git.detached ? null : topo.git.branch;
    const tagName = `v${targetVersion}`;

    if (opts.dryRun === true) {
      return {
        ok: true,
        status: 200,
        dryRun: true,
        previousVersion: installedVersion,
        targetVersion,
        previousSha,
        previousRef,
        topology: topo.topology,
        tag: tagName,
        message: `Dry-run: ready to update ${installedVersion} -> ${targetVersion} via tag ${tagName}`,
      };
    }

    const gitOpts = {
      cwd: canonRoot,
      env,
      allowFileProtocol: opts.allowFileProtocol === true,
      timeout: opts.timeoutMs ?? DEFAULT_GIT_MUTATE_TIMEOUT_MS,
    };

    const startedAt = nowUtcIso();
    const persistHistory = (fields) => {
      try {
        writeUpdateHistory(pluginDataDir, {
          schemaVersion: 1,
          lastUpdate: {
            at: nowUtcIso(),
            startedAt,
            fromVersion: installedVersion,
            toVersion: targetVersion,
            previousSha,
            previousRef,
            ...fields,
          },
        }, env);
      } catch { /* fail open: history write error */ }
    };

    persistHistory({
      at: startedAt,
      newSha: null,
      rolledBack: false,
      inProgress: true,
      changedFilesCount: 0,
    });

    const afterMutate = typeof opts.beforeMutate === 'function'
      ? await opts.beforeMutate(canonRoot)
      : null;

    try {
      const fetchRes = await execGitSafeAsync(
        ['fetch', '--no-tags', 'origin', `refs/tags/${tagName}:refs/tags/${tagName}`],
        gitOpts,
      );
      if (!fetchRes.ok) {
        persistHistory({ newSha: previousSha, rolledBack: false, inProgress: false, changedFilesCount: 0 });
        const stderrLow = String(fetchRes.stderr || '').toLowerCase();
        if (stderrLow.includes("transport 'file' not allowed") || stderrLow.includes('protocol.file.allow')) {
          return {
            ok: false,
            status: 403,
            error: 'forbidden_origin_url',
            rolledBack: false,
            previousSha,
            detail: redactSecrets(fetchRes.stderr || fetchRes.error || ''),
          };
        }
        return {
          ok: false,
          status: 500,
          error: 'fetch_failed',
          rolledBack: false,
          previousSha,
          detail: redactSecrets(fetchRes.stderr || fetchRes.error || ''),
        };
      }

      if (previousRef) {
        const mergeRes = await execGitSafeAsync(['merge', '--ff-only', `refs/tags/${tagName}`], gitOpts);
        if (!mergeRes.ok) {
          persistHistory({ newSha: previousSha, rolledBack: false, inProgress: false, changedFilesCount: 0 });
          const ancestorCheck = await execGitSafeAsync(
            ['merge-base', '--is-ancestor', 'HEAD', `refs/tags/${tagName}`],
            { ...gitOpts, readOnly: true },
          );
          const isNonFf = !ancestorCheck.ok || /not possible to fast-forward|cannot fast-forward|diverg/i.test(mergeRes.stderr);
          return {
            ok: false,
            status: isNonFf ? 409 : 500,
            error: isNonFf ? 'non_fast_forward' : 'merge_failed',
            rolledBack: false,
            previousSha,
            previousRef,
            detail: redactSecrets(mergeRes.stderr || mergeRes.error || ''),
          };
        }
      } else {
        const coRes = await execGitSafeAsync(['checkout', '--detach', `refs/tags/${tagName}`], gitOpts);
        if (!coRes.ok) {
          persistHistory({ newSha: previousSha, rolledBack: false, inProgress: false, changedFilesCount: 0 });
          return {
            ok: false,
            status: 500,
            error: 'checkout_failed',
            rolledBack: false,
            previousSha,
            previousRef: null,
            detail: redactSecrets(coRes.stderr || coRes.error || ''),
          };
        }
      }

      // Post-update strict plugin.json validation with exact ref-preserving rollback
      const postManifest = readJsonFileStrict(path.join(canonRoot, 'plugin.json'));
      const postVersion = postManifest.ok ? String(postManifest.data.version || '').trim() : '';
      if (!postManifest.ok || postVersion !== targetVersion) {
        const rbRes = previousRef
          ? await execGitSafeAsync(['reset', '--hard', previousSha], gitOpts)
          : await execGitSafeAsync(['checkout', '--detach', previousSha], gitOpts);
        persistHistory({
          newSha: previousSha,
          rolledBack: Boolean(rbRes.ok),
          inProgress: false,
          changedFilesCount: 0,
        });
        return {
          ok: false,
          status: 500,
          error: 'post_update_validation_failed',
          rolledBack: Boolean(rbRes.ok),
          previousSha,
          previousRef,
          detail: postManifest.ok
            ? `version_mismatch:expected=${targetVersion},got=${postVersion || 'empty'}`
            : `invalid_plugin_json:${postManifest.error}`,
        };
      }

      const newShaRes = await execGitSafeAsync(['rev-parse', 'HEAD'], { ...gitOpts, readOnly: true });
      const newSha = newShaRes.ok ? newShaRes.stdout.trim() : previousSha;
      const diffRes = await execGitSafeAsync(['diff', '--name-only', `${previousSha}..HEAD`], { ...gitOpts, readOnly: true });
      const changedFiles = diffRes.ok
        ? diffRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
        : [];
      const boundary = classifyReloadBoundary(changedFiles);

      persistHistory({
        newSha,
        rolledBack: false,
        inProgress: false,
        changedFilesCount: changedFiles.length,
      });

      const hostBundleDrift = opts.hostDriftOpts
        ? collectSiblingHostBundleDrift(canonRoot, { env, ...opts.hostDriftOpts })
        : (isTruthyFlag(env?.OMAGY_SELFTEST) ? [] : collectSiblingHostBundleDrift(canonRoot, { env }));

      return {
        ok: true,
        status: 200,
        previousVersion: installedVersion,
        newVersion: targetVersion,
        previousSha,
        newSha,
        previousRef,
        changedFiles,
        reloadBoundary: boundary.reloadBoundary,
        reloadRequired: boundary.reloadRequired,
        reloadInstructions: boundary.reloadInstructions,
        hostBundleDrift,
      };
    } finally {
      if (typeof afterMutate === 'function') {
        await afterMutate();
      }
    }
  } finally {
    IN_FLIGHT_UPDATES.delete(canonRoot);
  }
}

// ---------- Up-front HUD offload helpers ----------

/** Synchronous, 100% read-only HUD snapshot builder (zero network, zero disk write, zero git spawn). */
export function buildUpdateSnapshotSection(opts = {}) {
  const pluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const env = opts.env !== undefined ? opts.env : process.env;
  const pluginDataDir = resolveDataDir(opts.pluginDataDir, env);
  const diskVersion = readPluginVersion(pluginRoot);
  const bootVersion = typeof opts.bootVersion === 'string' && opts.bootVersion.trim()
    ? opts.bootVersion.trim()
    : diskVersion;
  const installedVersion = diskVersion || bootVersion || null;
  const reloadRequired = Boolean(bootVersion && diskVersion && bootVersion !== diskVersion);

  const cache = readUpdateCache(pluginDataDir, env);
  const settings = readUpdateSettings(pluginDataDir, env);
  const history = readUpdateHistory(pluginDataDir, env);
  const topo = isPlainObject(opts.cachedTopology)
    ? opts.cachedTopology
    : detectInstallTopologySyncFallback(pluginRoot, {
      argv1: opts.argv1,
      activeWorkspaces: opts.activeWorkspaces,
      env,
    });

  const latestVersion = cache?.latestVersion || null;
  const updateAvailable = Boolean(latestVersion && installedVersion && compareSemver(latestVersion, installedVersion) > 0);
  const hostBundleDrift = Array.isArray(opts.hostBundleDrift)
    ? opts.hostBundleDrift
    : (opts.hostDriftOpts
      ? collectSiblingHostBundleDrift(canonicalizePath(pluginRoot), { env, ...opts.hostDriftOpts })
      : (isTruthyFlag(env?.OMAGY_SELFTEST) ? [] : collectSiblingHostBundleDrift(canonicalizePath(pluginRoot), { env })));

  const lus = isPlainObject(opts.lastUpdateSummary) ? opts.lastUpdateSummary : null;
  const effReloadRequired = Boolean(reloadRequired || lus?.reloadRequired);
  const defaultReloadInstructions = 'Toggle [oh-my-agy](customization://oh-my-agy) off and on (or reload Antigravity) so the updated HUD sidecar and MCP server take effect.';

  return {
    installedVersion,
    bootVersion,
    diskVersion,
    latestVersion,
    updateAvailable,
    releaseUrl: cache?.releaseUrl || null,
    checkedAt: cache?.checkedAt || null,
    source: cache?.source || null,
    lastError: cache?.lastError || null,
    rateLimitResetAt: cache?.rateLimitResetAt || null,
    autoCheckOnRestart: settings.autoCheckOnRestart,
    topology: topo.topology || 'non-git-managed',
    canSelfUpdate: Boolean(topo.canSelfUpdate),
    blockedReason: topo.blockedReason || null,
    guidance: topo.guidance || '',
    topologyPending: Boolean(topo.pending),
    reloadRequired: effReloadRequired,
    reloadInstructions: lus?.reloadInstructions || (effReloadRequired ? defaultReloadInstructions : ''),
    ...(lus ? { reloadBoundary: lus.reloadBoundary || 'none', lastUpdateSummary: lus } : {}),
    lastUpdate: history?.lastUpdate || null,
    hostBundleDrift,
  };
}

/** Handle the 4 HUD update HTTP routes offloaded from sidecars/hud/main.mjs. */
export async function handleUpdateHttpAction(route, reqUrl, payload = {}, opts = {}) {
  const pluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const env = opts.env !== undefined ? opts.env : process.env;
  const pluginDataDir = resolveDataDir(opts.pluginDataDir, env);
  const updateOps = isPlainObject(opts.updateOps) ? opts.updateOps : {};
  const hostDriftOpts = updateOps.hostDriftOpts || opts.hostDriftOpts;

  if (route === '/api/plugin-update-check') {
    const body = isPlainObject(payload) ? payload : {};
    const topo = typeof updateOps.detectInstallTopology === 'function'
      ? await updateOps.detectInstallTopology(pluginRoot, { argv1: opts.argv1, env, activeWorkspaces: opts.activeWorkspaces })
      : await detectInstallTopology(pluginRoot, {
        argv1: opts.argv1,
        env,
        activeWorkspaces: opts.activeWorkspaces,
        originAllowlistRe: updateOps.originAllowlistRe,
        allowFileProtocol: updateOps.allowFileProtocol === true,
        timeoutMs: updateOps.timeoutMs,
      });
    if (typeof opts.onTopology === 'function') opts.onTopology(topo);

    const checkFn = typeof updateOps.checkLatestRelease === 'function'
      ? updateOps.checkLatestRelease
      : checkLatestRelease;
    const checkRes = await checkFn({
      pluginRoot,
      pluginDataDir,
      env,
      force: Boolean(body.force),
      releaseLatestUrl: updateOps.releaseLatestUrl,
      releaseTagUrlRe: updateOps.releaseTagUrlRe,
      gitOrigin: updateOps.gitOrigin,
      originAllowlistRe: updateOps.originAllowlistRe,
      allowFileProtocol: updateOps.allowFileProtocol === true,
      timeoutMs: updateOps.timeoutMs,
      fetchImpl: updateOps.fetchImpl,
    });

    const snap = buildUpdateSnapshotSection({
      pluginRoot,
      bootVersion: opts.bootVersion,
      pluginDataDir,
      cachedTopology: topo,
      activeWorkspaces: opts.activeWorkspaces,
      hostDriftOpts,
      hostBundleDrift: opts.hostBundleDrift,
      argv1: opts.argv1,
      env,
    });
    return {
      ...snap,
      ok: true,
      status: 200,
      offline: Boolean(checkRes?.offline),
      skipped: Boolean(checkRes?.skipped),
      disabledReason: checkRes?.disabledReason || null,
      latestVersion: checkRes?.latestVersion ?? snap.latestVersion,
      updateAvailable: checkRes?.updateAvailable ?? snap.updateAvailable,
      releaseUrl: checkRes?.releaseUrl ?? snap.releaseUrl,
      checkedAt: checkRes?.checkedAt ?? snap.checkedAt,
      source: checkRes?.source ?? snap.source,
      lastError: checkRes?.lastError ?? null,
    };
  }

  if (route === '/api/plugin-update') {
    const body = isPlainObject(payload) ? payload : {};
    const execFn = typeof updateOps.executePluginUpdate === 'function'
      ? updateOps.executePluginUpdate
      : executePluginUpdate;
    const res = await execFn({
      pluginRoot,
      pluginDataDir,
      env,
      confirm: body.confirm === true,
      targetVersion: body.targetVersion,
      argv1: opts.argv1,
      activeWorkspaces: opts.activeWorkspaces,
      beforeMutate: opts.beforeMutate,
      originAllowlistRe: updateOps.originAllowlistRe,
      allowFileProtocol: updateOps.allowFileProtocol === true,
      hostDriftOpts,
      timeoutMs: updateOps.timeoutMs,
    });
    if (res?.ok && typeof opts.onTopology === 'function') {
      try {
        const refreshed = await detectInstallTopology(pluginRoot, {
          argv1: opts.argv1,
          env,
          activeWorkspaces: opts.activeWorkspaces,
          originAllowlistRe: updateOps.originAllowlistRe,
          allowFileProtocol: updateOps.allowFileProtocol === true,
        });
        opts.onTopology(refreshed);
      } catch { /* fail open: topology refresh error */ }
    }
    return res;
  }

  if (route === '/api/plugin-update-settings') {
    const body = isPlainObject(payload) ? payload : null;
    if (!body || typeof body.autoCheckOnRestart !== 'boolean') {
      return { ok: false, status: 400, error: 'invalid_setting' };
    }
    const saved = writeUpdateSettings(pluginDataDir, { autoCheckOnRestart: body.autoCheckOnRestart }, env);
    return {
      ok: true,
      status: 200,
      autoCheckOnRestart: saved.autoCheckOnRestart,
      updatedAt: saved.updatedAt,
    };
  }

  if (route === '/api/plugin-release-notes') {
    let version = '';
    if (reqUrl instanceof URL) {
      version = reqUrl.searchParams.get('version') || '';
    } else if (typeof reqUrl === 'string' && reqUrl) {
      try { version = new URL(reqUrl, 'http://127.0.0.1').searchParams.get('version') || ''; } catch { version = ''; }
    }
    if (!version && isPlainObject(payload) && typeof payload.version === 'string') {
      version = payload.version;
    }
    const notesFn = typeof updateOps.fetchReleaseNotes === 'function'
      ? updateOps.fetchReleaseNotes
      : fetchReleaseNotes;
    return notesFn(version, {
      pluginRoot,
      pluginDataDir,
      env,
      releaseNotesApiBase: updateOps.releaseNotesApiBase,
      timeoutMs: updateOps.timeoutMs,
      maxBytes: updateOps.maxBytes,
      fetchImpl: updateOps.fetchImpl,
    });
  }

  return { ok: false, status: 404, error: 'unknown_update_route' };
}

/** Version-fenced live HUD HTML loader that hot-reloads UI modules on identical version and freezes once updated or explicitly frozen. */
export function createPluginLiveHtmlLoader({
  pluginRoot = SELF_MODULE_PLUGIN_ROOT,
  bootVersion = '',
  uiModulePath = '',
  clientModulePath = '',
  initialHtml = '',
} = {}) {
  const root = pluginRoot ? path.resolve(pluginRoot) : SELF_MODULE_PLUGIN_ROOT;
  const uiPath = uiModulePath ? path.resolve(uiModulePath) : '';
  const clientPath = clientModulePath ? path.resolve(clientModulePath) : '';
  const capturedBoot = String(bootVersion || '').trim() || readPluginVersion(root) || '';
  const statMtime = (p) => {
    if (!p) return 0;
    try { return fs.statSync(p).mtimeMs; } catch { /* fail open: missing module */ return 0; }
  };
  let liveHudHtml = typeof initialHtml === 'string' ? initialHtml : '';
  let liveUiMtimeMs = statMtime(uiPath);
  let liveClientMtimeMs = statMtime(clientPath);
  let explicitlyFrozen = false;

  const getDiskVersion = () => readPluginVersion(root) || '';
  const freeze = () => {
    explicitlyFrozen = true;
  };
  const isReloadRequired = () => {
    if (explicitlyFrozen) return true;
    const disk = getDiskVersion();
    return Boolean(capturedBoot && (!disk || disk !== capturedBoot));
  };
  const getLiveHtml = async () => {
    if (isReloadRequired() || !uiPath || !clientPath) return liveHudHtml;
    try {
      const uiM = fs.statSync(uiPath).mtimeMs;
      const clientM = fs.statSync(clientPath).mtimeMs;
      if (uiM !== liveUiMtimeMs || clientM !== liveClientMtimeMs) {
        const freshClient = await import(`${pathToFileURL(clientPath).href}?t=${clientM}`);
        const freshUi = await import(`${pathToFileURL(uiPath).href}?t=${uiM}`);
        const clientRenderer = typeof freshClient.renderHudClientScript === 'function' ? freshClient.renderHudClientScript : undefined;
        const freshHtml = typeof freshUi.renderHudHtml === 'function' ? freshUi.renderHudHtml(clientRenderer) : freshUi.HUD_HTML;
        if (typeof freshHtml === 'string' && freshHtml.length > 0) {
          liveHudHtml = freshHtml;
          liveUiMtimeMs = uiM;
          liveClientMtimeMs = clientM;
        }
      }
    } catch { /* fail open: serve last valid HUD HTML if UI modules are mid-write */ }
    return liveHudHtml;
  };
  return {
    bootVersion: capturedBoot,
    getDiskVersion,
    isReloadRequired,
    freeze,
    getLiveHtml,
    getCachedHtml: () => liveHudHtml,
  };
}

/** Overlay active-workspace plugin protection synchronously on a workspace-independent base topology. */
export function applyActiveWorkspaceOverlay(baseTopology, activeWorkspaces = [], pluginRoot = SELF_MODULE_PLUGIN_ROOT) {
  if (!isPlainObject(baseTopology)) return baseTopology;
  if (baseTopology.topology === 'copied-host-bundle' || baseTopology.topology === 'dev-symlink') {
    return baseTopology;
  }
  const selfCanon = canonicalizePath(path.resolve(pluginRoot || SELF_MODULE_PLUGIN_ROOT));
  for (const rawWs of Array.isArray(activeWorkspaces) ? activeWorkspaces : []) {
    const fsWs = uriToFsPath(rawWs);
    if (!fsWs) continue;
    if (isSameOrInsideCanon(canonicalizePath(fsWs), selfCanon)) {
      return {
        ...baseTopology,
        topology: 'active-workspace-is-plugin',
        canSelfUpdate: false,
        blockedReason: 'active_workspace_is_plugin',
        guidance: 'Close the plugin repository workspace before self-updating.',
      };
    }
  }
  return baseTopology;
}

function parseWorkspacesQueryParam(reqUrl) {
  let rawWs = '';
  if (reqUrl instanceof URL) {
    rawWs = reqUrl.searchParams.get('workspaces') || '';
  } else if (typeof reqUrl === 'string' && reqUrl) {
    try { rawWs = new URL(reqUrl, 'http://127.0.0.1').searchParams.get('workspaces') || ''; } catch { rawWs = ''; }
  }
  if (!rawWs) return [];
  try {
    const parsed = JSON.parse(rawWs);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* fail open: accept comma-separated workspace fallback */ }
  return rawWs.split(',').filter(Boolean);
}

/** Offloaded HUD server controller managing workspace-independent topology caching, active-workspace overlay, drift TTL cache, auto-check, and HTTP routes. */
export function createHudUpdateController(opts = {}) {
  const pluginRoot = path.resolve(opts.pluginRoot || SELF_MODULE_PLUGIN_ROOT);
  const canonPluginRoot = canonicalizePath(pluginRoot);
  const env = opts.env !== undefined ? opts.env : process.env;
  const argv1 = opts.argv1 !== undefined ? opts.argv1 : process.argv[1];
  const host = opts.host;
  const pluginDataDir = opts.pluginDataDir;
  const pinnedWorkspaceRoot = opts.pinnedWorkspaceRoot ? path.resolve(opts.pinnedWorkspaceRoot) : '';
  const optionWorkspaceRoot = opts.optionWorkspaceRoot ? path.resolve(opts.optionWorkspaceRoot) : '';
  const updateOps = isPlainObject(opts.updateOps) ? opts.updateOps : null;
  const hostDriftOpts = opts.hostDriftOpts || updateOps?.hostDriftOpts;
  const topologyTtlMs = Math.max(0, Number(opts.topologyTtlMs ?? 60_000));
  const driftTtlMs = Math.max(0, Number(opts.driftTtlMs ?? 15_000));
  const autoCheckUpdates = Boolean(opts.autoCheckUpdates);
  const onBroadcast = typeof opts.onBroadcast === 'function' ? opts.onBroadcast : () => {};
  const getBootVersion = typeof opts.getBootVersion === 'function'
    ? opts.getBootVersion
    : () => String(opts.bootVersion || '');

  let cachedBaseTopology = null;
  let cachedTopologyAt = 0;
  let topologyRefreshPromise = null;
  let lastActiveWorkspaces = [];
  let lastUpdateSummary = null;
  let autoCheckTriggered = false;
  let autoCheckPromise = null;
  let driftCache = { key: '', at: 0, value: null };

  const normWsList = (list) => [...new Set(
    (Array.isArray(list) ? list : [])
      .map((w) => {
        const p = uriToFsPath(w);
        return p ? canonicalizePath(path.resolve(p)) : '';
      })
      .filter(Boolean),
  )].sort();

  const recordActiveWorkspaces = (wsList) => {
    lastActiveWorkspaces = normWsList(wsList);
  };

  const resolveActiveWorkspaces = (reqUrl = null) => {
    const envWsRaw = String(env?.OMAGY_WORKSPACE || '').trim();
    const envWs = envWsRaw ? [uriToFsPath(envWsRaw) || envWsRaw] : [];
    if (pinnedWorkspaceRoot) return normWsList([pinnedWorkspaceRoot]);
    if (optionWorkspaceRoot) return normWsList([optionWorkspaceRoot, ...envWs]);
    const qWs = parseWorkspacesQueryParam(reqUrl);
    return normWsList([...lastActiveWorkspaces, ...qWs, ...envWs]);
  };

  const invalidateDriftCache = () => {
    driftCache = { key: '', at: 0, value: null };
  };

  const getCachedHostBundleDrift = () => {
    if (hostDriftOpts) {
      return collectSiblingHostBundleDrift(canonPluginRoot, { env, ...hostDriftOpts });
    }
    if (isTruthyFlag(env?.OMAGY_SELFTEST)) return [];
    const installedVer = readPluginVersion(pluginRoot) || '';
    const key = [
      installedVer,
      String(env?.HOME || ''),
      String(env?.CLAUDE_CONFIG_DIR || ''),
      String(env?.CODEX_HOME || ''),
    ].join('|');
    const now = Date.now();
    if (driftCache.value && driftCache.key === key && (now - driftCache.at) < driftTtlMs) {
      return driftCache.value;
    }
    const value = collectSiblingHostBundleDrift(canonPluginRoot, { env });
    driftCache = { key, at: now, value };
    return value;
  };

  const getEffectiveTopology = (wsList = []) => (
    cachedBaseTopology ? applyActiveWorkspaceOverlay(cachedBaseTopology, wsList, pluginRoot) : null
  );

  const isBaseTopologyFresh = () => Boolean(cachedBaseTopology && (Date.now() - cachedTopologyAt) < topologyTtlMs);

  const probeBaseTopology = async () => {
    const detectFn = typeof updateOps?.detectInstallTopology === 'function'
      ? updateOps.detectInstallTopology
      : detectInstallTopology;
    const baseTopo = await detectFn(pluginRoot, {
      ...(updateOps || {}),
      activeWorkspaces: [],
      argv1,
      env,
    });
    if (isPlainObject(baseTopo)) {
      cachedBaseTopology = baseTopo;
      cachedTopologyAt = Date.now();
    }
    return baseTopo;
  };

  const warmTopologyCache = (activeWorkspaces = []) => {
    if (isBaseTopologyFresh() || topologyRefreshPromise) return topologyRefreshPromise;
    const prevBase = cachedBaseTopology;
    const prevEffective = getEffectiveTopology(activeWorkspaces);
    topologyRefreshPromise = Promise.resolve()
      .then(() => probeBaseTopology())
      .then((nextBase) => {
        if (!isPlainObject(nextBase)) return null;
        const nextEffective = applyActiveWorkspaceOverlay(nextBase, activeWorkspaces, pluginRoot);
        const changed = !prevBase
          || prevBase.topology !== nextBase.topology
          || Boolean(prevBase.canSelfUpdate) !== Boolean(nextBase.canSelfUpdate)
          || (prevBase.blockedReason || null) !== (nextBase.blockedReason || null)
          || Boolean(prevEffective && (
            prevEffective.topology !== nextEffective.topology
            || Boolean(prevEffective.canSelfUpdate) !== Boolean(nextEffective.canSelfUpdate)
            || (prevEffective.blockedReason || null) !== (nextEffective.blockedReason || null)
          ));
        if (changed) onBroadcast(false);
        return nextEffective;
      })
      .catch(() => null)
      .finally(() => { topologyRefreshPromise = null; });
    return topologyRefreshPromise;
  };

  const triggerAutoUpdateCheckIfEnabled = () => {
    if (!autoCheckUpdates || autoCheckTriggered) return autoCheckPromise;
    autoCheckTriggered = true;
    if (isUpdateCheckDisabled(env).disabled || readUpdateSettings(pluginDataDir, env).autoCheckOnRestart === false) {
      return null;
    }
    const checkFn = typeof updateOps?.checkLatestRelease === 'function'
      ? updateOps.checkLatestRelease
      : checkLatestRelease;
    autoCheckPromise = Promise.resolve()
      .then(() => (cachedBaseTopology ? cachedBaseTopology : probeBaseTopology()))
      .then((baseTopo) => {
        if (baseTopo && baseTopo.topology === 'non-git-managed') {
          return { ok: true, skipped: true, disabledReason: 'non_git_managed' };
        }
        return checkFn({
          ...(updateOps || {}),
          pluginRoot,
          pluginDataDir,
          env,
          force: false,
        });
      })
      .then((r) => {
        if (r?.ok && !r.skipped) onBroadcast(false);
        return r;
      })
      .catch(() => null);
    return autoCheckPromise;
  };

  const buildSnapshotExtraOpts = (wsList = [], extra = null) => ({
    host,
    pluginRoot,
    bootPluginVersion: getBootVersion(),
    pluginDataDir,
    cachedTopology: getEffectiveTopology(wsList),
    hostDriftOpts,
    hostBundleDrift: getCachedHostBundleDrift(),
    argv1,
    env,
    ...(lastUpdateSummary ? { lastUpdateSummary } : {}),
    ...(extra || {}),
  });

  const handleHttpAction = async (route, reqUrl, payload = null, extra = null) => {
    const activeWs = resolveActiveWorkspaces(reqUrl);
    const commonOpts = {
      pluginRoot,
      bootVersion: getBootVersion(),
      pluginDataDir,
      activeWorkspaces: activeWs,
      hostDriftOpts,
      hostBundleDrift: getCachedHostBundleDrift(),
      updateOps: updateOps || undefined,
      argv1,
      env,
      ...(extra || {}),
    };

    if (route === '/api/plugin-update-check') {
      const baseTopo = await probeBaseTopology();
      const effectiveTopo = applyActiveWorkspaceOverlay(baseTopo, activeWs, pluginRoot);
      const res = await handleUpdateHttpAction(route, reqUrl, payload, {
        ...commonOpts,
        updateOps: { ...(updateOps || {}), detectInstallTopology: async () => effectiveTopo },
      });
      if (res?.ok) onBroadcast(true);
      return res;
    }

    if (route === '/api/plugin-update') {
      const res = await handleUpdateHttpAction(route, reqUrl, payload, commonOpts);
      if (res?.ok) {
        invalidateDriftCache();
        try { await probeBaseTopology(); } catch { /* fail open: post-update topology refresh */ }
        lastUpdateSummary = {
          previousVersion: res.previousVersion || '',
          newVersion: res.newVersion || '',
          changedFilesCount: Array.isArray(res.changedFiles) ? res.changedFiles.length : 0,
          reloadBoundary: res.reloadBoundary || 'none',
          reloadRequired: Boolean(res.reloadRequired),
          reloadInstructions: res.reloadInstructions || '',
        };
        onBroadcast(true);
      }
      return res;
    }

    if (route === '/api/plugin-update-settings') {
      const res = await handleUpdateHttpAction(route, reqUrl, payload, commonOpts);
      if (res?.ok) onBroadcast(true);
      return res;
    }

    return handleUpdateHttpAction(route, reqUrl, payload, commonOpts);
  };

  return {
    recordActiveWorkspaces,
    resolveActiveWorkspaces,
    getEffectiveTopology,
    warmTopologyCache,
    triggerAutoUpdateCheckIfEnabled,
    buildSnapshotExtraOpts,
    handleHttpAction,
    invalidateDriftCache,
  };
}

// ---------- CLI runner ----------

function updateUsageText(event) {
  if (event === 'plugin-update') {
    return 'Usage: sh hooks/run.sh plugin-update --version <X.Y.Z> --confirm [--dry-run] [--json]';
  }
  return 'Usage: sh hooks/run.sh update-check [--force] [--json]';
}

function parseUpdateCliArgs(event, rawArgs = []) {
  const opts = {
    help: false,
    json: false,
    force: false,
    confirm: false,
    dryRun: false,
    version: '',
    error: '',
  };
  let endOfOpts = false;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = String(rawArgs[i] || '');
    if (!endOfOpts && a === '--') { endOfOpts = true; continue; }
    if (!endOfOpts && (a === '--help' || a === '-h')) { opts.help = true; continue; }
    if (!endOfOpts && a === '--json') { opts.json = true; continue; }
    if (!endOfOpts && event === 'update-check' && a === '--force') { opts.force = true; continue; }
    if (!endOfOpts && event === 'plugin-update' && a === '--confirm') { opts.confirm = true; continue; }
    if (!endOfOpts && event === 'plugin-update' && a === '--dry-run') { opts.dryRun = true; continue; }
    if (!endOfOpts && event === 'plugin-update' && (a === '--version' || a.startsWith('--version='))) {
      if (a.startsWith('--version=')) {
        opts.version = a.slice(10);
      } else if (i + 1 >= rawArgs.length) {
        if (!opts.error) opts.error = 'missing_option_value:--version';
      } else {
        opts.version = String(rawArgs[i + 1] || '');
        i += 1;
      }
      continue;
    }
    if (!opts.error) opts.error = `unknown_option:${a}`;
  }
  return opts;
}

function emitUpdateCli(jsonMode, payload, textLines, exitCode) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${Array.isArray(textLines) ? textLines.join('\n') : String(textLines)}\n`);
  }
  return exitCode;
}

/** CLI entrypoint for `hooks/run.sh update-check` and `hooks/run.sh plugin-update`. */
export async function runUpdateCli(event, rawArgs = []) {
  const opts = parseUpdateCliArgs(event, rawArgs);
  if (opts.help) {
    process.stdout.write(`${updateUsageText(event)}\n`);
    return 0;
  }
  if (opts.error) {
    return emitUpdateCli(opts.json, { ok: false, exitCode: 2, error: opts.error }, `UPDATE ERROR: ${opts.error}`, 2);
  }

  const pluginRoot = SELF_MODULE_PLUGIN_ROOT;
  const argv1 = process.argv[1] || '';

  if (event === 'update-check') {
    const topo = await detectInstallTopology(pluginRoot, { argv1, env: process.env });
    const checkRes = await checkLatestRelease({ pluginRoot, force: opts.force, env: process.env });
    const hostBundleDrift = isTruthyFlag(process.env.OMAGY_SELFTEST)
      ? []
      : collectSiblingHostBundleDrift(topo.canonicalRoot, { env: process.env });
    const payload = {
      ...checkRes,
      topology: topo.topology,
      canSelfUpdate: topo.canSelfUpdate,
      blockedReason: topo.blockedReason,
      guidance: topo.guidance,
      hostBundleDrift,
    };
    const lines = [
      `UPDATE-CHECK: installed=v${payload.installedVersion || 'unknown'} latest=${payload.latestVersion ? `v${payload.latestVersion}` : 'unknown'} updateAvailable=${payload.updateAvailable} source=${payload.source || 'none'} topology=${payload.topology}`,
      ...(payload.offline ? [`OFFLINE: ${payload.lastError}`] : []),
      ...(payload.skipped ? [`SKIPPED: ${payload.disabledReason}`] : []),
      ...(payload.guidance ? [`NOTE: ${payload.guidance}`] : []),
      ...hostBundleDrift.map((d) => `DRIFT [${d.host}]: ${d.bundleDir} (v${d.bundleVersion} -> v${d.canonicalVersion}) — ${d.refreshCommand}`),
    ];
    return emitUpdateCli(opts.json, payload, lines, 0);
  }

  if (event === 'plugin-update') {
    const res = await executePluginUpdate({
      pluginRoot,
      confirm: opts.confirm || opts.dryRun,
      targetVersion: opts.version,
      dryRun: opts.dryRun,
      argv1,
      env: process.env,
    });
    const exitCode = res.ok ? 0 : 1;
    const lines = res.ok
      ? (res.dryRun
        ? [`PLUGIN-UPDATE (DRY-RUN): ${res.message}`]
        : [
            `PLUGIN-UPDATE: updated v${res.previousVersion} -> v${res.newVersion} (${res.previousSha.slice(0, 7)}..${res.newSha.slice(0, 7)}, ${res.changedFiles.length} file(s), boundary=${res.reloadBoundary})`,
            ...(res.reloadInstructions ? [`RELOAD: ${res.reloadInstructions}`] : []),
            ...(res.hostBundleDrift || []).map((d) => `DRIFT [${d.host}]: ${d.refreshCommand}`),
          ])
      : [`PLUGIN-UPDATE: FAIL (${res.error}${res.rolledBack ? ', rolledBack=true' : ''}${res.guidance ? ` — ${res.guidance}` : ''})`];
    return emitUpdateCli(opts.json, { ...res, exitCode }, lines, exitCode);
  }

  return emitUpdateCli(opts.json, { ok: false, exitCode: 2, error: `unknown_update_command:${event}` }, `UPDATE: unknown command ${event}`, 2);
}

// ---------- Dedicated Folder Git Sync (omagy_board/ & omagy_wiki/) ----------

export const FOLDER_GIT_SYNC_TARGETS = Object.freeze({
  board: 'omagy_board',
  wiki: 'omagy_wiki',
});
const FOLDER_GIT_SYNC_CACHE = new Map();
const MAX_FOLDER_GIT_SYNC_CACHE = 32;
const FOLDER_GIT_SYNC_TTL_MS = 3_000;
const IN_FLIGHT_FOLDER_SYNCS = new Set();
const SAFE_GIT_REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_GIT_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const MAX_SECRET_SCAN_BYTES = 256 * 1024;

function isSafeBranchName(branch) {
  if (typeof branch !== 'string' || !SAFE_GIT_BRANCH_RE.test(branch)) return false;
  if (branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock') || branch.includes('@{')) return false;
  return true;
}

function emptyFolderGitSync(target) {
  return {
    isDedicatedRepo: false,
    target: target === 'wiki' ? 'wiki' : 'board',
    branch: '',
    detached: false,
    changedCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    aheadCount: 0,
    behindCount: 0,
    hasRemote: false,
    remoteName: '',
    hasUpstream: false,
    canCommit: false,
    canPush: false,
    canPull: false,
    defaultMessage: '',
  };
}

function resolveDedicatedFolderRepo(workspaceRoot, target) {
  const subdir = Object.prototype.hasOwnProperty.call(FOLDER_GIT_SYNC_TARGETS, target)
    ? FOLDER_GIT_SYNC_TARGETS[target]
    : '';
  if (!subdir || !workspaceRoot || typeof workspaceRoot !== 'string') {
    return { ok: false, error: 'invalid_target' };
  }
  const wsAbs = path.resolve(workspaceRoot);
  const wsCanon = canonicalizePath(wsAbs);
  const folderDir = path.join(wsAbs, subdir);
  const folderSt = lstatSafe(folderDir);
  if (!folderSt || folderSt.isSymbolicLink() || !folderSt.isDirectory()) {
    return { ok: false, error: 'folder_missing' };
  }
  const folderCanon = canonicalizePath(folderDir);
  if (!folderCanon || !wsCanon || !isSameOrInsideCanon(folderCanon, wsCanon) || sameCanonicalPath(folderCanon, wsCanon)) {
    return { ok: false, error: 'folder_outside_workspace' };
  }
  const gitEntry = path.join(folderDir, '.git');
  const gitSt = lstatSafe(gitEntry);
  if (!gitSt || gitSt.isSymbolicLink() || (!gitSt.isDirectory() && !gitSt.isFile())) {
    return { ok: false, error: 'not_dedicated_repo' };
  }
  return { ok: true, target, subdir, wsCanon, folderDir, folderCanon, gitEntry, gitIsDir: gitSt.isDirectory() };
}

function folderGitStatSignature(info) {
  const tok = (p) => {
    const st = lstatSafe(p);
    return st ? `${st.mtimeMs}:${st.size}` : '-';
  };
  const parts = [tok(info.folderDir), tok(info.gitEntry)];
  if (info.gitIsDir) {
    parts.push(
      tok(path.join(info.gitEntry, 'HEAD')),
      tok(path.join(info.gitEntry, 'index')),
      tok(path.join(info.gitEntry, 'config')),
      tok(path.join(info.gitEntry, 'packed-refs')),
    );
  }
  return parts.join('|');
}

function parsePorcelainV2Status(stdout) {
  let branch = '';
  let hasCommits = true;
  let detached = false;
  let hasUpstream = false;
  let upstreamRemote = '';
  let aheadCount = 0;
  let behindCount = 0;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  let changedCount = 0;
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    if (!rawLine) continue;
    if (rawLine.startsWith('# branch.oid ')) {
      if (rawLine.slice(13).trim() === '(initial)') hasCommits = false;
    } else if (rawLine.startsWith('# branch.head ')) {
      const h = rawLine.slice(14).trim();
      if (h === '(detached)') {
        detached = true;
        branch = '';
      } else {
        branch = h;
      }
    } else if (rawLine.startsWith('# branch.upstream ')) {
      const up = rawLine.slice(18).trim();
      if (up) {
        hasUpstream = true;
        const slash = up.indexOf('/');
        if (slash > 0) upstreamRemote = up.slice(0, slash);
      }
    } else if (rawLine.startsWith('# branch.ab ')) {
      const m = /\+(\d+)\s+-(\d+)/.exec(rawLine.slice(12));
      if (m) {
        aheadCount = Number(m[1]) || 0;
        behindCount = Number(m[2]) || 0;
      }
    } else if (rawLine.startsWith('? ')) {
      untrackedCount += 1;
      changedCount += 1;
    } else if (rawLine.startsWith('1 ') || rawLine.startsWith('2 ') || rawLine.startsWith('u ')) {
      const xy = rawLine.slice(2, 4);
      if (xy[0] && xy[0] !== '.') stagedCount += 1;
      if (xy[1] && xy[1] !== '.') unstagedCount += 1;
      changedCount += 1;
    }
  }
  return {
    branch,
    hasCommits,
    detached,
    hasUpstream,
    upstreamRemote,
    aheadCount,
    behindCount,
    stagedCount,
    unstagedCount,
    untrackedCount,
    changedCount,
  };
}

function defaultFolderCommitMessage(target, changedCount) {
  const n = Math.max(1, Number(changedCount) || 1);
  if (target === 'wiki') return `docs(wiki): update ${n === 1 ? '1 page' : `${n} pages`}`;
  return `chore(board): update ${n === 1 ? '1 note' : `${n} notes`}`;
}

function buildFolderGitSyncObject(target, parsed, remotes) {
  let remoteName = '';
  if (parsed.upstreamRemote && SAFE_GIT_REMOTE_RE.test(parsed.upstreamRemote)) {
    remoteName = parsed.upstreamRemote;
  } else if (remotes.includes('origin')) {
    remoteName = 'origin';
  } else {
    remoteName = remotes.find((r) => SAFE_GIT_REMOTE_RE.test(r)) || '';
  }
  const hasRemote = Boolean(remoteName);
  const validBranch = !parsed.detached && isSafeBranchName(parsed.branch);
  const unpushedNoUpstream = Boolean(validBranch && hasRemote && !parsed.hasUpstream && parsed.hasCommits);
  return {
    isDedicatedRepo: true,
    target,
    branch: parsed.branch,
    detached: parsed.detached,
    changedCount: parsed.changedCount,
    stagedCount: parsed.stagedCount,
    unstagedCount: parsed.unstagedCount,
    untrackedCount: parsed.untrackedCount,
    aheadCount: parsed.aheadCount,
    behindCount: parsed.behindCount,
    hasRemote,
    remoteName,
    hasUpstream: parsed.hasUpstream,
    unpushedNoUpstream,
    canCommit: parsed.changedCount > 0,
    canPush: validBranch && hasRemote && (parsed.changedCount > 0 || parsed.aheadCount > 0 || unpushedNoUpstream),
    canPull: validBranch && hasRemote,
    defaultMessage: parsed.changedCount > 0 ? defaultFolderCommitMessage(target, parsed.changedCount) : '',
  };
}

/** Clear cached folder git sync status for a workspace/target (or all entries when omitted). */
export function invalidateFolderGitSyncCache(workspaceRoot = '', target = '') {
  if (!workspaceRoot) {
    FOLDER_GIT_SYNC_CACHE.clear();
    return;
  }
  const wsCanon = canonicalizePath(path.resolve(workspaceRoot));
  const prefix = target ? `${wsCanon}|${target}` : `${wsCanon}|`;
  for (const k of [...FOLDER_GIT_SYNC_CACHE.keys()]) {
    if (target ? k === prefix : k.startsWith(prefix)) FOLDER_GIT_SYNC_CACHE.delete(k);
  }
}

/** Read-only, zero-network synchronous probe for dedicated omagy_board/.git or omagy_wiki/.git repos. */
export function inspectFolderGitSync(workspaceRoot, target, opts = {}) {
  const cleanTarget = target === 'wiki' ? 'wiki' : (target === 'board' ? 'board' : '');
  if (!cleanTarget) return emptyFolderGitSync('board');
  const info = resolveDedicatedFolderRepo(workspaceRoot, cleanTarget);
  if (!info.ok) return emptyFolderGitSync(cleanTarget);

  const cacheKey = `${info.wsCanon}|${cleanTarget}`;
  const sig = folderGitStatSignature(info);
  const nowMs = Number(opts?.nowMs || Date.now());
  if (!opts?.noCache) {
    const cached = FOLDER_GIT_SYNC_CACHE.get(cacheKey);
    if (cached && cached.sig === sig && (nowMs - cached.at) < FOLDER_GIT_SYNC_TTL_MS) {
      return { ...cached.value };
    }
  }

  const runRead = (args) => execGitSafe(args, {
    cwd: info.folderDir,
    readOnly: true,
    env: opts?.env || process.env,
    extraEnv: { GIT_TERMINAL_PROMPT: '0' },
    timeout: 3_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const topOut = String(runRead(['rev-parse', '--show-toplevel']) || '').trim();
    if (!topOut || !sameCanonicalPath(canonicalizePath(topOut), info.folderCanon)) {
      return emptyFolderGitSync(cleanTarget);
    }
    const statusOut = String(runRead(['status', '--porcelain=v2', '--branch', '-uall']) || '');
    const parsed = parsePorcelainV2Status(statusOut);
    let remotes = [];
    try {
      remotes = String(runRead(['remote']) || '')
        .split(/\r?\n/)
        .map((r) => r.trim())
        .filter(Boolean);
    } catch { /* fail open: repo may have no remotes */ }
    const value = buildFolderGitSyncObject(cleanTarget, parsed, remotes);
    if (FOLDER_GIT_SYNC_CACHE.size >= MAX_FOLDER_GIT_SYNC_CACHE && !FOLDER_GIT_SYNC_CACHE.has(cacheKey)) {
      const oldest = FOLDER_GIT_SYNC_CACHE.keys().next().value;
      if (oldest !== undefined) FOLDER_GIT_SYNC_CACHE.delete(oldest);
    }
    FOLDER_GIT_SYNC_CACHE.set(cacheKey, { sig, at: nowMs, value });
    return { ...value };
  } catch { /* fail open: corrupt or inaccessible nested .git */
    return emptyFolderGitSync(cleanTarget);
  }
}

async function scanDedicatedRepoSecrets(folderDir, gitRunner) {
  const stRes = await gitRunner(['status', '--porcelain=v1', '-z', '-uall'], { readOnly: true });
  if (!stRes.ok) return { ok: true, files: [] };
  const raw = String(stRes.stdout || '');
  const tokens = raw.split('\0');
  const flagged = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const rel = entry.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i += 1;
    if (!rel || (x === 'D' && y === ' ') || y === 'D') continue;
    const full = path.resolve(folderDir, rel);
    if (!isSameOrInsideCanon(canonicalizePath(full), canonicalizePath(folderDir))) continue;
    const st = lstatSafe(full);
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_SECRET_SCAN_BYTES) continue;
    try {
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      if (redactSecrets(text) !== text) flagged.push(rel);
    } catch { /* fail open: unreadable file */ }
  }
  return { ok: flagged.length === 0, files: flagged };
}

/** Execute fail-closed pull, commit-push, or push strictly inside a dedicated omagy_board/.git or omagy_wiki/.git repo. */
export async function executeFolderGitSync(opts = {}) {
  const target = opts?.target === 'wiki' ? 'wiki' : (opts?.target === 'board' ? 'board' : '');
  const action = String(opts?.action || '').trim();
  if (!target) return { ok: false, status: 400, error: 'invalid_target', message: 'Target must be board or wiki.' };
  if (action !== 'pull' && action !== 'commit-push' && action !== 'push') {
    return { ok: false, status: 400, error: 'invalid_action', message: 'Action must be pull, commit-push, or push.' };
  }
  if ((action === 'commit-push' || action === 'push') && opts?.confirm !== true) {
    return { ok: false, status: 400, error: 'confirmation_required', message: 'Explicit confirmation is required before committing or pushing.' };
  }

  const info = resolveDedicatedFolderRepo(opts?.workspaceRoot, target);
  if (!info.ok) {
    return {
      ok: false,
      status: 409,
      error: 'not_dedicated_repo',
      message: `Initialize a git repository directly inside ${FOLDER_GIT_SYNC_TARGETS[target]}/ first.`,
    };
  }

  const lockKey = info.folderCanon;
  if (IN_FLIGHT_FOLDER_SYNCS.has(lockKey)) {
    return { ok: false, status: 409, error: 'sync_in_progress', message: 'Another git sync operation is already running for this folder.' };
  }
  IN_FLIGHT_FOLDER_SYNCS.add(lockKey);

  const allowFileProtocol = opts?.allowFileProtocol === true;
  const env = opts?.env || process.env;
  const gitRunner = (args, extra = {}) => (
    typeof opts?.execGitAsync === 'function'
      ? opts.execGitAsync(args, { cwd: info.folderDir, env, allowFileProtocol, ...extra })
      : execGitSafeAsync(args, { cwd: info.folderDir, env, allowFileProtocol, ...extra })
  );

  try {
    const topRes = await gitRunner(['rev-parse', '--show-toplevel'], { readOnly: true });
    const topOut = String(topRes.stdout || '').trim();
    if (!topRes.ok || !topOut || !sameCanonicalPath(canonicalizePath(topOut), info.folderCanon)) {
      return { ok: false, status: 409, error: 'not_dedicated_repo', message: `Folder ${info.subdir}/ is not its own git repository root.` };
    }

    const stRes = await gitRunner(['status', '--porcelain=v2', '--branch', '-uall'], { readOnly: true });
    if (!stRes.ok) {
      return { ok: false, status: 500, error: 'git_status_failed', message: redactSecrets(String(stRes.stderr || 'git status failed').trim()) };
    }
    const parsed = parsePorcelainV2Status(stRes.stdout);
    const remRes = await gitRunner(['remote'], { readOnly: true });
    const remotes = remRes.ok
      ? String(remRes.stdout || '').split(/\r?\n/).map((r) => r.trim()).filter(Boolean)
      : [];
    const syncBefore = buildFolderGitSyncObject(target, parsed, remotes);

    const refreshState = () => {
      invalidateFolderGitSyncCache(opts?.workspaceRoot, target);
      return inspectFolderGitSync(opts?.workspaceRoot, target, { noCache: true, env });
    };

    if (action === 'pull') {
      if (syncBefore.detached) {
        return { ok: false, status: 409, error: 'detached_head', message: 'Detached HEAD: switch to a branch before pulling.' };
      }
      if (!syncBefore.hasRemote) {
        return { ok: false, status: 409, error: 'no_remote', message: 'No git remote configured for this folder repository.' };
      }
      if (!isSafeBranchName(syncBefore.branch)) {
        return { ok: false, status: 409, error: 'invalid_branch', message: 'Active branch name is invalid or unborn.' };
      }
      if (syncBefore.changedCount > 0) {
        return {
          ok: false,
          status: 409,
          error: 'dirty_worktree',
          message: `Commit or discard ${syncBefore.changedCount} local change(s) before pulling.`,
          gitSync: syncBefore,
        };
      }
      const prevHeadRes = await gitRunner(['rev-parse', 'HEAD'], { readOnly: true });
      const previousSha = prevHeadRes.ok ? String(prevHeadRes.stdout || '').trim() : '';
      const pullArgs = syncBefore.hasUpstream
        ? ['pull', '--ff-only']
        : ['pull', '--ff-only', syncBefore.remoteName, syncBefore.branch];
      const pullRes = await gitRunner(pullArgs, { timeout: DEFAULT_GIT_MUTATE_TIMEOUT_MS });
      const gitSync = refreshState();
      if (!pullRes.ok) {
        const errTxt = redactSecrets(String(pullRes.stderr || pullRes.stdout || 'git pull failed').trim());
        const isNonFf = /not possible to fast-forward|diverging|non-fast-forward|fatal: Need to specify how to reconcile/i.test(errTxt);
        return {
          ok: false,
          status: isNonFf ? 409 : 502,
          error: isNonFf ? 'non_fast_forward' : 'pull_failed',
          pulled: false,
          message: isNonFf
            ? 'Branch diverged from remote (non-fast-forward). Reconcile manually via git.'
            : (errTxt || 'Pull failed.'),
          gitSync,
        };
      }
      const nextHeadRes = await gitRunner(['rev-parse', 'HEAD'], { readOnly: true });
      const newSha = nextHeadRes.ok ? String(nextHeadRes.stdout || '').trim() : '';
      const updated = Boolean(newSha && previousSha !== newSha);
      return {
        ok: true,
        status: 200,
        action: 'pull',
        pulled: true,
        updated,
        previousSha,
        newSha,
        message: updated
          ? (previousSha ? `Pulled latest updates (${previousSha.slice(0, 7)}..${newSha.slice(0, 7)}).` : `Pulled initial history (${newSha.slice(0, 7)}).`)
          : 'Already up to date with remote.',
        gitSync,
      };
    }

    if (action === 'push') {
      if (syncBefore.detached) {
        return { ok: false, status: 409, error: 'detached_head', message: 'Detached HEAD: switch to a branch before pushing.' };
      }
      if (!syncBefore.hasRemote) {
        return { ok: false, status: 409, error: 'no_remote', message: 'No git remote configured for this folder repository.' };
      }
      if (syncBefore.aheadCount <= 0 && syncBefore.hasUpstream) {
        return { ok: false, status: 409, error: 'nothing_to_push', message: 'No unpushed commits to push.', gitSync: syncBefore };
      }
      const pushArgs = syncBefore.hasUpstream
        ? ['push']
        : ['push', '-u', syncBefore.remoteName, 'HEAD'];
      const pushRes = await gitRunner(pushArgs, { timeout: DEFAULT_GIT_MUTATE_TIMEOUT_MS });
      const gitSync = refreshState();
      if (!pushRes.ok) {
        const errTxt = redactSecrets(String(pushRes.stderr || pushRes.stdout || 'git push failed').trim());
        return { ok: false, status: 502, error: 'push_failed', committed: false, pushed: false, message: errTxt || 'Push failed.', gitSync };
      }
      return {
        ok: true,
        status: 200,
        action: 'push',
        committed: false,
        pushed: true,
        message: `Pushed to ${syncBefore.remoteName}/${syncBefore.branch || 'HEAD'}.`,
        gitSync,
      };
    }

    // action === 'commit-push'
    const rawMsg = typeof opts?.message === 'string' ? opts.message.trim() : '';
    const commitMsg = rawMsg || syncBefore.defaultMessage || defaultFolderCommitMessage(target, syncBefore.changedCount);
    if (!commitMsg || commitMsg.length > 200 || /[\r\n\0]/.test(commitMsg)) {
      return { ok: false, status: 400, error: 'invalid_commit_message', message: 'Commit message must be a single line (1–200 characters).' };
    }
    if (syncBefore.changedCount === 0) {
      return { ok: false, status: 409, error: 'nothing_to_commit', message: 'No modified or untracked files to commit.', gitSync: syncBefore };
    }

    const secCheck = await scanDedicatedRepoSecrets(info.folderDir, gitRunner);
    if (!secCheck.ok) {
      return {
        ok: false,
        status: 422,
        error: 'secret_detected',
        files: secCheck.files.slice(0, 10),
        message: `Blocked: potential secret detected in ${secCheck.files.slice(0, 5).join(', ')}. Remove credentials before committing.`,
        gitSync: syncBefore,
      };
    }

    const addRes = await gitRunner(['add', '-A', '--', '.'], { timeout: DEFAULT_GIT_MUTATE_TIMEOUT_MS });
    if (!addRes.ok) {
      return { ok: false, status: 500, error: 'git_add_failed', message: redactSecrets(String(addRes.stderr || 'git add failed').trim()) };
    }
    const commitRes = await gitRunner(['commit', '-m', commitMsg], { timeout: DEFAULT_GIT_MUTATE_TIMEOUT_MS });
    if (!commitRes.ok) {
      const errTxt = redactSecrets(String(commitRes.stderr || commitRes.stdout || 'git commit failed').trim());
      const missingId = /Author identity unknown|Please tell me who you are/i.test(errTxt);
      return {
        ok: false,
        status: missingId ? 400 : 500,
        error: missingId ? 'git_identity_missing' : 'git_commit_failed',
        committed: false,
        pushed: false,
        message: missingId
          ? 'Git author identity is not configured. Set git config user.name and user.email.'
          : (errTxt || 'Commit failed.'),
        gitSync: refreshState(),
      };
    }
    const headAfterCommit = await gitRunner(['rev-parse', 'HEAD'], { readOnly: true });
    const commitSha = headAfterCommit.ok ? String(headAfterCommit.stdout || '').trim() : '';

    if (!syncBefore.hasRemote || syncBefore.detached) {
      const gitSync = refreshState();
      return {
        ok: true,
        status: 200,
        action: 'commit-push',
        committed: true,
        pushed: false,
        commitSha,
        message: syncBefore.detached
          ? `Committed (${commitSha.slice(0, 7)}) locally; switch to a branch to push.`
          : `Committed (${commitSha.slice(0, 7)}) locally (no remote configured).`,
        gitSync,
      };
    }

    const pushArgs = syncBefore.hasUpstream
      ? ['push']
      : ['push', '-u', syncBefore.remoteName, 'HEAD'];
    const pushRes = await gitRunner(pushArgs, { timeout: DEFAULT_GIT_MUTATE_TIMEOUT_MS });
    const gitSync = refreshState();
    if (!pushRes.ok) {
      const errTxt = redactSecrets(String(pushRes.stderr || pushRes.stdout || 'git push failed').trim());
      return {
        ok: false,
        status: 502,
        error: 'push_failed',
        committed: true,
        pushed: false,
        commitSha,
        message: `Committed (${commitSha.slice(0, 7)}), but push failed: ${errTxt || 'remote rejected push'}.`,
        gitSync,
      };
    }
    return {
      ok: true,
      status: 200,
      action: 'commit-push',
      committed: true,
      pushed: true,
      commitSha,
      message: `Committed (${commitSha.slice(0, 7)}) and pushed to ${syncBefore.remoteName}/${syncBefore.branch || 'HEAD'}.`,
      gitSync,
    };
  } finally {
    IN_FLIGHT_FOLDER_SYNCS.delete(lockKey);
  }
}

/** HTTP route handler for POST /api/folder-git-sync enforcing strict vetted workspace containment. */
export async function handleFolderGitSyncHttpAction(reqUrl, payload, opts = {}) {
  const vettedRaw = Array.isArray(opts?.vettedRoots) ? opts.vettedRoots : [];
  const vettedCanon = vettedRaw
    .map((r) => canonicalizePath(path.resolve(uriToFsPath(r) || String(r || ''))))
    .filter(Boolean);
  if (vettedCanon.length === 0) {
    return { ok: false, status: 403, error: 'forbidden_workspace', message: 'Workspace not vetted.' };
  }
  const reqActive = (reqUrl?.searchParams?.get('activeRoot') || '').trim();
  const reqWs = typeof payload?.workspace === 'string' ? payload.workspace.trim() : '';
  const candidateRaw = reqWs || reqActive || String(opts?.defaultWorkspace || vettedRaw[0] || '');
  const candidateFs = uriToFsPath(candidateRaw) || candidateRaw;
  const candidateCanon = candidateFs ? canonicalizePath(path.resolve(candidateFs)) : '';
  if (!candidateCanon || !vettedCanon.some((v) => sameCanonicalPath(v, candidateCanon))) {
    return { ok: false, status: 403, error: 'forbidden_workspace', message: 'Target workspace is outside vetted roots.' };
  }
  return executeFolderGitSync({
    workspaceRoot: candidateCanon,
    target: payload?.target,
    action: payload?.action,
    message: payload?.message,
    confirm: payload?.confirm === true,
    allowFileProtocol: opts?.allowFileProtocol === true,
    env: opts?.env || process.env,
    execGitAsync: opts?.execGitAsync,
  });
}
