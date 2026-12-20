#!/usr/bin/env node
// Cold-safe POSIX Unix Domain Socket hook worker daemon for oh-my-agy (zero external deps).
// Never statically imported by hooks/omagy-hook.mjs; spawned lazily by hooks/run.sh.

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  defaultRuntimeDir,
  detectHost,
  ensureSecureRuntimeDir,
  normalizeLifecycleEvent,
  writeFileAtomicWithMode,
} from './omagy-host.mjs';
import {
  dispatchLifecycleHook,
  LIFECYCLE_HOOK_EVENTS,
  sameModulePath,
} from './omagy-hook.mjs';

const DEFAULT_IDLE_MS = 900_000;
const STALE_LOCK_MS = 5_000;
const LOCK_RETRY_MS = 50;
const LOCK_MAX_ATTEMPTS = 110;
const PROBE_TIMEOUT_MS = 500;
const DRAIN_MAX_WAIT_MS = 15_000;
const MAX_NON_PTU_BODY_BYTES = 1_048_576;
const MAX_PTU_BODY_BYTES = 33_554_432;
const MAX_EXTRA_DRAIN_BYTES = 8 * 1024 * 1024;
const MAX_CHILD_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_SUN_PATH_BYTES = 96;

const WATCHED_HOOK_FILES = ['omagy-hook.mjs', 'omagy-host.mjs', 'omagy-daemon.mjs'];

export const PINNED_ENV_HEADERS = ['HOME', 'OMAGY_BUNDLE_DIR', 'PLUGIN_ROOT', 'PLUGIN_DATA'];

export const ALLOWED_FORWARDED_ENV = [
  'OMAGY_HOST',
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CONFIG_DIR',
  'CODEX_HOME', 'CODEX_CI', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_DESKTOP', 'CODEX_APP_DESKTOP',
  'CODEX_CLIENT', 'CODEX_APP_TOOLS_PIPE_PATH', 'CODEX_APP_RUNTIME_CLI_PATH', 'CODEX_ELECTRON_RESOURCES_PATH',
  'CODEX_MCP_NODE_PATH', '__CFBundleIdentifier', 'CI', 'GITHUB_ACTIONS',
  'VSCODE_PID', 'VSCODE_IPC_HOOK_CLI', 'CURSOR_TRACE_ID', 'CURSOR_AGENT',
  'JETBRAINS_IDE', 'IDEA_INITIAL_DIRECTORY', 'TERM_PROGRAM',
];

const FORWARDED_HEADER_TO_ENV = new Map(
  ALLOWED_FORWARDED_ENV.map((k) => [`x-omagy-env-${k.toLowerCase()}`, k]),
);

const SAFE_BASE_ENV_KEYS = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'COLORTERM', 'NO_COLOR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'SYSTEMROOT', 'COMSPEC', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES',
  'PLUGIN_DATA',
]);

const VALID_HOST_ARGS = new Set(['claude', 'codex', 'antigravity']);
const VALID_GUARD_SCOPES = new Set(['write', 'planning', 'all']);

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Decode raw HTTP/1.1 latin1 header bytes back to UTF-8. */
export function decodeHeaderUtf8(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string' || !val) return '';
  return Buffer.from(val, 'latin1').toString('utf8');
}

function isLocalhostHostHeader(rawHost) {
  const h = decodeHeaderUtf8(rawHost).trim().toLowerCase();
  return h === 'localhost'
    || h === '127.0.0.1'
    || h === '[::1]'
    || /^localhost:\d+$/.test(h)
    || /^127\.0\.0\.1:\d+$/.test(h)
    || /^\[::1\]:\d+$/.test(h);
}

function failOpenOutcome(normEvent, host) {
  if (host !== 'antigravity') return {};
  if (normEvent === 'stop') return { decision: 'stop' };
  if (normEvent === 'pre-tool-use') return { decision: 'ask' };
  return {};
}

/** Unlink socketPath only if it is a non-symlink socket whose inode matches boundIno. */
export function unlinkSocketIfOwned(sockPath, expectedIno) {
  if (!sockPath || !expectedIno) return false;
  try {
    const st = fs.lstatSync(sockPath);
    if (!st.isSymbolicLink() && st.isSocket() && st.ino === expectedIno) {
      fs.unlinkSync(sockPath);
      return true;
    }
  } catch { /* fail open: socket already removed or inaccessible */ }
  return false;
}

/** Unlink pidFilePath only if it is a non-symlink regular file containing expectedPid. */
export function unlinkPidIfOwned(pidFilePath, expectedPid = process.pid) {
  if (!pidFilePath) return false;
  try {
    const st = fs.lstatSync(pidFilePath);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    const raw = fs.readFileSync(pidFilePath, 'utf8').trim();
    if (raw === String(expectedPid)) {
      fs.unlinkSync(pidFilePath);
      return true;
    }
  } catch { /* fail open: pid file already removed or inaccessible */ }
  return false;
}

function fingerprintHooksDir(hooksDir) {
  return WATCHED_HOOK_FILES.map((name) => {
    try {
      // Use statSync (following symlinks) so --symlink host bundles detect canonical source edits.
      const st = fs.statSync(path.join(hooksDir, name));
      return `${name}:${st.mtimeMs}:${st.size}`;
    } catch { /* fail open: watched file absent or unreadable */
      return `${name}:missing`;
    }
  }).join('|');
}

function probeSocketLive(sockPath, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (live) => {
      if (done) return;
      done = true;
      resolve(live);
    };
    let conn;
    try {
      conn = net.createConnection({ path: sockPath });
    } catch { /* fail open: socket cannot be probed */
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      try { conn.destroy(); } catch { /* fail open: probe destroy */ }
      finish(false);
    }, timeoutMs);
    conn.once('connect', () => {
      clearTimeout(timer);
      try { conn.destroy(); } catch { /* fail open: probe destroy */ }
      finish(true);
    });
    conn.once('error', () => {
      clearTimeout(timer);
      try { conn.destroy(); } catch { /* fail open: probe destroy */ }
      finish(false);
    });
  });
}

function isProcessDeadEsrch(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return Boolean(err && err.code === 'ESRCH');
  }
}

async function acquireStartLock(lockPath) {
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
  for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
    const preSt = fs.lstatSync(lockPath, { throwIfNoEntry: false });
    if (preSt && preSt.isSymbolicLink()) {
      throw new Error(`lock_path_symlink:${lockPath}`);
    }
    try {
      const fd = fs.openSync(lockPath, flags, 0o600);
      try {
        fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`, 'utf8');
        if (process.platform !== 'win32') {
          try { fs.fchmodSync(fd, 0o600); } catch { /* fail open: fchmod unsupported */ }
        }
        const st = fs.fstatSync(fd);
        return { acquired: true, lockIno: st.ino };
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
    }

    const st = fs.lstatSync(lockPath, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink()) throw new Error(`lock_path_symlink:${lockPath}`);
    if (!st.isFile()) throw new Error(`lock_path_not_file:${lockPath}`);

    let lockPid = 0;
    let lockCreatedAt = st.mtimeMs;
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (Number.isInteger(parsed.pid)) lockPid = parsed.pid;
        if (Number.isFinite(parsed.createdAt)) lockCreatedAt = Number(parsed.createdAt);
      }
    } catch { /* fail open: fallback to mtime staleness check */ }

    const tooOld = (Date.now() - lockCreatedAt) > STALE_LOCK_MS || (Date.now() - st.mtimeMs) > STALE_LOCK_MS;
    const deadOwner = isProcessDeadEsrch(lockPid);
    if (tooOld || deadOwner) {
      try {
        const curSt = fs.lstatSync(lockPath, { throwIfNoEntry: false });
        if (curSt && !curSt.isSymbolicLink() && curSt.ino === st.ino) {
          fs.unlinkSync(lockPath);
        }
      } catch { /* fail open: stale lock already reaped by peer */ }
      continue;
    }
    await delay(LOCK_RETRY_MS);
  }
  return { acquired: false, lockIno: 0 };
}

function releaseStartLock(lockPath, lockIno) {
  if (!lockPath || !lockIno) return;
  try {
    const st = fs.lstatSync(lockPath);
    if (!st.isSymbolicLink() && st.isFile() && st.ino === lockIno) {
      fs.unlinkSync(lockPath);
    }
  } catch { /* fail open: lock already removed */ }
}

function readRequestBody(req, maxBytes) {
  const maxDrainBytes = maxBytes + MAX_EXTRA_DRAIN_BYTES;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    let settled = false;
    const finishOk = (val) => { if (!settled) { settled = true; resolve(val); } };
    const finishErr = (err) => { if (!settled) { settled = true; reject(err); } };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxDrainBytes) {
        req.destroy();
        finishErr(new Error('body_drain_limit_exceeded'));
        return;
      }
      if (!exceeded) {
        if (total > maxBytes) {
          exceeded = true;
          chunks.length = 0;
        } else {
          chunks.push(chunk);
        }
      }
    });
    req.on('end', () => {
      finishOk({
        body: exceeded ? '' : Buffer.concat(chunks, total).toString('utf8'),
        exceeded,
      });
    });
    req.on('close', () => {
      if (!req.complete) finishErr(new Error('client_aborted'));
    });
    req.on('error', finishErr);
  });
}

function drainRequest(req) {
  return new Promise((resolve) => {
    if (req.complete || req.destroyed) { resolve(); return; }
    let drained = 0;
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    req.on('data', (c) => {
      drained += c.length;
      if (drained > MAX_EXTRA_DRAIN_BYTES) {
        req.destroy();
        finish();
      }
    });
    req.once('end', finish);
    req.once('close', finish);
    req.once('error', finish);
  });
}

export function buildRequestEnv(headers, runtimeDir, pinned = {}) {
  const reqEnv = {};
  for (const k of SAFE_BASE_ENV_KEYS) {
    const v = process.env[k];
    if (v !== undefined) reqEnv[k] = v;
  }
  if (runtimeDir) reqEnv.OMAGY_RUNTIME_DIR = runtimeDir;
  if (pinned.bundleDirHeaderPresent && pinned.ownBundleRoot) {
    reqEnv.OMAGY_BUNDLE_DIR = pinned.ownBundleRoot;
  }
  if (pinned.pluginRootHeaderPresent && pinned.ownBundleRoot) {
    reqEnv.PLUGIN_ROOT = pinned.ownBundleRoot;
  }
  for (const [hdrKey, envKey] of FORWARDED_HEADER_TO_ENV) {
    const raw = headers[hdrKey];
    if (raw !== undefined) {
      const decoded = decodeHeaderUtf8(raw);
      if (decoded) reqEnv[envKey] = decoded;
    }
  }
  return reqEnv;
}

function delegateToChildNode(hookScript, event, rawArgs, rawBody, cwd, env, timeoutMs = 7_500, fallbackCwd = '') {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      resolve(out);
    };
    const spawnCwd = (cwd && fs.existsSync(cwd))
      ? cwd
      : ((fallbackCwd && fs.existsSync(fallbackCwd)) ? fallbackCwd : process.cwd());
    let cp;
    try {
      cp = spawn(process.execPath, [hookScript, event, ...rawArgs], {
        cwd: spawnCwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch { /* fail open: child node spawn failure */
      finish(null);
      return;
    }
    const stdoutChunks = [];
    let stdoutBytes = 0;
    let stdoutOverflow = false;
    const timer = setTimeout(() => {
      try { cp.kill('SIGTERM'); } catch { /* fail open: child already exited */ }
      finish(null);
    }, timeoutMs);
    cp.stdout.on('data', (c) => {
      stdoutBytes += c.length;
      if (stdoutBytes > MAX_CHILD_STDOUT_BYTES) {
        stdoutOverflow = true;
        stdoutChunks.length = 0;
        try { cp.kill('SIGKILL'); } catch { /* fail open: child already exited */ }
        return;
      }
      if (!stdoutOverflow) stdoutChunks.push(c);
    });
    cp.stderr.on('data', () => undefined);
    cp.once('error', () => { clearTimeout(timer); finish(null); });
    cp.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || stdoutOverflow) { finish(null); return; }
      const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (!rawOut) { finish(null); return; }
      try {
        JSON.parse(rawOut);
        finish(rawOut);
      } catch { /* fail open: invalid JSON from child process */
        finish(null);
      }
    });
    cp.stdin.on('error', () => undefined);
    cp.stdin.end(rawBody);
  });
}

function sendJson(res, statusCode, bodyText, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed || res.closed) return Promise.resolve();
  return new Promise((resolve) => {
    const payload = bodyText.endsWith('\n') ? bodyText : `${bodyText}\n`;
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    res.once('finish', finish);
    res.once('close', finish);
    res.once('error', finish);
    try {
      res.writeHead(statusCode, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload, 'utf8'),
        ...extraHeaders,
      });
      res.end(payload);
    } catch { /* fail open: response socket closed before write completed */
      finish();
    }
  });
}

/** Start a secure single-UID Unix Domain Socket hook worker daemon. */
export async function startHookDaemon({
  socketPath,
  hooksDir = '',
  runtimeDir = '',
  idleMs = DEFAULT_IDLE_MS,
  onShutdown = null,
} = {}) {
  if (!socketPath || typeof socketPath !== 'string') {
    throw new Error('missing_socket_path');
  }
  const resolvedSocket = path.resolve(socketPath);
  if (process.platform !== 'win32' && Buffer.byteLength(resolvedSocket, 'utf8') >= MAX_SUN_PATH_BYTES) {
    throw new Error(`socket_path_too_long:${Buffer.byteLength(resolvedSocket, 'utf8')}`);
  }
  const resolvedHooksDir = path.resolve(String(hooksDir || path.dirname(fileURLToPath(import.meta.url))));
  const resolvedRuntimeDir = path.resolve(String(runtimeDir || defaultRuntimeDir()));
  const sockDir = path.dirname(resolvedSocket);
  const ownBundleRoot = (() => {
    const parent = path.dirname(resolvedHooksDir);
    try { return fs.realpathSync(parent); } catch { /* fail open: canonicalize best-effort */ return path.resolve(parent); }
  })();
  const daemonHome = process.env.HOME || '';
  const daemonPluginData = process.env.PLUGIN_DATA || '';
  const daemonTrustedEnv = {
    ...(daemonHome ? { HOME: daemonHome } : {}),
    ...(daemonPluginData ? { PLUGIN_DATA: daemonPluginData } : {}),
  };

  ensureSecureRuntimeDir(sockDir);
  if (resolvedRuntimeDir !== sockDir) {
    ensureSecureRuntimeDir(resolvedRuntimeDir);
  }

  const preSockSt = fs.lstatSync(resolvedSocket, { throwIfNoEntry: false });
  if (preSockSt) {
    if (preSockSt.isSymbolicLink()) throw new Error(`socket_path_symlink:${resolvedSocket}`);
    if (!preSockSt.isSocket()) throw new Error(`socket_path_not_socket:${resolvedSocket}`);
  }

  const basePath = resolvedSocket.endsWith('.sock') ? resolvedSocket.slice(0, -5) : resolvedSocket;
  const lockPath = `${basePath}.lock`;
  const pidPath = `${basePath}.pid`;
  const effectiveIdleMs = Number.isFinite(Number(idleMs)) && Number(idleMs) > 0
    ? Math.floor(Number(idleMs))
    : DEFAULT_IDLE_MS;

  const lockRes = await acquireStartLock(lockPath);
  if (!lockRes.acquired) {
    if (await probeSocketLive(resolvedSocket)) {
      return { alreadyRunning: true, server: null, socketPath: resolvedSocket, pidPath, boundIno: 0, close: async () => undefined };
    }
    throw new Error(`lock_acquire_timeout:${lockPath}`);
  }

  let boundIno = 0;
  let server = null;
  let idleTimer = null;
  let drainTimer = null;
  let inFlight = 0;
  let draining = false;
  let serverClosed = false;
  let shutdownNotified = false;
  let closePromise = null;
  let resolveCloseWaiters = null;

  try {
    const curSockSt = fs.lstatSync(resolvedSocket, { throwIfNoEntry: false });
    if (curSockSt) {
      if (curSockSt.isSymbolicLink()) throw new Error(`socket_path_symlink:${resolvedSocket}`);
      if (!curSockSt.isSocket()) throw new Error(`socket_path_not_socket:${resolvedSocket}`);
      if (await probeSocketLive(resolvedSocket)) {
        return { alreadyRunning: true, server: null, socketPath: resolvedSocket, pidPath, boundIno: 0, close: async () => undefined };
      }
      fs.unlinkSync(resolvedSocket);
    }

    const prePidSt = fs.lstatSync(pidPath, { throwIfNoEntry: false });
    if (prePidSt && prePidSt.isSymbolicLink()) {
      throw new Error(`pid_path_symlink:${pidPath}`);
    }

    const initialFingerprint = fingerprintHooksDir(resolvedHooksDir);
    const hookScriptPath = path.join(resolvedHooksDir, 'omagy-hook.mjs');

    const notifyShutdown = () => {
      if (shutdownNotified) return;
      shutdownNotified = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = null; }
      if (resolveCloseWaiters) {
        const fn = resolveCloseWaiters;
        resolveCloseWaiters = null;
        fn();
      }
      if (typeof onShutdown === 'function') {
        setImmediate(() => { onShutdown(); });
      }
    };

    const beginDrain = () => {
      if (draining) return;
      draining = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      unlinkSocketIfOwned(resolvedSocket, boundIno);
      unlinkPidIfOwned(pidPath, process.pid);
      if (server) {
        try {
          server.close(() => {
            serverClosed = true;
            if (inFlight === 0) notifyShutdown();
          });
          if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
        } catch { /* fail open: server already closed */
          serverClosed = true;
        }
      } else {
        serverClosed = true;
      }
      drainTimer = setTimeout(() => {
        if (server && typeof server.closeAllConnections === 'function') {
          try { server.closeAllConnections(); } catch { /* fail open: ignore closeAllConnections failure */ }
        }
        notifyShutdown();
      }, DRAIN_MAX_WAIT_MS);
      drainTimer.unref();
      if (inFlight === 0 && serverClosed) {
        notifyShutdown();
      }
    };

    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (draining || inFlight > 0) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (inFlight === 0) beginDrain();
      }, effectiveIdleMs);
    };

    server = http.createServer(async (req, res) => {
      inFlight += 1;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      let normEvent = '';
      let reqHost = 'antigravity';
      try {
        if (!isLocalhostHostHeader(req.headers.host)) {
          await drainRequest(req);
          await sendJson(res, 400, '{"error":"invalid_host"}');
          return;
        }
        const reqPath = String(req.url || '/').split('?')[0];
        if (req.method === 'GET' && reqPath === '/health') {
          await sendJson(res, 200, JSON.stringify({ ok: true, pid: process.pid, boundIno }));
          return;
        }
        if (req.method !== 'POST' || reqPath !== '/hook') {
          await drainRequest(req);
          await sendJson(res, reqPath === '/hook' ? 405 : 404, '{"error":"not_found"}');
          return;
        }

        const event = decodeHeaderUtf8(req.headers['x-omagy-event']).trim().toLowerCase();
        if (!LIFECYCLE_HOOK_EVENTS.has(event)) {
          await drainRequest(req);
          await sendJson(res, 400, '{"error":"invalid_event"}');
          return;
        }
        normEvent = normalizeLifecycleEvent(event);

        // Pin execution-path & config-path headers server-side to prevent confused-deputy RCE.
        const rawBundleHdr = decodeHeaderUtf8(req.headers['x-omagy-env-omagy_bundle_dir']).trim();
        const rawPluginRootHdr = decodeHeaderUtf8(req.headers['x-omagy-env-plugin_root']).trim();
        for (const candidate of [rawBundleHdr, rawPluginRootHdr]) {
          if (!candidate) continue;
          let candidateReal = '';
          try { candidateReal = fs.realpathSync(path.resolve(candidate)); } catch { candidateReal = ''; }
          if (!candidateReal || candidateReal !== ownBundleRoot) {
            await drainRequest(req);
            await sendJson(res, 400, '{"error":"invalid_bundle_dir"}');
            return;
          }
        }
        const rawHomeHdr = decodeHeaderUtf8(req.headers['x-omagy-env-home']);
        if (rawHomeHdr && rawHomeHdr !== daemonHome) {
          await drainRequest(req);
          await sendJson(res, 400, '{"error":"invalid_home"}');
          return;
        }
        const rawPluginDataHdr = decodeHeaderUtf8(req.headers['x-omagy-env-plugin_data']);
        if (rawPluginDataHdr && rawPluginDataHdr !== daemonPluginData) {
          await drainRequest(req);
          await sendJson(res, 400, '{"error":"invalid_plugin_data"}');
          return;
        }

        const hostArg = decodeHeaderUtf8(req.headers['x-omagy-host-arg']).trim().toLowerCase();
        const guardScope = decodeHeaderUtf8(req.headers['x-omagy-guard-scope']).trim().toLowerCase();
        const rawArgs = [];
        if (VALID_HOST_ARGS.has(hostArg)) rawArgs.push(`--host=${hostArg}`);
        if (VALID_GUARD_SCOPES.has(guardScope)) rawArgs.push(`--guard-scope=${guardScope}`);

        const reqEnv = buildRequestEnv(req.headers, resolvedRuntimeDir, {
          ownBundleRoot,
          bundleDirHeaderPresent: Boolean(rawBundleHdr),
          pluginRootHeaderPresent: Boolean(rawPluginRootHdr),
        });
        reqHost = detectHost({}, reqEnv, rawArgs);

        const maxBodyBytes = normEvent === 'pre-tool-use' ? MAX_PTU_BODY_BYTES : MAX_NON_PTU_BODY_BYTES;
        const { body: rawBody, exceeded } = await readRequestBody(req, maxBodyBytes);

        const reqCwd = decodeHeaderUtf8(req.headers['x-omagy-cwd']) || resolvedRuntimeDir;
        const callerPidRaw = decodeHeaderUtf8(req.headers['x-omagy-caller-pid']).trim();
        const callerPid = /^\d+$/.test(callerPidRaw) ? Number(callerPidRaw) : 0;
        const pidHeader = { 'X-Omagy-Daemon-Pid': String(process.pid) };

        if (normEvent === 'pre-tool-use' && exceeded) {
          await sendJson(res, 200, JSON.stringify(failOpenOutcome(normEvent, reqHost)), pidHeader);
          return;
        }

        const drifted = draining || fingerprintHooksDir(resolvedHooksDir) !== initialFingerprint;
        if (drifted) beginDrain();
        const respHeaders = drifted ? { ...pidHeader, Connection: 'close' } : pidHeader;

        if (drifted) {
          const childTimeout = normEvent === 'stop' ? 11_000 : (normEvent === 'pre-tool-use' ? 2_800 : 7_500);
          const childOut = await delegateToChildNode(hookScriptPath, event, rawArgs, rawBody, reqCwd, reqEnv, childTimeout, resolvedRuntimeDir);
          if (childOut) {
            await sendJson(res, 200, childOut, respHeaders);
          } else {
            await sendJson(res, 200, JSON.stringify(failOpenOutcome(normEvent, reqHost)), respHeaders);
          }
          return;
        }

        const result = await dispatchLifecycleHook({
          event,
          rawArgs,
          rawBody,
          cwd: reqCwd,
          env: reqEnv,
          trustedEnv: daemonTrustedEnv,
          hookScriptPath,
          callerPid,
          runtimeDir: resolvedRuntimeDir,
        });
        await sendJson(res, 200, JSON.stringify(result), respHeaders);
      } catch { /* fail open: unexpected request error emits host-safe JSON */
        await sendJson(res, 200, JSON.stringify(failOpenOutcome(normEvent, reqHost)), { 'X-Omagy-Daemon-Pid': String(process.pid) });
      } finally {
        inFlight = Math.max(0, inFlight - 1);
        if (draining) {
          if (inFlight === 0) {
            if (server && typeof server.closeIdleConnections === 'function') {
              try { server.closeIdleConnections(); } catch { /* fail open: ignore closeIdleConnections failure */ }
            }
            if (serverClosed) {
              notifyShutdown();
            } else {
              const t = setTimeout(() => {
                if (server && typeof server.closeAllConnections === 'function') {
                  try { server.closeAllConnections(); } catch { /* fail open: ignore closeAllConnections failure */ }
                }
                notifyShutdown();
              }, 150);
              t.unref();
            }
          }
        } else if (inFlight === 0) {
          armIdleTimer();
        }
      }
    });

    server.headersTimeout = 5_000;
    server.requestTimeout = 15_000;
    server.keepAliveTimeout = 5_000;
    server.maxConnections = 32;

    const prevUmask = process.umask(0o077);
    try {
      await new Promise((resolve, reject) => {
        const onErr = (err) => { server.removeListener('listening', onListen); reject(err); };
        const onListen = () => { server.removeListener('error', onErr); resolve(); };
        server.once('error', onErr);
        server.once('listening', onListen);
        server.listen(resolvedSocket);
      });
    } finally {
      process.umask(prevUmask);
    }

    if (process.platform !== 'win32') {
      fs.chmodSync(resolvedSocket, 0o600);
    }
    boundIno = fs.lstatSync(resolvedSocket).ino;
    writeFileAtomicWithMode(pidPath, `${process.pid}\n`, { defaultMode: 0o600 });
    if (process.platform !== 'win32') {
      fs.chmodSync(pidPath, 0o600);
    }

    armIdleTimer();

    const close = () => {
      if (closePromise) return closePromise;
      closePromise = new Promise((resolve) => {
        if (shutdownNotified) { resolve(); return; }
        resolveCloseWaiters = resolve;
        beginDrain();
      });
      return closePromise;
    };

    return {
      alreadyRunning: false,
      server,
      socketPath: resolvedSocket,
      pidPath,
      boundIno,
      close,
    };
  } catch (err) {
    if (boundIno) unlinkSocketIfOwned(resolvedSocket, boundIno);
    unlinkPidIfOwned(pidPath, process.pid);
    if (server) {
      try { server.close(); } catch { /* fail open: ignore server cleanup error */ }
    }
    throw err;
  } finally {
    releaseStartLock(lockPath, lockRes.lockIno);
  }
}

function parseDaemonCliArgs(argv) {
  const opts = { socketPath: '', hooksDir: '', runtimeDir: '', idleMs: DEFAULT_IDLE_MS };
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] || '');
    if (a === '--socket' && i + 1 < argv.length) opts.socketPath = String(argv[++i]);
    else if (a.startsWith('--socket=')) opts.socketPath = a.slice(9);
    else if (a === '--hooks-dir' && i + 1 < argv.length) opts.hooksDir = String(argv[++i]);
    else if (a.startsWith('--hooks-dir=')) opts.hooksDir = a.slice(12);
    else if (a === '--runtime-dir' && i + 1 < argv.length) opts.runtimeDir = String(argv[++i]);
    else if (a.startsWith('--runtime-dir=')) opts.runtimeDir = a.slice(14);
    else if (a === '--idle-ms' && i + 1 < argv.length) opts.idleMs = Number(argv[++i]);
    else if (a.startsWith('--idle-ms=')) opts.idleMs = Number(a.slice(10));
  }
  return opts;
}

const isMainModule = Boolean(process.argv[1] && sameModulePath(process.argv[1], fileURLToPath(import.meta.url)));
if (isMainModule) {
  try { process.on('SIGHUP', () => undefined); } catch { /* fail open: SIGHUP unsupported on platform */ }
  const cliOpts = parseDaemonCliArgs(process.argv.slice(2));
  startHookDaemon({
    ...cliOpts,
    onShutdown: () => { process.exit(0); },
  }).then((res) => {
    if (res.alreadyRunning) {
      process.exit(0);
    }
    if (cliOpts.runtimeDir) {
      try { process.chdir(path.resolve(cliOpts.runtimeDir)); } catch { /* fail open: chdir best-effort */ }
    }
    const handleSignal = () => {
      res.close().finally(() => { process.exit(0); });
    };
    process.once('SIGTERM', handleSignal);
    process.once('SIGINT', handleSignal);
  }).catch(() => {
    process.exit(1);
  });
}
