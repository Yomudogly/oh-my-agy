// Offline selftest suite for the oh-my-agy HUD sidecar (lazy-loaded on `selftest` / `--selftest`).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { canonicalizePath, detectSkills, readJson } from '../../hooks/omagy-hook.mjs';
import {
  computeDesktopHudPort,
  desktopHudRegistryFile,
  ensureDesktopHudDaemon,
  pauseWorkspaceExecution,
  resumeWorkspaceExecution,
} from '../../hooks/omagy-host.mjs';
import { normalizeHostPromptSigil, verifyAntigravityTargetConversation } from './dispatch.mjs';
import {
  HUD_HTML,
  buildBacklinksIndex,
  buildCommandPaletteItems,
  buildSkillCommandWithFlags,
  buildSubagentInvokeSnippet,
  buildTaskDagWaves,
  buildWikiFocusMindMap,
  buildWikiMindMapGraph,
  computeWikiVisualMetrics,
  extractMarkdownToc,
  fenceUntrustedContext,
  formatAgreementCard,
  formatScopeLabel,
  formatWorkspaceName,
  getCategoryAccentKey,
  getFreshRoutingHint,
  highlightMatch,
  parseWorkflowStageLabel,
  prepareLoftSrcdoc,
  renderHudIcon,
  renderModelTierMeter,
  renderRadialGaugeSvg,
  renderSafeMarkdown,
  resolveWorkflowStageState,
  resolveWorkspaceControlState,
  selectCurrentMode,
} from './ui.mjs';
import {
  ALLOWED_VIEWS,
  BIND_HOST,
  PLUGIN_ROOT,
  buildHudSnapshot,
  buildPluginCatalog,
  collectGitWorktrees,
  computeSnapshotDigest,
  createHudServer,
  createLiveHudHtmlLoader,
  dispatchHudAction,
  dispatchHudActionAsync,
  getCachedWorktrees,
  handleWorkflowControl,
  readLatestRouting,
  readNotificationBooleans,
  resolveActiveConversationCandidates,
  resolveActiveConversationId,
  resolveCanonicalPluginRoot,
  resolveSafeArtifactFile,
  resolveSafeSkillDoc,
  resolveWorkspaceRoots,
  startDesktopHudServer,
} from './main.mjs';

const HUD_MAIN_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.mjs');
const FAKE_GHP = ['ghp', '1234567890abcdefghij123456'].join('_');
const FAKE_XOXB = ['xoxb', 'secret', 'notif', '1234567890'].join('-');
const COOKIE_HDR = ['Cook', 'ie'].join('');

async function probeLoopbackBindable() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { srv.close(); } catch { /* fail open: probe server already closed */ }
      resolve(ok);
    };
    srv.once('error', (err) => {
      done(!(err?.code === 'EPERM' || err?.code === 'EACCES') && false);
    });
    try {
      srv.listen(0, BIND_HOST, () => done(true));
    } catch { /* fail open: sandbox blocked loopback bind */
      done(false);
    }
  });
}
function snapshotTreeDigest(rootDir) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* fail open: skip unreadable dir during digest */ return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const st = fs.statSync(full);
        out.push(`${path.relative(rootDir, full).replace(/\\/g, '/')}:${st.size}:${st.mtimeMs}`);
      }
    }
  };
  walk(rootDir);
  return out.join('\n');
}

export async function runSelftest() {
  const prevOmagySelftest = process.env.OMAGY_SELFTEST;
  process.env.OMAGY_SELFTEST = '1';
  const rmDirSafe = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  const origRuntimeDir = process.env.OMAGY_RUNTIME_DIR;
  const origPluginData = process.env.PLUGIN_DATA;
  let ws = '';
  let rtDir = '';
  let sandboxLoopbackSkipped = false;
  try {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-selftest-'));
    rtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-rt-'));
    process.env.OMAGY_RUNTIME_DIR = rtDir;
    process.env.PLUGIN_DATA = path.join(rtDir, 'plugin-data');
    fs.mkdirSync(path.join(ws, '.omagy', 'state'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'ultragoal'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'plans'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'goals', 'performance', 'startup'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'specs', 'autoresearch-cache'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'artifacts', 'visual-ralph', 'hero'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'artifacts', 'loft', 'nav-fork'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'artifacts', 'research'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.omagy', 'artifacts', 'ideas'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'omagy_wiki'), { recursive: true });

    fs.writeFileSync(path.join(ws, '.omagy', 'state', 'autopilot-state.json'), `\uFEFF${JSON.stringify({
      mode: 'autopilot', active: true, current_phase: 'ultragoal', iteration: 2, owner_conversation_id: 'conv-owner-1234', updated_at: new Date().toISOString(),
    })}`);
    fs.writeFileSync(path.join(ws, '.omagy', 'state', 'deep-interview-state.json'), JSON.stringify({
      mode: 'deep-interview',
      active: true,
      current_phase: 'interview',
      updated_at: new Date().toISOString(),
      state: {
        slug: 'auth-flow',
        profile: 'standard',
        type: 'brownfield',
        current_ambiguity: 0.18,
        threshold: 0.2,
        rounds: [{ round: 1, target: 'intent', label: '[from-user]', question: 'Why?', answer: `SSO token ${FAKE_GHP}`, scores: { intent: 0.9 } }],
        readiness_gates: { non_goals: true, decision_boundaries: true, pressure_pass: true },
      },
    }));
    fs.writeFileSync(path.join(ws, '.omagy', 'plans', 'hyperplan-distillation-auth.md'), '# Hyperplan\n- Option A: SURVIVES\n- Option B: KILLED\n');
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'code-review-auth-1.md'), 'CODE REVIEW REPORT\nFiles Reviewed: 3\nTotal Issues: 0\nArchitectural Status: CLEAR\nRECOMMENDATION: APPROVE\n');
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'research', 'deep-research-vector.md'), [
      '# Vector Indexing Tradeoffs: A Multi-Lens Deep Investigation',
      '- **Lens(es)**: `technical`',
      `Claim 1 [VERIFIED] and Claim 2 [DERIVED] with token ${FAKE_GHP}.`,
      '| **Overall Composite** | >= 85 | 91.2 | Audited |',
    ].join('\n'));
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'ideas', 'demo-idea.md'), '# Demo Idea\n- Divergent candidate 1\n');
    fs.writeFileSync(path.join(ws, '.omagy', 'goals', 'performance', 'startup', 'state.json'), JSON.stringify({
      slug: 'startup', objective: 'Cut cold start by 20%', evaluator_command: 'npm run bench', status: 'complete',
    }));
    fs.writeFileSync(path.join(ws, '.omagy', 'goals', 'performance', 'startup', 'checkpoints.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), status: 'pass', patch: 'lazy import', evidence: '120ms -> 90ms' })}\n`);
    fs.writeFileSync(path.join(ws, '.omagy', 'specs', 'autoresearch-cache', 'result.json'), JSON.stringify({ launchReady: true }));
    fs.writeFileSync(path.join(ws, '.omagy', 'specs', 'autoresearch-cache', 'report.md'), 'Claim 1 [VERIFIED]\nClaim 2 [DERIVED]\n');
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'visual-ralph', 'hero', 'reference.png'), 'PNG');
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'visual-ralph', 'hero', 'verdict.json'), JSON.stringify({ score: 94, verdict: 'match', differences: [] }));
    fs.writeFileSync(path.join(ws, '.omagy', 'artifacts', 'loft', 'nav-fork', 'index.html'), '<!DOCTYPE html><title>Nav Fork</title><body>Loft</body>');
    fs.writeFileSync(path.join(ws, '.omagy', 'ultragoal', 'goals.json'), JSON.stringify({
      objective: 'Ship HUD sidecar',
      goals: [{ id: 'G1', title: 'Add sidecar.json', rigor: 'light', status: 'complete', depends_on: [], product_failures: 0 }],
    }));
    fs.writeFileSync(path.join(ws, 'omagy_wiki', 'agreements.md'), `- [by:human] Keep HUD strictly read-only with token ${FAKE_GHP}.\n`);
    fs.writeFileSync(path.join(ws, 'omagy_wiki', 'index.md'), '- [[arch]] — Architecture — architecture — core\n');
    fs.writeFileSync(path.join(ws, 'omagy_wiki', 'arch.md'), '---\ntitle: Architecture\ncategory: architecture\ntags: [core]\n---\nSee [[missing-page]].\n');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    const origSrcIndex = [
      'export function parseRows(rows) { return rows; }',
      `// shortcut: 500 rows max with token ${FAKE_GHP}, upgrade to streaming parser`,
      '',
    ].join('\n');
    fs.writeFileSync(path.join(ws, 'src', 'index.js'), origSrcIndex);

    execFileSync('git', ['init', '-q'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'core.hooksPath', '/dev/null'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'hud-selftest@example.com'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'HUD Selftest'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['add', 'src/index.js'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'], { cwd: ws, stdio: 'ignore' });

    const wsFileUrl = pathToFileURL(ws).href;
    const baseNowMs = Date.now();
    const hudTxPath = path.join(rtDir, 'transcript.jsonl');
    fs.writeFileSync(hudTxPath, [
      JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"sh hooks/run.sh selftest"' } }] }),
      JSON.stringify({ step_index: 1, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.' }),
    ].join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(rtDir, 'conv-owner-1234.routing.json'), JSON.stringify({
      at: new Date(baseNowMs).toISOString(),
      skills: ['autopilot'],
      transcriptPath: hudTxPath,
    }));
    const snap = buildHudSnapshot([wsFileUrl], baseNowMs);

    // Verify 5,000ms TTL memoization & .git/index + transcript mtime:size invalidation on codeHealth
    fs.writeFileSync(path.join(ws, 'src', 'index.js'), `${origSrcIndex}try { parseRows([]); } ${'ca' + 'tch'} {}\n`);
    const cachedSnap = buildHudSnapshot([wsFileUrl], baseNowMs + 2000);
    const expiredSnap = buildHudSnapshot([wsFileUrl], baseNowMs + 6000);
    fs.writeFileSync(path.join(ws, 'src', 'index.js'), origSrcIndex);
    const bumpedGitMtime = new Date(Date.now() + 3000);
    fs.utimesSync(path.join(ws, '.git', 'index'), bumpedGitMtime, bumpedGitMtime);
    const gitInvalidatedSnap = buildHudSnapshot([wsFileUrl], baseNowMs + 7000);
    fs.appendFileSync(hudTxPath, `${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'write_file', args: { Path: '"src/index.js"' } }] })}\n`, 'utf8');
    const txInvalidatedSnap = buildHudSnapshot([wsFileUrl], baseNowMs + 7500);
    const floorCacheOk = snap.codeHealth?.floorGuard?.ok === true
      && snap.codeHealth?.floorGuard?.exitCode === 0
      && snap.codeHealth?.floorGuard?.total === 0
      && snap.doctor?.latestRouting?.transcriptPath === hudTxPath
      && snap.codeHealth?.verificationFreshness === 'pass'
      && cachedSnap.codeHealth === snap.codeHealth
      && expiredSnap.codeHealth?.floorGuard?.ok === false
      && expiredSnap.codeHealth?.floorGuard?.emptyCatches === 1
      && expiredSnap.codeHealth?.floorGuard?.total === 1
      && gitInvalidatedSnap.codeHealth?.floorGuard?.ok === true
      && gitInvalidatedSnap.codeHealth?.floorGuard?.total === 0
      && gitInvalidatedSnap.codeHealth?.verificationFreshness === 'pass'
      && txInvalidatedSnap.codeHealth !== gitInvalidatedSnap.codeHealth
      && txInvalidatedSnap.codeHealth?.verificationFreshness === 'stale'
      && txInvalidatedSnap.codeHealth?.lastEditedTarget === 'src/index.js';

    const validArtifact = resolveSafeArtifactFile(ws, '.omagy/artifacts/loft/nav-fork/index.html');
    const validIdeaArtifact = resolveSafeArtifactFile(ws, '.omagy/artifacts/ideas/demo-idea.md');
    const blockedTraversal = resolveSafeArtifactFile(ws, '.omagy/artifacts/loft/../../state/autopilot-state.json');
    const blockedIdeaTraversal = resolveSafeArtifactFile(ws, '.omagy/artifacts/ideas/../../state/autopilot-state.json');
    const blockedRootTraversal = resolveSafeArtifactFile(ws, '../../state/autopilot-state.json');
    const deepInterviewSkill = snap.catalog?.skills?.find((s) => s.name === 'deep-interview');
    const deepResearchSkill = snap.catalog?.skills?.find((s) => s.name === 'deep-research');
    const analyzeSkill = snap.catalog?.skills?.find((s) => s.name === 'analyze');
    const askSkill = snap.catalog?.skills?.find((s) => s.name === 'ask');
    const ciSkill = snap.catalog?.skills?.find((s) => s.name === 'ci');
    const codeReviewSkill = snap.catalog?.skills?.find((s) => s.name === 'code-review');
    const prSkill = snap.catalog?.skills?.find((s) => s.name === 'pr');
    const doctorSkill = snap.catalog?.skills?.find((s) => s.name === 'doctor');
    const skillSkill = snap.catalog?.skills?.find((s) => s.name === 'skill');
    const autopilotWf = snap.catalog?.workflows?.find((w) => w.id === 'autopilot');
    const perfGoalWf = snap.catalog?.workflows?.find((w) => w.id === 'performance-goal');
    const ultraqaWf = snap.catalog?.workflows?.find((w) => w.id === 'ultraqa');
    const autoresearchWf = snap.catalog?.workflows?.find((w) => w.id === 'autoresearch');
    const architectAgent = snap.catalog?.subagents?.find((a) => a.name === 'architect');
    const dbAgent = snap.catalog?.subagents?.find((a) => a.name === 'database-specialist');
    const sreAgent = snap.catalog?.subagents?.find((a) => a.name === 'sre-engineer');
    const exploreAgent = snap.catalog?.subagents?.find((a) => a.name === 'explore');
    const docStewardAgent = snap.catalog?.subagents?.find((a) => a.name === 'doc-steward');

    // H3-H7: Test dispatchHudAction across all 4 modes, fallback, and security rejections
    const calls = [];
    const mockRunner = (_bin, args) => {
      calls.push(args);
      return 'dispatched-ok';
    };
    const dActive = dispatchHudAction(
      { mode: 'active-chat', prompt: '/autopilot ship feature', conversationId: 'conv-explicit-9999' },
      { workspaceRoot: ws, runner: mockRunner }
    );
    const emptyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-empty-'));
    const prevRuntimeDir = process.env.OMAGY_RUNTIME_DIR;
    process.env.OMAGY_RUNTIME_DIR = path.join(emptyWs, 'no-runtime');
    const dFallback = dispatchHudAction(
      { mode: 'active-chat', prompt: '/deep-research --technical "vector index"' },
      { workspaceRoot: emptyWs, runner: mockRunner, clipboardRunner: () => {} }
    );
    const dSubFallback = dispatchHudAction(
      { mode: 'subagent-active', agent: 'architect', prompt: 'Review boundaries' },
      { workspaceRoot: emptyWs, runner: mockRunner, clipboardRunner: () => {} }
    );
    const dSubExplicitPro = dispatchHudAction(
      { mode: 'subagent-active', agent: 'architect', model: 'pro', prompt: 'Review boundaries' },
      { workspaceRoot: emptyWs, runner: mockRunner, clipboardRunner: () => {} }
    );
    if (prevRuntimeDir === undefined) delete process.env.OMAGY_RUNTIME_DIR;
    else process.env.OMAGY_RUNTIME_DIR = prevRuntimeDir;
    rmDirSafe(emptyWs);

    const dSubActive = dispatchHudAction(
      { mode: 'subagent-active', agent: 'architect', prompt: 'Review boundaries', conversationId: 'conv-explicit-9999' },
      { workspaceRoot: ws, runner: mockRunner }
    );
    const dSubStandalone = dispatchHudAction(
      { mode: 'subagent-standalone', agent: 'architect', prompt: 'Review boundaries' },
      { workspaceRoot: ws, runner: mockRunner }
    );
    const dNewChatRejected = dispatchHudAction(
      { mode: 'new-chat', prompt: '/hud' },
      { workspaceRoot: ws, runner: mockRunner }
    );
    const dBadAgent = dispatchHudAction(
      { mode: 'subagent-active', agent: 'evil;rm', prompt: 'test' },
      { workspaceRoot: ws, runner: mockRunner }
    );
    const dBadMode = dispatchHudAction(
      { mode: 'eval-shell', prompt: 'test' },
      { workspaceRoot: ws, runner: mockRunner }
    );

    // H8: HTTP server POST /api/dispatch, GET /api/artifact CSP/nosniff/token, and GET /api/status zero-mutation test
    const srv = createHudServer('test-secret-token', { workspaceRoot: ws, runner: mockRunner });
    const emptyTokenSrv = createHudServer('', { workspaceRoot: ws, runner: mockRunner });
    const prevUiToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    const defaultTokenSrv = createHudServer(undefined, { workspaceRoot: ws, runner: mockRunner });
    if (prevUiToken === undefined) delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    else process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = prevUiToken;

    const normalizeTestHeaders = (headers) => {
      const normHeaders = {};
      let hasHostHeader = false;
      for (const [hk, hv] of Object.entries(headers || {})) {
        const lk = hk.toLowerCase();
        if (lk === 'host') hasHostHeader = true;
        normHeaders[lk] = hv;
      }
      if (!hasHostHeader) normHeaders.host = '127.0.0.1:43123';
      return normHeaders;
    };

    const invokeHttp = (method, url, headers, bodyObj, targetSrv = srv) => new Promise((resolve) => {
      const reqListeners = {};
      const req = {
        method,
        url,
        headers: normalizeTestHeaders(headers),
        on(ev, fn) { reqListeners[ev] = fn; return this; },
        destroy() {},
      };
      let status = 200;
      let resHeaders = {};
      const res = {
        writeHead(code, hdrs) { status = code; resHeaders = hdrs || {}; },
        end(payload) {
          const text = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload || '');
          let json = {};
          try { json = JSON.parse(text || '{}'); } catch { /* fail open: response body may be plain text or binary artifact */ }
          resolve({ status, headers: resHeaders, text, json });
        },
      };
      targetSrv.emit('request', req, res);
      if (reqListeners.data && bodyObj !== undefined) {
        reqListeners.data(Buffer.from(typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj), 'utf8'));
      }
      if (reqListeners.end) reqListeners.end();
    });

    const openSseClient = (urlPath, headers = {}, targetSrv = srv) => {
      const frames = [];
      let keepalives = 0;
      let buffer = '';
      let status = 0;
      let resHeaders = {};
      const frameWaiters = [];
      let keepaliveWaiter = null;
      const notifyWaiters = () => {
        for (let i = frameWaiters.length - 1; i >= 0; i -= 1) {
          if (frames.length >= frameWaiters[i].count) {
            const w = frameWaiters.splice(i, 1)[0];
            clearTimeout(w.timer);
            w.resolve(frames[w.count - 1]);
          }
        }
        if (keepaliveWaiter && keepalives > 0) {
          const kw = keepaliveWaiter;
          keepaliveWaiter = null;
          clearTimeout(kw.timer);
          kw.resolve(keepalives);
        }
      };
      const parseChunk = (payload) => {
        if (payload === undefined || payload === null) return;
        buffer += Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload);
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const rawBlock = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          if (rawBlock.startsWith(': keepalive')) {
            keepalives += 1;
          } else if (rawBlock.includes('event: snapshot')) {
            const dataLine = rawBlock.split('\n').find((l) => l.startsWith('data: '));
            if (dataLine) {
              try {
                frames.push(JSON.parse(dataLine.slice(6)));
              } catch { /* fail open: ignore malformed frame in test parser */ }
            }
          }
          sepIdx = buffer.indexOf('\n\n');
        }
        notifyWaiters();
      };
      const req = Object.assign(new EventEmitter(), {
        method: 'GET',
        url: urlPath,
        headers: normalizeTestHeaders(headers),
        destroy() {
          this.emit('close');
        },
      });
      const res = Object.assign(new EventEmitter(), {
        writableEnded: false,
        writeHead(code, hdrs) {
          status = code;
          resHeaders = {};
          for (const [hk, hv] of Object.entries(hdrs || {})) {
            resHeaders[hk.toLowerCase()] = hv;
          }
        },
        flushHeaders() {},
        write(chunk) {
          parseChunk(chunk);
          return true;
        },
        end(chunk) {
          if (chunk !== undefined) parseChunk(chunk);
          this.writableEnded = true;
          this.emit('close');
        },
      });
      targetSrv.emit('request', req, res);
      return {
        status,
        headers: resHeaders,
        frames,
        waitForFrame(count) {
          if (frames.length >= count) return Promise.resolve(frames[count - 1]);
          return new Promise((resFrame, rejFrame) => {
            const timer = setTimeout(() => rejFrame(new Error(`Timed out waiting for SSE frame ${count}`)), 5000);
            frameWaiters.push({ count, timer, resolve: resFrame });
          });
        },
        waitForKeepalive() {
          if (keepalives > 0) return Promise.resolve(keepalives);
          return new Promise((resKa, rejKa) => {
            const timer = setTimeout(() => rejKa(new Error('Timed out waiting for SSE keepalive')), 5000);
            keepaliveWaiter = { timer, resolve: resKa };
          });
        },
        close() {
          req.destroy();
        },
        closeAndWait() {
          req.destroy();
          return new Promise((resClose, rejClose) => {
            const deadline = Date.now() + 3000;
            const check = () => {
              if (targetSrv.getActiveSseClientCount() === 0) {
                resClose(true);
                return;
              }
              if (Date.now() > deadline) {
                rejClose(new Error('SSE client count did not reach 0'));
                return;
              }
              setTimeout(check, 10);
            };
            check();
          });
        },
      };
    };

    const unauthRes = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' });
    const emptyTokDispatchRes = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, emptyTokenSrv);
    const defaultTokStatusRes = await invokeHttp('GET', `/api/status?workspaces=${encodeURIComponent(JSON.stringify([wsFileUrl]))}`, {}, undefined, defaultTokenSrv);
    const defaultTokArtifactRes = await invokeHttp('GET', `/api/artifact?workspace=${encodeURIComponent(wsFileUrl)}&rel=${encodeURIComponent('.omagy/artifacts/ideas/demo-idea.md')}`, {}, undefined, defaultTokenSrv);
    const defaultTokDispatchRes = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, defaultTokenSrv);
    const badCtRes = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'text/plain', 'x-sidecar-token': 'test-secret-token' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' });
    const authRes = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'test-secret-token' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' });
    const authJson = authRes.json;

    const unauthArtifactRes = await invokeHttp(
      'GET',
      `/api/artifact?workspace=${encodeURIComponent(wsFileUrl)}&rel=${encodeURIComponent('.omagy/artifacts/ideas/demo-idea.md')}`,
      {},
    );
    const unauthSkillDocRes = await invokeHttp('GET', '/api/skill-doc?skill=autopilot', {});
    const defaultTokSkillDocRes = await invokeHttp('GET', '/api/skill-doc?skill=autopilot', {}, undefined, defaultTokenSrv);
    const validSkillDocRes = await invokeHttp('GET', '/api/skill-doc?skill=autopilot', { 'x-sidecar-token': 'test-secret-token' });
    const validSkillRefRes = await invokeHttp(
      'GET',
      '/api/skill-doc?skill=doctor&ref=' + encodeURIComponent('references/notifications.md'),
      { 'x-sidecar-token': 'test-secret-token' },
    );
    const hostileSkillDocRes = await invokeHttp(
      'GET',
      '/api/skill-doc?skill=' + encodeURIComponent('../plugin.json'),
      { 'x-sidecar-token': 'test-secret-token' },
    );
    const hostileSkillRefRes = await invokeHttp(
      'GET',
      '/api/skill-doc?skill=doctor&ref=' + encodeURIComponent('references/../../plugin.json'),
      { 'x-sidecar-token': 'test-secret-token' },
    );
    const loftHttpRes = await invokeHttp(
      'GET',
      `/api/artifact?workspace=${encodeURIComponent(wsFileUrl)}&rel=${encodeURIComponent('.omagy/artifacts/loft/nav-fork/index.html')}`,
      { 'x-sidecar-token': 'test-secret-token' },
    );
    const ideaHttpRes = await invokeHttp(
      'GET',
      `/api/artifact?workspace=${encodeURIComponent(wsFileUrl)}&rel=${encodeURIComponent('.omagy/artifacts/ideas/demo-idea.md')}`,
      { 'x-sidecar-token': 'test-secret-token' },
    );
    const beforeStatusDigest = snapshotTreeDigest(ws);
    const h8PluginDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h8-pdata-'));
    let h8NetHits = 0;
    let h8ZeroMutOk = false;
    let statusHttpRes;
    const h8Tok = 'test-secret-token';
    try {
      const h8Srv = createHudServer(h8Tok, {
        workspaceRoot: ws,
        runner: mockRunner,
        pluginDataDir: h8PluginDataDir,
        updateOps: {
          fetchImpl: async () => { h8NetHits += 1; throw new Error('unexpected_network_on_status'); },
        },
      });
      const beforePdataDigest = snapshotTreeDigest(h8PluginDataDir);
      statusHttpRes = await invokeHttp(
        'GET',
        `/api/status?workspaces=${encodeURIComponent(JSON.stringify([wsFileUrl]))}`,
        { 'x-sidecar-token': h8Tok },
        undefined,
        h8Srv,
      );
      const afterPdataDigest = snapshotTreeDigest(h8PluginDataDir);
      h8ZeroMutOk = beforePdataDigest === afterPdataDigest
        && fs.readdirSync(h8PluginDataDir).length === 0
        && h8NetHits === 0;
    } finally {
      rmDirSafe(h8PluginDataDir);
    }
    const afterStatusDigest = snapshotTreeDigest(ws);

    // H9: Inner-folder .omagy tracking when parent project ("Travels") has no root .omagy and child ("Travels/Summer trip/.omagy") does
    const travelsWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-travels-'));
    let innerSnapOk = false;
    try {
      const summerTrip = path.join(travelsWs, 'Summer trip');
      fs.mkdirSync(path.join(summerTrip, '.omagy', 'state'), { recursive: true });
      fs.mkdirSync(path.join(summerTrip, '.omagy', 'ultragoal'), { recursive: true });
      fs.mkdirSync(path.join(summerTrip, '.omagy', 'artifacts', 'research'), { recursive: true });
      fs.mkdirSync(path.join(summerTrip, '.omagy', 'artifacts', 'loft', 'trip-ui'), { recursive: true });
      fs.writeFileSync(path.join(summerTrip, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'ultragoal', iteration: 1, updated_at: new Date().toISOString(),
      }));
      fs.writeFileSync(path.join(summerTrip, '.omagy', 'ultragoal', 'goals.json'), JSON.stringify({
        objective: 'Plan Summer trip itinerary',
        goals: [{ id: 'G1', title: 'Book flights', rigor: 'light', status: 'in_progress', depends_on: [], product_failures: 0 }],
      }));
      fs.writeFileSync(path.join(summerTrip, '.omagy', 'artifacts', 'research', 'flights.md'), [
        '# Flight Route Analysis',
        '- **Lens**: `implementation`',
        'Claim 1 [VERIFIED]',
        '**Verdict: PASS**',
      ].join('\n'));
      fs.writeFileSync(path.join(summerTrip, '.omagy', 'artifacts', 'loft', 'trip-ui', 'index.html'), '<!DOCTYPE html><title>Trip UI</title><body>Trip</body>');
      const tSnap = buildHudSnapshot([pathToFileURL(travelsWs).href]);
      const innerArtifact = resolveSafeArtifactFile(travelsWs, 'Summer trip/.omagy/artifacts/loft/trip-ui/index.html');
      const innerBlocked = resolveSafeArtifactFile(travelsWs, 'Summer trip/.omagy/artifacts/loft/../../../state/autopilot-state.json');
      innerSnapOk = Array.isArray(tSnap.trackedScopes) && tSnap.trackedScopes.some((sc) => sc.scope === 'Summer trip')
        && tSnap.modes.length === 1 && tSnap.modes[0].scope === 'Summer trip' && tSnap.modes[0].session === 'Summer trip/shared'
        && tSnap.ultragoal?.scope === 'Summer trip' && tSnap.ultragoal?.counts?.inProgress === 1
        && tSnap.research?.length === 1 && tSnap.research[0].scope === 'Summer trip' && tSnap.research[0].evalIntegrityVerdict === 'PASS'
        && tSnap.loft?.length === 1 && tSnap.loft[0].relPath === 'Summer trip/.omagy/artifacts/loft/trip-ui/index.html'
        && Boolean(innerArtifact && innerArtifact.mime.includes('text/html'))
        && innerBlocked === null;
    } finally {
      rmDirSafe(travelsWs);
    }

    // H13: SSE GET /api/events auth (401 vs 200 standalone, X-Sidecar-Token / X-Omagy-Token / ?token=),
    // debounced .omagy + omagy_wiki live push, duplicate-digest suppression, flat/pre-.omagy watch fallback,
    // socket/server cleanup (getActiveSseClientCount() === 0), and zero-mutation guarantee.
    const sseWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-sse-'));
    const preOmagyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-pre-'));
    let h13Ok = false;
    try {
      fs.mkdirSync(path.join(sseWs, '.omagy', 'state'), { recursive: true });
      fs.mkdirSync(path.join(sseWs, 'omagy_wiki'), { recursive: true });
      const initialApJson = JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'ralplan', iteration: 1, updated_at: new Date(baseNowMs - 60000).toISOString(),
      });
      fs.writeFileSync(path.join(sseWs, '.omagy', 'state', 'autopilot-state.json'), initialApJson);
      fs.writeFileSync(path.join(sseWs, 'omagy_wiki', 'index.md'), '- [[intro]] — Intro\n');
      fs.writeFileSync(path.join(sseWs, 'omagy_wiki', 'intro.md'), '---\ntitle: Intro\ncategory: architecture\ntags: [core]\n---\nInitial body.\n');

      const sseSrv = createHudServer('sse-tok', { workspaceRoot: sseWs, debounceMs: 35, sseHeartbeatMs: 70 });
      const savedUiTok = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
      delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
      const sseDefaultSrv = createHudServer(undefined, { workspaceRoot: sseWs, debounceMs: 35, sseHeartbeatMs: 200 });
      if (savedUiTok === undefined) delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
      else process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = savedUiTok;
      const sseFlatPreSrv = createHudServer('sse-tok', { workspaceRoot: preOmagyWs, debounceMs: 35, sseHeartbeatMs: 200, forceFlatWatch: true });

      try {
        const unauthSse = await invokeHttp('GET', '/api/events', {}, undefined, sseSrv);
        const badTokSse = await invokeHttp('GET', '/api/events?token=wrong', {}, undefined, sseSrv);

        const defClient = openSseClient('/api/events', {}, sseDefaultSrv);
        const defFrame1 = await defClient.waitForFrame(1);
        await defClient.closeAndWait();

        const beforeSseRoDigest = snapshotTreeDigest(sseWs);
        const omagyHdrClient = openSseClient('/api/events', { 'X-Omagy-Token': 'sse-tok' }, sseSrv);
        const omagyFrame1 = await omagyHdrClient.waitForFrame(1);
        const kaCount = await omagyHdrClient.waitForKeepalive();
        await omagyHdrClient.closeAndWait();
        const afterSseRoDigest = snapshotTreeDigest(sseWs);

        const sseWsUrl = pathToFileURL(sseWs).href;
        const liveClient = openSseClient(
          `/api/events?token=sse-tok&workspaces=${encodeURIComponent(JSON.stringify([sseWsUrl]))}`,
          { 'X-Sidecar-Token': 'sse-tok' },
          sseSrv,
        );
        const frame1 = await liveClient.waitForFrame(1);
        const activeWhileConnected = sseSrv.getActiveSseClientCount();
        // Rewrite identical JSON first (unchanged digest must not emit a duplicate snapshot frame), then mutate phase.
        fs.writeFileSync(path.join(sseWs, '.omagy', 'state', 'autopilot-state.json'), initialApJson);
        fs.writeFileSync(path.join(sseWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
          mode: 'autopilot', active: true, current_phase: 'code-review', iteration: 2, updated_at: new Date(baseNowMs - 30000).toISOString(),
        }));
        const frame2 = await liveClient.waitForFrame(2);
        fs.writeFileSync(path.join(sseWs, 'omagy_wiki', 'live-note.md'), '---\ntitle: Live Note\ncategory: pattern\ntags: [sse]\n---\nLive wiki push.\n');
        const frame3 = await liveClient.waitForFrame(3);
        await liveClient.closeAndWait();

        // Flat-watcher fallback + pre-.omagy creation watch
        const flatClient = openSseClient('/api/events', { 'X-Sidecar-Token': 'sse-tok' }, sseFlatPreSrv);
        const preFrame1 = await flatClient.waitForFrame(1);
        fs.mkdirSync(path.join(preOmagyWs, '.omagy', 'state'), { recursive: true });
        fs.writeFileSync(path.join(preOmagyWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
          mode: 'autopilot', active: true, current_phase: 'planning', iteration: 1, updated_at: new Date(baseNowMs - 20000).toISOString(),
        }));
        const preFrame2 = await flatClient.waitForFrame(2);
        fs.writeFileSync(path.join(preOmagyWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
          mode: 'autopilot', active: true, current_phase: 'executing', iteration: 2, updated_at: new Date(baseNowMs - 10000).toISOString(),
        }));
        const preFrame3 = await flatClient.waitForFrame(3);
        await flatClient.closeAndWait();

        // Server close event cleanup check
        const srvCloseClient = openSseClient('/api/events', { 'X-Sidecar-Token': 'sse-tok' }, sseSrv);
        await srvCloseClient.waitForFrame(1);
        const activeBeforeSrvClose = sseSrv.getActiveSseClientCount();
        sseSrv.emit('close');
        const activeAfterSrvClose = sseSrv.getActiveSseClientCount();

        h13Ok = unauthSse.status === 401
          && badTokSse.status === 401
          && defClient.status === 200
          && String(defClient.headers['content-type'] || '').includes('text/event-stream')
          && Boolean(defFrame1 && typeof defFrame1.digest === 'string' && defFrame1.digest.length === 64)
          && omagyHdrClient.status === 200
          && Boolean(omagyFrame1 && omagyFrame1.statusLine.includes('autopilot:ralplan'))
          && kaCount >= 1
          && beforeSseRoDigest === afterSseRoDigest
          && activeWhileConnected === 1
          && frame1.digest !== frame2.digest
          && frame2.statusLine.includes('autopilot:code-review')
          && frame2.digest !== frame3.digest
          && frame3.wiki.entries.some((e) => e.slug === 'live-note')
          && activeBeforeSrvClose === 1
          && activeAfterSrvClose === 0
          && sseSrv.getActiveSseClientCount() === 0
          && sseDefaultSrv.getActiveSseClientCount() === 0
          && preFrame1.modes.length === 0
          && preFrame2.modes.length === 1 && preFrame2.modes[0].phase === 'planning'
          && preFrame3.modes.length === 1 && preFrame3.modes[0].phase === 'executing'
          && sseFlatPreSrv.getActiveSseClientCount() === 0;
      } finally {
        sseSrv.emit('close');
        sseDefaultSrv.emit('close');
        sseFlatPreSrv.emit('close');
      }
    } finally {
      rmDirSafe(sseWs);
      rmDirSafe(preOmagyWs);
    }

    // H14 & H15: Expanded redacted /api/artifact containment, hostile probes, and enriched snapshot Drawer inventory
    const artWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-art-'));
    let h14Ok = false;
    let h15Ok = false;
    try {
      const secretTokSample = FAKE_GHP;
      fs.mkdirSync(path.join(artWs, '.omagy', 'state'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'specs', 'autoresearch-bench'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'artifacts', 'visual-ralph', 'card'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'variant-a'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'artifacts', 'research'), { recursive: true });
      fs.mkdirSync(path.join(artWs, '.omagy', 'artifacts', 'ideas'), { recursive: true });
      fs.mkdirSync(path.join(artWs, 'packages', 'web', '.omagy', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(artWs, 'omagy_wiki'), { recursive: true });
      fs.mkdirSync(path.join(artWs, 'outside'), { recursive: true });
      fs.writeFileSync(path.join(artWs, 'outside', 'secret.md'), 'outside file\n');

      fs.writeFileSync(path.join(artWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot',
        active: true,
        current_phase: 'ultragoal',
        updated_at: new Date(baseNowMs - 10000).toISOString(),
        state: {
          deep_interview: {
            slug: 'demo',
            profile: 'standard',
            type: 'brownfield',
            current_ambiguity: 0.05,
            threshold: 0.2,
            rounds: [{ round: 1, target: 'scope', label: '[from-user]', question: 'Q?', answer: 'A', ambiguity_after: 0.05 }],
          },
        },
      }));
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'visual-ralph', 'card', 'notes.md'), `# Visual Notes\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'plans', 'prd-demo.md'), `# Demo PRD\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'specs', 'deep-interview-demo.md'), `# Demo Spec\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'specs', 'autoresearch-bench', 'result.json'), JSON.stringify({ launchReady: true }));
      fs.writeFileSync(path.join(artWs, '.omagy', 'specs', 'autoresearch-bench', 'report.md'), `# Autoresearch Report\nClaim [VERIFIED] ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'handoff-latest.md'), `# Session Handoff\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'ask-claude-demo.md'), `# Advisor Reply\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'ideas', 'idea-one.md'), `# Idea One\nToken ${secretTokSample}\n`);
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'index.html'), '<!DOCTYPE html><title>Demo Loft</title><script type="module" src="./logic.mjs"></script>');
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'variant-a', 'index.html'), '<!DOCTYPE html><title>Variant A</title><body>A</body>');
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'logic.mjs'), 'export const answer = 42;\n');
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'arena-verdict.md'), `# Arena Verdict\nWinner: variant-a (${secretTokSample})\n`);
      fs.writeFileSync(path.join(artWs, 'packages', 'web', '.omagy', 'plans', 'inner.md'), `# Inner Web Plan\nToken ${secretTokSample}\n`);
      // Disallowed .html files inside otherwise-allowed directories + symlink escape
      fs.writeFileSync(path.join(artWs, '.omagy', 'plans', 'evil.html'), '<script>alert(1)</script>');
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'research', 'evil.html'), '<script>alert(1)</script>');
      fs.writeFileSync(path.join(artWs, '.omagy', 'artifacts', 'loft', 'demo', 'evil.html'), '<script>alert(1)</script>');
      fs.symlinkSync(path.join(artWs, 'outside', 'secret.md'), path.join(artWs, '.omagy', 'plans', 'symlink-outside.md'));
      // 4,500-char Wiki body fixture for H15
      fs.writeFileSync(path.join(artWs, 'omagy_wiki', 'index.md'), '- [[deep-page]] — Deep Page — reference — hud\n');
      fs.writeFileSync(
        path.join(artWs, 'omagy_wiki', 'deep-page.md'),
        `---\ntitle: Deep Page\ncategory: reference\ntags: [hud]\n---\nSee [[target-slug]].\n\n${'W'.repeat(4500)}\n`,
      );

      const artSrv = createHudServer('art-secret', { workspaceRoot: artWs, runner: mockRunner });
      const artWsUrl = pathToFileURL(artWs).href;
      const getArt = (rel, hdrs = { 'x-omagy-token': 'art-secret' }) => invokeHttp(
        'GET',
        `/api/artifact?workspace=${encodeURIComponent(artWsUrl)}&rel=${encodeURIComponent(rel)}`,
        hdrs,
        undefined,
        artSrv,
      );

      // Compute digest excluding symlink entry by checking file-only snapshotTreeDigest
      const beforeArtDigest = snapshotTreeDigest(artWs);
      const rShort = await getArt('visual-ralph/card/notes.md');
      const rPlan = await getArt('.omagy/plans/prd-demo.md');
      const rSpec = await getArt('.omagy/specs/deep-interview-demo.md');
      const rAutoRep = await getArt('.omagy/specs/autoresearch-bench/report.md');
      const rHandoff = await getArt('.omagy/artifacts/handoff-latest.md');
      const rAsk = await getArt('.omagy/artifacts/ask-claude-demo.md');
      const rVariantA = await getArt('.omagy/artifacts/loft/demo/variant-a/index.html');
      const rLogicMjs = await getArt('.omagy/artifacts/loft/demo/logic.mjs');
      const rVerdictMd = await getArt('.omagy/artifacts/loft/demo/arena-verdict.md');
      const rInnerPlan = await getArt('packages/web/.omagy/plans/inner.md');

      const hostileProbes = [
        '/etc/passwd',
        '/.omagy/plans/prd-demo.md',
        '../../etc/passwd',
        'visual-ralph/../../plugin.json',
        '..\\..\\plugin.json',
        '.omagy\\plans\\prd-demo.md',
        'C:\\Windows\\win.ini',
        '.omagy/plans/symlink-outside.md',
        '.omagy/plans/evil.html',
        '.omagy/artifacts/research/evil.html',
        '.omagy/artifacts/loft/demo/evil.html',
        '.omagy/state/autopilot-state.json',
      ];
      let allHostileBlocked = true;
      for (const badRel of hostileProbes) {
        const directRes = resolveSafeArtifactFile(artWs, badRel);
        const httpRes = await getArt(badRel);
        if (directRes !== null || httpRes.status !== 404) {
          allHostileBlocked = false;
          break;
        }
      }
      const encodedDotsRes = await invokeHttp(
        'GET',
        `/api/artifact?workspace=${encodeURIComponent(artWsUrl)}&rel=visual-ralph/%2e%2e/%2e%2e/outside/secret.md`,
        { 'x-sidecar-token': 'art-secret' },
        undefined,
        artSrv,
      );
      const afterArtDigest = snapshotTreeDigest(artWs);

      const mdResponses = [rShort, rPlan, rSpec, rAutoRep, rHandoff, rAsk, rVerdictMd, rInnerPlan];
      const allMdRedactedAndSafe = mdResponses.every((r) => (
        r.status === 200
        && r.headers['Content-Type'] === 'text/plain; charset=utf-8'
        && r.headers['X-Content-Type-Options'] === 'nosniff'
        && r.headers['Content-Security-Policy'] === "sandbox; default-src 'none'; style-src 'unsafe-inline'"
        && r.text.includes('[REDACTED_TOKEN]')
        && !r.text.includes(secretTokSample)
      ));

      h14Ok = allMdRedactedAndSafe
        && rVariantA.status === 200
        && rVariantA.headers['Content-Type'] === 'text/html; charset=utf-8'
        && rVariantA.headers['Content-Security-Policy'] === "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
        && rLogicMjs.status === 200
        && rLogicMjs.headers['Content-Type'] === 'text/plain; charset=utf-8'
        && rLogicMjs.headers['X-Content-Type-Options'] === 'nosniff'
        && rLogicMjs.text.includes('export const answer = 42;')
        && allHostileBlocked
        && encodedDotsRes.status === 404
        && beforeArtDigest === afterArtDigest;

      const artSnap1 = buildHudSnapshot([artWsUrl], baseNowMs);
      const artSnap2 = buildHudSnapshot([artWsUrl], baseNowMs + 100);
      const artSkillEntry = artSnap1.catalog?.skills?.find((s) => s.name === 'skill');
      h15Ok = typeof artSnap1.digest === 'string'
        && /^[0-9a-f]{64}$/.test(artSnap1.digest)
        && computeSnapshotDigest(artSnap1) === artSnap1.digest
        && artSnap1.digest === artSnap2.digest
        && Boolean(artSkillEntry && artSkillEntry.flags.includes('init') && artSkillEntry.flags.includes('validate'))
        && artSnap1.wiki?.entries?.length === 1
        && artSnap1.wiki.entries[0].body.length > 4000
        && artSnap1.wiki.entries[0].body.length <= 16384
        && artSnap1.artifacts?.plans?.some((p) => p.file === '.omagy/plans/prd-demo.md')
        && artSnap1.artifacts?.plans?.some((p) => p.file === 'packages/web/.omagy/plans/inner.md')
        && artSnap1.artifacts?.specs?.some((s) => s.file === '.omagy/specs/deep-interview-demo.md')
        && artSnap1.artifacts?.specs?.some((s) => s.file === '.omagy/specs/autoresearch-bench/report.md')
        && artSnap1.artifacts?.handoffs?.some((h) => h.file === '.omagy/artifacts/handoff-latest.md' && Boolean(h.updatedAt))
        && artSnap1.artifacts?.ideas?.some((i) => i.file === '.omagy/artifacts/ideas/idea-one.md')
        && artSnap1.artifacts?.asks?.some((a) => a.file === '.omagy/artifacts/ask-claude-demo.md')
        && artSnap1.interview?.specFile === '.omagy/specs/deep-interview-demo.md'
        && artSnap1.interview?.rounds?.[0]?.ambiguity === 0.05
        && artSnap1.benchmarks?.autoresearch?.[0]?.reportFile === '.omagy/specs/autoresearch-bench/report.md'
        && artSnap1.loft?.length === 1
        && artSnap1.loft[0].variants.includes('variant-a/index.html')
        && artSnap1.loft[0].localAssets.includes('./logic.mjs')
        && artSnap1.loft[0].arenaVerdictFile === '.omagy/artifacts/loft/demo/arena-verdict.md';
    } finally {
      rmDirSafe(artWs);
    }

    // H16: Slide-Over Drawer (#artifact-drawer), vm.Script inline syntax check, 3-mode Visual Ralph comparator, Loft srcdoc local-asset/module/theme inlining [W-1], & null-source guard
    const inlineScriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(HUD_HTML);
    let inlineScriptSyntaxOk = false;
    if (inlineScriptMatch) {
      try {
        new vm.Script(inlineScriptMatch[1], { filename: 'hud-inline.js' });
        inlineScriptSyntaxOk = true;
      } catch { /* fail open: syntax error surfaced via inlineScriptSyntaxOk === false */ }
    }
    const sampleLoftHtml = [
      '<!DOCTYPE html><html><head><title>Arena</title>',
      '<link rel="stylesheet" href="https://cdn.example.invalid/evil.css">',
      '<link rel=stylesheet href=https://cdn.example.invalid/unquoted.css>',
      '<link rel="stylesheet" href="./styles.css">',
      '<script src="https://cdn.example.invalid/evil.js"></script>',
      '<script src=https://cdn.example.invalid/unquoted.js></script>',
      '<script src="  //cdn.example.invalid/proto.js "></script>',
      '</head><body><script type=module src=./app.mjs></script></body></html>',
    ].join('\n');
    const preparedLoft = prepareLoftSrcdoc(
      sampleLoftHtml,
      'variant-a/index.html',
      {
        './styles.css': '.card { color: var(--hud-primary); }',
        './variant-a/styles.css': '.box { border: 1px solid var(--hud-border); } /* </style><script>evil()</script> */',
        './variant-a/app.mjs': "import { computeScore } from '../logic.mjs';\nglobalThis.__loftAnswer = computeScore(21);\n",
        './logic.mjs': 'export function computeScore(x) { return x * 2; }\n',
      },
      '--hud-primary: #60a5fa; --hud-border: #334155;',
    );
    const inlinedModuleMatch = /<script type="module" data-inlined-asset="\.\/variant-a\/app\.mjs">\n([\s\S]*?)\n<\/script>/.exec(preparedLoft);
    let bundledLoftAnswer = null;
    if (inlinedModuleMatch) {
      try {
        delete globalThis.__loftAnswer;
        new Function(inlinedModuleMatch[1])();
        bundledLoftAnswer = globalThis.__loftAnswer;
        delete globalThis.__loftAnswer;
      } catch { /* fail open: bundled module eval check failed */ }
    }
    const h16Ok = inlineScriptSyntaxOk
      && HUD_HTML.includes('id="artifact-drawer"')
      && HUD_HTML.includes('id="artifact-drawer-backdrop"')
      && HUD_HTML.includes('role="dialog"')
      && HUD_HTML.includes('aria-modal="true"')
      && HUD_HTML.includes("event.key === 'Escape'")
      && HUD_HTML.includes('side-by-side')
      && HUD_HTML.includes('split-slider')
      && HUD_HTML.includes('onion-skin')
      && HUD_HTML.includes('type="range" min="0" max="100"')
      && HUD_HTML.includes('sandbox="allow-scripts" referrerpolicy="no-referrer"')
      && HUD_HTML.includes('frame.srcdoc = prepared')
      && HUD_HTML.includes('selectLoftEntry')
      && HUD_HTML.includes('showLoftArenaVerdict')
      && !/allow-same-origin/i.test(HUD_HTML)
      && !/<iframe\b[^>]*\bsrc\s*=/i.test(HUD_HTML)
      && !/<iframe\b[^>]*token=/i.test(HUD_HTML)
      && HUD_HTML.includes('if (!event.source || (event.source !== window.parent && event.source !== window.top && event.source !== window)) return;')
      && !preparedLoft.includes('cdn.example.invalid')
      && preparedLoft.includes('data-inlined-asset="./variant-a/styles.css"')
      && preparedLoft.includes('<\\/style><script>evil()')
      && preparedLoft.includes("default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:")
      && preparedLoft.includes('id="omagy-hud-theme-vars"')
      && preparedLoft.includes('--hud-primary: #60a5fa;')
      && !/\bimport\s+\{\s*computeScore\s*\}/.test(preparedLoft)
      && bundledLoftAnswer === 42;

    // H17: Digest-diffed live SSE reactivity, workspace-change reconnect, 15s poll fallback, stateful DOM & Wiki focus preservation, & surfaced telemetry
    const h17Ok = HUD_HTML.includes("new EventSource('/api/events?'")
      && HUD_HTML.includes('connectEventStream()')
      && HUD_HTML.includes('activeEventSource.close()')
      && !HUD_HTML.includes('setInterval(loadSnapshot, 4000)')
      && HUD_HTML.includes('setInterval(loadSnapshot, 15000)')
      && HUD_HTML.includes('data.digest === lastSnapshotDigest')
      && HUD_HTML.includes('function captureUiState()')
      && HUD_HTML.includes('function restoreUiState(state)')
      && HUD_HTML.includes('function renderWikiContentOnly(data)')
      && HUD_HTML.includes('id="wiki-explorer-results"')
      && HUD_HTML.indexOf('id="artifact-drawer"') > HUD_HTML.indexOf('id="view-wiki"')
      && HUD_HTML.includes('data-hud-key="ug-ledger"')
      && HUD_HTML.includes('Recent Ledger Events')
      && HUD_HTML.includes('data-hud-key="iv-rounds"')
      && HUD_HTML.includes('Open Spec')
      && HUD_HTML.includes('Hyperplan Distillation')
      && HUD_HTML.includes('data-hud-key="ov-artifacts"')
      && HUD_HTML.includes('Checkpoints (')
      && HUD_HTML.includes('/hud --handoff')
      && HUD_HTML.includes('Cancel Mode');

    // H18: .toString()-shared composer helpers, XSS-safe Markdown Wiki explorer, customization://oh-my-agy, light/dark CSS tokens, & >=12px floor
    const cmdAddFlags = buildSkillCommandWithFlags('/ralplan', ['--light', '--interactive']);
    const cmdSwapFlags = buildSkillCommandWithFlags('/ralplan --light Scope HUD', ['--deliberate'], ['--light', '--deliberate']);
    const cmdSubcmd = buildSkillCommandWithFlags('/skill list', ['validate'], ['list', 'init', 'validate']);
    const saSnippetPro = buildSubagentInvokeSnippet('executor', 'pro', 'Implement G4');
    const saSnippetInherit = buildSubagentInvokeSnippet('explore', 'inherit', 'Map exports');
    const saSnippetCodex = buildSubagentInvokeSnippet('architect', 'pro', '/analyze auth', 'codex');
    const hostileMd = [
      '# Architecture Note',
      '',
      'Cross-link to [[target-slug]] and [[overview-doc|Overview Doc]] with [Settings](customization://oh-my-agy) and [Bad](javascript:alert(1)).',
      '',
      '<img src=x onerror=alert(1)><script>evil()</script>',
      '',
      '```js',
      'const literal = "[[inside-fence]]";',
      '```',
      '',
      '| Col A | Col B |',
      '| --- | --- |',
      '| `[[inside-code]]` | **bold** |',
    ].join('\n');
    const renderedMd = renderSafeMarkdown(hostileMd);
    const h18Ok = cmdAddFlags === '/ralplan --light --interactive'
      && cmdSwapFlags === '/ralplan --deliberate Scope HUD'
      && cmdSubcmd === '/skill validate'
      && saSnippetPro.includes('invoke_subagent(')
      && saSnippetPro.includes('TypeName: "executor"')
      && saSnippetPro.includes('Model: "pro"')
      && saSnippetInherit.includes('Model: "inherit"')
      && saSnippetCodex === 'Use spawn_agent (agent_type: "architect") to: $analyze auth'
      && HUD_HTML.includes(buildSkillCommandWithFlags.toString())
      && HUD_HTML.includes(buildSubagentInvokeSnippet.toString())
      && HUD_HTML.includes(renderSafeMarkdown.toString())
      && renderedMd.includes('<h1 class="md-h1">Architecture Note</h1>')
      && renderedMd.includes('data-wiki-slug="target-slug"')
      && renderedMd.includes('onclick="navigateToWikiSlug(this.dataset.wikiSlug)"')
      && !/onclick="[^"]*\$\{/.test(HUD_HTML)
      && renderedMd.includes('data-wiki-slug="overview-doc"')
      && !renderedMd.includes('data-wiki-slug="inside-fence"')
      && !renderedMd.includes('data-wiki-slug="inside-code"')
      && renderedMd.includes('href="customization://oh-my-agy"')
      && !renderedMd.includes('href="javascript:')
      && renderedMd.includes('&lt;img src=x onerror=alert(1)&gt;')
      && !/<img\b/i.test(renderedMd)
      && !/<script\b/i.test(renderedMd)
      && renderedMd.includes('<table class="hud-table md-table">')
      && !HUD_HTML.includes('Plugin Settings')
      && !HUD_HTML.includes('plugin://')
      && HUD_HTML.includes('@media (prefers-color-scheme: light)')
      && HUD_HTML.includes('var(--background,')
      && HUD_HTML.includes('var(--foreground,')
      && !/https?:\/\//i.test(HUD_HTML)
      && !/font-size\s*:\s*(?:[0-9]|1[01])(?:\.[0-9]+)?px\b/i.test(HUD_HTML);

    // H19: Guard against opaque Antigravity --accent collision on blue pills/badges/buttons across all 5 tabs
    const h19Ok = !/var\(--accent\b/.test(HUD_HTML)
      && !HUD_HTML.includes('--hud-accent')
      && HUD_HTML.includes('--hud-primary-tint')
      && HUD_HTML.includes('--hud-primary-ink')
      && HUD_HTML.includes('color-mix(in srgb,')
      && HUD_HTML.includes('id="refresh-btn" type="button" class="action-btn"')
      && HUD_HTML.includes('class="tab-bar"')
      && HUD_HTML.includes('-webkit-appearance: none;')
      && HUD_HTML.includes('.chip-btn code,');

    // H20: Workbench UX polish — clean header, folder/scope labels, single current mode, 5-item ledger, wide un-crushed Markdown + YAML frontmatter, 2-tab Reviews/Research, 10-item collapsible artifacts, collapsible boxed Working Agreements, & no Wiki search input
    const frontmatterMd = [
      '---',
      'title: Deep Interview Spec',
      'slug: hud-polish',
      'profile: standard',
      '---',
      '',
      '# Spec Heading',
      '',
      '1. First item',
      '- Top bullet',
      '  - Nested bullet',
      '2. Second item',
      '',
      '| Flag | Rule |',
      '| --- | --- |',
      '| `--a|--b` | A \\| B |',
    ].join('\n');
    const renderedFmMd = renderSafeMarkdown(frontmatterMd);
    const modePickLive = selectCurrentMode([
      { mode: 'ultragoal', active: true, stale: false, phase: 'executing', updatedMs: 200 },
      { mode: 'autopilot', active: true, stale: false, phase: 'ultragoal', updatedMs: 100 },
    ]);
    const modePickIdle = selectCurrentMode([
      { mode: 'ultragoal', active: false, stale: false, phase: 'complete', updatedMs: 100 },
      { mode: 'autopilot', active: false, stale: false, phase: 'complete', updatedMs: 300 },
    ]);
    const agCardHtml = formatAgreementCard({
      text: '- [v1] [by:human] Keep `hooks/` dependency-free — 2026-11-02',
      author: 'human',
      expired: false,
    }, 0);
    const h20Ok = !HUD_HTML.includes('1-5 &middot; / &middot; Esc')
      && !HUD_HTML.includes('id="wiki-search-input"')
      && !HUD_HTML.includes('Tracked .omagy scopes:')
      && HUD_HTML.includes('function formatWorkspaceName(')
      && HUD_HTML.includes('function formatScopeLabel(')
      && HUD_HTML.includes('function selectCurrentMode(')
      && HUD_HTML.includes('setOverviewReviewTab')
      && HUD_HTML.includes('data-hud-key="wiki-agreements"')
      && HUD_HTML.includes('agreement-box')
      && HUD_HTML.includes('ledger-item')
      && HUD_HTML.includes('table-layout: auto')
      && HUD_HTML.includes('width: min(100vw, 780px)')
      && formatWorkspaceName('/opt/projects/oh-my-agy/') === 'oh-my-agy'
      && formatScopeLabel('.') === 'workspace'
      && formatScopeLabel('packages/web-ui') === 'web-ui'
      && modePickLive.current?.mode === 'autopilot'
      && modePickIdle.current === null
      && modePickIdle.lastCompleted?.mode === 'autopilot'
      && agCardHtml.includes('v1')
      && agCardHtml.includes('<code class="md-inline-code">hooks/</code>')
      && agCardHtml.includes('2026-11-02')
      && !agCardHtml.includes('[by:human]')
      && renderedFmMd.includes('class="md-frontmatter"')
      && renderedFmMd.includes('hud-polish')
      && !renderedFmMd.includes('<hr class="md-hr" />')
      && renderedFmMd.includes('class="md-subitem"')
      && renderedFmMd.includes('<td><code class="md-inline-code">--a|--b</code></td><td>A | B</td>')
      && renderedFmMd.includes('<ol class="md-list" start="2">');

    // H21: Animated Workflow Step Pipeline, Sticky Nav, Neutral Theme & Interactive 2D SVG Wiki Mind-Map
    const wfParsedRalplan = parseWorkflowStageLabel('$ralplan (Planner -> Architect -> Critic)');
    const wfParsedPlain = parseWorkflowStageLabel('$deep-interview');
    const apStages = ['$deep-interview', '$ralplan', '$ultragoal', '$code-review'];
    const wfStateIdle = resolveWorkflowStageState(apStages, 'ultragoal', false);
    const wfStateMid = resolveWorkflowStageState(apStages, 'ultragoal', true);
    const wfStateEnd = resolveWorkflowStageState(apStages, 'code-review', true);
    const perfStages = ['Contract & protected_paths', 'Baseline (5x Median)', 'Optimize (1 Patch / Hypothesis)', 'Evaluate & Checkpoint', 'Eval-Integrity Audit'];
    const wfPerfOpt = resolveWorkflowStageState(perfStages, 'hillclimb', true);
    const wfPerfEval = resolveWorkflowStageState(perfStages, 'evaluating', true);
    const arStages = ['Fidelity & protected_paths Gate', 'Research Loop (Tier A-E Harvest)', 'Validator / Architect Audit', 'Completion Artifact (completion.json)'];
    const wfArVal = resolveWorkflowStageState(arStages, 'validating', true);
    const uqaStages = ['Plan Matrix (9 Classes)', 'Baseline Verification', 'Adversarial E2E', 'Diagnose & Fix', 'Cleanup & Report'];
    const wfUqaFix = resolveWorkflowStageState(uqaStages, 'fix', true);
    const mmSampleEntries = [
      { slug: 'arch', title: 'Architecture', category: 'architecture', tags: ['core'], links: ['hud', 'hooks', 'arch', 'missing-page'] },
      { slug: 'hud', title: 'HUD Sidecar', category: 'architecture', tags: ['ui'], links: ['arch', 'tests'] },
      { slug: 'hooks', title: 'Hooks Runtime', category: 'reference', tags: ['cli'], links: ['tests'] },
      { slug: 'tests', title: 'Selftest Suite', category: 'pattern', tags: ['qa'], links: [] },
    ];
    const mmGraphAll = buildWikiMindMapGraph(mmSampleEntries, 'All');
    const mmGraphRepeat = buildWikiMindMapGraph(mmSampleEntries, 'All');
    const mmGraphArch = buildWikiMindMapGraph(mmSampleEntries, 'architecture');
    const archHudEdge = mmGraphAll.edges.find((e) => (e.source === 'arch' && e.target === 'hud') || (e.source === 'hud' && e.target === 'arch'));
    const mmFocusHud = buildWikiFocusMindMap(mmSampleEntries, 'hud');
    const h21Ok = wfParsedRalplan.title === '$ralplan'
      && wfParsedRalplan.sub === 'Planner \u00b7 Architect \u00b7 Critic'
      && wfParsedPlain.title === '$deep-interview'
      && wfParsedPlain.sub === ''
      && wfStateIdle.activeIndex === -1
      && JSON.stringify(wfStateIdle.states) === JSON.stringify(['idle', 'idle', 'idle', 'idle'])
      && JSON.stringify(wfStateIdle.arrowStates) === JSON.stringify(['idle', 'idle', 'idle'])
      && wfStateMid.activeIndex === 2
      && JSON.stringify(wfStateMid.states) === JSON.stringify(['done', 'done', 'current', 'upcoming'])
      && JSON.stringify(wfStateMid.arrowStates) === JSON.stringify(['done', 'done', 'active'])
      && wfStateEnd.activeIndex === 3
      && JSON.stringify(wfStateEnd.states) === JSON.stringify(['done', 'done', 'done', 'current'])
      && JSON.stringify(wfStateEnd.arrowStates) === JSON.stringify(['done', 'done', 'active'])
      && wfPerfOpt.activeIndex === 2
      && wfPerfEval.activeIndex === 3
      && wfArVal.activeIndex === 2
      && wfUqaFix.activeIndex === 3
      && mmGraphAll.nodes.length === 4
      && mmGraphAll.edges.length === 4
      && mmGraphAll.groups.length === 3
      && mmGraphAll.groups[0]?.category === 'architecture'
      && mmGraphAll.nodes.every((nd, idx) => nd.rowIndex === idx)
      && mmGraphAll.edges.every((e) => Number.isInteger(e.span) && e.span >= 1)
      && Boolean(archHudEdge && archHudEdge.bidirectional === true)
      && JSON.stringify(mmGraphAll.nodes) === JSON.stringify(mmGraphRepeat.nodes)
      && mmGraphArch.nodes.filter((n) => n.inFilter).length === 2
      && mmGraphArch.nodes.filter((n) => !n.inFilter).length === 2
      && mmFocusHud.centerSlug === 'hud'
      && mmFocusHud.incomingCount === 1
      && mmFocusHud.outgoingCount === 2
      && mmFocusHud.mutualCount === 1
      && mmFocusHud.incoming.length === 1
      && mmFocusHud.outgoing.length === 2
      && HUD_HTML.includes(parseWorkflowStageLabel.toString())
      && HUD_HTML.includes(resolveWorkflowStageState.toString())
      && HUD_HTML.includes(buildWikiMindMapGraph.toString())
      && HUD_HTML.includes(buildWikiFocusMindMap.toString())
      && HUD_HTML.includes('class="wf-pipeline"')
      && /\.wf-pipeline\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;/s.test(HUD_HTML)
      && HUD_HTML.includes('data-wf-pipeline=')
      && HUD_HTML.includes('class="wf-arrow-svg"')
      && HUD_HTML.includes('id="wiki-mindmap-svg"')
      && HUD_HTML.includes('class="wiki-atlas-layout"')
      && HUD_HTML.includes('id="main-tab-bar"')
      && /#main-tab-bar\s*\{[^}]*position:\s*sticky;/s.test(HUD_HTML)
      && HUD_HTML.includes('scroll-padding-top:')
      && !HUD_HTML.includes('body::before')
      && !HUD_HTML.includes('radial-gradient(')
      && HUD_HTML.includes('class="wiki-mode-switch"')
      && HUD_HTML.includes('id="wiki-list-wrap"')
      && HUD_HTML.includes("if (wikiViewMode === 'list')")
      && HUD_HTML.includes('setWikiViewMode(this.dataset.wikiMode)');

    // H22: Hallmark tactile motion, sliding tab pills, asymmetric drawer/button physics, GPU scaleX bars, delayed skeleton, & search highlight
    const h22Ok = HUD_HTML.includes('--ease-out:')
      && HUD_HTML.includes('--ease-in:')
      && HUD_HTML.includes('--ease-in-out:')
      && HUD_HTML.includes('--dur-press:')
      && HUD_HTML.includes('--dur-micro:')
      && HUD_HTML.includes('--dur-short:')
      && HUD_HTML.includes('--dur-long:')
      && HUD_HTML.includes('--hud-scrim:')
      && HUD_HTML.includes('--hud-shadow-drawer:')
      && !/transition:\s*width\b/i.test(HUD_HTML)
      && HUD_HTML.includes('scaleX(var(--bar-scale, 0))')
      && HUD_HTML.includes('class="tab-pill-indicator"')
      && HUD_HTML.includes('function syncSlidingTabPill(')
      && HUD_HTML.includes('data-sliding-tabs="main"')
      && HUD_HTML.includes('data-sliding-tabs="ov-rev"')
      && HUD_HTML.includes('id="skill-category-filter"')
      && HUD_HTML.includes('id="subagent-lane-filter"')
      && HUD_HTML.includes('data-sliding-tabs="wiki-mode"')
      && HUD_HTML.includes("classList.add('pane-enter')")
      && HUD_HTML.includes(':active:not(:disabled)')
      && HUD_HTML.includes('function setButtonFeedback(')
      && HUD_HTML.includes('class="btn-check-path"')
      && HUD_HTML.includes('id="hud-main-shell"')
      && HUD_HTML.includes('function setMainShellInert(')
      && HUD_HTML.includes("classList.add('is-closing')")
      && HUD_HTML.includes('class="md-skeleton"')
      && renderedMd.includes('onclick="copyMdCodeBlock(this)"')
      && HUD_HTML.includes('window.copyMdCodeBlock =')
      && HUD_HTML.includes('id="wiki-doc-pane"')
      && HUD_HTML.includes('wiki-path-flash')
      && HUD_HTML.includes('details.animate(')
      && HUD_HTML.includes(highlightMatch.toString())
      && highlightMatch('<img onerror=1> Deep-Research', 'deep') === '&lt;img onerror=1&gt; <mark class="hud-mark">Deep</mark>-Research'
      && HUD_HTML.includes('class="hud-mark"')
      && HUD_HTML.includes('id="skills-match-count"')
      && HUD_HTML.includes('id="subagents-match-count"');

    // H23: Workbench V2.1 Snapshot Telemetry (Workspaces, Evidence Artifacts, Wiki Search, DESIGN.md, Forensics, Notifications, Checkpoints, H15 Digest)
    const wbWs = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-wb1-'));
    const wbWs2 = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-wb2-'));
    let h23Ok = false;
    try {
      const wbSecretTok = FAKE_GHP;
      fs.mkdirSync(path.join(wbWs, '.omagy', 'evidence'), { recursive: true });
      fs.mkdirSync(path.join(wbWs, '.omagy', 'ultragoal'), { recursive: true });
      fs.mkdirSync(path.join(wbWs, '.omagy', 'state'), { recursive: true });
      fs.mkdirSync(path.join(wbWs, '.omagy', 'logs'), { recursive: true });
      fs.mkdirSync(path.join(wbWs, 'omagy_wiki'), { recursive: true });
      fs.writeFileSync(path.join(wbWs, '.omagy', 'evidence', 'goal-G1.json'), JSON.stringify({ goal: 'G1', token: wbSecretTok }));
      fs.writeFileSync(path.join(wbWs, '.omagy', 'ultragoal', 'brief.md'), '# Ultragoal Brief\nDone criteria\n');
      fs.writeFileSync(path.join(wbWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({ mode: 'autopilot', active: false, current_phase: 'complete' }));
      fs.writeFileSync(path.join(wbWs, '.omagy', 'notifications.json'), JSON.stringify({
        slack: { enabled: true, webhookUrl: FAKE_XOXB },
        discord: { enabled: false },
        webhook: { enabled: true, url: 'internal-hook' },
      }));
      fs.writeFileSync(
        path.join(wbWs, 'DESIGN.md'),
        [
          '---',
          'colors:',
          '  background: "#ffffff"',
          '  textPrimary: "#111827"',
          'typography:',
          '  body: "14px"',
          'spacing:',
          '  md: "16px"',
          'shapes:',
          '  radiusMd: "8px"',
          '---',
          '',
          '# Design System',
          '',
          '## Overview',
          'Workbench',
          '',
          '## Colors',
          '- background `#ffffff`, textPrimary `#111827`',
          '',
          '## Typography',
          '- body 14px',
          '',
          '## Layout',
          'Grid',
          '',
          '## Elevation & Depth',
          'Shadow',
          '',
          '## Shapes',
          '- radiusMd 8px',
          '',
          '## Components',
          'Card',
          '',
          '## Do\'s and Don\'ts',
          'Do test',
          '',
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(wbWs, '.omagy', 'logs', 'session-1.jsonl'),
        [
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'run tests' }),
          JSON.stringify({ type: 'TOOL_RESULT', status: 'ERROR', toolName: 'bash', content: 'Command exited with code 1' }),
        ].join('\n') + '\n',
      );
      fs.writeFileSync(path.join(wbWs, 'omagy_wiki', 'index.md'), '- [[arch]] — Architecture Hub — architecture — core\n');
      fs.writeFileSync(path.join(wbWs, 'omagy_wiki', 'arch.md'), '---\ntitle: Architecture Hub\ncategory: architecture\ntags: [core]\n---\n\n## Overview\nSidecar hub architecture details.\n');
      fs.writeFileSync(path.join(wbWs, 'omagy_wiki', 'log.md'), '# Wiki Log\n\n- 2026-11-12 [[arch]] Added architecture hub\n');

      const vettedSel = resolveWorkspaceRoots([wbWs, wbWs2], '', wbWs2);
      const unvettedSel = resolveWorkspaceRoots([wbWs, wbWs2], '', os.tmpdir());
      const evArt = resolveSafeArtifactFile(wbWs, '.omagy/evidence/goal-G1.json');
      const briefArt = resolveSafeArtifactFile(wbWs, '.omagy/ultragoal/brief.md');
      const blockedStateArt = resolveSafeArtifactFile(wbWs, '.omagy/state/autopilot-state.json');

      const wbSrv = createHudServer('wb-secret', { workspaceRoot: wbWs, runner: mockRunner });
      const wbWsUrl = pathToFileURL(wbWs).href;
      const beforeWbDigest = snapshotTreeDigest(wbWs);
      const unauthWikiSearch = await invokeHttp('GET', `/api/wiki-search?workspace=${encodeURIComponent(wbWsUrl)}&q=architecture`, {}, undefined, wbSrv);
      const authWikiSearch = await invokeHttp('GET', `/api/wiki-search?workspace=${encodeURIComponent(wbWsUrl)}&q=architecture`, { 'x-sidecar-token': 'wb-secret' }, undefined, wbSrv);
      const evArtHttp = await invokeHttp('GET', `/api/artifact?workspace=${encodeURIComponent(wbWsUrl)}&rel=${encodeURIComponent('.omagy/evidence/goal-G1.json')}`, { 'x-sidecar-token': 'wb-secret' }, undefined, wbSrv);
      const afterWbDigest = snapshotTreeDigest(wbWs);

      const wbSnap1 = buildHudSnapshot([wbWs], baseNowMs);
      const wbSnap2 = buildHudSnapshot([wbWs], baseNowMs + 100);
      fs.appendFileSync(
        path.join(wbWs, '.omagy', 'logs', 'session-1.jsonl'),
        JSON.stringify({ type: 'TOOL_RESULT', status: 'ERROR', toolName: 'bash', content: 'Command exited with code 2' }) + '\n',
      );
      const wbSnap3 = buildHudSnapshot([wbWs], baseNowMs + 200);
      const wikiSearchJson = authWikiSearch.json || {};
      const wsReal1 = canonicalizePath(wbWs);
      const wsReal2 = canonicalizePath(wbWs2);
      h23Ok = vettedSel.primaryRoot === wsReal2
        && unvettedSel.primaryRoot === wsReal1
        && Boolean(evArt && briefArt)
        && blockedStateArt === null
        && unauthWikiSearch.status === 401
        && authWikiSearch.status === 200
        && Array.isArray(wikiSearchJson.results)
        && wikiSearchJson.results.some((r) => r.slug === 'arch')
        && evArtHttp.status === 200
        && evArtHttp.text.includes('[REDACTED_TOKEN]')
        && !evArtHttp.text.includes(wbSecretTok)
        && beforeWbDigest === afterWbDigest
        && typeof wbSnap1.digest === 'string'
        && wbSnap1.digest === wbSnap2.digest
        && wbSnap1.designSystem?.exists === true
        && wbSnap1.designSystem?.ok === true
        && wbSnap1.designSystem.contrastChecks.some((c) => c.pass)
        && wbSnap1.forensics?.available === true
        && wbSnap1.forensics?.totalSteps >= 2
        && wbSnap1.forensics?.failedToolCalls >= 1
        && wbSnap3.forensics?.totalSteps === wbSnap1.forensics.totalSteps + 1
        && wbSnap3.forensics?.failedToolCalls >= 2
        && wbSnap1.notifications?.slack === true
        && wbSnap1.notifications?.discord === false
        && wbSnap1.notifications?.webhook === true
        && wbSnap1.notifications?.webhookUrl === undefined
        && !JSON.stringify(wbSnap1.notifications).includes('xoxb-')
        && wbSnap1.checkpoints === undefined
        && wbSnap1.wikiLog?.length === 1
        && wbSnap1.wikiLog[0].slug === 'arch';
    } finally {
      rmDirSafe(wbWs);
      rmDirSafe(wbWs2);
    }

    // H24: Workbench Pure Helpers (DAG waves, Backlinks, Fence-stripped TOC, Command Palette) & CSS/HTML Contracts
    const dagWaves = buildTaskDagWaves([
      { id: 'T1', subject: 'Schema' },
      { id: 'T2', subject: 'API', dependsOn: ['T1'] },
      { id: 'T3', subject: 'UI', dependsOn: ['T2'] },
    ]);
    const cycleWaves = buildTaskDagWaves([
      { id: 'A', dependsOn: ['B'] },
      { id: 'B', dependsOn: ['A'] },
    ]);
    const backlinksMap = buildBacklinksIndex([
      { slug: 'a', links: ['b'], body: '```md\n[[c]]\n```\nSee [[b]]' },
      { slug: 'b', links: ['b', 'c'], body: 'Self [[b]] and [[c]]' },
      { slug: 'c', links: [], body: '' },
    ]);
    const tocList = extractMarkdownToc('---\ntitle: Demo\n---\n```md\n## Ignored Fence Heading\n```\n## Heading [[arch|Architecture]]\n### Sub Details\n');
    const sdoMdHtml = renderSafeMarkdown('<Purpose>\nRun end-to-end.\n</Purpose>');
    const resolvedSkillAutopilot = resolveSafeSkillDoc(PLUGIN_ROOT, 'autopilot');
    const resolvedSkillRefDoctor = resolveSafeSkillDoc(PLUGIN_ROOT, 'doctor', 'references/notifications.md');
    const blockedSkillTrav1 = resolveSafeSkillDoc(PLUGIN_ROOT, '../plugin.json');
    const blockedSkillTrav2 = resolveSafeSkillDoc(PLUGIN_ROOT, 'autopilot', '../../README.md');
    const blockedSkillTrav3 = resolveSafeSkillDoc(PLUGIN_ROOT, 'doctor', 'references/../../plugin.json');
    const paletteItems = buildCommandPaletteItems(snap);
    const paletteCats = new Set(paletteItems.map((it) => it.category));
    const h24Ok = dagWaves.length === 3
      && dagWaves[0][0].id === 'T1'
      && dagWaves[1][0].id === 'T2'
      && dagWaves[2][0].id === 'T3'
      && cycleWaves.length === 1
      && cycleWaves[0].every((n) => n._cycle === true)
      && JSON.stringify(backlinksMap.b) === JSON.stringify(['a'])
      && JSON.stringify(backlinksMap.c) === JSON.stringify(['b'])
      && tocList.length === 2
      && tocList[0].level === 2 && tocList[0].text === 'Heading Architecture' && tocList[0].index === 0
      && tocList[1].level === 3 && tocList[1].text === 'Sub Details' && tocList[1].index === 1
      && sdoMdHtml.includes('<h3 class="md-h3">Purpose</h3>')
      && sdoMdHtml.includes('<p class="md-p">Run end-to-end.</p>')
      && !sdoMdHtml.includes('&lt;Purpose&gt;')
      && !sdoMdHtml.includes('&lt;/Purpose&gt;')
      && Boolean(resolvedSkillAutopilot && resolvedSkillAutopilot.relPath === 'skills/autopilot/SKILL.md')
      && Boolean(resolvedSkillRefDoctor && resolvedSkillRefDoctor.relPath === 'skills/doctor/references/notifications.md')
      && blockedSkillTrav1 === null
      && blockedSkillTrav2 === null
      && blockedSkillTrav3 === null
      && unauthSkillDocRes.status === 401
      && defaultTokSkillDocRes.status === 401
      && validSkillDocRes.status === 200
      && validSkillDocRes.headers['Content-Type'] === 'text/plain; charset=utf-8'
      && validSkillDocRes.headers['X-Content-Type-Options'] === 'nosniff'
      && validSkillDocRes.headers['Content-Security-Policy'] === "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      && validSkillDocRes.text.includes('# Autopilot')
      && validSkillRefRes.status === 200
      && validSkillRefRes.text.includes('#')
      && hostileSkillDocRes.status === 404
      && hostileSkillRefRes.status === 404
      && Boolean(doctorSkill && doctorSkill.file === 'skills/doctor/SKILL.md' && Array.isArray(doctorSkill.references) && doctorSkill.references.includes('references/notifications.md'))
      && HUD_HTML.includes('openSkillMarkdownDrawer(')
      && paletteCats.has('views')
      && paletteCats.has('skills')
      && paletteCats.has('subagents')
      && paletteCats.has('artifacts')
      && paletteCats.has('wiki')
      && HUD_HTML.indexOf('id="cmd-palette"') > HUD_HTML.indexOf('id="artifact-drawer"')
      && HUD_HTML.includes('id="wiki-query-box"')
      && HUD_HTML.includes('--wiki-cat-architecture:')
      && HUD_HTML.includes('.wf-arrow-idle')
      && HUD_HTML.includes('id="handoff-btn"')
      && HUD_HTML.includes('const matchesScope =')
      && HUD_HTML.includes('class="hud-top-bar"')
      && HUD_HTML.includes('id="workspace-select-wrap"')
      && HUD_HTML.includes('.hud-select {')
      && HUD_HTML.includes('class="status-cell-actions"');

    // H25: Desktop-exclusive HUD daemon, Host loopback guard, 0o600 registry, SessionStart reuse, RFC 6455 WS & Claude/Codex dispatch
    let h25Ok = false;
    const h25Ws = path.join(ws, 'h25-desktop');
    let h25DaemonPid = 0;
    let h25DesktopSrv = null;
    let h25MockWsSrv = null;
    const canBindLoopback = await probeLoopbackBindable();
    if (!canBindLoopback) sandboxLoopbackSkipped = true;
    try {
      fs.mkdirSync(h25Ws, { recursive: true });
      fs.mkdirSync(path.join(h25Ws, '.omagy'), { recursive: true });
      const h25OutsideWs = path.join(ws, 'h25-outside');
      fs.mkdirSync(path.join(h25OutsideWs, '.omagy'), { recursive: true });
      const dPort1 = computeDesktopHudPort(h25Ws, { channel: 'daemon' });
      const dPort2 = computeDesktopHudPort(h25Ws, { channel: 'daemon' });
      const lPort = computeDesktopHudPort(h25Ws, { channel: 'launch' });
      const regFile = desktopHudRegistryFile(h25Ws);

      const prevClaudeEnv = process.env.CLAUDE_PROJECT_DIR;
      const prevCodexEnv = process.env.CODEX_DESKTOP;
      let defaultHostSnap = null;
      let defaultHostSync = null;
      let defaultHostAsync = null;
      try {
        process.env.CLAUDE_PROJECT_DIR = h25Ws;
        process.env.CODEX_DESKTOP = '1';
        defaultHostSnap = buildHudSnapshot([h25Ws]);
        defaultHostSync = dispatchHudAction({ mode: 'active-chat', prompt: 'hello default', conversationId: 'conv-default-9999' }, { runner: () => 'ok' });
        defaultHostAsync = await dispatchHudActionAsync({ mode: 'active-chat', prompt: 'hello default async', conversationId: 'conv-default-9999' }, { runner: () => 'ok' });
      } finally {
        if (prevClaudeEnv === undefined) delete process.env.CLAUDE_PROJECT_DIR;
        else process.env.CLAUDE_PROJECT_DIR = prevClaudeEnv;
        if (prevCodexEnv === undefined) delete process.env.CODEX_DESKTOP;
        else process.env.CODEX_DESKTOP = prevCodexEnv;
      }

      const claudeLaunchWs = path.join(ws, 'h25-launch');
      fs.mkdirSync(path.join(claudeLaunchWs, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(claudeLaunchWs, '.claude', 'launch.json'), JSON.stringify({
        version: '0.0.1',
        configurations: [{ name: 'oh-my-agy-hud', runtimeExecutable: 'sh', runtimeArgs: ['run.sh', 'desktop-serve'], port: computeDesktopHudPort(claudeLaunchWs, { channel: 'launch' }) }],
      }), 'utf8');
      const dLaunchSkip = await ensureDesktopHudDaemon({ host: 'claude', workspace: claudeLaunchWs, pluginRoot: PLUGIN_ROOT, env: { ...process.env, OMAGY_RUNTIME_DIR: rtDir } });

      const claudeClip = await dispatchHudActionAsync({ mode: 'active-chat', prompt: 'sync desktop', host: 'claude' }, { clipboardRunner: () => {} });
      const claudeClipFail = await dispatchHudActionAsync(
        { mode: 'active-chat', prompt: '/tmp/path/keep check', host: 'claude' },
        { clipboardRunner: () => { throw new Error('clipboard_disabled'); } },
      );
      let claudeExecArgs = null;
      const claudeSub = await dispatchHudActionAsync(
        { mode: 'subagent-standalone', agent: 'explore', model: 'flash', prompt: '--scan src', host: 'claude' },
        { asyncRunner: async (cmd, args) => { claudeExecArgs = [cmd, ...args]; return { pid: 101 }; } },
      );
      const codexSsrfBlocked = await dispatchHudActionAsync(
        { mode: 'new-chat', prompt: 'ssrf', wsUrl: 'ws://example.com:4500/' },
        { host: 'codex', workspaceRoot: h25Ws },
      );
      let codexExecArgs = null;
      const codexSub = await dispatchHudActionAsync(
        { mode: 'subagent-standalone', agent: 'executor', prompt: '/doctor fix build' },
        { host: 'codex', workspaceRoot: h25Ws, asyncRunner: async (cmd, args) => { codexExecArgs = [cmd, ...args]; return { pid: 202 }; } },
      );
      let codexReadExecArgs = null;
      const codexReadSub = await dispatchHudActionAsync(
        { mode: 'subagent-standalone', agent: 'architect', prompt: 'review design' },
        { host: 'codex', workspaceRoot: h25Ws, asyncRunner: async (cmd, args) => { codexReadExecArgs = [cmd, ...args]; return { pid: 203 }; } },
      );

      const h25PureOk = dPort1 === dPort2 && dPort1 >= 47800 && dPort1 <= 48799
        && lPort >= 48800 && lPort <= 49799
        && regFile.startsWith(path.resolve(rtDir))
        && defaultHostSnap?.host === 'antigravity'
        && defaultHostSync?.modeUsed === 'active-chat'
        && defaultHostAsync?.modeUsed === 'active-chat'
        && dLaunchSkip.mode === 'launch-json' && dLaunchSkip.started === false
        && claudeClip.ok === true && claudeClip.modeUsed === 'clipboard-handoff' && claudeClip.clipboardPrompt === 'sync desktop' && claudeClip.copiedToClipboard === true
        && claudeClipFail.ok === true && claudeClipFail.copiedToClipboard === false && claudeClipFail.clipboardPrompt === '/tmp/path/keep check' && !claudeClipFail.message.includes('Copied prompt')
        && claudeSub.ok === true && claudeExecArgs?.[0] === 'claude' && claudeExecArgs.includes('--agent') && claudeExecArgs.includes('explore') && claudeExecArgs.includes('--') && claudeExecArgs.at(-1) === '--scan src'
        && codexSsrfBlocked.ok === false && codexSsrfBlocked.status === 403 && codexSsrfBlocked.error === 'non_loopback_ws_url_refused'
        && codexSub.ok === true && codexExecArgs?.[0] === 'codex' && codexExecArgs?.[1] === 'exec'
        && codexExecArgs.includes('--sandbox') && codexExecArgs[codexExecArgs.indexOf('--sandbox') + 1] === 'workspace-write'
        && codexExecArgs.includes('--') && codexExecArgs.at(-1).includes('$doctor fix build')
        && codexReadSub.ok === true && codexReadExecArgs.includes('--sandbox') && codexReadExecArgs[codexReadExecArgs.indexOf('--sandbox') + 1] === 'read-only';

      let h25LoopbackOk = true;
      if (canBindLoopback) {
        const dDaemon1 = await ensureDesktopHudDaemon({ host: 'codex', workspace: h25Ws, pluginRoot: PLUGIN_ROOT, env: { ...process.env, CODEX_DESKTOP: '1', OMAGY_RUNTIME_DIR: rtDir } });
        const daemonHasReg = Boolean(dDaemon1 && dDaemon1.ok !== false && !dDaemon1.error && dDaemon1.registryFile && fs.existsSync(dDaemon1.registryFile));
        if (!daemonHasReg) {
          h25LoopbackOk = false;
        } else {
          const regData = readJson(dDaemon1.registryFile) || {};
          h25DaemonPid = Number(regData.pid || 0);
          const regMode = fs.statSync(dDaemon1.registryFile).mode & 0o777;
          const dDaemon2 = await ensureDesktopHudDaemon({ host: 'codex', workspace: h25Ws, pluginRoot: PLUGIN_ROOT, env: { ...process.env, CODEX_DESKTOP: '1', OMAGY_RUNTIME_DIR: rtDir } });
          const h25EnsureOut = JSON.parse(execFileSync(
            process.execPath,
            [HUD_MAIN_PATH, 'desktop-ensure', '--host', 'codex', '--workspace', h25Ws],
            { env: { ...process.env, OMAGY_RUNTIME_DIR: rtDir }, encoding: 'utf8', timeout: 15000 },
          ));
          if (h25DaemonPid > 0) {
            try { process.kill(h25DaemonPid, 'SIGTERM'); h25DaemonPid = 0; } catch { /* fail open: daemon already exited */ }
          }

          h25DesktopSrv = await startDesktopHudServer({ workspace: h25Ws, host: 'codex', port: 0, registry: path.join(rtDir, 'h25-srv.json'), clipboardRunner: () => {} });
          const h25Req = (reqPath, headers = {}, method = 'GET', reqBody = '') => new Promise((resolve, reject) => {
            const req = http.request({ host: BIND_HOST, port: h25DesktopSrv.port, path: reqPath, method, headers }, (res) => {
              const chunks = [];
              res.on('data', (c) => chunks.push(c));
              res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
            });
            req.on('error', reject);
            if (reqBody) req.write(reqBody);
            req.end();
          });
          const h25Evil = await h25Req('/', { Host: `evil.example:${h25DesktopSrv.port}` });
          const h25Curl = await h25Req('/', { Accept: '*/*', 'User-Agent': 'curl/8.6.0' });
          const h25SpoofNoSecFetch = await h25Req('/', { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 Chrome/130.0' });
          const h25Iframe = await h25Req('/', { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 Chrome/130.0', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' });
          const h25Good = await h25Req('/', {
            Accept: 'text/html',
            'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Dest': 'document',
          });
          const rawSetCookie = h25Good.headers['set-cookie']?.[0] || '';
          const sessCookiePair = rawSetCookie.split(';')[0] || '';
          const h25CookieGet = await h25Req('/api/status', { [COOKIE_HDR]: sessCookiePair });
          const h25QueryTokGet = await h25Req(`/api/status?token=${h25DesktopSrv.token}`);
          const h25QueryTokPost = await h25Req(
            `/api/dispatch?token=${h25DesktopSrv.token}`,
            { 'Content-Type': 'application/json' },
            'POST',
            JSON.stringify({ mode: 'new-chat', prompt: 'query tok' }),
          );
          const h25BadOriginPost = await h25Req(
            '/api/dispatch',
            { 'Content-Type': 'application/json', 'X-Sidecar-Token': h25DesktopSrv.token, Origin: 'http://evil.example' },
            'POST',
            JSON.stringify({ mode: 'new-chat', prompt: 'evil origin' }),
          );
          const h25CookiePost = await h25Req(
            '/api/dispatch',
            {
              'Content-Type': 'application/json',
              [COOKIE_HDR]: sessCookiePair,
              Origin: `http://127.0.0.1:${h25DesktopSrv.port}`,
              'Sec-Fetch-Site': 'same-origin',
            },
            'POST',
            JSON.stringify({ mode: 'new-chat', prompt: '/doctor --setup', wsUrl: 'ws://127.0.0.1:9/' }),
          );
          const h25CookieJson = JSON.parse(h25CookiePost.body || '{}');
          const h25ClampedStatus = await h25Req(
            `/api/status?workspaces=${encodeURIComponent(h25OutsideWs)}`,
            { 'X-Sidecar-Token': h25DesktopSrv.token },
          );
          const h25ClampedSnap = JSON.parse(h25ClampedStatus.body || '{}');

          // Test live SSE shutdown without hanging (closeAllSseClients + close)
          const h25SseRes = await new Promise((resolve, reject) => {
            const req = http.request({
              host: BIND_HOST,
              port: h25DesktopSrv.port,
              path: '/api/events',
              headers: { 'X-Sidecar-Token': h25DesktopSrv.token },
            }, (res) => resolve({ req, res }));
            req.on('error', reject);
            req.end();
          });
          const sseActiveBefore = h25DesktopSrv.server.getActiveSseClientCount();
          h25DesktopSrv.server.closeAllSseClients();
          h25SseRes.req.destroy();
          const sseActiveAfter = h25DesktopSrv.server.getActiveSseClientCount();
          // Test rate limiting at end of HTTP suite
          let rateLimitedStatus = 0;
          for (let i = 0; i < 22; i += 1) {
            const rr = await h25Req('/api/dispatch', { 'Content-Type': 'application/json', 'X-Sidecar-Token': h25DesktopSrv.token }, 'POST', '{}');
            if (rr.status === 429) { rateLimitedStatus = rr.status; break; }
          }

          const wsRpcSeq = [];
          const makeServerWs = (obj) => {
            const body = Buffer.from(JSON.stringify(obj), 'utf8');
            const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, (body.length >> 8) & 0xff, body.length & 0xff]);
            return Buffer.concat([head, body]);
          };
          h25MockWsSrv = net.createServer((sock) => {
            let upgraded = false;
            let rx = Buffer.alloc(0);
            sock.on('data', (chunk) => {
              rx = Buffer.concat([rx, chunk]);
              if (!upgraded) {
                const idx = rx.indexOf('\r\n\r\n');
                if (idx < 0) return;
                const headTxt = rx.subarray(0, idx).toString('utf8');
                rx = rx.subarray(idx + 4);
                const wsK = /sec-websocket-key:\s*([^\r\n]+)/i.exec(headTxt)?.[1]?.trim() || '';
                const acc = crypto.createHash('sha1').update(`${wsK}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
                sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
                upgraded = true;
              }
              while (rx.length >= 6) {
                const op = rx[0] & 0x0f;
                const masked = Boolean(rx[1] & 0x80);
                let len = rx[1] & 0x7f;
                let off = 2;
                if (len === 126) { if (rx.length < 4) return; len = rx.readUInt16BE(2); off = 4; }
                const mOff = off;
                if (masked) off += 4;
                if (rx.length < off + len) return;
                const data = Buffer.from(rx.subarray(off, off + len));
                if (masked) for (let i = 0; i < len; i += 1) data[i] ^= rx[mOff + (i & 3)];
                rx = rx.subarray(off + len);
                if (op === 0x8) { sock.end(); return; }
                if (op !== 0x1) continue;
                const rpc = JSON.parse(data.toString('utf8'));
                wsRpcSeq.push(rpc.method);
                if (rpc.method === 'initialize') sock.write(makeServerWs({ jsonrpc: '2.0', id: rpc.id, result: { ok: true } }));
                else if (rpc.method === 'thread/start') sock.write(makeServerWs({ jsonrpc: '2.0', id: rpc.id, result: { thread: { id: 'thr-h25' } } }));
                else if (rpc.method === 'turn/start') sock.write(makeServerWs({ jsonrpc: '2.0', id: rpc.id, result: { turn: { id: 'trn-h25' }, echoInput: rpc.params?.input } }));
              }
            });
          });
          await new Promise((r) => h25MockWsSrv.listen(0, BIND_HOST, r));
          const wsPort = h25MockWsSrv.address().port;
          const codexWsOk = await dispatchHudActionAsync(
            { mode: 'new-chat', prompt: 'run codex turn', wsUrl: `ws://127.0.0.1:${wsPort}/` },
            { host: 'codex', workspaceRoot: h25Ws },
          );

          h25LoopbackOk = dDaemon1.started === true && (process.platform === 'win32' || regMode === 0o600)
            && !dDaemon1.url.includes('token') && !dDaemon1.message.includes('token')
            && dDaemon2.reused === true && dDaemon2.port === dDaemon1.port
            && h25EnsureOut.ok === true && h25EnsureOut.reused === true && h25EnsureOut.port === dDaemon1.port && h25EnsureOut.url === dDaemon1.url && !h25EnsureOut.url.includes('token')
            && h25Evil.status === 403 && !h25Evil.body.includes(h25DesktopSrv.token)
            && h25Curl.status === 200 && !h25Curl.body.includes('<meta name="omagy-hud-token"') && !h25Curl.body.includes(h25DesktopSrv.token) && !h25Curl.headers['set-cookie']
            && h25SpoofNoSecFetch.status === 200 && !h25SpoofNoSecFetch.headers['set-cookie'] && !h25SpoofNoSecFetch.body.includes(h25DesktopSrv.token)
            && h25Iframe.status === 403 && !h25Iframe.body.includes(h25DesktopSrv.token)
            && h25Good.status === 200 && !h25Good.body.includes('<meta name="omagy-hud-token"') && !h25Good.body.includes(h25DesktopSrv.token)
            && rawSetCookie.includes('HttpOnly') && rawSetCookie.includes('SameSite=Strict')
            && !h25Good.body.includes('Plugin Settings')
            && !h25Good.body.includes('Shadow Checkpoints')
            && h25Good.body.includes('<html lang="en" data-host="codex">')
            && h25Good.body.includes('--hud-bg: var(--background, #212121)')
            && h25CookieGet.status === 200
            && h25QueryTokGet.status === 401
            && h25QueryTokPost.status === 401
            && h25BadOriginPost.status === 403
            && h25CookiePost.status === 200 && h25CookieJson.modeUsed === 'clipboard-handoff' && h25CookieJson.clipboardPrompt === '$doctor --setup'
            && h25ClampedSnap?.workspace && canonicalizePath(h25ClampedSnap.workspace) === canonicalizePath(h25Ws)
            && sseActiveBefore === 1 && sseActiveAfter === 0
            && rateLimitedStatus === 429
            && codexWsOk.ok === true && codexWsOk.threadId === 'thr-h25' && codexWsOk.turnId === 'trn-h25'
            && JSON.stringify(wsRpcSeq) === JSON.stringify(['initialize', 'initialized', 'thread/start', 'turn/start']);
        }
      }

      h25Ok = h25PureOk && h25LoopbackOk;
    } finally {
      if (h25DaemonPid > 0) { try { process.kill(h25DaemonPid, 'SIGTERM'); } catch { /* fail open: daemon stopped */ } }
      if (h25DesktopSrv?.server) {
        try {
          h25DesktopSrv.server.closeAllSseClients?.();
          h25DesktopSrv.server.close();
          h25DesktopSrv.server.closeAllConnections?.();
        } catch { /* fail open: server already closed */ }
      }
      if (h25MockWsSrv) { try { h25MockWsSrv.close(); } catch { /* fail open: mock WS server already closed */ } }
    }

    // H26: SSE client cap/eviction, /preload.js + live-theme/visibility client hooks, multi-root .omagy priority & cross-root artifact, and $autopilot ralplan hydration
    let h26Ok = false;
    const h26Base = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h26-'));
    const h26EmptyWs = path.join(h26Base, 'h26-empty');
    const h26StateWs = path.join(h26Base, 'h26-state');
    const h26OtherWs = path.join(h26Base, 'h26-other');
    fs.mkdirSync(h26EmptyWs, { recursive: true });
    fs.mkdirSync(path.join(h26StateWs, '.omagy', 'state'), { recursive: true });
    fs.mkdirSync(path.join(h26StateWs, '.omagy', 'plans'), { recursive: true });
    fs.mkdirSync(path.join(h26OtherWs, '.omagy', 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(h26OtherWs, '.omagy', 'artifacts', 'alt-note.txt'), 'alt-root-artifact', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'prd-h26.md'), '# H26 PRD\n', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'test-spec-h26.md'), '# H26 Test Spec\n', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'ralplan-review-h26.md'), '# Review\n- Architect: CLEAR\n- Critic: APPROVE\n', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'ralplan-review-older.md'), '# Old Review\n- Architect: BLOCK\n- Critic: REJECT\n', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'hyperplan-distillation-h26.md'), '# Hyperplan\nSURVIVES\n', 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'plans', 'ralplan-receipt-h26.json'), JSON.stringify({
      architect_verdict: 'CLEAR',
      critic_verdict: 'APPROVE',
      iteration: 3,
    }), 'utf8');
    fs.writeFileSync(path.join(h26StateWs, '.omagy', 'state', 'autopilot-state.json'), JSON.stringify({
      mode: 'autopilot',
      active: false,
      current_phase: 'complete',
      iteration: 1,
      updated_at: new Date().toISOString(),
      state: {
        ralplan: {
          iteration: 3,
          prd_path: '.omagy/plans/prd-h26.md',
          test_spec_path: '.omagy/plans/test-spec-h26.md',
          review_path: '.omagy/plans/ralplan-review-h26.md',
          receipt_path: '.omagy/plans/ralplan-receipt-h26.json',
        },
        handoff_artifacts: {
          ralplan: {
            verdict: 'APPROVE',
            receipt_path: '.omagy/plans/ralplan-receipt-h26.json',
          },
        },
      },
    }), 'utf8');

    const h26Srv = createHudServer('h26-tok', { maxSseClients: 2, workspaceRoot: h26EmptyWs });
    const h26Reqs = [];
    try {
      let h26HttpOk = true;
      if (canBindLoopback) {
        await new Promise((resolve) => h26Srv.listen(0, BIND_HOST, resolve));
        const h26Port = h26Srv.address().port;
        const h26Get = (reqPath, headers = {}) => new Promise((resolve, reject) => {
          const req = http.request({ host: BIND_HOST, port: h26Port, path: reqPath, method: 'GET', headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
          });
          req.on('error', reject);
          req.end();
        });
        const openH26Sse = () => new Promise((resolve, reject) => {
          let ended = false;
          const req = http.get({ host: BIND_HOST, port: h26Port, path: '/api/events', headers: { 'X-Sidecar-Token': 'h26-tok' } }, (res) => {
            res.on('end', () => { ended = true; });
            res.on('close', () => { ended = true; });
            res.once('data', () => resolve({ req, res, isEnded: () => ended }));
          });
          req.on('error', () => { ended = true; });
          h26Reqs.push(req);
          setTimeout(() => reject(new Error('H26 SSE open timeout')), 3000).unref();
        });

        const sse1 = await openH26Sse();
        const sse2 = await openH26Sse();
        const sse3 = await openH26Sse();
        for (let i = 0; i < 40 && !sse1.isEnded(); i += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const sse1Evicted = sse1.isEnded();
        const activeAfter3 = h26Srv.getActiveSseClientCount();
        const h26StatusWhileSse = await h26Get('/api/status', { 'X-Sidecar-Token': 'h26-tok' });
        const h26PreloadRes = await h26Get('/preload.js');
        const h26ArtRes = await h26Get(
          `/api/artifact?workspaces=${encodeURIComponent(`${h26StateWs},${h26OtherWs}`)}&rel=${encodeURIComponent('.omagy/artifacts/alt-note.txt')}`,
          { 'X-Sidecar-Token': 'h26-tok' },
        );
        h26HttpOk = sse1Evicted === true
          && activeAfter3 === 2
          && h26StatusWhileSse.status === 200
          && h26PreloadRes.status === 200
          && String(h26PreloadRes.headers['content-type'] || '').includes('application/javascript')
          && h26PreloadRes.headers['x-content-type-options'] === 'nosniff'
          && h26ArtRes.status === 200
          && h26ArtRes.body === 'alt-root-artifact';
      }

      const h26Roots = resolveWorkspaceRoots([h26EmptyWs, h26StateWs]);
      const h26Snap = buildHudSnapshot([h26EmptyWs, h26StateWs], Date.now());
      const h26Rp = h26Snap.reviews?.ralplan;
      const scriptMatch = /<script>([\s\S]*?)<\/script>\s*<\/body>/i.exec(HUD_HTML);
      let clientScriptValid = false;
      if (scriptMatch) {
        try {
          new Function(scriptMatch[1]);
          clientScriptValid = true;
        } catch { /* fail open: syntax error surfaced via clientScriptValid=false */ }
      }

      h26Ok = h26HttpOk
        && HUD_HTML.includes('<script src="/preload.js"></script>')
        && HUD_HTML.includes('visibilitychange')
        && HUD_HTML.includes('AbortController')
        && clientScriptValid === true
        && canonicalizePath(h26Roots.primaryRoot) === canonicalizePath(h26StateWs)
        && h26Rp?.iteration === 3
        && h26Rp?.architectVerdict === 'CLEAR'
        && h26Rp?.criticVerdict === 'APPROVE'
        && h26Rp?.consensusComplete === true
        && Array.isArray(h26Rp?.planningArtifacts)
        && h26Rp.planningArtifacts.includes('.omagy/plans/prd-h26.md')
        && h26Rp.planningArtifacts.includes('.omagy/plans/test-spec-h26.md')
        && h26Rp.planningArtifacts.includes('.omagy/plans/ralplan-review-h26.md')
        && h26Rp.planningArtifacts.includes('.omagy/plans/ralplan-receipt-h26.json')
        && !h26Rp.planningArtifacts.includes('.omagy/plans/ralplan-review-older.md')
        && Array.isArray(h26Rp?.reviewArtifacts)
        && h26Rp.reviewArtifacts.includes('.omagy/plans/ralplan-review-h26.md')
        && h26Rp.reviewArtifacts.includes('.omagy/plans/ralplan-receipt-h26.json')
        && !h26Rp.reviewArtifacts.includes('.omagy/plans/prd-h26.md')
        && !h26Rp.reviewArtifacts.includes('.omagy/plans/test-spec-h26.md')
        && !h26Rp.reviewArtifacts.includes('.omagy/plans/ralplan-review-older.md')
        && h26Snap.artifacts?.plans?.some((p) => p.file === '.omagy/plans/prd-h26.md')
        && h26Snap.artifacts?.plans?.some((p) => p.file === '.omagy/plans/test-spec-h26.md')
        && !h26Snap.artifacts?.plans?.some((p) => p.file.includes('ralplan-review-') || p.file.includes('hyperplan-distillation-'))
        && !HUD_HTML.includes('rpLine + reviewRowsHtml')
        && HUD_HTML.indexOf('${rpLine}') > HUD_HTML.indexOf('Plans, Specs, Handoffs &amp; Artifacts');
    } finally {
      for (const req of h26Reqs) { try { req.destroy(); } catch { /* fail open: SSE client destroyed */ } }
      try {
        h26Srv.closeAllSseClients?.();
        h26Srv.close();
        h26Srv.closeAllConnections?.();
      } catch { /* fail open: H26 server already closed */ }
      rmDirSafe(h26Base);
    }

    // H27: HUD dispatch isolates Codex/legacy-input/foreign-workspace routing, verifies targets without `--`, and unwraps subagents.
    const h27Base = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h27-'));
    const h27PrevRuntime = process.env.OMAGY_RUNTIME_DIR;
    let h27Ok = false;
    let h27Err = '';
    try {
      const h27WsTarget = path.join(h27Base, 'ws-target');
      const h27WsForeign = path.join(h27Base, 'ws-foreign');
      const h27Rt = path.join(h27Base, 'runtime');
      const h27Brain = path.join(h27Base, 'brain');
      fs.mkdirSync(h27WsTarget, { recursive: true });
      fs.mkdirSync(h27WsForeign, { recursive: true });
      fs.mkdirSync(h27Rt, { recursive: true });
      fs.mkdirSync(path.join(h27Brain, 'conv-sub-good'), { recursive: true });
      fs.mkdirSync(path.join(h27Brain, 'conv-root-good'), { recursive: true });

      const nowMs = Date.now();
      const writeRoutingFixture = (id, body, ageMs) => {
        const p = path.join(h27Rt, `${id}.routing.json`);
        fs.writeFileSync(p, JSON.stringify({ at: new Date(nowMs - ageMs).toISOString(), ...body }));
        const dt = new Date(nowMs - ageMs);
        fs.utimesSync(p, dt, dt);
      };
      writeRoutingFixture('conv-sub-good', { host: 'antigravity', workspaces: [h27WsTarget], skills: ['/doctor'] }, 5000);
      writeRoutingFixture('conv-foreign-agy', { host: 'antigravity', workspaces: [h27WsForeign], skills: ['/ralplan'] }, 4000);
      writeRoutingFixture('conv-legacy-input', { lastUserKey: 'input:1183:app-generated', workspaces: [h27WsTarget], skills: ['/doctor'], transcriptPath: null }, 3000);
      writeRoutingFixture('conv-codex-explicit', { host: 'codex', workspaces: [h27WsTarget], skills: ['/doctor'], transcriptPath: null }, 2000);
      writeRoutingFixture('conv-agy-subagent', { host: 'antigravity', isSubagent: true, workspaces: [h27WsTarget], skills: ['/analyze'] }, 1000);

      process.env.OMAGY_RUNTIME_DIR = h27Rt;
      const h27AgySnap = buildHudSnapshot([h27WsTarget], nowMs, '', { host: 'antigravity' });
      const h27CodexSnap = buildHudSnapshot([h27WsTarget], nowMs, '', { host: 'codex' });
      const h27ResolvedId = resolveActiveConversationId(h27WsTarget, '', { host: 'antigravity', runtimeDir: h27Rt, brainDir: h27Brain });
      const h27Cands = resolveActiveConversationCandidates(h27WsTarget, '', { host: 'antigravity', runtimeDir: h27Rt, brainDir: h27Brain });

      const h27Calls = [];
      const h27Runner = (_bin, args) => {
        const subCmdIdx = args[0] === 'agentapi' ? 1 : 0;
        const subArgs = args.slice(subCmdIdx);
        h27Calls.push(subArgs);
        if (subArgs[0] === 'get-conversation-metadata') {
          const targetId = subArgs[1];
          if (targetId === 'conv-foreign-meta') {
            return JSON.stringify({ metadata: { rootConversationId: 'conv-foreign-meta', workspaceUris: [pathToFileURL(h27WsForeign).href] } });
          }
          if (targetId === 'conv-sub-good') {
            return JSON.stringify({ metadata: { rootConversationId: 'conv-root-good', workspaceUris: [pathToFileURL(h27WsTarget).href] } });
          }
          if (targetId === 'conv-root-good') {
            return JSON.stringify({ metadata: { rootConversationId: 'conv-root-good', workspaceUris: [pathToFileURL(h27WsTarget).href] } });
          }
          throw new Error('rpc error: code = NotFound desc = not_found: trajectory not found');
        }
        return 'dispatched-h27';
      };

      const h27Verified = verifyAntigravityTargetConversation({
        candidates: ['conv-codex-stale', 'conv-foreign-meta', 'conv-sub-good'],
        explicitId: 'conv-codex-stale',
        workspaceRoots: [h27WsTarget],
        runner: h27Runner,
      });

      const h27DispatchGood = dispatchHudAction(
        { mode: 'active-chat', prompt: '/doctor', conversationId: 'conv-codex-stale', workspace: h27WsTarget },
        { runner: h27Runner },
      );

      const h27FallbackCalls = [];
      const h27FailRunner = (_bin, args) => {
        const subCmdIdx = args[0] === 'agentapi' ? 1 : 0;
        const subArgs = args.slice(subCmdIdx);
        h27FallbackCalls.push(subArgs);
        if (subArgs[0] === 'get-conversation-metadata') {
          throw new Error('rpc error: code = NotFound desc = not_found: trajectory not found');
        }
        if (subArgs[0] === 'new-conversation') return 'created-new-h27';
        throw new Error(`unexpected_subcmd:${subArgs[0]}`);
      };
      const h27DispatchFallback = dispatchHudAction(
        { mode: 'active-chat', prompt: '/doctor', conversationId: 'conv-codex-stale', workspace: h27WsTarget },
        { runner: h27FailRunner, clipboardRunner: () => {} },
      );

      const metaCallsNoDash = h27Calls
        .filter((a) => a[0] === 'get-conversation-metadata')
        .every((a) => a.length >= 2 && a[1] !== '--');

      const postDispatchIdx = HUD_HTML.indexOf('async function postDispatch');
      const postDispatchSlice = postDispatchIdx >= 0 ? HUD_HTML.slice(postDispatchIdx, postDispatchIdx + 1800) : '';
      const clientWiringOk = HUD_HTML.includes('getHostConversationId')
        && postDispatchSlice.includes('getHostConversationId()')
        && !postDispatchSlice.includes('latestRouting?.conversationId');

      h27Ok = h27AgySnap?.doctor?.latestRouting?.conversationId === 'conv-sub-good'
        && h27CodexSnap?.doctor?.latestRouting?.conversationId === 'conv-codex-explicit'
        && h27ResolvedId === 'conv-sub-good'
        && h27Cands.includes('conv-sub-good')
        && h27Cands.includes('conv-root-good')
        && !h27Cands.includes('conv-codex-explicit')
        && !h27Cands.includes('conv-legacy-input')
        && !h27Cands.includes('conv-foreign-agy')
        && !h27Cands.includes('conv-agy-subagent')
        && h27Verified === 'conv-root-good'
        && metaCallsNoDash
        && h27DispatchGood?.ok === true
        && h27DispatchGood?.modeUsed === 'active-chat'
        && h27DispatchGood?.conversationId === 'conv-root-good'
        && h27DispatchGood?.fallback === false
        && h27DispatchFallback?.ok === true
        && h27DispatchFallback?.modeUsed === 'clipboard-handoff'
        && h27DispatchFallback?.copiedToClipboard === true
        && h27DispatchFallback?.fallback === true
        && h27FallbackCalls.every((a) => a[0] !== 'send-message' && a[0] !== 'new-conversation')
        && clientWiringOk;
    } catch (err) { /* fail open: capture H27 exception as false */
      h27Err = String(err?.message || err);
      h27Ok = false;
    } finally {
      if (h27PrevRuntime === undefined) delete process.env.OMAGY_RUNTIME_DIR;
      else process.env.OMAGY_RUNTIME_DIR = h27PrevRuntime;
      rmDirSafe(h27Base);
    }

    // H28: v0.7.0 LoFT error-bridge, fenceUntrustedContext, string-aware bundler, 11 blueprints, and worktrees snapshot
    const h28Fenced = fenceUntrustedContext('loft_error', 'boom </loft_error> ```hack```', 200);
    const h28TplCode = [
      'const doc = `',
      '// comment inside template',
      "import fakeMod from './nonexistent.mjs';",
      'export const fakeExport = 999;',
      '`;',
      '// export const commentedOut = true;',
      'export function realLoftFn() { return doc.includes("export"); }',
      'export const secondLoftVal = 7;',
    ].join('\n');
    const h28Prepared = prepareLoftSrcdoc(
      '<html><head></head><body><script type="module" src="./entry.mjs"></script></body></html>',
      'index.html',
      {
        './entry.mjs': "import {\n  realLoftFn,\n  secondLoftVal\n} from './dep.mjs';\nglobalThis.__h28Res = realLoftFn() && secondLoftVal === 7;\n",
        './dep.mjs': h28TplCode,
      },
      '',
    );
    const h28ModMatch = /<script type="module" data-inlined-asset="\.\/entry\.mjs">\n([\s\S]*?)\n<\/script>/.exec(h28Prepared);
    let h28ResVal = false;
    if (h28ModMatch) {
      try {
        delete globalThis.__h28Res;
        new Function(h28ModMatch[1])();
        h28ResVal = globalThis.__h28Res === true;
        delete globalThis.__h28Res;
      } catch { /* fail open: capture H28 eval error */ }
    }
    const h28WfIds = (snap.catalog?.workflows || []).map((w) => w.id);
    const h28WtList = Array.isArray(snap.worktrees) ? snap.worktrees : null;
    const h28RepoWt = collectGitWorktrees(PLUGIN_ROOT);
    const h28NoUserLeak = h28RepoWt.every((w) => !/^\/(?:Users|home)\/[^/]+/.test(String(w.path || '')));
    const h28Ok = h28Fenced.startsWith('<loft_error>')
      && !h28Fenced.includes('</loft_error>\n')
      && h28Fenced.includes('&lt;/loft_error&gt;')
      && HUD_HTML.includes('function fenceUntrustedContext(')
      && h28ResVal
      && !h28Prepared.includes('/* unresolved local module ./nonexistent.mjs */')
      && h28Prepared.includes('id="omagy-loft-error-bridge"')
      && h28Prepared.includes('"omagy-loft-error"')
      && HUD_HTML.includes("event.source === loftFrame.contentWindow")
      && HUD_HTML.includes('data-quick-prompt')
      && HUD_HTML.includes('Dispatch Fix')
      && HUD_HTML.includes('Record Winner')
      && h28WfIds.length === 8
      && ['autopilot', 'deep-interview', 'ralplan', 'ultragoal', 'team', 'ultraqa', 'performance-goal', 'autoresearch'].every((id) => h28WfIds.includes(id))
      && ['solo', 'modernize', 'threat-model', 'release', 'ci', 'review-qa'].every((id) => !h28WfIds.includes(id))
      && h28WtList !== null
      && h28NoUserLeak;

    // H29: v0.8.0 crash guards (malformed URL / clientError 400), getCachedWorktrees cache + nogit, team symlink skip + 64 KiB tail log, and readLatestRouting fallback gating
    let h29Ok = false;
    const h29Srv = createHudServer('h29-tok', { workspaceRoot: ws });
    let h29Listening = false;
    try {
      let httpCrashOk = true;
      if (canBindLoopback) {
        await new Promise((resolve) => h29Srv.listen(0, BIND_HOST, resolve));
        h29Listening = true;
        const h29Port = h29Srv.address().port;
        const sendRawHttp = (rawReq) => new Promise((resolve, reject) => {
          const sock = net.connect(h29Port, BIND_HOST);
          const chunks = [];
          sock.setTimeout(2500);
          sock.on('timeout', () => { sock.destroy(); resolve(Buffer.concat(chunks).toString('utf8')); });
          sock.on('connect', () => { sock.write(rawReq); });
          sock.on('data', (c) => chunks.push(c));
          sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          sock.on('error', (err) => {
            if (chunks.length) resolve(Buffer.concat(chunks).toString('utf8'));
            else reject(err);
          });
        });
        const badUrlRes = await sendRawHttp('GET http://[invalid HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        const clientErrRes = await sendRawHttp('BAD_REQ_LINE\r\n\r\n');
        const aliveRes = await new Promise((resolve, reject) => {
          const req = http.request({ host: BIND_HOST, port: h29Port, path: '/preload.js', method: 'GET' }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        });
        httpCrashOk = badUrlRes.includes('400') && badUrlRes.includes('bad_request_url')
          && clientErrRes.includes('400')
          && aliveRes === 200;
      }

      const h29NoGit = path.join(ws, 'h29-nogit');
      fs.mkdirSync(h29NoGit, { recursive: true });
      const h29T0 = Date.now();
      const nogitWt = getCachedWorktrees(h29NoGit, h29T0);
      const gWt1 = getCachedWorktrees(PLUGIN_ROOT, h29T0);
      const gWt2 = getCachedWorktrees(PLUGIN_ROOT, h29T0 + 100);
      const wtCacheOk = Array.isArray(nogitWt) && nogitWt.length === 0 && gWt1 === gWt2 && Array.isArray(gWt1);

      const h29TeamWs = path.join(ws, 'h29-team-sym');
      const h29ExtDir = path.join(ws, 'h29-ext-team');
      fs.mkdirSync(path.join(h29TeamWs, '.omagy', 'state', 'team'), { recursive: true });
      fs.mkdirSync(path.join(h29TeamWs, '.omagy', 'logs'), { recursive: true });
      fs.mkdirSync(h29ExtDir, { recursive: true });
      fs.writeFileSync(path.join(h29ExtDir, 'tasks.json'), JSON.stringify({ team: 'sym-team', tasks: [{ id: '1', status: 'in_progress' }] }), 'utf8');
      try {
        fs.symlinkSync(h29ExtDir, path.join(h29TeamWs, '.omagy', 'state', 'team', 'sym-team'));
      } catch { /* fail open: ignore symlink creation on win32 without symlink perms */ }
      const bigErr = JSON.stringify({ at: '2026-11-15T00:00:00Z', event: 'stop', error: 'pad_'.repeat(300) });
      fs.writeFileSync(
        path.join(h29TeamWs, '.omagy', 'logs', 'hook-errors.jsonl'),
        `${Array.from({ length: 70 }, () => bigErr).join('\n')}\n${JSON.stringify({ at: '2026-11-15T01:00:00Z', event: 'stop', error: 'h29_tail_marker' })}\n`,
        'utf8',
      );
      const h29Snap = buildHudSnapshot([h29TeamWs], Date.now());
      const symTailOk = !h29Snap.teams.some((t) => t.team === 'sym-team')
        && Array.isArray(h29Snap.doctor?.hookErrors)
        && h29Snap.doctor.hookErrors.some((e) => e.error === 'h29_tail_marker');

      const h29RtBox = path.join(ws, 'h29-routing-iso');
      const h29IsoTmp = path.join(h29RtBox, 'tmp');
      const h29Xdg = path.join(h29RtBox, 'xdg');
      const h29LegacyDir = path.join(h29IsoTmp, 'oh-my-agy');
      const h29PrimaryDir = path.join(h29Xdg, 'oh-my-agy');
      fs.mkdirSync(h29LegacyDir, { recursive: true });
      fs.writeFileSync(path.join(h29LegacyDir, 'sess-h29.routing.json'), JSON.stringify({ host: 'antigravity', at: '2026-11-15T10:00:00Z', skills: ['analyze'], workspaces: [h29TeamWs] }), 'utf8');
      const h29SavedEnv = {
        OMAGY_RUNTIME_DIR: process.env.OMAGY_RUNTIME_DIR,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        TMPDIR: process.env.TMPDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      };
      let routingFallbackOk = false;
      try {
        delete process.env.OMAGY_RUNTIME_DIR;
        process.env.XDG_RUNTIME_DIR = h29Xdg;
        process.env.TMPDIR = h29IsoTmp;
        process.env.TEMP = h29IsoTmp;
        process.env.TMP = h29IsoTmp;
        const hitLegacy = readLatestRouting(undefined, { roots: [h29TeamWs] });
        const candLegacy = resolveActiveConversationCandidates(h29TeamWs);
        const missCustomArg = readLatestRouting(path.join(h29RtBox, 'custom-rt'), { roots: [h29TeamWs] });
        const missCustomOpt = readLatestRouting(undefined, { runtimeDir: path.join(h29RtBox, 'opt-rt'), roots: [h29TeamWs] });
        const candMissOpt = resolveActiveConversationCandidates(h29TeamWs, '', { runtimeDir: path.join(h29RtBox, 'opt-rt') });
        process.env.OMAGY_RUNTIME_DIR = path.join(h29RtBox, 'env-rt');
        const missEnv = readLatestRouting(undefined, { roots: [h29TeamWs] });
        const candMissEnv = resolveActiveConversationCandidates(h29TeamWs);
        delete process.env.OMAGY_RUNTIME_DIR;
        fs.mkdirSync(h29PrimaryDir, { recursive: true });
        fs.writeFileSync(path.join(h29PrimaryDir, 'sess-h29.routing.json'), JSON.stringify({ host: 'antigravity', at: '2026-11-15T10:01:00Z', skills: ['code-review'], workspaces: [h29TeamWs] }), 'utf8');
        const hitPrimary = readLatestRouting(undefined, { roots: [h29TeamWs] });
        routingFallbackOk = hitLegacy?.skills?.[0] === 'analyze'
          && candLegacy.includes('sess-h29')
          && missCustomArg === null
          && missCustomOpt === null
          && !candMissOpt.includes('sess-h29')
          && missEnv === null
          && !candMissEnv.includes('sess-h29')
          && hitPrimary?.skills?.[0] === 'code-review';
      } finally {
        for (const [k, v] of Object.entries(h29SavedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }

      // Verify PLUGIN_ROOT precedence and PLUGIN_DATA global notifications.json fallback
      const g4RootA = path.join(ws, 'g4-plugin-a');
      const g4RootB = path.join(ws, 'g4-plugin-b');
      const g4Self = path.join(ws, 'g4-plugin-self');
      fs.mkdirSync(g4RootA, { recursive: true });
      fs.mkdirSync(g4RootB, { recursive: true });
      fs.mkdirSync(g4Self, { recursive: true });
      fs.writeFileSync(path.join(g4RootA, 'plugin.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(g4RootB, 'plugin.json'), '{}', 'utf8');
      const g4RootOk = resolveCanonicalPluginRoot(g4Self, { OMAGY_PLUGIN_ROOT: g4RootA, PLUGIN_ROOT: g4RootB }) === path.resolve(g4RootA)
        && resolveCanonicalPluginRoot(g4Self, { PLUGIN_ROOT: g4RootB }) === path.resolve(g4RootB)
        && resolveCanonicalPluginRoot(g4Self, {}) === path.resolve(g4Self);
      const g4DataDir = path.join(rtDir, 'plugin-data');
      fs.mkdirSync(g4DataDir, { recursive: true });
      fs.writeFileSync(path.join(g4DataDir, 'notifications.json'), JSON.stringify({ telegram: { enabled: true }, command: { enabled: true } }), 'utf8');
      const g4NotifWs = path.join(ws, 'g4-notif-ws');
      fs.mkdirSync(path.join(g4NotifWs, '.omagy'), { recursive: true });
      fs.writeFileSync(path.join(g4NotifWs, '.omagy', 'notifications.json'), JSON.stringify({ command: { enabled: false } }), 'utf8');
      const g4Notifs = readNotificationBooleans(g4NotifWs);
      const g4NotifOk = g4Notifs.telegram === true && g4Notifs.command === false && g4Notifs.slack === false;

      h29Ok = httpCrashOk && wtCacheOk && symTailOk && routingFallbackOk && g4RootOk && g4NotifOk;
    } finally {
      if (h29Listening) await new Promise((resolve) => h29Srv.close(resolve));
    }

    const fg = snap.codeHealth?.floorGuard;
    const se = snap.doctor?.skillEval;
    const coreSnapHttp = JSON.stringify(snap.allowedViews) === JSON.stringify(['overview', 'board', 'wiki', 'workflows', 'skills', 'subagents'])
      && !HUD_HTML.includes('data-view="doctor"')
      && HUD_HTML.includes('Diagnostics &amp; Runtime Health')
      && HUD_HTML.includes('Code Health &amp; Technical Debt')
      && HUD_HTML.includes('Floor Guard')
      && HUD_HTML.includes('Skill Eval:')
      && HUD_HTML.includes('Benchmarks &amp; Autoresearch')
      && HUD_HTML.includes('Visual Ralph &amp; Loft Prototypes')
      && HUD_HTML.includes('class="cmd-actions"')
      && HUD_HTML.includes('table-layout: fixed')
      && HUD_HTML.includes('class="hud-table"')
      && !HUD_HTML.includes('copySubagentFromInput')
      && snap.statusLine.includes('autopilot:ultragoal')
      && snap.statusLine.includes('ultragoal:1/1')
      && snap.catalog?.skills?.length === 25
      && Boolean(ciSkill && ciSkill.flags.includes('--audit') && ciSkill.flags.includes('--scaffold'))
      && normalizeHostPromptSigil('/ci --audit', 'claude') === '$ci --audit'
      && Boolean(deepInterviewSkill && deepInterviewSkill.flags.includes('--ideate'))
      && Boolean(deepResearchSkill && deepResearchSkill.flags.includes('--technical') && deepResearchSkill.flags.includes('--quick') && deepResearchSkill.flags.includes('--loop') && deepResearchSkill.quickStart.includes('/deep-research'))
      && Boolean(analyzeSkill && analyzeSkill.flags.includes('--audit'))
      && Boolean(askSkill && askSkill.flags.includes('--doubt'))
      && Boolean(codeReviewSkill && codeReviewSkill.flags.includes('--audit') && codeReviewSkill.flags.includes('--ship'))
      && Boolean(prSkill && prSkill.flags.includes('--watch') && prSkill.flags.includes('--ship'))
      && Boolean(doctorSkill && doctorSkill.flags.includes('--setup') && doctorSkill.flags.includes('--notifications') && doctorSkill.flags.includes('--session-compare'))
      && Boolean(skillSkill && skillSkill.flags.includes('eval'))
      && snap.modes.every((m) => typeof m.awaitingConfirmation === 'boolean')
      && HUD_HTML.includes('WAITING CONFIRMATION')
      && snap.codeHealth?.debtTotal === 1
      && snap.codeHealth?.debtItems?.[0]?.ceiling.includes('[REDACTED_TOKEN]')
      && snap.codeHealth?.debtItems?.[0]?.upgrade === 'upgrade to streaming parser'
      && Boolean(fg && typeof fg.deletedTests === 'number' && typeof fg.removedAssertions === 'number' && typeof fg.untrackedBlockers === 'number' && typeof fg.suppressions === 'number' && typeof fg.emptyCatches === 'number' && typeof fg.protectedBlocksModified === 'number' && typeof fg.total === 'number')
      && Boolean(se && se.ok === true && se.rank1Pct >= 95 && se.minRank1 === 95 && se.collisionErrors === 0 && se.negativeSurvivalPct === 100)
      && snap.catalog?.subagents?.length === 21
      && snap.catalog.subagents.every((a) => Boolean(a.defaultPrompt))
      && Boolean(dbAgent && dbAgent.cliModel === '' && dbAgent.modelTier === 'inherit')
      && Boolean(sreAgent && sreAgent.cliModel === '' && sreAgent.modelTier === 'inherit')
      && Boolean(architectAgent && architectAgent.cliModel === '' && architectAgent.modelTier === 'inherit')
      && Boolean(exploreAgent && exploreAgent.cliModel === 'flash')
      && Boolean(docStewardAgent && docStewardAgent.cliModel === 'flash')
      && snap.catalog?.workflows?.length === 8
      && Boolean(perfGoalWf && perfGoalWf.modeKey === 'performance-goal' && Array.isArray(perfGoalWf.stages) && perfGoalWf.stages.length === 5)
      && Boolean(ultraqaWf && ultraqaWf.modeKey === 'ultraqa' && Array.isArray(ultraqaWf.stages) && ultraqaWf.stages.length === 5)
      && Boolean(autoresearchWf && autoresearchWf.modeKey === 'autoresearch' && Array.isArray(autoresearchWf.stages) && autoresearchWf.stages.length === 4)
      && Boolean(autopilotWf && autopilotWf.active === true && autopilotWf.currentPhase === 'ultragoal')
      && Boolean(dActive.ok && dActive.modeUsed === 'active-chat' && !dActive.fallback && dActive.args.includes('send-message') && dActive.args.includes('--'))
      && Boolean(dFallback.ok && dFallback.modeUsed === 'clipboard-handoff' && dFallback.fallback === true && dFallback.copiedToClipboard === true && dFallback.clipboardPrompt.includes('/deep-research'))
      && Boolean(dSubActive.ok && dSubActive.modeUsed === 'subagent-active' && dSubActive.args.some((x) => x.includes('invoke_subagent')))
      && Boolean(dSubFallback.ok && dSubFallback.modeUsed === 'clipboard-handoff' && dSubFallback.fallback === true && dSubFallback.agent === 'architect' && dSubFallback.model === 'inherit' && dSubFallback.clipboardPrompt.includes('invoke_subagent') && dSubExplicitPro.ok && dSubExplicitPro.model === 'pro' && !dSubStandalone.ok && dSubStandalone.status === 400 && !dNewChatRejected.ok && dNewChatRejected.status === 400)
      && Boolean(!dBadAgent.ok && dBadAgent.status === 400)
      && Boolean(!dBadMode.ok && dBadMode.status === 400)
      && unauthRes.status === 401
      && emptyTokDispatchRes.status === 401
      && defaultTokStatusRes.status === 200
      && defaultTokArtifactRes.status === 401
      && defaultTokDispatchRes.status === 401
      && unauthArtifactRes.status === 401
      && badCtRes.status === 415
      && authRes.status === 200
      && authJson.ok === true
      && loftHttpRes.status === 200
      && loftHttpRes.headers['Content-Security-Policy'] === "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
      && ideaHttpRes.status === 200
      && ideaHttpRes.headers['Content-Type'] === 'text/plain; charset=utf-8'
      && ideaHttpRes.headers['X-Content-Type-Options'] === 'nosniff'
      && ideaHttpRes.headers['Content-Security-Policy'] === "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      && HUD_HTML.includes('event.source !== window.parent')
      && !HUD_HTML.includes('Shadow Checkpoints')
      && !HUD_HTML.includes('>New Chat<')
      && !HUD_HTML.includes('Launch Standalone Chat')
      && !HUD_HTML.includes("runFromInput(this, this.dataset.inputId, 'new-chat')")
      && !HUD_HTML.includes("'subagent-standalone'")
      && HUD_HTML.includes('data-hud-key="ov-failure-clusters"')
      && HUD_HTML.includes('<span class="summary-label">Top Failure Clusters</span>')
      && statusHttpRes.status === 200
      && beforeStatusDigest === afterStatusDigest
      && h8ZeroMutOk
      && snap.research?.length === 1
      && snap.research[0].compositeScore === 91.2
      && snap.research[0].claims.verified === 1
      && snap.interview?.slug === 'auth-flow'
      && snap.interview?.rounds?.[0]?.answer.includes('[REDACTED_TOKEN]')
      && snap.reviews?.hyperplan?.[0]?.survives === 1
      && snap.reviews?.codeReviews?.[0]?.recommendation === 'APPROVE'
      && snap.benchmarks?.performanceGoals?.[0]?.checkpoints?.length === 1
      && snap.benchmarks?.autoresearch?.[0]?.claims?.verified === 1
      && snap.visualRalph?.[0]?.verdict?.score === 94
      && snap.loft?.[0]?.slug === 'nav-fork'
      && snap.wiki.agreements.length === 1
      && snap.wiki.agreements[0].author === 'human'
      && snap.wiki.agreements[0].text.includes('[REDACTED_TOKEN]')
      && snap.wiki.entries.length === 1
      && snap.wiki.lint.danglingLinks.includes('arch -> [[missing-page]]')
      && Boolean(validArtifact && validArtifact.mime.includes('text/html'))
      && Boolean(validIdeaArtifact && validIdeaArtifact.mime === 'text/plain; charset=utf-8')
      && blockedTraversal === null
      && blockedIdeaTraversal === null
      && blockedRootTraversal === null;

    // H30: Dynamic Pause/Continue control API, anti-stale paused snapshot, 3-state smart toggle & Antigravity Aux Pane seenWorkspaceRoots vetting
    let h30Ok = false;
    const h30Ws = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h30-'));
    try {
      const h30StateDir = path.join(h30Ws, '.omagy', 'state');
      const h30ChildWs = path.join(h30Ws, 'pkg', 'a');
      fs.mkdirSync(h30StateDir, { recursive: true });
      fs.mkdirSync(path.join(h30ChildWs, '.omagy', 'state'), { recursive: true });
      const h30ApFile = path.join(h30StateDir, 'autopilot-state.json');
      const agedTs = new Date(Date.now() - 8 * 3600 * 1000).toISOString();
      fs.writeFileSync(h30ApFile, JSON.stringify({
        mode: 'autopilot',
        active: true,
        current_phase: 'ultragoal',
        iteration: 2,
        updated_at: new Date().toISOString(),
      }));

      // H-PAUSE-1: Aged paused snapshot telemetry (anti-stale, zero phantom pause mode, paused statusLine, multi-root preservation)
      pauseWorkspaceExecution(h30Ws, { source: 'hud' });
      const pausedApRaw = JSON.parse(fs.readFileSync(h30ApFile, 'utf8'));
      fs.writeFileSync(h30ApFile, JSON.stringify({ ...pausedApRaw, updated_at: agedTs, paused_at: agedTs }));
      const h30OtherEmpty = path.join(h30Ws, 'secondary-empty');
      fs.mkdirSync(h30OtherEmpty, { recursive: true });
      const h30SnapPaused = buildHudSnapshot([h30Ws, h30OtherEmpty], Date.now(), h30Ws);
      const h30ApMode = (h30SnapPaused.modes || []).find((m) => m.mode === 'autopilot');
      const h30Sel = selectCurrentMode(h30SnapPaused.modes || []);
      const h30NoPhantom = !(h30SnapPaused.modes || []).some((m) => m.mode === 'pause');

      const h30StatelessWs = path.join(h30Ws, 'stateless-only');
      fs.mkdirSync(h30StatelessWs, { recursive: true });
      pauseWorkspaceExecution(h30StatelessWs, { source: 'hud' });
      const h30SnapStateless = buildHudSnapshot([h30StatelessWs], Date.now());
      resumeWorkspaceExecution(h30StatelessWs);
      resumeWorkspaceExecution(h30Ws);

      const hPause1Ok = h30SnapPaused.pauseState?.paused === true
        && h30SnapPaused.pauseStatesByScope?.['.']?.paused === true
        && h30NoPhantom
        && Boolean(h30ApMode && h30ApMode.paused === true && h30ApMode.stale === false)
        && h30Sel.current?.mode === 'autopilot'
        && h30SnapPaused.statusLine === '[OMA] PAUSED | autopilot:ultragoal'
        && h30SnapStateless.statusLine === '[OMA] PAUSED';

      // H-PAUSE-2: 3-state smart toggle & multi-scope filtering
      const nowH30 = Date.now();
      const csRunningMode = resolveWorkspaceControlState({
        modes: [{ mode: 'autopilot', active: true, stale: false, paused: false, scope: '.' }],
        pauseState: { paused: false },
        pauseStatesByScope: { '.': { paused: false } },
      }, 'all', nowH30);
      const csRunningRouting = resolveWorkspaceControlState({
        modes: [],
        pauseState: { paused: false },
        pauseStatesByScope: { '.': { paused: false } },
        doctor: { latestRouting: { skills: ['analyze'], at: new Date(nowH30 - 30_000).toISOString() } },
      }, 'all', nowH30);
      const csPaused = resolveWorkspaceControlState({
        modes: [],
        pauseState: { paused: true },
        pauseStatesByScope: { '.': { paused: true } },
      }, 'all', nowH30);
      const csIdle = resolveWorkspaceControlState({
        modes: [],
        pauseState: { paused: false },
        pauseStatesByScope: { '.': { paused: false } },
      }, 'all', nowH30);
      const multiScopeData = {
        modes: [],
        pauseState: { paused: true, scope: 'pkg/a' },
        pauseStatesByScope: { '.': { paused: false }, 'pkg/a': { paused: true } },
      };
      const csScopeChildPaused = resolveWorkspaceControlState(multiScopeData, 'pkg/a', nowH30);
      const csScopeRootIdle = resolveWorkspaceControlState(multiScopeData, '.', nowH30);
      const hPause2Ok = csRunningMode === 'running'
        && csRunningRouting === 'running'
        && csPaused === 'paused'
        && csIdle === 'idle'
        && csScopeChildPaused === 'paused'
        && csScopeRootIdle === 'idle';

      // H-PAUSE-3: POST /api/workflow-control security, Aux Pane no-workspaceRoot vetting & round-trip
      const h30Calls = [];
      const h30Runner = (cmd, args) => {
        h30Calls.push({ cmd, args });
        if (args.includes('get-conversation-metadata')) return JSON.stringify({ conversationId: 'conv-h30', workspacePaths: [h30Ws] });
        return JSON.stringify({ ok: true });
      };
      const h30DesktopSrv = createHudServer('h30-tok', { desktopServe: true, workspaceRoot: h30Ws, runner: h30Runner, sameUidVerifier: () => true });
      const h30AuxSrv = createHudServer('h30-aux', { runner: h30Runner });
      const h30Unauth = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', host: '127.0.0.1:48801', origin: 'http://127.0.0.1:48801' }, { action: 'pause' }, h30DesktopSrv);
      const h30BadOrigin = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h30-tok', host: '127.0.0.1:48801', origin: 'http://evil.example' }, { action: 'pause' }, h30DesktopSrv);
      const h30BadCt = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'text/plain', 'x-sidecar-token': 'h30-tok', host: '127.0.0.1:48801', origin: 'http://127.0.0.1:48801' }, 'pause', h30DesktopSrv);
      const h30BadAct = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h30-tok', host: '127.0.0.1:48801', origin: 'http://127.0.0.1:48801' }, { action: 'explode' }, h30DesktopSrv);
      const h30HostileWs = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h30-tok', host: '127.0.0.1:48801', origin: 'http://127.0.0.1:48801' }, { action: 'pause', workspace: '/etc' }, h30DesktopSrv);
      const h30HostileScope = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h30-tok', host: '127.0.0.1:48801', origin: 'http://127.0.0.1:48801' }, { action: 'pause', workspace: h30Ws, scope: '../../outside' }, h30DesktopSrv);

      // Antigravity Aux Pane mode (no startup options.workspaceRoot): GET /api/status seeds seenWorkspaceRoots
      const h30AuxStatus = await invokeHttp('GET', `/api/status?workspaces=${encodeURIComponent(JSON.stringify([h30Ws]))}`, { 'x-sidecar-token': 'h30-aux' }, null, h30AuxSrv);
      const h30AuxPause = await invokeHttp('POST', `/api/workflow-control?workspaces=${encodeURIComponent(JSON.stringify([h30Ws]))}`, { 'content-type': 'application/json', 'x-sidecar-token': 'h30-aux' }, { action: 'pause', workspace: h30Ws, scope: 'all' }, h30AuxSrv);
      const h30AuxSelfVet = await invokeHttp('POST', `/api/workflow-control?workspaces=${encodeURIComponent(JSON.stringify(['/etc']))}`, { 'content-type': 'application/json', 'x-sidecar-token': 'h30-aux' }, { action: 'pause', workspace: '/etc' }, h30AuxSrv);
      const h30PauseFileExists = fs.existsSync(path.join(h30StateDir, 'pause.json'));
      const h30AuxResume = await invokeHttp('POST', `/api/workflow-control?workspaces=${encodeURIComponent(JSON.stringify([h30Ws]))}`, { 'content-type': 'application/json', 'x-sidecar-token': 'h30-aux' }, { action: 'resume', workspace: h30Ws, scope: 'all', conversationId: 'conv-h30', dispatchResume: true }, h30AuxSrv);
      const h30PauseFileGone = !fs.existsSync(path.join(h30StateDir, 'pause.json'));
      const h30ApRestored = JSON.parse(fs.readFileSync(h30ApFile, 'utf8')).active === true;
      const h30IdleResume = await handleWorkflowControl({ action: 'resume', workspace: h30Ws, dispatchResume: false }, { vettedRoots: [h30Ws], runner: h30Runner });

      // Child-scope session-only mode paused & resumed via scope:'all', plus anchored child-folder Aux Pane seeding
      const h30ChildSessDir = path.join(h30ChildWs, '.omagy', 'state', 'sessions', 'sess-1');
      fs.mkdirSync(h30ChildSessDir, { recursive: true });
      const h30ChildSessFile = path.join(h30ChildSessDir, 'autopilot-state.json');
      fs.writeFileSync(h30ChildSessFile, JSON.stringify({ mode: 'autopilot', active: true, current_phase: 'ralplan', updated_at: new Date().toISOString() }));
      const h30AllPause = await handleWorkflowControl({ action: 'pause', workspace: h30Ws, scope: 'all' }, { vettedRoots: [h30Ws], runner: h30Runner });
      const h30ChildSessPaused = JSON.parse(fs.readFileSync(h30ChildSessFile, 'utf8')).paused === true;
      const h30AllResume = await handleWorkflowControl({ action: 'resume', workspace: h30Ws, scope: 'all', dispatchResume: false }, { vettedRoots: [h30Ws], runner: h30Runner });
      const h30ChildSessResumed = JSON.parse(fs.readFileSync(h30ChildSessFile, 'utf8')).active === true;

      const h30AnchoredSub = path.join(h30Ws, 'sub-pkg');
      fs.mkdirSync(h30AnchoredSub, { recursive: true });
      const h30AuxAnchoredSrv = createHudServer('h30-anch', { runner: h30Runner });
      const h30AnchStatus = await invokeHttp('GET', `/api/status?workspaces=${encodeURIComponent(JSON.stringify([h30AnchoredSub]))}`, { 'x-sidecar-token': 'h30-anch' }, null, h30AuxAnchoredSrv);
      const h30AnchSnap = JSON.parse(h30AnchStatus.body || '{}');
      const h30AnchPause = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h30-anch' }, { action: 'pause', workspace: h30AnchSnap.workspace }, h30AuxAnchoredSrv);
      resumeWorkspaceExecution(h30Ws);

      const hPause3Ok = h30Unauth.status === 401
        && h30BadOrigin.status === 403
        && h30BadCt.status === 415
        && h30BadAct.status === 400
        && h30HostileWs.status === 403
        && h30HostileScope.status === 400
        && h30AuxStatus.status === 200
        && h30AuxPause.status === 200
        && h30AuxSelfVet.status === 403
        && h30PauseFileExists
        && h30AuxResume.status === 200
        && h30PauseFileGone
        && h30ApRestored
        && h30Calls.some((c) => c.args.includes('continue'))
        && h30IdleResume.ok === true && h30IdleResume.wasPaused === false
        && h30AllPause.ok === true && h30ChildSessPaused
        && h30AllResume.ok === true && h30ChildSessResumed
        && h30AnchStatus.status === 200 && h30AnchPause.status === 200;

      // H-PAUSE-4: HTML/CSS & sharedHelpersSource contract
      const hPause4Ok = HUD_HTML.includes('toggleWorkflowPause')
        && HUD_HTML.includes('resolveWorkspaceControlState')
        && HUD_HTML.includes('getFreshRoutingHint')
        && HUD_HTML.includes('.badge-warn')
        && HUD_HTML.includes('.action-btn-warn')
        && HUD_HTML.includes('>Pause<')
        && HUD_HTML.includes('>Continue<');

      h30Ok = hPause1Ok && hPause2Ok && hPause3Ok && hPause4Ok;
    } finally {
      rmDirSafe(h30Ws);
    }

    // H31: Refined Adaptive Liquid Glass Workbench — CSS/Fallbacks, @container <420px, 5 Pure Helpers + Sandbox Isolation, & 5-Tab Visuals
    const cardRuleMatch = /\.card\s*\{([^}]*)\}/.exec(HUD_HTML);
    const h31AOk = HUD_HTML.includes('--hud-glass-bg:')
      && HUD_HTML.includes('--hud-glass-specular:')
      && HUD_HTML.includes('--radius-card:')
      && HUD_HTML.includes('--radius-inner:')
      && HUD_HTML.includes('--radius-pill:')
      && HUD_HTML.includes('backdrop-filter: blur(')
      && HUD_HTML.includes('saturate(')
      && Boolean(cardRuleMatch && !/backdrop-filter\s*:/i.test(cardRuleMatch[1]))
      && HUD_HTML.includes('@supports (backdrop-filter:')
      && HUD_HTML.includes('@media (prefers-reduced-transparency: reduce)')
      && HUD_HTML.includes('backdrop-filter: none !important;')
      && HUD_HTML.includes('@media (prefers-reduced-motion: reduce)')
      && HUD_HTML.includes('@media (forced-colors: active)')
      && HUD_HTML.includes('html.dark,')
      && !/transition\s*:\s*all\b/i.test(HUD_HTML)
      && !/font-size\s*:\s*(?:[0-9]|1[01])(?:\.[0-9]+)?px\b/i.test(HUD_HTML)
      && HUD_HTML.includes('--hud-cat-orchestration:')
      && HUD_HTML.includes('--hud-lane-planning:')
      && !HUD_HTML.includes('--hud-accent')
      && !/var\(--accent\b/.test(HUD_HTML);

    const h31BOk = HUD_HTML.includes('container-type: inline-size;')
      && /@container\s+[a-z0-9_-]*\s*\(max-width:\s*420px\)/i.test(HUD_HTML)
      && HUD_HTML.includes('padding-inline-start:')
      && HUD_HTML.includes('margin-inline-start:')
      && HUD_HTML.includes('border-inline-start:');

    const iconOverview = renderHudIcon('overview', 14);
    const iconHostile = renderHudIcon('<script>alert(1)</script>', 14);
    const iconProto = renderHudIcon('constructor', 14);
    const gaugeNormal = renderRadialGaugeSvg(75, 'Goals', '3/4', 'primary', 64);
    const gaugeNeg = renderRadialGaugeSvg(-10, 'Low', '', 'warn', 64);
    const gaugeOver = renderRadialGaugeSvg(150, 'High', '', 'ok', 64);
    const gaugeNan = renderRadialGaugeSvg(Number.NaN, '<img onerror=1>', '', 'danger', 64);
    const wikiMetricsSample = [
      { slug: 'arch', category: 'architecture', links: ['pat', 'missing', 'arch'], body: 'Core' },
      { slug: 'pat', category: 'pattern', links: ['arch', 'ref'], body: 'Pat' },
      { slug: 'arch2', category: 'architecture', links: ['arch'], body: 'Arch2' },
      { slug: 'ref', category: 'reference', links: [], body: 'See `[[arch]]`' },
    ];
    const wikiMetricsGraph = buildWikiMindMapGraph(wikiMetricsSample, 'All');
    const wikiMetricsRes = computeWikiVisualMetrics(wikiMetricsSample, {
      danglingLinks: ['arch->missing'],
      orphanPages: ['ref'],
    });
    const wikiMetricsEmpty = computeWikiVisualMetrics([], {});
    const wikiMetricsNoBodyLeak = computeWikiVisualMetrics(
      [
        { slug: 'arch', category: 'architecture', links: [], body: 'Root' },
        { slug: 'doc', category: 'reference', links: [], body: 'See `[[arch]]`' },
      ],
      {},
    );
    const wikiGraphNoBodyLeak = buildWikiMindMapGraph(
      [
        { slug: 'arch', category: 'architecture', links: [], body: 'Root' },
        { slug: 'doc', category: 'reference', links: [], body: 'See `[[arch]]`' },
      ],
      'All',
    );
    const countOnSegs = (html) => (html.match(/model-tier-seg is-on/g) || []).length;
    const h31COk = iconOverview.includes('<svg')
      && iconOverview.includes('aria-hidden="true"')
      && iconOverview.includes('stroke="currentColor"')
      && iconOverview.includes('stroke-width="1.5"')
      && !/https?:\/\//i.test(iconOverview)
      && !iconHostile.includes('<script>')
      && iconProto.includes('<circle cx="8" cy="8" r="5"/>')
      && !iconProto.includes('native code')
      && gaugeNormal.includes('radial-gauge')
      && gaugeNormal.includes('role="img"')
      && gaugeNormal.includes('>75%<')
      && gaugeNormal.includes('<span class="radial-gauge-label">Goals</span>')
      && gaugeNormal.includes('<span class="radial-gauge-sub">3/4</span>')
      && gaugeNormal.lastIndexOf('Goals') > gaugeNormal.indexOf('</svg>')
      && gaugeNeg.includes('>0%<')
      && gaugeOver.includes('>100%<')
      && gaugeNan.includes('>0%<')
      && !gaugeNan.includes('<img')
      && wikiMetricsRes.totalPages === 4
      && wikiMetricsRes.totalEdges === wikiMetricsGraph.edges.length
      && wikiMetricsRes.lintIssueCount === 2
      && wikiMetricsRes.healthScore < 100 && wikiMetricsRes.healthScore >= 0
      && wikiMetricsRes.categories[0]?.category === 'architecture'
      && wikiMetricsRes.categories[0]?.pct === 50
      && wikiMetricsRes.categories.reduce((acc, c) => acc + c.count, 0) === 4
      && wikiMetricsEmpty.totalPages === 0
      && wikiMetricsEmpty.totalEdges === 0
      && wikiMetricsEmpty.avgDegree === 0
      && wikiMetricsEmpty.lintIssueCount === 0
      && wikiMetricsEmpty.healthScore === 100
      && wikiMetricsEmpty.categories.length === 0
      && wikiMetricsNoBodyLeak.totalEdges === wikiGraphNoBodyLeak.edges.length
      && wikiMetricsNoBodyLeak.totalEdges === 0
      && countOnSegs(renderModelTierMeter('flash_lite')) === 1
      && countOnSegs(renderModelTierMeter('flash')) === 2
      && countOnSegs(renderModelTierMeter('inherit')) === 3
      && countOnSegs(renderModelTierMeter('pro')) === 4
      && countOnSegs(renderModelTierMeter('unknown-tier')) === 3
      && renderModelTierMeter('pro').includes('aria-label=')
      && getCategoryAccentKey('Orchestration & Planning') === 'orchestration'
      && getCategoryAccentKey('Execution & Teams') === 'execution'
      && getCategoryAccentKey('Research & Analysis') === 'research'
      && getCategoryAccentKey('Review, QA & Cleanup') === 'review'
      && getCategoryAccentKey('Design & Prototyping') === 'design'
      && getCategoryAccentKey('Knowledge, Control & Setup') === 'knowledge'
      && getCategoryAccentKey('Planning & Architecture') === 'planning'
      && getCategoryAccentKey('Discovery & Research') === 'discovery'
      && getCategoryAccentKey('Unmapped') === 'default';

    const h31DOk = HUD_HTML.includes(renderHudIcon.toString())
      && HUD_HTML.includes(renderRadialGaugeSvg.toString())
      && HUD_HTML.includes(computeWikiVisualMetrics.toString())
      && HUD_HTML.includes(renderModelTierMeter.toString())
      && HUD_HTML.includes(getCategoryAccentKey.toString())
      && HUD_HTML.includes('id="main-tab-bar"')
      && HUD_HTML.includes('class="hud-icon"')
      && HUD_HTML.includes('id="wiki-health-strip"')
      && HUD_HTML.includes('id="wiki-cat-bar"')
      && HUD_HTML.includes('id="wiki-mm-legend"')
      && HUD_HTML.includes('renderRadialGaugeSvg(')
      && HUD_HTML.includes('id="tab-count-board"')
      && HUD_HTML.includes('class="tab-count tabular"')
      && HUD_HTML.includes('mode-hero')
      && HUD_HTML.includes('getCategoryAccentKey(')
      && HUD_HTML.includes('renderModelTierMeter(')
      && HUD_HTML.includes('id="wiki-mm-scope-all"')
      && HUD_HTML.includes('id="wiki-mm-scope-focus"');

    let h31EOk = false;
    try {
      const emptyCtx = vm.createContext({});
      const sandboxCode = [
        renderHudIcon.toString(),
        renderRadialGaugeSvg.toString(),
        computeWikiVisualMetrics.toString(),
        renderModelTierMeter.toString(),
        getCategoryAccentKey.toString(),
        `({
          icon: renderHudIcon('wiki', 14),
          gauge: renderRadialGaugeSvg(82, 'Health', 'ok', 'ok', 64),
          metrics: computeWikiVisualMetrics([{ slug: 'a', category: 'pattern', links: ['b'] }, { slug: 'b', category: 'pattern', links: [] }], {}),
          meter: renderModelTierMeter('pro'),
          accent: getCategoryAccentKey('Design & Visual'),
        })`,
      ].join('\n');
      const sbOut = vm.runInContext(sandboxCode, emptyCtx);
      h31EOk = Boolean(
        sbOut
        && sbOut.icon.includes('<svg')
        && sbOut.gauge.includes('>82%<')
        && sbOut.metrics.totalEdges === 1
        && sbOut.metrics.healthScore === 100
        && sbOut.meter.includes('data-tier="pro"')
        && sbOut.accent === 'design',
      );
    } catch {
      h31EOk = false;
    }

    const h31Ok = h31AOk && h31BOk && h31COk && h31DOk && h31EOk;

    // H32: HUD Server Catalog Cache (<= 8), Scope Deduplication, Backlinks Fast Path, & Client Lazy Active-Tab / SSE-Aware Rendering
    let h32AOk = false;
    let h32BOk = false;
    let h32COk = false;
    let h32DOk = false;
    const h32Root = path.join(ws, 'h32-perf');
    try {
      // H32a: Bounded (<= 8) mtime-cached buildPluginCatalog + live activeModes overlay
      const h32Plug = path.join(h32Root, 'plug-main');
      const demoSkillDir = path.join(h32Plug, 'skills', 'demo');
      const demoSkillFile = path.join(demoSkillDir, 'SKILL.md');
      const agentsDirH32 = path.join(h32Plug, 'agents');
      const execAgentFile = path.join(agentsDirH32, 'executor.md');
      fs.mkdirSync(demoSkillDir, { recursive: true });
      fs.mkdirSync(agentsDirH32, { recursive: true });
      fs.writeFileSync(demoSkillFile, '---\nname: demo\ndescription: "[oh-my-agy] Demo v1"\n---\n# Demo\n', 'utf8');
      fs.writeFileSync(execAgentFile, '---\nname: executor\ndescription: "Exec v1"\n---\n# Executor\n', 'utf8');

      const c1 = buildPluginCatalog(h32Plug, []);
      const c2 = buildPluginCatalog(h32Plug, []);
      const c3 = buildPluginCatalog(h32Plug, [{ mode: 'autopilot', active: true, stale: false, phase: 'ralplan' }]);
      const apWf3 = c3.workflows.find((w) => w.modeKey === 'autopilot');
      const hitAndOverlayOk = c1.skills.length === 1
        && c1.skills[0].description === 'Demo v1'
        && c1.subagents.length === 1
        && c1.subagents[0].description === 'Exec v1'
        && c1.skills === c2.skills
        && c1.subagents === c2.subagents
        && c3.skills === c1.skills
        && c3.subagents === c1.subagents
        && Boolean(apWf3 && apWf3.active === true && apWf3.currentPhase === 'ralplan');

      const throwsTypeError = (fn) => {
        try { fn(); return false; } catch (err) { return err instanceof TypeError; }
      };
      const catalogFreezeOk = Object.isFrozen(c1.skills)
        && Object.isFrozen(c1.skills[0])
        && Object.isFrozen(c1.skills[0].references)
        && Object.isFrozen(c1.skills[0].flags)
        && Object.isFrozen(c1.subagents)
        && Object.isFrozen(c1.subagents[0])
        && throwsTypeError(() => { c1.skills.push({ name: 'poison' }); })
        && throwsTypeError(() => { c1.skills[0].description = 'POISON'; })
        && throwsTypeError(() => { c1.skills[0].references.push('POISON'); })
        && throwsTypeError(() => { c1.subagents.push({ name: 'poison' }); })
        && throwsTypeError(() => { c1.subagents[0].description = 'POISON'; });

      const bumpFuture = (filePath, deltaSec) => {
        const t = new Date(Date.now() + deltaSec * 1000);
        fs.utimesSync(filePath, t, t);
      };
      fs.writeFileSync(demoSkillFile, '---\nname: demo\ndescription: "[oh-my-agy] Demo v2 edited"\n---\n# Demo\n', 'utf8');
      bumpFuture(demoSkillFile, 2);
      const c4 = buildPluginCatalog(h32Plug, []);
      const skillEditOk = c4.skills !== c1.skills && c4.skills[0]?.description === 'Demo v2 edited';

      const demoRefsDir = path.join(demoSkillDir, 'references');
      fs.mkdirSync(demoRefsDir, { recursive: true });
      fs.writeFileSync(path.join(demoRefsDir, 'extra.md'), '# Extra Ref\n', 'utf8');
      bumpFuture(demoSkillDir, 4);
      const c5 = buildPluginCatalog(h32Plug, []);
      const refsAddOk = c5.skills !== c4.skills && Array.isArray(c5.skills[0]?.references) && c5.skills[0].references.includes('references/extra.md');

      const demo2Dir = path.join(h32Plug, 'skills', 'demo2');
      fs.mkdirSync(demo2Dir, { recursive: true });
      fs.writeFileSync(path.join(demo2Dir, 'SKILL.md'), '---\nname: demo2\ndescription: "Second skill"\n---\n# Demo2\n', 'utf8');
      bumpFuture(path.join(h32Plug, 'skills'), 6);
      const c6 = buildPluginCatalog(h32Plug, []);
      const newSkillDirOk = c6.skills.some((s) => s.name === 'demo2');

      fs.writeFileSync(execAgentFile, '---\nname: executor\ndescription: "Exec v2 edited"\n---\n# Executor\n', 'utf8');
      bumpFuture(execAgentFile, 8);
      const c7 = buildPluginCatalog(h32Plug, []);
      const agentEditOk = c7.subagents !== c6.subagents && c7.subagents[0]?.description === 'Exec v2 edited';

      // Symlink swap (even on the exact same parent-dir mtime tick!) must immediately invalidate cache & exclude symlinked entry, while editing external symlink targets must NOT bust cache
      let symlinkCatalogOk = true;
      const extSkillCopy = path.join(h32Root, 'ext-skill.md');
      const extAgentCopy = path.join(h32Root, 'ext-agent.md');
      fs.writeFileSync(extSkillCopy, fs.readFileSync(demoSkillFile, 'utf8'), 'utf8');
      fs.writeFileSync(extAgentCopy, fs.readFileSync(execAgentFile, 'utf8'), 'utf8');
      try {
        const preSkillDirSt = fs.lstatSync(demoSkillDir);
        const preSkillFileSt = fs.lstatSync(demoSkillFile);
        fs.utimesSync(extSkillCopy, preSkillFileSt.atime, preSkillFileSt.mtime);
        fs.unlinkSync(demoSkillFile);
        fs.symlinkSync(extSkillCopy, demoSkillFile);
        fs.utimesSync(demoSkillDir, preSkillDirSt.atime, preSkillDirSt.mtime);
        const cSymSkill = buildPluginCatalog(h32Plug, []);

        const preAgentsDirSt = fs.lstatSync(agentsDirH32);
        const preAgentFileSt = fs.lstatSync(execAgentFile);
        fs.utimesSync(extAgentCopy, preAgentFileSt.atime, preAgentFileSt.mtime);
        fs.unlinkSync(execAgentFile);
        fs.symlinkSync(extAgentCopy, execAgentFile);
        fs.utimesSync(agentsDirH32, preAgentsDirSt.atime, preAgentsDirSt.mtime);
        const cSymBoth = buildPluginCatalog(h32Plug, []);

        fs.writeFileSync(extSkillCopy, '---\nname: demo\ndescription: "External copy mutated"\n---\n# Ext2\n', 'utf8');
        fs.writeFileSync(extAgentCopy, '---\nname: executor\ndescription: "External agent mutated"\n---\n# Ext2\n', 'utf8');
        bumpFuture(extSkillCopy, 20);
        bumpFuture(extAgentCopy, 20);
        const cAfterExtEdit = buildPluginCatalog(h32Plug, []);
        symlinkCatalogOk = cSymSkill.skills !== c7.skills
          && !cSymSkill.skills.some((s) => s.name === 'demo')
          && cSymBoth.subagents !== cSymSkill.subagents
          && !cSymBoth.subagents.some((a) => a.name === 'executor')
          && cAfterExtEdit.skills === cSymBoth.skills
          && cAfterExtEdit.subagents === cSymBoth.subagents;
      } catch (symErr) { /* fail open: symlink creation may require elevation on Windows */
        symlinkCatalogOk = process.platform === 'win32' && (symErr?.code === 'EPERM' || symErr?.code === 'EACCES');
      }

      const capRoots = [];
      const capFirst = [];
      for (let i = 0; i < 9; i++) {
        const pr = path.join(h32Root, `plug-cap-${i}`);
        fs.mkdirSync(path.join(pr, 'skills', `sk${i}`), { recursive: true });
        fs.mkdirSync(path.join(pr, 'agents'), { recursive: true });
        fs.writeFileSync(path.join(pr, 'skills', `sk${i}`, 'SKILL.md'), `---\nname: sk${i}\ndescription: "Skill ${i}"\n---\n# S${i}\n`, 'utf8');
        fs.writeFileSync(path.join(pr, 'agents', 'executor.md'), `---\nname: executor\ndescription: "Agent ${i}"\n---\n# A${i}\n`, 'utf8');
        capRoots.push(pr);
        capFirst.push(buildPluginCatalog(pr, []));
      }
      const cap8Hit = buildPluginCatalog(capRoots[8], []);
      const cap0Evicted = buildPluginCatalog(capRoots[0], []);
      const capBoundOk = cap8Hit.skills === capFirst[8].skills && cap0Evicted.skills !== capFirst[0].skills;
      h32AOk = hitAndOverlayOk && catalogFreezeOk && skillEditOk && refsAddOk && newSkillDirOk && agentEditOk && symlinkCatalogOk && capBoundOk;

      // H32b: resolveSafeArtifactFile '.' fast path & opts.scopes reuse + buildHudSnapshot prediscoveredScopes + SSE dedupe & ceilings
      const h32ScopeWs = path.join(h32Root, 'scope-ws');
      fs.mkdirSync(path.join(h32ScopeWs, '.omagy', 'artifacts', 'ideas'), { recursive: true });
      fs.mkdirSync(path.join(h32ScopeWs, 'sub', '.omagy', 'artifacts', 'ideas'), { recursive: true });
      fs.mkdirSync(path.join(h32ScopeWs, 'sub', '.omagy', 'state'), { recursive: true });
      fs.writeFileSync(path.join(h32ScopeWs, '.omagy', 'artifacts', 'ideas', 'root-fast.md'), '# Root Fast\n', 'utf8');
      fs.writeFileSync(path.join(h32ScopeWs, 'sub', '.omagy', 'artifacts', 'ideas', 'child-art.md'), '# Child Art\n', 'utf8');
      fs.writeFileSync(path.join(h32ScopeWs, 'sub', '.omagy', 'state', 'ralplan-state.json'), JSON.stringify({
        mode: 'ralplan', active: true, current_phase: 'review', updated_at: new Date(baseNowMs).toISOString(),
      }), 'utf8');

      const rootArt = resolveSafeArtifactFile(h32ScopeWs, '.omagy/artifacts/ideas/root-fast.md');
      const rootRealH32 = canonicalizePath(h32ScopeWs);
      const subRealH32 = canonicalizePath(path.join(h32ScopeWs, 'sub'));
      const subScopeEntry = { root: subRealH32, scope: 'sub', omagyDir: path.join(subRealH32, '.omagy') };
      const rootScopeEntry = { root: rootRealH32, scope: '.', omagyDir: path.join(rootRealH32, '.omagy') };
      const childWithScopes = resolveSafeArtifactFile(h32ScopeWs, 'sub/.omagy/artifacts/ideas/child-art.md', { scopes: [subScopeEntry] });
      const childEmptyScopes = resolveSafeArtifactFile(h32ScopeWs, 'sub/.omagy/artifacts/ideas/child-art.md', { scopes: [] });
      const snapAutoH32 = buildHudSnapshot([h32ScopeWs], baseNowMs);
      const snapPreH32 = buildHudSnapshot([h32ScopeWs], baseNowMs, '', {
        prediscoveredScopes: new Map([[rootRealH32, [rootScopeEntry, subScopeEntry]]]),
      });
      const snapRootOnlyH32 = buildHudSnapshot([h32ScopeWs], baseNowMs, '', {
        prediscoveredScopes: new Map([[rootRealH32, [rootScopeEntry]]]),
      });
      // Verify bounded wikiPageCache invalidates on file edit, recomputes `expired` live against nowMs, AND isolates per-snapshot tags/links arrays
      const h32WikiDir = path.join(h32ScopeWs, 'omagy_wiki');
      fs.mkdirSync(h32WikiDir, { recursive: true });
      const h32WikiPage = path.join(h32WikiDir, 'cache-note.md');
      fs.writeFileSync(h32WikiPage, '---\ntitle: Note v1\ncategory: pattern\ntags:\n  - alpha\nexpires: 2026-06-01\n---\nBody v1 [[other-note]]\n', 'utf8');
      const beforeExpMs = Date.parse('2026-05-01T00:00:00Z');
      const afterExpMs = Date.parse('2026-07-01T00:00:00Z');
      const wSnap1 = buildHudSnapshot([h32ScopeWs], beforeExpMs);
      const wEntry1 = wSnap1.wiki?.entries?.find((e) => e.slug === 'cache-note');
      if (wEntry1) {
        wEntry1.tags.push('POISON_TAG');
        wEntry1.links.push('POISON_LINK');
      }
      const wSnap2 = buildHudSnapshot([h32ScopeWs], afterExpMs);
      const wEntry2 = wSnap2.wiki?.entries?.find((e) => e.slug === 'cache-note');
      fs.writeFileSync(h32WikiPage, '---\ntitle: Note v2\ncategory: pattern\ntags:\n  - beta\nexpires: 2026-06-01\n---\nBody v2 edited\n', 'utf8');
      bumpFuture(h32WikiPage, 10);
      const wSnap3 = buildHudSnapshot([h32ScopeWs], beforeExpMs);
      const wikiCacheOk = wEntry1?.expired === false
        && wEntry2?.expired === true
        && Array.isArray(wEntry2?.tags) && !wEntry2.tags.includes('POISON_TAG')
        && Array.isArray(wEntry2?.links) && !wEntry2.links.includes('POISON_LINK') && wEntry2.links.includes('other-note')
        && wSnap3.wiki?.entries?.find((e) => e.slug === 'cache-note')?.title === 'Note v2'
        && wSnap3.wiki?.entries?.find((e) => e.slug === 'cache-note')?.body === 'Body v2 edited';
      const mainSrcH32 = fs.readFileSync(HUD_MAIN_PATH, 'utf8');
      h32BOk = Boolean(rootArt && rootArt.filePath.endsWith('root-fast.md'))
        && Boolean(childWithScopes && childWithScopes.filePath.endsWith('child-art.md'))
        && childEmptyScopes === null
        && snapPreH32.digest === snapAutoH32.digest
        && JSON.stringify(snapPreH32.trackedScopes) === JSON.stringify(snapAutoH32.trackedScopes)
        && snapRootOnlyH32.trackedScopes.length === 1
        && snapRootOnlyH32.trackedScopes[0]?.scope === '.'
        && wikiCacheOk
        && mainSrcH32.includes('MAX_PLUGIN_CATALOG_CACHE_ENTRIES = 8')
        && mainSrcH32.includes('sendSnapshotFrame(false, scopesByRoot)')
        && mainSrcH32.includes('sendSnapshotFrame(true, initScopes)')
        && Buffer.byteLength(mainSrcH32, 'utf8') < 175000
        && !mainSrcH32.includes("from './selftest.mjs'")
        && !/execFileSync\(\s*['"]git['"]/.test(mainSrcH32);

      // H32c: buildBacklinksIndex p.links fast path + fallback when links omitted
      const blH32 = buildBacklinksIndex([
        { slug: 'a', links: ['b'], body: '[[ignored-when-links-present]]' },
        { slug: 'x', body: 'See [[y]] and `[[inline-code]]`\n```md\n[[fenced-code]]\n```' },
      ]);
      h32COk = JSON.stringify(blH32.b) === JSON.stringify(['a'])
        && blH32['ignored-when-links-present'] === undefined
        && JSON.stringify(blH32.y) === JSON.stringify(['x'])
        && blH32['inline-code'] === undefined
        && blH32['fenced-code'] === undefined;

      // H32d: Client vm verification — hoisted syncWorkspaceSwitcher, dirtyViews lazy render, unconditional setTab flush, single-render navigateToWikiSlug, & SSE LIVE poll guard
      const scriptMatch = /<script>\s*([\s\S]*?)\s*<\/script>\s*<\/body>/i.exec(HUD_HTML);
      if (scriptMatch && HUD_HTML.includes('setInterval(loadSnapshot, 15000)')) {
        const makeClassList = (initial = []) => {
          const set = new Set(initial);
          return {
            add: (...cls) => cls.forEach((c) => set.add(c)),
            remove: (...cls) => cls.forEach((c) => set.delete(c)),
            toggle: (c, force) => {
              if (force === undefined) { if (set.has(c)) { set.delete(c); return false; } set.add(c); return true; }
              if (force) set.add(c); else set.delete(c);
              return Boolean(force);
            },
            contains: (c) => set.has(c),
          };
        };
        const makeEl = (id, tagName = 'DIV', opts = {}) => {
          const children = [];
          const attrs = new Map();
          const el = {
            id,
            tagName: String(tagName).toUpperCase(),
            dataset: { ...(opts.dataset || {}) },
            style: { setProperty: () => {} },
            classList: makeClassList(opts.classes || []),
            innerHTML: '',
            textContent: '',
            value: '',
            title: '',
            hidden: false,
            open: false,
            scrollLeft: 0,
            scrollTop: 0,
            offsetWidth: 0,
            offsetHeight: 0,
            offsetLeft: 0,
            offsetTop: 0,
            addEventListener: () => {},
            setAttribute: (k, v) => attrs.set(k, String(v)),
            getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
            querySelector: () => null,
            querySelectorAll: () => [],
            focus: () => {},
            appendChild: (ch) => { children.push(ch); return ch; },
            contains: (target) => target === el || children.includes(target),
          };
          return el;
        };
        const byId = new Map();
        const reg = (id, tag = 'DIV', opts = {}) => { const e = makeEl(id, tag, opts); byId.set(id, e); return e; };
        reg('hud-main-shell', 'DIV');
        reg('status-line', 'DIV');
        reg('sse-status-pill', 'SPAN');
        const wsWrapEl = reg('workspace-select-wrap', 'DIV', { classes: ['hidden-pane'] });
        const wsSelectEl = reg('workspace-root-select', 'SELECT');
        reg('main-tab-bar', 'NAV', { dataset: { slidingTabs: 'main' } });
        reg('refresh-btn', 'BUTTON');
        reg('artifact-drawer', 'ASIDE');
        reg('cmd-palette', 'DIV');
        reg('cmd-palette-backdrop', 'DIV');
        reg('cmd-palette-input', 'INPUT');
        reg('cmd-palette-list', 'DIV');
        reg('view-overview', 'DIV');
        reg('view-workflows', 'DIV');
        const viewSkillsEl = reg('view-skills', 'DIV');
        const skillInputEl = makeEl('skill-search-input', 'INPUT');
        viewSkillsEl.appendChild(skillInputEl);
        reg('view-subagents', 'DIV');
        reg('view-wiki', 'DIV');
        const tabBtns = ['overview', 'workflows', 'skills', 'subagents', 'wiki'].map((v) =>
          makeEl(`tab-${v}`, 'BUTTON', { dataset: { view: v } }),
        );
        const intervalsH32 = [];
        let fetchCountH32 = 0;
        let fetchEnabledH32 = false;
        const mockDoc = {
          visibilityState: 'visible',
          hidden: false,
          activeElement: null,
          documentElement: makeEl('html', 'HTML'),
          getElementById: (id) => byId.get(id) || null,
          querySelector: () => null,
          querySelectorAll: (sel) => (sel === '.tab-btn[data-view]' ? tabBtns : []),
          createElement: (tag) => makeEl('', tag),
          addEventListener: () => {},
          contains: () => true,
        };
        class MockElement {}
        class MockEventSource {
          constructor(url) { this.url = url; this.readyState = 0; }
          addEventListener() {}
          close() { this.readyState = 2; }
        }
        const mockWin = {
          location: { search: '?view=skills' },
          history: { replaceState: () => {} },
          scrollX: 0,
          scrollY: 0,
          scrollTo: () => {},
          addEventListener: () => {},
          EventSource: MockEventSource,
          matchMedia: () => ({ matches: true }),
        };
        mockWin.parent = mockWin;
        mockWin.top = mockWin;
        const vmCtx = vm.createContext({
          window: mockWin,
          document: mockDoc,
          URLSearchParams,
          Element: MockElement,
          HTMLElement: MockElement,
          EventSource: MockEventSource,
          CSS: { escape: (s) => String(s) },
          getComputedStyle: () => ({ getPropertyValue: () => '' }),
          setTimeout: () => 0,
          clearTimeout: () => {},
          setInterval: (fn, ms) => { intervalsH32.push({ fn, ms }); return intervalsH32.length; },
          clearInterval: () => {},
          requestAnimationFrame: () => 0,
          cancelAnimationFrame: () => {},
          fetch: async () => {
            fetchCountH32 += 1;
            if (!fetchEnabledH32) return { ok: false, status: 503, json: async () => ({}) };
            return { ok: true, status: 200, json: async () => ({ digest: 'dig-poll', workspace: '/ws/alpha', workspaces: ['/ws/alpha', '/ws/beta'], modes: [], catalog: { skills: [], subagents: [], workflows: [] }, wiki: { entries: [], lint: {}, agreements: [] } }) };
          },
          console,
        });
        vm.runInContext(scriptMatch[1], vmCtx);
        const h32VmRes = await vm.runInContext(`(async () => {
          const counts = { overview: 0, workflows: 0, skills: 0, subagents: 0, wiki: 0 };
          const origOv = renderOverview; renderOverview = function(d) { counts.overview++; return origOv(d); };
          const origWf = renderWorkflows; renderWorkflows = function(d) { counts.workflows++; return origWf(d); };
          const origSk = renderSkills; renderSkills = function(d) { counts.skills++; return origSk(d); };
          const origSa = renderSubagents; renderSubagents = function(d) { counts.subagents++; return origSa(d); };
          const origWk = renderWiki; renderWiki = function(d) { counts.wiki++; return origWk(d); };

          const snap1 = {
            digest: 'dig-1',
            workspace: '/ws/alpha',
            activeRoot: '/ws/alpha',
            workspaces: ['/ws/alpha', '/ws/beta'],
            trackedScopes: [{ scope: '.', path: '/ws/alpha' }],
            modes: [],
            catalog: {
              skills: [{ name: 'demo', category: 'Execution & Teams', description: 'Demo', howToUse: 'Demo', quickStart: '/demo', flags: [], references: [] }],
              subagents: [{ name: 'executor', lane: 'Execution & Debugging', cliModel: 'inherit', whenToUse: 'Exec', defaultPrompt: 'Run' }],
              workflows: [],
            },
            wiki: {
              entries: [
                { slug: 'alpha', title: 'Alpha', category: 'pattern', links: ['beta'], body: 'Alpha body' },
                { slug: 'beta', title: 'Beta', category: 'pattern', links: [], body: 'Beta body' },
              ],
              lint: {},
              agreements: [],
            },
          };

          applySnapshot(snap1, true);
          const bootSkillsOnly = activeView === 'skills'
            && counts.skills === 1
            && counts.overview === 0
            && counts.workflows === 0
            && counts.subagents === 0
            && counts.wiki === 0;
          const wsSwitcherBootOk = document.getElementById('workspace-root-select').innerHTML.includes('/ws/alpha')
            && document.getElementById('workspace-root-select').innerHTML.includes('/ws/beta')
            && !document.getElementById('workspace-select-wrap').classList.contains('hidden-pane');

          setTab('overview');
          const switchOvOnce = counts.overview === 1 && !dirtyViews.has('overview');
          setTab('overview');
          const repeatOvNoop = counts.overview === 1;

          window.navigateToWikiSlug('alpha');
          const crossTabWikiOnce = activeView === 'wiki' && selectedWikiSlug === 'alpha' && counts.wiki === 1;

          window.navigateToWikiSlug('beta');
          const sameTabWikiOnce = activeView === 'wiki' && selectedWikiSlug === 'beta' && counts.wiki === 2;

          setTab('skills');
          const skillsCleanSwitch = counts.skills === 1;
          return { bootSkillsOnly, wsSwitcherBootOk, switchOvOnce, repeatOvNoop, crossTabWikiOnce, sameTabWikiOnce, skillsCleanSwitch, countsBeforeEdit: counts.skills };
        })()`, vmCtx);

        // Background isEditingInContainer deferral vs explicit setTab flush
        mockDoc.activeElement = skillInputEl;
        const h32EditRes = await vm.runInContext(`(async () => {
          const prevSkills = renderSkills;
          let editSkillRenders = 0;
          renderSkills = function(d) { editSkillRenders++; return prevSkills(d); };
          applySnapshot({
            digest: 'dig-2',
            workspace: '/ws/alpha',
            activeRoot: '/ws/alpha',
            workspaces: ['/ws/alpha', '/ws/gamma'],
            trackedScopes: [{ scope: '.', path: '/ws/alpha' }],
            modes: [],
            catalog: { skills: [], subagents: [], workflows: [] },
            wiki: { entries: [], lint: {}, agreements: [] },
          }, false);
          const deferredBg = editSkillRenders === 0 && dirtyViews.has('skills');
          const switcherStillUpdated = document.getElementById('workspace-root-select').innerHTML.includes('/ws/gamma');
          setTab('skills');
          const explicitSetTabFlushed = editSkillRenders === 1 && !dirtyViews.has('skills');
          return { deferredBg, switcherStillUpdated, explicitSetTabFlushed };
        })()`, vmCtx);
        mockDoc.activeElement = null;

        // SSE LIVE poll suppression check
        fetchCountH32 = 0;
        fetchEnabledH32 = true;
        const h32SseRes = await vm.runInContext(`(async () => {
          activeEventSource = { readyState: 1, close() {} };
          await loadSnapshot(false);
          return true;
        })()`, vmCtx);
        const liveSkipped = h32SseRes && fetchCountH32 === 0;
        await vm.runInContext(`(async () => { await loadSnapshot(true); })()`, vmCtx);
        const forceFetched = fetchCountH32 === 1;
        await vm.runInContext(`(async () => {
          activeEventSource = { readyState: 2, close() {} };
          await loadSnapshot(false);
        })()`, vmCtx);
        const closedFetched = fetchCountH32 === 2;

        h32DOk = Boolean(
          h32VmRes.bootSkillsOnly
          && h32VmRes.wsSwitcherBootOk
          && h32VmRes.switchOvOnce
          && h32VmRes.repeatOvNoop
          && h32VmRes.crossTabWikiOnce
          && h32VmRes.sameTabWikiOnce
          && h32VmRes.skillsCleanSwitch
          && h32EditRes.deferredBg
          && h32EditRes.switcherStillUpdated
          && h32EditRes.explicitSetTabFlushed
          && liveSkipped
          && forceFetched
          && closedFetched
          && intervalsH32.some((it) => it.ms === 15000)
          && wsWrapEl && wsSelectEl,
        );
      }
    } finally {
      rmDirSafe(h32Root);
    }
    const h32Ok = h32AOk && h32BOk && h32COk && h32DOk;

    // H33: Unconditional Host allowlist (GET + POST), 4-layer POST CSRF guards in both modes,
    // hermetic two-loader createLiveHudHtmlLoader freeze, and SSE watcher teardown/resync + broadcastSnapshot.
    const h33Root = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h33-'));
    let h33HostOk = false;
    let h33PostGuardOk = false;
    let h33LoaderOk = false;
    let h33SseRegistryOk = false;
    let h33DeskStarted = null;
    let h33SseSrv = null;
    try {
      const h33Ws = path.join(h33Root, 'ws');
      const h33OtherWs = path.join(h33Root, 'other-ws');
      const h33StateDir = path.join(h33Ws, '.omagy', 'state');
      const h33OtherStateDir = path.join(h33OtherWs, '.omagy', 'state');
      fs.mkdirSync(h33StateDir, { recursive: true });
      fs.mkdirSync(h33OtherStateDir, { recursive: true });
      fs.writeFileSync(path.join(h33StateDir, 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'ralplan', iteration: 1, updated_at: new Date(baseNowMs - 5000).toISOString(),
      }));
      fs.writeFileSync(path.join(h33OtherStateDir, 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'interview', iteration: 1, updated_at: new Date(baseNowMs - 5000).toISOString(),
      }));

      const h33AgySrv = createHudServer('h33-agy', { workspaceRoot: h33Ws, runner: mockRunner });
      const h33OpenSrv = createHudServer('h33-open', { workspaceRoot: h33Ws, statusRequiresToken: false, runner: mockRunner });
      const h33DeskSrv = createHudServer('h33-desk', { desktopServe: true, workspaceRoot: h33Ws, runner: mockRunner, sameUidVerifier: () => true });

      let desktopDefaultAutoCheckOk = true;
      if (!sandboxLoopbackSkipped) {
        h33DeskStarted = await startDesktopHudServer({
          workspace: h33Ws,
          host: 'codex',
          port: 0,
          registry: false,
          clipboardRunner: () => {},
        });
        desktopDefaultAutoCheckOk = h33DeskStarted.server.autoCheckUpdates === false;
      }

      const checkForbiddenHost = (r) => r.status === 403
        && r.json?.ok === false
        && r.json?.error === 'forbidden_host'
        && String(r.headers?.['X-Content-Type-Options'] || r.headers?.['x-content-type-options'] || '').toLowerCase() === 'nosniff';

      const agyGetMissingHost = await invokeHttp('GET', '/api/status', { host: '' }, undefined, h33OpenSrv);
      const agyGetEvilHost = await invokeHttp('GET', '/api/status', { Host: 'evil.com:43123' }, undefined, h33OpenSrv);
      const agyRootEvilHost = await invokeHttp('GET', '/', { Host: 'evil.com:43123' }, undefined, h33OpenSrv);
      const agyGetLoopbackLocalhost = await invokeHttp('GET', '/api/status', { Host: 'localhost:43123' }, undefined, h33OpenSrv);
      const agyGetLoopbackIpv6 = await invokeHttp('GET', '/api/status', { Host: '[::1]:43123' }, undefined, h33OpenSrv);
      const deskGetMissingHost = await invokeHttp('GET', '/api/status', { host: '', 'x-sidecar-token': 'h33-desk' }, undefined, h33DeskSrv);
      const deskGetEvilHost = await invokeHttp('GET', '/api/status', { Host: 'evil.com:43123', 'x-sidecar-token': 'h33-desk' }, undefined, h33DeskSrv);
      const agyPostDispatchMissingHost = await invokeHttp('POST', '/api/dispatch', { host: '', 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33AgySrv);
      const agyPostDispatchEvilHost = await invokeHttp('POST', '/api/dispatch', { Host: 'evil.com:43123', 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33AgySrv);
      const agyPostWfEvilHost = await invokeHttp('POST', '/api/workflow-control', { Host: 'evil.com:43123', 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy' }, { action: 'pause' }, h33AgySrv);
      const deskPostDispatchMissingHost = await invokeHttp('POST', '/api/dispatch', { host: '', 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33DeskSrv);
      const deskPostDispatchEvilHost = await invokeHttp('POST', '/api/dispatch', { Host: 'evil.com:43123', 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33DeskSrv);
      const deskPostWfEvilHost = await invokeHttp('POST', '/api/workflow-control', { Host: 'evil.com:43123', 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk' }, { action: 'pause' }, h33DeskSrv);

      h33HostOk = process.env.OMAGY_SELFTEST === '1'
        && h33AgySrv.autoCheckUpdates === false
        && h33OpenSrv.autoCheckUpdates === false
        && h33DeskSrv.autoCheckUpdates === false
        && desktopDefaultAutoCheckOk
        && checkForbiddenHost(agyGetMissingHost)
        && checkForbiddenHost(agyGetEvilHost)
        && checkForbiddenHost(agyRootEvilHost)
        && agyGetLoopbackLocalhost.status === 200
        && agyGetLoopbackIpv6.status === 200
        && checkForbiddenHost(deskGetMissingHost)
        && checkForbiddenHost(deskGetEvilHost)
        && checkForbiddenHost(agyPostDispatchMissingHost)
        && checkForbiddenHost(agyPostDispatchEvilHost)
        && checkForbiddenHost(agyPostWfEvilHost)
        && checkForbiddenHost(deskPostDispatchMissingHost)
        && checkForbiddenHost(deskPostDispatchEvilHost)
        && checkForbiddenHost(deskPostWfEvilHost);

      const agyBadOriginDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy', Origin: 'http://evil.com' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33AgySrv);
      const agyBadOriginWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy', Origin: 'http://evil.com' }, { action: 'pause' }, h33AgySrv);
      const agyBadSiteDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy', 'Sec-Fetch-Site': 'cross-site' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33AgySrv);
      const agyBadSiteWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy', 'Sec-Fetch-Site': 'cross-site' }, { action: 'pause' }, h33AgySrv);
      const agyBadCtDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'text/plain', 'x-sidecar-token': 'h33-agy' }, 'plain', h33AgySrv);
      const agyBadCtWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'text/plain', 'x-sidecar-token': 'h33-agy' }, 'plain', h33AgySrv);
      const agySameOriginOk = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-agy', Origin: 'http://127.0.0.1:43123', 'Sec-Fetch-Site': 'same-origin' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33AgySrv);
      const deskBadOriginDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk', Origin: 'http://evil.com' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33DeskSrv);
      const deskBadOriginWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk', Origin: 'http://evil.com' }, { action: 'pause' }, h33DeskSrv);
      const deskBadSiteDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk', 'Sec-Fetch-Site': 'cross-site' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33DeskSrv);
      const deskBadSiteWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'application/json', 'x-sidecar-token': 'h33-desk', 'Sec-Fetch-Site': 'cross-site' }, { action: 'pause' }, h33DeskSrv);
      const deskBadCtDispatch = await invokeHttp('POST', '/api/dispatch', { 'content-type': 'text/plain', 'x-sidecar-token': 'h33-desk' }, 'plain', h33DeskSrv);
      const deskBadCtWf = await invokeHttp('POST', '/api/workflow-control', { 'content-type': 'text/plain', 'x-sidecar-token': 'h33-desk' }, 'plain', h33DeskSrv);
      const h33DeskTok = 'h33-desk';
      const deskQueryTokReject = await invokeHttp('POST', `/api/dispatch?token=${h33DeskTok}`, { 'content-type': 'application/json' }, { mode: 'active-chat', prompt: '/hud', conversationId: 'conv-explicit-9999' }, h33DeskSrv);

      h33PostGuardOk = agyBadOriginDispatch.status === 403 && agyBadOriginDispatch.json?.error === 'forbidden_origin'
        && agyBadOriginWf.status === 403 && agyBadOriginWf.json?.error === 'forbidden_origin'
        && agyBadSiteDispatch.status === 403 && agyBadSiteDispatch.json?.error === 'forbidden_fetch_site'
        && agyBadSiteWf.status === 403 && agyBadSiteWf.json?.error === 'forbidden_fetch_site'
        && agyBadCtDispatch.status === 415
        && agyBadCtWf.status === 415
        && agySameOriginOk.status === 200 && agySameOriginOk.json?.ok === true
        && deskBadOriginDispatch.status === 403 && deskBadOriginDispatch.json?.error === 'forbidden_origin'
        && deskBadOriginWf.status === 403 && deskBadOriginWf.json?.error === 'forbidden_origin'
        && deskBadSiteDispatch.status === 403 && deskBadSiteDispatch.json?.error === 'forbidden_fetch_site'
        && deskBadSiteWf.status === 403 && deskBadSiteWf.json?.error === 'forbidden_fetch_site'
        && deskBadCtDispatch.status === 415
        && deskBadCtWf.status === 415
        && deskQueryTokReject.status === 401 && deskQueryTokReject.json?.error === 'unauthorized';

      // Hermetic two-loader createLiveHudHtmlLoader test
      const plugA = path.join(h33Root, 'plug-a');
      const plugB = path.join(h33Root, 'plug-b');
      fs.mkdirSync(plugA, { recursive: true });
      fs.mkdirSync(plugB, { recursive: true });
      const uiA = path.join(plugA, 'ui.mjs');
      const clientA = path.join(plugA, 'client.mjs');
      const uiB = path.join(plugB, 'ui.mjs');
      const clientB = path.join(plugB, 'client.mjs');
      fs.writeFileSync(path.join(plugA, 'plugin.json'), JSON.stringify({ version: '0.15.2' }));
      fs.writeFileSync(path.join(plugB, 'plugin.json'), JSON.stringify({ version: '0.15.2' }));
      fs.writeFileSync(clientA, 'export function renderHudClientScript() { return "clientA-v1"; }\n');
      fs.writeFileSync(uiA, 'export function renderHudHtml(fn) { return `<html>A-init:${fn ? fn() : ""}</html>`; }\n');
      fs.writeFileSync(clientB, 'export function renderHudClientScript() { return "clientB-v1"; }\n');
      fs.writeFileSync(uiB, 'export function renderHudHtml(fn) { return `<html>B-init:${fn ? fn() : ""}</html>`; }\n');

      const loaderA = createLiveHudHtmlLoader({ pluginRoot: plugA, uiModulePath: uiA, clientModulePath: clientA, initialHtml: '<html>A-seed</html>' });
      const loaderB = createLiveHudHtmlLoader({ pluginRoot: plugB, uiModulePath: uiB, clientModulePath: clientB, initialHtml: '<html>B-seed</html>' });
      const aInitHtml = await loaderA.getLiveHtml();
      const tPlus2 = new Date(Date.now() + 2000);
      fs.writeFileSync(uiA, 'export function renderHudHtml(fn) { return `<html>A-hot-0.15.2:${fn ? fn() : ""}</html>`; }\n');
      fs.utimesSync(uiA, tPlus2, tPlus2);
      const aHotHtml = await loaderA.getLiveHtml();
      const aReloadBeforeBump = loaderA.isReloadRequired();

      const tPlus4 = new Date(Date.now() + 4000);
      fs.writeFileSync(path.join(plugA, 'plugin.json'), JSON.stringify({ version: '0.16.0' }));
      fs.writeFileSync(uiA, 'export function renderHudHtml() { return "<html>A-vNEW-SHOULD-NOT-LOAD</html>"; }\n');
      fs.utimesSync(uiA, tPlus4, tPlus4);
      const aFrozenHtml = await loaderA.getLiveHtml();

      fs.writeFileSync(uiB, 'export function renderHudHtml(fn) { return `<html>B-hot-0.15.2:${fn ? fn() : ""}</html>`; }\n');
      fs.utimesSync(uiB, tPlus2, tPlus2);
      const bHotHtml = await loaderB.getLiveHtml();

      const h33HtmlSrv = createHudServer('h33-html', {
        workspaceRoot: h33Ws,
        pluginRoot: plugA,
        bootPluginVersion: '0.15.2',
        uiModulePath: uiA,
        clientModulePath: clientA,
        initialHtml: '<html>srv-frozen-0.15.2</html>',
      });
      const h33HtmlRootRes = await invokeHttp('GET', '/', {}, undefined, h33HtmlSrv);

      h33LoaderOk = loaderA.bootVersion === '0.15.2'
        && aInitHtml === '<html>A-seed</html>'
        && aHotHtml === '<html>A-hot-0.15.2:clientA-v1</html>'
        && !aReloadBeforeBump
        && loaderA.getDiskVersion() === '0.16.0'
        && loaderA.isReloadRequired() === true
        && aFrozenHtml === '<html>A-hot-0.15.2:clientA-v1</html>'
        && !aFrozenHtml.includes('vNEW-SHOULD-NOT-LOAD')
        && loaderB.bootVersion === '0.15.2'
        && loaderB.getDiskVersion() === '0.15.2'
        && loaderB.isReloadRequired() === false
        && bHotHtml === '<html>B-hot-0.15.2:clientB-v1</html>'
        && h33HtmlSrv.getHtmlLoader().bootVersion === '0.15.2'
        && h33HtmlSrv.isHudReloadRequired() === true
        && h33HtmlRootRes.status === 200
        && h33HtmlRootRes.text === '<html>srv-frozen-0.15.2</html>';

      // SSE watcher registry: closeWatchersForPath (direct + ancestor recursive) + resync() + broadcastSnapshot()
      h33SseSrv = createHudServer('h33-sse', { debounceMs: 30, sseHeartbeatMs: 500, maxSseClients: 4 });
      const cAncestor = openSseClient(`/api/events?workspaces=${encodeURIComponent(JSON.stringify([h33Ws]))}`, { 'X-Sidecar-Token': 'h33-sse' }, h33SseSrv);
      const cDirect = openSseClient(`/api/events?workspaces=${encodeURIComponent(JSON.stringify([h33StateDir]))}`, { 'X-Sidecar-Token': 'h33-sse' }, h33SseSrv);
      const cOther = openSseClient(`/api/events?workspaces=${encodeURIComponent(JSON.stringify([h33OtherWs]))}`, { 'X-Sidecar-Token': 'h33-sse' }, h33SseSrv);
      await Promise.all([cAncestor.waitForFrame(1), cDirect.waitForFrame(1), cOther.waitForFrame(1)]);

      const close1 = h33SseSrv.closeWatchersForPath(h33StateDir);
      const close2 = h33SseSrv.closeWatchersForPath(h33StateDir);
      close2.resync();
      const close3 = h33SseSrv.closeWatchersForPath(h33StateDir);
      close3.resync();
      close1.resync();
      const closeAfterResync = h33SseSrv.closeWatchersForPath(h33StateDir);
      closeAfterResync.resync();

      const otherCountBefore = cOther.frames.length;
      fs.writeFileSync(path.join(h33OtherStateDir, 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'ultragoal', iteration: 2, updated_at: new Date().toISOString(),
      }));
      await cOther.waitForFrame(otherCountBefore + 1);

      const ancCountBefore = cAncestor.frames.length;
      fs.writeFileSync(path.join(h33StateDir, 'autopilot-state.json'), JSON.stringify({
        mode: 'autopilot', active: true, current_phase: 'verify', iteration: 2, updated_at: new Date().toISOString(),
      }));
      await cAncestor.waitForFrame(ancCountBefore + 1);

      const ancBeforeBroadcast = cAncestor.frames.length;
      const otherBeforeBroadcast = cOther.frames.length;
      h33SseSrv.broadcastSnapshot(true);
      await Promise.all([
        cAncestor.waitForFrame(ancBeforeBroadcast + 1),
        cOther.waitForFrame(otherBeforeBroadcast + 1),
      ]);
      h33SseSrv.closeAllSseClients();

      h33SseRegistryOk = close1.closedCount >= 2
        && typeof close1.resync === 'function'
        && close2.closedCount === 0
        && close3.closedCount === 0
        && closeAfterResync.closedCount >= 2
        && cAncestor.frames.length >= ancBeforeBroadcast + 1
        && cOther.frames.length >= otherBeforeBroadcast + 1
        && h33SseSrv.getActiveSseClientCount() === 0;
    } finally {
      h33SseSrv?.closeAllSseClients?.();
      if (h33DeskStarted) {
        h33DeskStarted.server.closeAllSseClients?.();
        await new Promise((resolve) => h33DeskStarted.server.close(() => resolve()));
      }
      rmDirSafe(h33Root);
    }
    const h33Ok = h33HostOk && h33PostGuardOk && h33LoaderOk && h33SseRegistryOk;

    // H34: HUD 6th Board tab — static HTML/CSS/H18/H31 guards, H8 zero-mutation, cold-start workspace gate,
    // full CRUD + CAS 409 + secret 422 + optional-patch archive + symlink/foreign rejection, XSS escape,
    // SSE Mirror #12 live push, and client VM checks (Command Palette board icon, isEditingInContainer, H32d, renderBoard).
    const h34Root = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h34-'));
    const prevOmagyWorkspaceH34 = process.env.OMAGY_WORKSPACE;
    let h34StaticOk = false;
    let h34ZeroMutAndColdOk = false;
    let h34CrudOk = false;
    let h34XssOk = false;
    let h34SseOk = false;
    let h34VmOk = false;
    let h34SseSrv = null;
    try {
      delete process.env.OMAGY_WORKSPACE;

      // 1. Static HTML, 6 views, responsive CSS, & H18/H31 invariants
      const narrow420BlockMatch = /@container\s+hud\s*\(max-width:\s*420px\)\s*\{([\s\S]*?)\n\s*\}\s*\n\s*@container\s+hud\s*\(max-width:\s*380px\)/i.exec(HUD_HTML);
      const narrow420Css = narrow420BlockMatch ? narrow420BlockMatch[1] : '';
      const narrow580Match = /@container\s+hud\s*\(max-width:\s*580px\)\s*\{([\s\S]*?)\n\s*\}/i.exec(HUD_HTML);
      const forcedColorsMatch = /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\s*\}\s*\n\s*<\/style>/i.exec(HUD_HTML);
      h34StaticOk = Array.isArray(ALLOWED_VIEWS)
        && ALLOWED_VIEWS.length === 6
        && ALLOWED_VIEWS[1] === 'board'
        && ALLOWED_VIEWS[2] === 'wiki'
        && HUD_HTML.includes('data-view="board"')
        && HUD_HTML.includes('id="view-board"')
        && HUD_HTML.includes('<nav class="hud-nav-wrap" aria-label="HUD navigation">')
        && HUD_HTML.includes('id="tab-board"')
        && HUD_HTML.includes('id="tab-count-board"')
        && HUD_HTML.includes('id="tab-count-skills"')
        && HUD_HTML.includes('aria-controls="view-board"')
        && HUD_HTML.includes('id="view-board" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-board"')
        && HUD_HTML.includes('id="hud-live-polite" class="sr-only" aria-live="polite" aria-atomic="true"')
        && HUD_HTML.includes('id="hud-live-assertive" class="sr-only" aria-live="assertive" aria-atomic="true"')
        && HUD_HTML.includes('id="hud-dd-portal"')
        && HUD_HTML.includes('.update-toggle-label input[type="checkbox"] {')
        && HUD_HTML.includes('appearance: none;')
        && HUD_HTML.includes('role="switch"')
        && HUD_HTML.includes('--hud-scrollbar-thumb:')
        && HUD_HTML.includes('@media (prefers-contrast: more)')
        && HUD_HTML.includes('*::-webkit-scrollbar {')
        && HUD_HTML.includes('body.is-scrolling::-webkit-scrollbar-thumb,')
        && HUD_HTML.includes('.is-scrolling::-webkit-scrollbar-thumb {')
        && HUD_HTML.includes('scrollbar-color: transparent transparent;')
        && HUD_HTML.includes('@supports (-moz-appearance: none)')
        && (HUD_HTML.match(/scrollbar-width:\s*thin\b/g) || []).length === 1
        && HUD_HTML.indexOf('.hud-dd-btn.hud-dd-btn-filter {') > HUD_HTML.indexOf('.hud-dd-btn {')
        && HUD_HTML.includes('minmax(min(100%, 300px), 440px)')
        && HUD_HTML.includes('.catalog-search-row {')
        && HUD_HTML.includes('.board-card-clickable {')
        && HUD_HTML.includes('table.hud-table.ug-goals-table tr.goal-row-clickable {')
        && HUD_HTML.includes('.skill-card-head {')
        && HUD_HTML.includes('.skill-flags-row {')
        && HUD_HTML.includes('.row-card-clickable {')
        && HUD_HTML.includes('.skill-card-clickable {')
        && HUD_HTML.includes('.board-card-draggable {')
        && HUD_HTML.includes('.board-col.is-drop-target {')
        && HUD_HTML.includes('.folder-git-sync-bar {')
        && !HUD_HTML.includes('board-preset-bar')
        && /<aside id="artifact-drawer"[^>]*\binert\b/.test(HUD_HTML)
        && /<div id="cmd-palette"[^>]*\binert\b/.test(HUD_HTML)
        && HUD_HTML.includes('--hud-control-border:')
        && HUD_HTML.includes('--hud-warn-ink: #92400e;')
        && narrow420Css.includes('flex: 1 1 auto')
        && narrow420Css.includes('font-size: 12px')
        && narrow420Css.includes('letter-spacing: -0.01em')
        && narrow420Css.includes('.tab-count')
        && Boolean(narrow580Match && narrow580Match[1].includes('.board-kanban-grid'))
        && Boolean(forcedColorsMatch
          && forcedColorsMatch[1].includes('--hud-scrollbar-thumb: CanvasText')
          && forcedColorsMatch[1].includes('.board-card')
          && forcedColorsMatch[1].includes('.board-view-btn[aria-pressed="true"]')
          && forcedColorsMatch[1].includes('.tab-pill-indicator')
          && forcedColorsMatch[1].includes('button:disabled'))
        && !/font-size\s*:\s*(?:[0-9]|1[01])(?:\.[0-9]+)?px\b/i.test(HUD_HTML)
        && !/https?:\/\//i.test(HUD_HTML)
        && !/onclick="[^"]*\$\{/.test(HUD_HTML)
        && !HUD_HTML.includes('Plugin Settings')
        && !HUD_HTML.includes('plugin://');

      // 2 & 3. Fresh workspace zero-mutation (H8) + cold-start query-string self-vetting rejection + ?token= 401
      const h34Ws = path.join(h34Root, 'ws-main');
      const h34ForeignWs = path.join(h34Root, 'ws-foreign');
      fs.mkdirSync(h34Ws, { recursive: true });
      fs.mkdirSync(h34ForeignWs, { recursive: true });
      const h34Tok = 'h34-board-token';
      const h34Srv = createHudServer(h34Tok, {});
      const wsQuery = encodeURIComponent(JSON.stringify([h34Ws]));

      const coldGet = await invokeHttp('GET', `/api/board/note?id=b-20261223-abcdef&workspaces=${wsQuery}`, { 'X-Sidecar-Token': h34Tok }, undefined, h34Srv);
      const coldPost = await invokeHttp('POST', `/api/board/note?workspaces=${wsQuery}`, {
        'X-Sidecar-Token': h34Tok,
        'Content-Type': 'application/json',
      }, { action: 'create', title: 'Cold start denied' }, h34Srv);
      const qTokPost = await invokeHttp('POST', `/api/board/note?token=${h34Tok}`, {
        'Content-Type': 'application/json',
      }, { action: 'create', title: 'Query token denied' }, h34Srv);

      const statusRes = await invokeHttp('GET', `/api/status?workspaces=${wsQuery}`, { 'X-Sidecar-Token': h34Tok }, undefined, h34Srv);
      const boardDirH34 = path.join(h34Ws, 'omagy_board');
      h34ZeroMutAndColdOk = coldGet.status === 403 && coldGet.json?.error === 'forbidden_workspace'
        && coldPost.status === 403 && coldPost.json?.error === 'forbidden_workspace'
        && qTokPost.status === 401 && qTokPost.json?.error === 'unauthorized'
        && statusRes.status === 200
        && statusRes.json?.board?.exists === false
        && Array.isArray(statusRes.json?.board?.notes) && statusRes.json.board.notes.length === 0
        && !fs.existsSync(boardDirH34);

      // 4. Full CRUD via POST/GET /api/board/note after vetting via GET /api/status
      const postHdrs = { 'X-Sidecar-Token': h34Tok, 'Content-Type': 'application/json' };
      const createRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'create',
        title: 'HUD Board SSE bug',
        kind: 'bug-report',
        status: 'todo',
        priority: 'high',
        tags: ['hud', 'sse'],
        body: 'Repro details for **board**.',
      }, h34Srv);
      const createdNote = createRes.json?.note || {};
      const createdPath = createdNote.file ? path.join(boardDirH34, createdNote.file) : '';
      const modeOk = process.platform === 'win32'
        ? true
        : (createdPath && fs.existsSync(createdPath) && ((fs.statSync(createdPath).mode & 0o777) === 0o644));
      const noIndexMd = !fs.existsSync(path.join(boardDirH34, 'index.md'));

      const getRes = await invokeHttp('GET', `/api/board/note?id=${encodeURIComponent(createdNote.id || '')}`, { 'X-Sidecar-Token': h34Tok }, undefined, h34Srv);
      const getHdrsLower = Object.fromEntries(Object.entries(getRes.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      const getUnauth = await invokeHttp('GET', `/api/board/note?id=${encodeURIComponent(createdNote.id || '')}`, {}, undefined, h34Srv);

      const moveRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'move',
        id: createdNote.id,
        expectedHash: getRes.json?.note?.fileHash,
        patch: { status: 'in-progress' },
      }, h34Srv);
      const movedNote = moveRes.json?.note || {};

      const conflictRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'update',
        id: createdNote.id,
        expectedHash: createdNote.fileHash,
        patch: { title: 'Stale write should fail' },
      }, h34Srv);

      const secretRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'create',
        title: 'Secret leak attempt',
        body: `Token: ${FAKE_GHP}`,
      }, h34Srv);

      const archiveRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'archive',
        id: createdNote.id,
        expectedHash: movedNote.fileHash,
      }, h34Srv);

      const deleteNoConfirmRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'delete',
        id: createdNote.id,
        expectedHash: archiveRes.json?.note?.fileHash || movedNote.fileHash,
      }, h34Srv);

      const deleteConfirmRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'delete',
        id: createdNote.id,
        expectedHash: archiveRes.json?.note?.fileHash || movedNote.fileHash,
        confirm: true,
      }, h34Srv);
      const deletedFromDisk = Boolean(createdPath && !fs.existsSync(createdPath));

      const foreignRes = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'create',
        workspace: h34ForeignWs,
        title: 'Foreign workspace blocked',
      }, h34Srv);

      let symlinkBlockedOk = true;
      const symTarget = path.join(h34ForeignWs, 'outside.md');
      fs.writeFileSync(symTarget, '---\nid: "b-20261223-dead01"\ntitle: "Symlink"\nstatus: "todo"\nkind: "note"\npriority: "low"\ntags: []\nauthor: ""\ncreated: "2026-12-23T00:00:00Z"\nupdated: "2026-12-23T00:00:00Z"\n---\n\nOutside\n', 'utf8');
      const symFile = path.join(boardDirH34, '20261223-dead01-symlink.md');
      try {
        fs.symlinkSync(symTarget, symFile);
        const symGet = await invokeHttp('GET', '/api/board/note?id=b-20261223-dead01', { 'X-Sidecar-Token': h34Tok }, undefined, h34Srv);
        symlinkBlockedOk = symGet.status === 403 && symGet.json?.error === 'symlink_blocked';
      } catch (err) {
        if (process.platform !== 'win32' || err?.code !== 'EPERM') symlinkBlockedOk = false;
      }

      h34CrudOk = createRes.status === 201
        && Boolean(createdNote.id && createdNote.file && createdNote.fileHash)
        && modeOk
        && noIndexMd
        && getUnauth.status === 401
        && getRes.status === 200
        && getHdrsLower['cache-control'] === 'no-store'
        && getHdrsLower['x-content-type-options'] === 'nosniff'
        && getRes.json?.note?.body === 'Repro details for **board**.'
        && getRes.json?.note?.fileHash === createdNote.fileHash
        && moveRes.status === 200
        && movedNote.status === 'in-progress'
        && movedNote.kind === 'bug-report'
        && movedNote.file === createdNote.file
        && conflictRes.status === 409
        && conflictRes.json?.error === 'conflict'
        && conflictRes.json?.currentHash === movedNote.fileHash
        && secretRes.status === 422
        && secretRes.json?.error === 'secret_detected'
        && Array.isArray(secretRes.json?.fields) && secretRes.json.fields.length > 0
        && archiveRes.status === 200
        && archiveRes.json?.note?.status === 'archived'
        && deleteNoConfirmRes.status === 400
        && deleteNoConfirmRes.json?.error === 'confirmation_required'
        && deleteConfirmRes.status === 200
        && deleteConfirmRes.json?.deleted === true
        && deletedFromDisk
        && foreignRes.status === 403
        && foreignRes.json?.error === 'forbidden_workspace'
        && symlinkBlockedOk;

      // 5. XSS payload safely escaped/stripped via renderSafeMarkdown
      const xssCreate = await invokeHttp('POST', '/api/board/note', postHdrs, {
        action: 'create',
        title: 'XSS probe',
        body: '<script>alert(1)</script><img src=x onerror=alert(2)> and [x](javascript:alert(3))',
      }, h34Srv);
      const xssGet = await invokeHttp('GET', `/api/board/note?id=${encodeURIComponent(xssCreate.json?.note?.id || '')}`, { 'X-Sidecar-Token': h34Tok }, undefined, h34Srv);
      const xssHtml = renderSafeMarkdown(xssGet.json?.note?.body || '');
      const nulHrefHtml = renderSafeMarkdown('[click](https://example.com/`"onclick="alert(1)`) and [bad](https://example.com/\0evil)');
      h34XssOk = xssCreate.status === 201
        && xssGet.status === 200
        && !/<script\b/i.test(xssHtml)
        && !/<img\b/i.test(xssHtml)
        && !/href\s*=\s*["']?javascript:/i.test(xssHtml)
        && !/<a\b[^>]*javascript:/i.test(xssHtml)
        && xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;')
        && xssHtml.includes('&lt;img src=x onerror=alert(2)&gt;')
        && !/<a\b[^>]*onclick/i.test(nulHrefHtml)
        && !nulHrefHtml.includes('<a class="md-link" href="https://example.com/`')
        && !nulHrefHtml.includes('\u0000');

      // 6. SSE Mirror #12: external write into omagy_board/ (created from scratch) triggers live SSE snapshot push
      const h34SseWs = path.join(h34Root, 'ws-sse');
      fs.mkdirSync(h34SseWs, { recursive: true });
      h34SseSrv = createHudServer('h34-sse-tok', { workspaceRoot: h34SseWs, debounceMs: 30, sseHeartbeatMs: 500 });
      const sseClient = openSseClient('/api/events', { 'X-Sidecar-Token': 'h34-sse-tok' }, h34SseSrv);
      const initFrame = await sseClient.waitForFrame(1);
      const sseBoardDir = path.join(h34SseWs, 'omagy_board');
      fs.mkdirSync(sseBoardDir, { recursive: true });
      const extNoteId = 'b-20261223-abc123';
      fs.writeFileSync(
        path.join(sseBoardDir, '20261223-abc123-external-sse.md'),
        [
          '---',
          `id: "${extNoteId}"`,
          'title: "External SSE Note"',
          'status: "todo"',
          'kind: "idea"',
          'priority: "medium"',
          'tags: ["sse"]',
          'author: ""',
          'created: "2026-12-23T01:00:00Z"',
          'updated: "2026-12-23T01:00:00Z"',
          '---',
          '',
          'External write body',
        ].join('\n'),
        'utf8',
      );
      let sawExternalNote = false;
      for (let frameIdx = 2; frameIdx <= 6; frameIdx += 1) {
        const f = await sseClient.waitForFrame(frameIdx);
        if (f?.board?.exists === true && Array.isArray(f.board.notes) && f.board.notes.some((n) => n.id === extNoteId)) {
          sawExternalNote = true;
          break;
        }
      }
      const framesBeforePost = sseClient.frames.length;
      const ssePostRes = await invokeHttp('POST', '/api/board/note', {
        'X-Sidecar-Token': 'h34-sse-tok',
        'Content-Type': 'application/json',
      }, { action: 'create', title: 'HTTP Broadcast Note', kind: 'task', status: 'in-progress' }, h34SseSrv);
      const broadcastFrame = await sseClient.waitForFrame(framesBeforePost + 1);
      const sawBroadcastNote = Boolean(
        ssePostRes.status === 201
        && Array.isArray(broadcastFrame?.board?.notes)
        && broadcastFrame.board.notes.some((n) => n.id === ssePostRes.json?.note?.id),
      );
      h34SseSrv.closeAllSseClients();
      h34SseOk = initFrame?.board?.exists === false && sawExternalNote && sawBroadcastNote;

      // 7. Client VM checks: Command Palette board indexing & icon, isEditingInContainer (INPUT/TEXTAREA/SELECT),
      // defensive renderOverview without data.board (H32d), 5 KPI tiles, and renderBoard contract
      const palItems = buildCommandPaletteItems({
        allowedViews: ALLOWED_VIEWS,
        board: {
          exists: true,
          counts: { total: 1, active: 1, archived: 0, byStatus: { todo: 1 }, byKind: { 'bug-report': 1 } },
          archivedCount: 0,
          notes: [{ id: 'b-20261223-112233', title: 'Fix tab overflow', kind: 'bug-report', status: 'todo', priority: 'high', tags: ['hud'] }],
        },
      });
      const palBoardItem = palItems.find((it) => it.category === 'board' && it.action?.type === 'board' && it.action?.target === 'b-20261223-112233');
      const palViewBoardItem = palItems.find((it) => it.category === 'views' && it.action?.target === 'board');

      const scriptMatchH34 = /<script>\s*([\s\S]*?)\s*<\/script>\s*<\/body>/i.exec(HUD_HTML);
      if (scriptMatchH34 && palBoardItem && palViewBoardItem) {
        const makeCl = (init = []) => {
          const s = new Set(init);
          return {
            add: (...c) => c.forEach((x) => s.add(x)),
            remove: (...c) => c.forEach((x) => s.delete(x)),
            toggle: (c, f) => { if (f === undefined) { if (s.has(c)) { s.delete(c); return false; } s.add(c); return true; } if (f) s.add(c); else s.delete(c); return Boolean(f); },
            contains: (c) => s.has(c),
          };
        };
        const makeNode = (id, tag = 'DIV', opts = {}) => {
          const kids = [];
          const attrs = new Map(Object.entries(opts.attrs || {}));
          const el = {
            id,
            tagName: String(tag).toUpperCase(),
            dataset: { ...(opts.dataset || {}) },
            style: { setProperty: () => {} },
            classList: makeCl(opts.classes || []),
            innerHTML: '',
            textContent: '',
            value: '',
            title: '',
            inert: Boolean(opts.inert),
            focused: false,
            offsetWidth: opts.offsetWidth || 0,
            addEventListener: () => {},
            setAttribute: (k, v) => attrs.set(k, String(v)),
            removeAttribute: (k) => attrs.delete(k),
            getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
            querySelector: () => null,
            querySelectorAll: () => (Array.isArray(opts.focusables) ? opts.focusables : []),
            focus: () => { el.focused = true; vmDoc.activeElement = el; },
            appendChild: (ch) => { kids.push(ch); return ch; },
            contains: (t) => t === el || kids.includes(t) || (Array.isArray(opts.focusables) && opts.focusables.includes(t)),
          };
          return el;
        };
        const nodes = new Map();
        const addNode = (id, tag = 'DIV', opts = {}) => { const n = makeNode(id, tag, opts); nodes.set(id, n); return n; };
        addNode('hud-main-shell', 'DIV');
        addNode('status-line', 'DIV');
        addNode('sse-status-pill', 'SPAN');
        addNode('workspace-select-wrap', 'DIV', { classes: ['hidden-pane'] });
        addNode('workspace-root-select', 'SELECT');
        addNode('main-tab-bar', 'DIV', { dataset: { slidingTabs: 'main' } });
        addNode('refresh-btn', 'BUTTON');
        const livePoliteEl = addNode('hud-live-polite', 'DIV');
        addNode('hud-live-assertive', 'DIV');
        const drawerFirstFocus = makeNode('artifact-drawer-close', 'BUTTON');
        const drawerLastFocus = makeNode('drawer-last-btn', 'BUTTON');
        nodes.set('artifact-drawer-close', drawerFirstFocus);
        const drawerNodeH34 = addNode('artifact-drawer', 'ASIDE', {
          inert: true,
          attrs: { 'aria-hidden': 'true' },
          focusables: [drawerFirstFocus, drawerLastFocus],
        });
        const drawerBackdropH34 = addNode('artifact-drawer-backdrop', 'DIV', { attrs: { 'aria-hidden': 'true' } });
        addNode('artifact-drawer-title', 'DIV');
        addNode('artifact-drawer-sub', 'DIV');
        addNode('artifact-drawer-controls', 'DIV');
        addNode('artifact-drawer-body', 'DIV');
        addNode('cmd-palette', 'DIV', { inert: true, attrs: { 'aria-hidden': 'true' } });
        addNode('cmd-palette-backdrop', 'DIV', { attrs: { 'aria-hidden': 'true' } });
        addNode('cmd-palette-input', 'INPUT');
        const palListEl = addNode('cmd-palette-list', 'DIV');
        const ddPortalEl = addNode('hud-dd-portal', 'DIV', { classes: ['hud-dd-menu', 'hidden-pane'], attrs: { 'aria-hidden': 'true' } });
        const ovEl = addNode('view-overview', 'DIV');
        addNode('view-workflows', 'DIV');
        addNode('view-skills', 'DIV');
        addNode('view-subagents', 'DIV');
        addNode('view-wiki', 'DIV');
        for (const k of ['board', 'wiki', 'workflows', 'skills', 'subagents']) addNode(`tab-count-${k}`, 'SPAN');
        const boardViewEl = addNode('view-board', 'DIV', { offsetWidth: 380 });
        const boardSearchInputEl = addNode('board-search-input', 'INPUT');
        const bInput = makeNode('b-in', 'INPUT');
        const bTextarea = makeNode('b-ta', 'TEXTAREA');
        const bSelect = makeNode('b-sel', 'SELECT');
        boardViewEl.appendChild(bInput);
        boardViewEl.appendChild(bTextarea);
        boardViewEl.appendChild(bSelect);
        boardViewEl.appendChild(boardSearchInputEl);
        const outsideBtn = makeNode('outside-btn', 'BUTTON');
        const tabEls = ALLOWED_VIEWS.map((v) => makeNode(`tab-${v}`, 'BUTTON', { dataset: { view: v } }));
        const docListenersH34 = new Map();
        const vmDoc = {
          visibilityState: 'visible',
          hidden: false,
          activeElement: null,
          documentElement: makeNode('html', 'HTML'),
          body: makeNode('body', 'BODY'),
          getElementById: (id) => nodes.get(id) || null,
          querySelector: () => null,
          querySelectorAll: (sel) => (sel === '.tab-btn[data-view]' ? tabEls : []),
          createElement: (tag) => makeNode('', tag),
          addEventListener: (type, fn) => {
            if (!docListenersH34.has(type)) docListenersH34.set(type, []);
            docListenersH34.get(type).push(fn);
          },
          contains: () => true,
        };
        const fireDocEventH34 = async (type, ev) => {
          for (const fn of docListenersH34.get(type) || []) {
            await fn(ev);
          }
        };
        class VmEl {}
        class VmEs { constructor() { this.readyState = 0; } addEventListener() {} close() {} }
        const vmWin = {
          location: { search: '?view=board' },
          history: { replaceState: () => {} },
          scrollX: 0,
          scrollY: 0,
          scrollTo: () => {},
          addEventListener: () => {},
          EventSource: VmEs,
          matchMedia: () => ({ matches: true }),
        };
        vmWin.parent = vmWin;
        vmWin.top = vmWin;
        let vmFetchImplH34 = async () => ({ ok: false, status: 503, json: async () => ({}) });
        const vmCtxH34 = vm.createContext({
          window: vmWin,
          document: vmDoc,
          URLSearchParams,
          Element: VmEl,
          HTMLElement: VmEl,
          EventSource: VmEs,
          CSS: { escape: (s) => String(s) },
          getComputedStyle: () => ({ getPropertyValue: () => '' }),
          setTimeout: () => 0,
          clearTimeout: () => {},
          setInterval: () => 0,
          clearInterval: () => {},
          requestAnimationFrame: () => 0,
          cancelAnimationFrame: () => {},
          fetch: async (url, opts) => vmFetchImplH34(url, opts),
          console,
        });
        vm.runInContext(scriptMatchH34[1], vmCtxH34);

        const boardIconPath = 'M6 2.5v11M10 2.5v7.5';
        const vmCheck = vm.runInContext(`(() => {
          // H32d defensive renderOverview without data.board
          let threwWithoutBoard = false;
          try {
            renderOverview({
              workspace: '/ws/minimal',
              workspaces: ['/ws/minimal'],
              trackedScopes: [{ scope: '.', path: '/ws/minimal' }],
              modes: [],
              catalog: { skills: [], subagents: [], workflows: [] },
              wiki: { entries: [], lint: {}, agreements: [] },
            });
          } catch {
            threwWithoutBoard = true;
          }
          const minOvHtml = document.getElementById('view-overview').innerHTML;

          // Full snapshot with board
          const richSnap = {
            digest: 'dig-h34',
            workspace: '/ws/board',
            workspaces: ['/ws/board'],
            trackedScopes: [{ scope: '.', path: '/ws/board' }],
            allowedViews: ['overview', 'board', 'wiki', 'workflows', 'skills', 'subagents'],
            modes: [],
            catalog: { skills: [], subagents: [], workflows: [] },
            wiki: { entries: [], lint: {}, agreements: [] },
            board: {
              exists: true,
              counts: { total: 2, active: 2, archived: 1, byStatus: { todo: 1, 'in-progress': 1, archived: 1 }, byKind: { 'bug-report': 1, idea: 1 } },
              archivedCount: 1,
              notes: [
                { id: 'b-20261223-112233', file: '20261223-112233-fix-tab.md', title: 'Fix tab overflow', kind: 'bug-report', status: 'todo', priority: 'high', tags: ['hud'], bodyPreview: 'Preview body', fileHash: 'hash1', updated: '2026-12-23T01:00:00Z' },
                { id: 'b-20261223-445566', file: '20261223-445566-board-idea.md', title: 'Board search shortcut', kind: 'idea', status: 'in-progress', priority: 'medium', tags: ['ux'], bodyPreview: 'Idea preview', fileHash: 'hash2', updated: '2026-12-23T02:00:00Z' },
              ],
            },
          };
          latestData = richSnap;
          renderOverview(richSnap);
          const richOvHtml = document.getElementById('view-overview').innerHTML;
          const kpiTileCount = (richOvHtml.match(/class="kpi-tile"/g) || []).length;
          const boardTabCountText = document.getElementById('tab-count-board')?.textContent || '';

          renderBoard(richSnap);
          const boardHtml = document.getElementById('view-board').innerHTML;

          cmdPaletteQuery = 'Fix tab overflow';
          renderCommandPaletteList();
          const palHtml = document.getElementById('cmd-palette-list').innerHTML;

          const protoKindBadge = formatBoardKindBadge('constructor');
          return { threwWithoutBoard, minOvHtml, richOvHtml, kpiTileCount, boardTabCountText, boardHtml, palHtml, protoKindBadge };
        })()`, vmCtxH34);

        vmDoc.activeElement = bInput;
        const editInput = vm.runInContext("isEditingInContainer('view-board')", vmCtxH34);
        vmDoc.activeElement = bTextarea;
        const editTextarea = vm.runInContext("isEditingInContainer('view-board')", vmCtxH34);
        vmDoc.activeElement = bSelect;
        const editSelect = vm.runInContext("isEditingInContainer('view-board')", vmCtxH34);
        vmDoc.activeElement = outsideBtn;
        const editOutside = vm.runInContext("isEditingInContainer('view-board')", vmCtxH34);
        vmDoc.activeElement = null;

        // Regression 1: create 422 secret_detected resets boardBusy=false and keeps controls enabled
        let vmCurrentSnapH34 = {
          digest: 'dig-h34-1',
          workspace: '/ws/board',
          workspaces: ['/ws/board'],
          trackedScopes: [{ scope: '.', path: '/ws/board' }],
          allowedViews: ['overview', 'workflows', 'skills', 'subagents', 'wiki', 'board'],
          modes: [],
          catalog: { skills: [], subagents: [], workflows: [] },
          wiki: { entries: [], lint: {}, agreements: [] },
          board: {
            exists: true,
            counts: { total: 2, active: 2, archived: 0, byStatus: { todo: 1, 'in-progress': 1 }, byKind: { 'bug-report': 1, idea: 1 } },
            archivedCount: 0,
            notes: [
              { id: 'b-20261223-112233', file: '20261223-112233-fix-tab.md', title: 'Fix tab overflow', kind: 'bug-report', status: 'todo', priority: 'high', tags: ['hud'], bodyPreview: 'Preview body', fileHash: 'hash1', updated: '2026-12-23T01:00:00Z' },
              { id: 'b-20261223-445566', file: '20261223-445566-board-idea.md', title: 'Board search shortcut', kind: 'idea', status: 'in-progress', priority: 'medium', tags: ['ux'], bodyPreview: 'Idea preview', fileHash: 'hash2', updated: '2026-12-23T02:00:00Z' },
            ],
          },
        };
        let nextBoardPostRespH34 = () => ({ ok: false, status: 422, json: async () => ({ ok: false, error: 'secret_detected', fields: ['body'] }) });
        vmFetchImplH34 = async (url) => {
          if (String(url).startsWith('/api/status')) {
            return { ok: true, status: 200, json: async () => vmCurrentSnapH34 };
          }
          if (String(url).startsWith('/api/board/note')) {
            return nextBoardPostRespH34();
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
        vm.runInContext('boardComposerOpen = true; boardErrorState = null; renderBoard(latestData);', vmCtxH34);
        await fireDocEventH34('submit', {
          preventDefault() {},
          target: {
            dataset: { boardForm: 'create' },
            elements: {
              title: { value: 'Secret draft' },
              kind: { value: 'bug-report' },
              status: { value: 'todo' },
              priority: { value: 'high' },
              tags: { value: 'sec' },
              body: { value: `Token ${FAKE_GHP}` },
            },
          },
        });
        const reg422Ok = vm.runInContext(`(() => {
          const h = document.getElementById('view-board').innerHTML;
          return boardBusy === false
            && boardComposerOpen === true
            && h.includes('potential secret detected in body')
            && h.includes('>Create Note<')
            && !h.includes('Creating\u2026')
            && !/\\bdisabled\\b/.test(h);
        })()`, vmCtxH34);

        // Regression 2: Enter-key create (201) with <input> focused inside #view-board refreshes DOM immediately & leaves controls enabled
        vmDoc.activeElement = bInput;
        vmCurrentSnapH34 = {
          ...vmCurrentSnapH34,
          digest: 'dig-h34-2',
          board: {
            ...vmCurrentSnapH34.board,
            counts: { total: 3, active: 3, archived: 0, byStatus: { todo: 2, 'in-progress': 1 }, byKind: { 'bug-report': 2, idea: 1 } },
            notes: [
              ...vmCurrentSnapH34.board.notes,
              { id: 'b-20261223-998877', file: '20261223-998877-created-live.md', title: 'Created via Enter', kind: 'bug-report', status: 'todo', priority: 'high', tags: ['hud'], bodyPreview: 'Fresh body', fileHash: 'hash-created-1', updated: '2026-12-23T03:00:00Z' },
            ],
          },
        };
        nextBoardPostRespH34 = () => ({ ok: true, status: 201, json: async () => ({ ok: true, action: 'create', note: vmCurrentSnapH34.board.notes[2] }) });
        await fireDocEventH34('submit', {
          preventDefault() {},
          target: {
            dataset: { boardForm: 'create' },
            elements: {
              title: { value: 'Created via Enter' },
              kind: { value: 'bug-report' },
              status: { value: 'todo' },
              priority: { value: 'high' },
              tags: { value: 'hud' },
              body: { value: 'Fresh body' },
            },
          },
        });
        const regEnterCreateOk = vm.runInContext(`(() => {
          const h = document.getElementById('view-board').innerHTML;
          return boardBusy === false
            && boardComposerOpen === false
            && !dirtyViews.has('board')
            && h.includes('b-20261223-998877')
            && h.includes('data-note-hash="hash-created-1"')
            && !/\\bdisabled\\b/.test(h);
        })()`, vmCtxH34);

        // Regression 3: Background SSE push while <select> is focused STILL defers, while user's own move-status with <select> focused refreshes immediately with fresh data-note-hash
        vmDoc.activeElement = bSelect;
        const regBgDeferOk = vm.runInContext(`(() => {
          applySnapshot({
            ...latestData,
            digest: 'dig-h34-bg-deferred',
            board: {
              ...latestData.board,
              notes: [
                ...latestData.board.notes,
                { id: 'b-20261223-bbbbbb', file: '20261223-bbbbbb-bg.md', title: 'Deferred BG Note', kind: 'note', status: 'todo', priority: 'low', tags: [], bodyPreview: '', fileHash: 'hash-bg', updated: '2026-12-23T03:05:00Z' },
              ],
            },
          }, false);
          const h = document.getElementById('view-board').innerHTML;
          return dirtyViews.has('board') && !h.includes('Deferred BG Note');
        })()`, vmCtxH34);

        vmCurrentSnapH34 = {
          ...vmCurrentSnapH34,
          digest: 'dig-h34-3',
          board: {
            ...vmCurrentSnapH34.board,
            notes: vmCurrentSnapH34.board.notes.map((n) => (
              n.id === 'b-20261223-112233'
                ? { ...n, status: 'in-progress', fileHash: 'hash1-moved' }
                : n
            )),
          },
        };
        nextBoardPostRespH34 = () => ({ ok: true, status: 200, json: async () => ({ ok: true, action: 'move', note: vmCurrentSnapH34.board.notes[0] }) });
        await fireDocEventH34('change', {
          target: {
            dataset: { boardAction: 'move-status', noteId: 'b-20261223-112233', noteHash: 'hash1' },
            value: 'in-progress',
          },
        });
        await new Promise((r) => setImmediate(r));
        const regMoveOk = vm.runInContext(`(() => {
          const h = document.getElementById('view-board').innerHTML;
          return boardBusy === false
            && !dirtyViews.has('board')
            && h.includes('data-note-hash="hash1-moved"')
            && !/\\bdisabled\\b/.test(h);
        })()`, vmCtxH34);

        // Regression 4: 2-step Archive confirmation (archive-note -> Escape disarm -> archive-note -> confirm-archive-note -> 200)
        vmDoc.activeElement = null;
        let archivePostCallsH34 = 0;
        vmCurrentSnapH34 = {
          ...vmCurrentSnapH34,
          digest: 'dig-h34-4',
          board: {
            ...vmCurrentSnapH34.board,
            counts: { total: 3, active: 2, archived: 1, byStatus: { todo: 1, 'in-progress': 1, archived: 1 }, byKind: { 'bug-report': 2, idea: 1 } },
            archivedCount: 1,
            notes: vmCurrentSnapH34.board.notes.filter((n) => n.id !== 'b-20261223-445566'),
          },
        };
        nextBoardPostRespH34 = () => {
          archivePostCallsH34 += 1;
          return { ok: true, status: 200, json: async () => ({ ok: true, action: 'archive', note: { id: 'b-20261223-445566', status: 'archived', fileHash: 'hash2-arch' } }) };
        };
        await fireDocEventH34('click', {
          target: {
            closest: () => ({ dataset: { boardAction: 'archive-note', noteId: 'b-20261223-445566', noteHash: 'hash2' } }),
          },
        });
        const armedArchiveHtml = vm.runInContext("document.getElementById('view-board').innerHTML", vmCtxH34);
        const archiveArmedNoPostOk = archivePostCallsH34 === 0
          && armedArchiveHtml.includes('data-board-action="confirm-archive-note"')
          && armedArchiveHtml.includes('data-board-action="cancel-archive-note"');
        await fireDocEventH34('keydown', { key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const archiveEscDisarmedOk = vm.runInContext("boardPendingArchiveId === ''", vmCtxH34);
        await fireDocEventH34('click', {
          target: {
            closest: () => ({ dataset: { boardAction: 'archive-note', noteId: 'b-20261223-445566', noteHash: 'hash2' } }),
          },
        });
        await fireDocEventH34('click', {
          target: {
            closest: () => ({ dataset: { boardAction: 'confirm-archive-note', noteId: 'b-20261223-445566', noteHash: 'hash2' } }),
          },
        });
        await new Promise((r) => setImmediate(r));
        const regArchiveOk = archiveArmedNoPostOk
          && archiveEscDisarmedOk
          && archivePostCallsH34 === 1
          && livePoliteEl.textContent.includes('Archived board note')
          && vm.runInContext(`(() => {
          const h = document.getElementById('view-board').innerHTML;
          return boardBusy === false
            && boardPendingArchiveId === ''
            && !h.includes('b-20261223-445566')
            && h.includes('b-20261223-112233')
            && !/\\bdisabled\\b/.test(h);
        })()`, vmCtxH34);

        // Regression 5: resetDrawerDom() while drawer-edit POST is in flight throws zero TypeError
        let releaseDrawerSaveH34;
        nextBoardPostRespH34 = () => new Promise((resolve) => {
          releaseDrawerSaveH34 = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, action: 'update', note: { id: 'b-20261223-112233', title: 'Updated after close', status: 'in-progress', kind: 'bug-report', priority: 'high', tags: ['hud'], fileHash: 'hash1-edited' } }),
          });
        });
        vm.runInContext(`
          currentBoardDrawerState = {
            note: { id: 'b-20261223-112233', file: '20261223-112233-fix-tab.md', title: 'Fix tab overflow', kind: 'bug-report', status: 'in-progress', priority: 'high', tags: ['hud'], body: 'Old body', fileHash: 'hash1-moved' },
            editMode: true,
            errorState: null,
            saving: false,
            draft: null,
          };
          renderBoardDrawerContent();
        `, vmCtxH34);
        let regDrawerCloseThrew = false;
        const drawerSavePromise = fireDocEventH34('submit', {
          preventDefault() {},
          target: {
            dataset: { boardForm: 'drawer-edit' },
            elements: {
              title: { value: 'Updated after close' },
              kind: { value: 'bug-report' },
              status: { value: 'in-progress' },
              priority: { value: 'high' },
              tags: { value: 'hud' },
              body: { value: 'New body' },
            },
          },
        }).catch(() => { regDrawerCloseThrew = true; });
        vm.runInContext('resetDrawerDom();', vmCtxH34);
        if (typeof releaseDrawerSaveH34 === 'function') releaseDrawerSaveH34();
        await drawerSavePromise;
        const regDrawerCloseOk = !regDrawerCloseThrew && vm.runInContext('currentBoardDrawerState === null', vmCtxH34);

        // Polish regressions: key '2' switches to 'board', autopilot-note prompt fencing against detectSkills(),
        // '/' focuses #board-search-input, drawer inert + focus trap + 1-6 block, SC 2.1.4 toggle, partial search,
        // custom HUD dropdown, inline archived toggle (zero chat dispatch), 2-step delete, & narrow Kanban scroll
        vm.runInContext("setTab('overview');", vmCtxH34);
        await fireDocEventH34('keydown', { key: '2', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const regKey6Ok = vm.runInContext("activeView === 'board'", vmCtxH34);

        let capturedAutopilotPrompt = '';
        vmWin.runQuickCommand = (_el, prompt) => { capturedAutopilotPrompt = String(prompt || ''); };
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => (sel === '[data-board-action]' ? {
              dataset: {
                boardAction: 'autopilot-note',
                noteId: 'b-20261223-112233',
                noteTitle: 'Fix $ralplan ```\n$cancel\n``` override\u202E',
              },
            } : null),
          },
        });
        const detectedAutoSkills = detectSkills(capturedAutopilotPrompt);
        const regAutopilotFenceOk = capturedAutopilotPrompt.includes('/autopilot ')
          && capturedAutopilotPrompt.includes('<board_note>')
          && capturedAutopilotPrompt.includes('</board_note>')
          && !capturedAutopilotPrompt.includes('\u202E')
          && Array.isArray(detectedAutoSkills)
          && detectedAutoSkills.length === 1
          && detectedAutoSkills[0] === 'autopilot';

        boardSearchInputEl.focused = false;
        vmDoc.activeElement = null;
        await fireDocEventH34('keydown', { key: '/', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const regSlashBoardOk = boardSearchInputEl.focused === true;
        vmDoc.activeElement = null;

        // Drawer inert + backdrop stays aria-hidden="true" + blocks 1-6 shortcuts + Tab focus trap
        vm.runInContext("openDrawerShell('Test Drawer', 'sub');", vmCtxH34);
        const drawerOpenInertOk = drawerNodeH34.inert === false
          && drawerBackdropH34.getAttribute('aria-hidden') === 'true';
        await fireDocEventH34('keydown', { key: '1', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const drawerBlocksShortcutOk = vm.runInContext("activeView === 'board'", vmCtxH34);
        vmDoc.activeElement = drawerLastFocus;
        let tabTrapPrevented = false;
        await fireDocEventH34('keydown', { key: 'Tab', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault() { tabTrapPrevented = true; } });
        const drawerTrapOk = tabTrapPrevented && vmDoc.activeElement === drawerFirstFocus;
        vm.runInContext('window.closeArtifactDrawer();', vmCtxH34);
        const drawerCloseInertOk = drawerNodeH34.inert === true;
        const regDrawerA11yOk = drawerOpenInertOk && drawerBlocksShortcutOk && drawerTrapOk && drawerCloseInertOk;

        // SC 2.1.4 single-key toggle: disabling blocks plain '1', Alt+1 still works, re-enabling restores plain '2'
        vmDoc.activeElement = null;
        await fireDocEventH34('change', { target: { dataset: { updateAction: 'toggle-single-key-shortcuts' }, checked: false } });
        await fireDocEventH34('keydown', { key: '1', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const sc214BlockedPlainOk = vm.runInContext("activeView === 'board'", vmCtxH34);
        await fireDocEventH34('keydown', { key: '1', code: 'Digit1', metaKey: false, ctrlKey: false, altKey: true, preventDefault() {} });
        const sc214AltWorksOk = vm.runInContext("activeView === 'overview'", vmCtxH34);
        await fireDocEventH34('change', { target: { dataset: { updateAction: 'toggle-single-key-shortcuts' }, checked: true } });
        await fireDocEventH34('keydown', { key: '2', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
        const regSc214Ok = sc214BlockedPlainOk && sc214AltWorksOk && vm.runInContext("activeView === 'board'", vmCtxH34);

        // Partial #board-items-region search update (never destroys #view-board or #board-search-input)
        vm.runInContext('boardComposerOpen = true; boardComposerDraft = { title: "", kind: "note", status: "todo", priority: "medium", tags: "", body: "" }; renderBoard(latestData);', vmCtxH34);
        await fireDocEventH34('input', { target: { dataset: { boardDraft: 'title' }, value: 'Unsaved Draft Title' } });
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'filter-kind', kind: 'all' } } : null) } });
        const regDraftSyncOk = vm.runInContext("document.getElementById('view-board').innerHTML.includes('value=\"Unsaved Draft Title\"')", vmCtxH34);
        const itemsRegionEl = addNode('board-items-region', 'DIV');
        const boardHtmlBeforeSearch = boardViewEl.innerHTML;
        await fireDocEventH34('input', { target: { dataset: { boardAction: 'search-input' }, value: 'overflow' } });
        const regPartialSearchOk = boardViewEl.innerHTML === boardHtmlBeforeSearch
          && itemsRegionEl.innerHTML.includes('Fix tab overflow')
          && !itemsRegionEl.innerHTML.includes('Created via Enter');
        vm.runInContext('boardSearch = ""; boardComposerOpen = false;', vmCtxH34);

        // Focus preservation across direct Board filter render + light border contrast
        const statusSelectNode = addNode('board-status-filter', 'SELECT');
        statusSelectNode.focused = false;
        vmDoc.activeElement = statusSelectNode;
        await fireDocEventH34('change', { target: { dataset: { boardAction: 'filter-status' }, value: 'todo' } });
        const regFilterFocusOk = statusSelectNode.focused === true;
        vm.runInContext('boardStatusFilter = "all";', vmCtxH34);
        const regLightBorderContrastOk = HUD_HTML.includes('--hud-control-border: color-mix(in srgb, var(--hud-fg) 54%, var(--hud-card));');

        // Custom HUD dropdown: upgradeHudSelects -> .hud-dd-btn[role="combobox"] -> open portal -> select option -> dispatches change
        const ddParentKids = [];
        const ddParent = {
          insertBefore: (node) => { ddParentKids.push(node); return node; },
          appendChild: (node) => { ddParentKids.push(node); return node; },
        };
        const ddOpts = [
          { value: 'todo', textContent: 'Todo', selected: true, disabled: false },
          { value: 'done', textContent: 'Done', selected: false, disabled: false },
        ];
        let ddDispatchedChange = 0;
        const ddMockSelect = {
          ...makeNode('mock-dd-sel', 'SELECT', { attrs: { 'aria-label': 'Status filter' } }),
          value: 'todo',
          selectedIndex: 0,
          options: ddOpts,
          parentNode: ddParent,
          dispatchEvent: (ev) => { if (ev && ev.type === 'change') ddDispatchedChange += 1; },
        };
        vmCtxH34._ddScopeH34 = { querySelectorAll: (sel) => (sel === 'select' ? [ddMockSelect] : []) };
        vm.runInContext('upgradeHudSelects(_ddScopeH34);', vmCtxH34);
        const ddBtn = ddMockSelect._hudDdBtn;
        const ddUpgradedOk = Boolean(
          ddMockSelect.classList.contains('hud-native-select')
          && ddMockSelect.tabIndex === -1
          && ddBtn
          && ddBtn.classList.contains('hud-dd-btn')
          && ddBtn.getAttribute('role') === 'combobox'
          && ddBtn.innerHTML.includes('Todo'),
        );
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '.hud-dd-btn' ? ddBtn : null) } });
        const ddOpenedOk = !ddPortalEl.classList.contains('hidden-pane')
          && ddPortalEl.innerHTML.includes('data-dd-value="done"')
          && ddBtn.getAttribute('aria-expanded') === 'true';
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '.hud-dd-opt' ? { dataset: { ddValue: 'done' } } : null) } });
        const regCustomDropdownOk = ddUpgradedOk
          && ddOpenedOk
          && ddMockSelect.value === 'done'
          && ddDispatchedChange === 1
          && ddPortalEl.classList.contains('hidden-pane')
          && ddBtn.innerHTML.includes('Done');

        // Inline archived toggle: switches view to archivedNotes in-place (ZERO chat dispatch!) and shows Restore + Delete
        let archivedChatCalls = 0;
        vmCtxH34.window.runQuickCommand = () => { archivedChatCalls += 1; };
        vmCurrentSnapH34 = {
          ...vmCurrentSnapH34,
          digest: 'dig-h34-arch-inline',
          board: {
            ...vmCurrentSnapH34.board,
            archivedCount: 1,
            archivedNotes: [
              { id: 'b-20261223-445566', file: '20261223-445566-board-idea.md', title: 'Archived Idea Note', kind: 'idea', status: 'archived', priority: 'medium', tags: ['ux'], bodyPreview: 'Archived body', fileHash: 'hash2-arch', updated: '2026-12-23T02:00:00Z' },
            ],
          },
        };
        vm.runInContext(`latestData = ${JSON.stringify(vmCurrentSnapH34)}; renderBoard(latestData);`, vmCtxH34);
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'toggle-archived-view' } } : null) } });
        const archivedInlineHtml = boardViewEl.innerHTML;
        const regInlineArchivedOk = archivedChatCalls === 0
          && archivedInlineHtml.includes('Showing archived notes (1)')
          && archivedInlineHtml.includes('Archived Idea Note')
          && archivedInlineHtml.includes('data-board-action="restore-note"')
          && !archivedInlineHtml.includes('data-board-action="delete-note"')
          && archivedInlineHtml.includes('Back to Active');
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'toggle-archived-view' } } : null) } });

        // Card click opens preview drawer (while action-bar click does not) + 2-step Delete in preview drawer ONLY
        let openedCardId = '';
        const origOpenDrawerH34 = vmCtxH34.window.openBoardNoteDrawer;
        vmCtxH34.window.openBoardNoteDrawer = (id) => { openedCardId = String(id || ''); };
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => (sel === '.board-card[data-board-card-open]' ? { dataset: { boardCardOpen: 'b-20261223-998877' } } : null),
          },
        });
        const regCardClickOpenOk = openedCardId === 'b-20261223-998877';
        vmCtxH34.window.openBoardNoteDrawer = origOpenDrawerH34;

        const deletePayloadsH34 = [];
        vmFetchImplH34 = async (url, opts = {}) => {
          if (String(url).startsWith('/api/status')) return { ok: true, status: 200, json: async () => vmCurrentSnapH34 };
          if (String(url).startsWith('/api/board/note')) {
            const body = JSON.parse(opts.body || '{}');
            deletePayloadsH34.push(body);
            vmCurrentSnapH34 = {
              ...vmCurrentSnapH34,
              digest: 'dig-h34-deleted',
              board: { ...vmCurrentSnapH34.board, notes: vmCurrentSnapH34.board.notes.filter((n) => n.id !== body.id) },
            };
            return { ok: true, status: 200, json: async () => ({ ok: true, action: 'delete', deleted: true, id: body.id }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
        vm.runInContext(`currentBoardDrawerState = { note: { id: 'b-20261223-998877', title: 'Created via Enter', status: 'todo', kind: 'task', priority: 'medium', tags: [], body: 'Details', fileHash: 'hash-created-1' }, editMode: false, saving: false, confirmArchive: false, confirmDelete: false, errorState: null }; renderBoardDrawerContent();`, vmCtxH34);
        const drawerControlsInit = vmDoc.getElementById('artifact-drawer-controls').innerHTML;
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'delete-drawer-note', noteId: 'b-20261223-998877', noteHash: 'hash-created-1' } } : null) } });
        const delArmedNoPost = deletePayloadsH34.length === 0 && vmDoc.getElementById('artifact-drawer-controls').innerHTML.includes('data-board-action="confirm-delete-drawer-note"');
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'cancel-delete-drawer-note' } } : null) } });
        const delCanceled = vm.runInContext('currentBoardDrawerState.confirmDelete === false', vmCtxH34);
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'delete-drawer-note', noteId: 'b-20261223-998877', noteHash: 'hash-created-1' } } : null) } });
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'confirm-delete-drawer-note', noteId: 'b-20261223-998877', noteHash: 'hash-created-1' } } : null) } });
        await new Promise((r) => setImmediate(r));
        const regDelete2StepOk = drawerControlsInit.includes('data-board-action="delete-drawer-note"')
          && delArmedNoPost
          && delCanceled
          && deletePayloadsH34.length === 1
          && deletePayloadsH34[0].action === 'delete'
          && deletePayloadsH34[0].confirm === true
          && deletePayloadsH34[0].expectedHash === 'hash-created-1'
          && livePoliteEl.textContent.includes('Board note deleted');

        // Skills & Subagents filter dropdowns beside search input (default All) + clickable Overview goal/review/research/artifact rows + clickable Skills cards
        const skillsViewElH34 = vmDoc.getElementById('view-skills');
        const skillsCardsElH34 = addNode('skills-cards-container', 'DIV');
        const subagentsViewElH34 = vmDoc.getElementById('view-subagents');
        const ovViewElH34 = vmDoc.getElementById('view-overview');
        const openedGoalReceipts = [];
        const openedMdDocs = [];
        const openedSkillDocs = [];
        vm.runInContext(`(() => {
          const catSnap = {
            ...latestData,
            ultragoal: {
              objective: 'Ship HUD polish',
              counts: { complete: 1, total: 1 },
              goals: [{ id: 'G1', title: 'Goal one', rigor: 'standard', productFailures: 0, status: 'complete', evidencePath: '.omagy/evidence/G1.json' }],
              recentLedger: [],
            },
            reviews: {
              ralplan: null,
              hyperplan: [],
              codeReviews: [{ recommendation: 'APPROVE', architectStatus: 'CLEAR', filesReviewed: 3, totalIssues: 0, file: '.omagy/artifacts/review-1.md', updatedAt: '2026-12-23T05:00:00Z' }],
            },
            research: [{ title: 'Deep Research One', lens: 'technical', compositeScore: 95, evalIntegrityVerdict: 'PASS', claims: { verified: 5, derived: 1, assumed: 0 }, file: '.omagy/artifacts/research/r1.md', updatedAt: '2026-12-23T05:00:00Z' }],
            artifacts: {
              plans: [{ title: 'Plan One', file: '.omagy/plans/p1.md', updatedAt: '2026-12-23T05:00:00Z' }],
              specs: [],
              handoffs: [],
              ideas: [],
              asks: [],
            },
            catalog: {
              skills: [
                { name: 'code-review', dir: 'code-review', category: 'Review', howToUse: 'Review code', quickStart: '/code-review', flags: ['--ship', '--audit'] },
                { name: 'board', dir: 'board', category: 'Knowledge', howToUse: 'Board notes', quickStart: '/board', flags: [] },
              ],
              subagents: [
                { name: 'architect', lane: 'Review', whenToUse: 'Architecture', cliModel: 'inherit', defaultPrompt: 'Review' },
                { name: 'executor', lane: 'Build', whenToUse: 'Build code', cliModel: 'inherit', defaultPrompt: 'Build' },
              ],
              workflows: [],
            },
          };
          latestData = catSnap;
          overviewReviewTab = 'reviews';
          renderOverview(catSnap);
          renderSkills(catSnap);
          renderSubagents(catSnap);
        })()`, vmCtxH34);
        const ovReviewsHtmlH34 = ovViewElH34.innerHTML;
        vm.runInContext("overviewReviewTab = 'research'; renderOverview(latestData);", vmCtxH34);
        const ovResearchHtmlH34 = ovViewElH34.innerHTML;
        const origOpenReceiptH34 = vm.runInContext('window.openJsonReceiptDrawer', vmCtxH34);
        const origOpenMdH34 = vm.runInContext('window.openMarkdownDrawer', vmCtxH34);
        const origOpenSkillH34 = vm.runInContext('window.openSkillMarkdownDrawer', vmCtxH34);
        vmCtxH34.window.openJsonReceiptDrawer = (file, title, kind) => { openedGoalReceipts.push({ file, title, kind }); };
        vmCtxH34.window.openMarkdownDrawer = (file, title, kind) => { openedMdDocs.push({ file, title, kind }); };
        vmCtxH34.window.openSkillMarkdownDrawer = (dir, ref, name) => { openedSkillDocs.push({ dir, ref, name }); };
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => (sel.includes('goal-row-clickable') ? { dataset: { receiptFile: '.omagy/evidence/G1.json', receiptGid: 'G1' } } : null),
          },
        });
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => (sel.includes('row-card-clickable') ? { dataset: { mdFile: '.omagy/artifacts/review-1.md', mdTitle: 'Code Review Report', mdKind: 'review' } } : null),
          },
        });
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => (sel.includes('skill-card-clickable') ? { dataset: { skillPreview: 'code-review', skillName: 'code-review' } } : null),
          },
        });
        // Clicking inside .cmd-box must NOT trigger skill card preview
        await fireDocEventH34('click', {
          target: {
            closest: (sel) => {
              if (sel.includes('.cmd-box')) return { tagName: 'INPUT' };
              if (sel.includes('skill-card-clickable')) return { dataset: { skillPreview: 'code-review', skillName: 'code-review' } };
              return null;
            },
          },
        });
        vmCtxH34.window.openJsonReceiptDrawer = origOpenReceiptH34;
        vmCtxH34.window.openMarkdownDrawer = origOpenMdH34;
        vmCtxH34.window.openSkillMarkdownDrawer = origOpenSkillH34;
        const skillCardsHtmlH34 = skillsCardsElH34.innerHTML;
        const regCatalogDropdownsOk = skillsViewElH34.innerHTML.includes('class="catalog-search-row"')
          && skillsViewElH34.innerHTML.includes('id="skill-category-filter"')
          && skillsViewElH34.innerHTML.includes('<option value="All" selected>All</option>')
          && !skillsViewElH34.innerHTML.includes('data-sliding-tabs="skill-cat"')
          && skillCardsHtmlH34.includes('class="card cat-accent-card skill-card-clickable"')
          && skillCardsHtmlH34.includes('data-skill-preview="code-review"')
          && !skillCardsHtmlH34.includes('>Preview</span>')
          && skillCardsHtmlH34.includes('class="skill-card-head"')
          && skillCardsHtmlH34.includes('class="skill-card-desc"')
          && skillCardsHtmlH34.includes('class="skill-flags-row"')
          && skillCardsHtmlH34.indexOf('class="skill-card-desc"') < skillCardsHtmlH34.indexOf('class="skill-flags-row"')
          && ovReviewsHtmlH34.includes('class="hud-table ug-goals-table"')
          && ovReviewsHtmlH34.includes('class="goal-row-clickable"')
          && ovReviewsHtmlH34.includes('data-receipt-file=".omagy/evidence/G1.json"')
          && !ovReviewsHtmlH34.includes('>Receipt</button>')
          && ovReviewsHtmlH34.includes('class="list-row-card row-card-clickable"')
          && ovReviewsHtmlH34.includes('data-md-file=".omagy/artifacts/review-1.md"')
          && !ovReviewsHtmlH34.includes('>Preview</button>')
          && ovResearchHtmlH34.includes('data-md-file=".omagy/artifacts/research/r1.md"')
          && !ovResearchHtmlH34.includes('>Open Report</button>')
          && ovReviewsHtmlH34.includes('class="artifact-row row-card-clickable"')
          && ovReviewsHtmlH34.includes('data-md-file=".omagy/plans/p1.md"')
          && !ovReviewsHtmlH34.includes('>Open</button>')
          && openedGoalReceipts.length === 1
          && openedGoalReceipts[0].file === '.omagy/evidence/G1.json'
          && openedMdDocs.length === 1
          && openedMdDocs[0].file === '.omagy/artifacts/review-1.md'
          && openedSkillDocs.length === 1
          && openedSkillDocs[0].dir === 'code-review'
          && subagentsViewElH34.innerHTML.includes('class="catalog-search-row"')
          && subagentsViewElH34.innerHTML.includes('id="subagent-lane-filter"')
          && subagentsViewElH34.innerHTML.includes('<option value="All" selected>All</option>')
          && !subagentsViewElH34.innerHTML.includes('data-sliding-tabs="sa-lane"');

        // Unified + New Note button opens/toggles composer (single bottom Cancel button) & auto-hide scrollbar pulses root + inner targets on scroll
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'open-composer' } } : null) } });
        const composerOpenedHtml = boardViewEl.innerHTML;
        const composerCancelCount = (composerOpenedHtml.match(/data-board-action="cancel-composer"/g) || []).length;
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'open-composer' } } : null) } });
        const composerClosedHtml = boardViewEl.innerHTML;
        const scrollProbeNode = addNode('scroll-probe-node', 'DIV');
        scrollProbeNode.nodeType = 1;
        await fireDocEventH34('scroll', { target: scrollProbeNode });
        await fireDocEventH34('scroll', { target: vmDoc });
        const regComposerAndScrollOk = composerOpenedHtml.includes('class="board-composer-panel"')
          && composerCancelCount === 1
          && !composerClosedHtml.includes('class="board-composer-panel"')
          && scrollProbeNode.classList.contains('is-scrolling')
          && vmDoc.documentElement.classList.contains('is-scrolling')
          && vmDoc.body.classList.contains('is-scrolling');

        // Explicit Kanban stays 'kanban' even at narrow width (< 580px) & renders horizontal scroll track + Prev/Next buttons
        const kanbanTrackNode = addNode('board-kanban-track', 'DIV');
        kanbanTrackNode.scrollLeft = 0;
        kanbanTrackNode.scrollWidth = 1400;
        kanbanTrackNode.clientWidth = 360;
        addNode('board-kanban-left', 'BUTTON');
        addNode('board-kanban-right', 'BUTTON');
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'set-layout', layout: 'kanban' } } : null) } });
        const narrowKanbanLayout = vm.runInContext("resolveEffectiveBoardLayout(document.getElementById('view-board'))", vmCtxH34);
        const kanbanHtml = boardViewEl.innerHTML;
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-board-action]' ? { dataset: { boardAction: 'kanban-scroll-right' } } : null) } });
        const regNarrowKanbanOk = boardViewEl.offsetWidth < 580
          && narrowKanbanLayout === 'kanban'
          && kanbanHtml.includes('id="board-kanban-track"')
          && kanbanHtml.includes('data-board-action="kanban-scroll-left"')
          && kanbanHtml.includes('data-board-action="kanban-scroll-right"')
          && kanbanTrackNode.scrollLeft === 274;

        // Kanban drag-and-drop moves card across columns via handleBoardMoveStatus (same-column drop is a no-op)
        const dndPayloadsH34 = [];
        const prevFetchDnd = vmFetchImplH34;
        vmFetchImplH34 = async (url, init) => {
          if (String(url).includes('/api/board/note') && init?.method === 'POST') {
            dndPayloadsH34.push(JSON.parse(String(init.body || '{}')));
            return { ok: true, status: 200, json: async () => ({ ok: true, note: { id: 'b-20261223-998877', status: 'in-progress' } }) };
          }
          return prevFetchDnd(url, init);
        };
        const dragCardEl = makeNode('drag-card', 'ARTICLE', {
          classes: ['board-card', 'board-card-clickable', 'board-card-draggable'],
          dataset: { noteId: 'b-20261223-998877', noteHash: 'hash-dnd-1', noteStatus: 'todo' },
        });
        const dropColSame = makeNode('col-todo', 'SECTION', { classes: ['board-col'], dataset: { boardColStatus: 'todo' } });
        const dropColTarget = makeNode('col-prog', 'SECTION', { classes: ['board-col'], dataset: { boardColStatus: 'in-progress' } });
        const dtMock = { effectAllowed: '', dropEffect: '', setData: () => {} };
        await fireDocEventH34('dragstart', { target: { closest: (sel) => (sel.includes('board-card-draggable') ? dragCardEl : null) }, dataTransfer: dtMock, preventDefault: () => {} });
        let overPrevented = false;
        await fireDocEventH34('dragover', { target: { closest: (sel) => (sel.includes('board-col') ? dropColTarget : null) }, dataTransfer: dtMock, preventDefault: () => { overPrevented = true; } });
        const dropTargetHighlighted = dropColTarget.classList.contains('is-drop-target');
        await fireDocEventH34('drop', { target: { closest: (sel) => (sel.includes('board-col') ? dropColSame : null) }, preventDefault: () => {} });
        const sameColNoop = dndPayloadsH34.length === 0;
        await fireDocEventH34('dragstart', { target: { closest: (sel) => (sel.includes('board-card-draggable') ? dragCardEl : null) }, dataTransfer: dtMock, preventDefault: () => {} });
        await fireDocEventH34('drop', { target: { closest: (sel) => (sel.includes('board-col') ? dropColTarget : null) }, preventDefault: () => {} });
        await new Promise((r) => setImmediate(r));
        vmFetchImplH34 = prevFetchDnd;
        const regKanbanDndOk = kanbanHtml.includes('draggable="true"')
          && kanbanHtml.includes('data-board-col-status="in-progress"')
          && overPrevented
          && dropTargetHighlighted
          && sameColNoop
          && dndPayloadsH34.length === 1
          && dndPayloadsH34[0].action === 'move'
          && dndPayloadsH34[0].id === 'b-20261223-998877'
          && dndPayloadsH34[0].patch?.status === 'in-progress'
          && dndPayloadsH34[0].expectedHash === 'hash-dnd-1';

        // Board & Wiki dedicated-repo Git Sync bar VM checks (hidden when !isDedicatedRepo; Pull & Commit+Push confirm when dedicated)
        const wikiSyncSlotEl = addNode('wiki-git-sync-slot', 'DIV');
        const gitSyncPayloadsH34 = [];
        const prevFetchSync = vmFetchImplH34;
        vmFetchImplH34 = async (url, init) => {
          if (String(url).includes('/api/folder-git-sync') && init?.method === 'POST') {
            gitSyncPayloadsH34.push(JSON.parse(String(init.body || '{}')));
            return { ok: true, status: 200, json: async () => ({ ok: true, committed: true, pushed: true, message: 'Committed and pushed.' }) };
          }
          return prevFetchSync(url, init);
        };
        const noRepoBoardHtml = vm.runInContext("renderFolderGitSyncHtml('board', { isDedicatedRepo: false }, {})", vmCtxH34);
        const dedicatedBoardSync = {
          isDedicatedRepo: true,
          target: 'board',
          branch: 'main',
          detached: false,
          changedCount: 2,
          aheadCount: 0,
          behindCount: 1,
          hasRemote: true,
          remoteName: 'origin',
          hasUpstream: true,
          canCommit: true,
          canPush: true,
          canPull: true,
          defaultMessage: 'chore(board): update 2 notes',
        };
        const dedicatedWikiSync = {
          ...dedicatedBoardSync,
          target: 'wiki',
          changedCount: 1,
          behindCount: 0,
          defaultMessage: 'docs(wiki): update 1 page',
        };
        vm.runInContext(`(() => {
          latestData = {
            ...latestData,
            board: { ...(latestData?.board || {}), exists: true, gitSync: ${JSON.stringify(dedicatedBoardSync)} },
            wiki: { ...(latestData?.wiki || {}), gitSync: ${JSON.stringify(dedicatedWikiSync)} },
          };
          renderBoard(latestData);
          syncWikiGitSyncSlot(latestData);
        })()`, vmCtxH34);
        const boardWithSyncHtml = boardViewEl.innerHTML;
        const wikiWithSyncHtml = wikiSyncSlotEl.innerHTML;
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-git-sync-action]' ? { dataset: { gitSyncAction: 'arm-commit-push', gitSyncTarget: 'wiki' } } : null) } });
        const wikiArmedHtml = wikiSyncSlotEl.innerHTML;
        const wikiMsgNode = addNode('git-sync-msg-wiki', 'INPUT');
        wikiMsgNode.value = 'docs(wiki): sync architecture';
        await fireDocEventH34('click', { target: { closest: (sel) => (sel === '[data-git-sync-action]' ? { dataset: { gitSyncAction: 'confirm-commit-push', gitSyncTarget: 'wiki' } } : null) } });
        await new Promise((r) => setImmediate(r));
        vmFetchImplH34 = prevFetchSync;
        const regGitSyncVmOk = noRepoBoardHtml === ''
          && boardWithSyncHtml.includes('data-git-sync-bar="board"')
          && boardWithSyncHtml.includes('Commit &amp; Push (2)')
          && boardWithSyncHtml.includes('Pull (&darr;1)')
          && wikiWithSyncHtml.includes('data-git-sync-bar="wiki"')
          && wikiWithSyncHtml.includes('Commit &amp; Push (1)')
          && wikiArmedHtml.includes('id="git-sync-msg-wiki"')
          && gitSyncPayloadsH34.length === 1
          && gitSyncPayloadsH34[0].target === 'wiki'
          && gitSyncPayloadsH34[0].action === 'commit-push'
          && gitSyncPayloadsH34[0].confirm === true
          && gitSyncPayloadsH34[0].message === 'docs(wiki): sync architecture';

        // Assignee field (optional free input, card/drawer badge, search) & rendered Markdown card preview (XSS-safe, non-interactive)
        const asgMdCheck = vm.runInContext(`(() => {
          const mdSample = '## Repro\\n- [x] **Bold** \`code\` ~~old~~\\n- [ ] Check [[wiki-page]] & [Docs](https://example.com) <script>alert(1)</script>\\n\`\`\`js\\nconst a = 1;\\n\`\`\`';
          const cardAssigned = renderBoardCardHtml({
            id: 'b-20261223-aa11bb',
            title: 'Markdown & Assignee Card',
            kind: 'bug-report',
            status: 'todo',
            priority: 'high',
            assignee: '@alex',
            tags: ['hud'],
            bodyPreview: mdSample,
            fileHash: 'h-asg-1',
            updated: '2026-12-23T05:00:00Z',
          }, { draggable: true });
          const cardUnassigned = renderBoardCardHtml({
            id: 'b-20261223-aa11cc',
            title: 'No Assignee Card',
            kind: 'note',
            status: 'todo',
            priority: 'medium',
            assignee: '',
            tags: [],
            bodyPreview: 'Simple **bold** text',
            fileHash: 'h-asg-2',
            updated: '2026-12-23T05:00:00Z',
          }, {});
          const compHtml = renderBoardComposerHtml({ title: '', kind: 'note', status: 'todo', priority: 'medium', assignee: '@sam', tags: '', body: '' }, {});
          const editHtml = renderBoardDrawerEditHtml({ id: 'b-20261223-aa11bb' }, { title: 'T', kind: 'note', status: 'todo', priority: 'medium', assignee: '@alex', tags: '', body: '' }, {});
          const readHtml = renderBoardDrawerReadHtml({ id: 'b-20261223-aa11bb', title: 'T', kind: 'note', status: 'todo', priority: 'medium', assignee: '@alex', tags: [], body: '- [x] Done' }, {});
          const filteredByAsg = renderBoardItemsHtml({
            exists: true,
            notes: [
              { id: 'b-20261223-aa11bb', title: 'One', kind: 'task', status: 'todo', priority: 'medium', assignee: 'Morgan Lee', tags: [], bodyPreview: '', fileHash: 'h1' },
              { id: 'b-20261223-aa11cc', title: 'Two', kind: 'task', status: 'todo', priority: 'medium', assignee: '', tags: [], bodyPreview: '', fileHash: 'h2' },
            ],
            archivedNotes: [],
          }, 'list', { search: 'morgan' });
          return { cardAssigned, cardUnassigned, compHtml, editHtml, readHtml, filteredByAsg };
        })()`, vmCtxH34);
        const regAssigneeAndMdPreviewOk = asgMdCheck.cardAssigned.includes('board-assignee-badge')
          && asgMdCheck.cardAssigned.includes('>@alex<')
          && !asgMdCheck.cardUnassigned.includes('board-assignee-badge')
          && asgMdCheck.cardAssigned.includes('<h2 class="md-h2">Repro</h2>')
          && asgMdCheck.cardAssigned.includes('<strong>Bold</strong>')
          && asgMdCheck.cardAssigned.includes('<code class="md-inline-code">code</code>')
          && asgMdCheck.cardAssigned.includes('<del>old</del>')
          && asgMdCheck.cardAssigned.includes('md-task-box is-checked')
          && asgMdCheck.cardAssigned.includes('<span class="wiki-link-chip">[[wiki-page]]</span>')
          && asgMdCheck.cardAssigned.includes('<span class="md-link-preview">Docs</span>')
          && asgMdCheck.cardAssigned.includes('md-pre-preview')
          && !asgMdCheck.cardAssigned.includes('md-copy-btn')
          && !asgMdCheck.cardAssigned.includes('<a class="md-link"')
          && !asgMdCheck.cardAssigned.includes('## Repro')
          && !/<script\b/i.test(asgMdCheck.cardAssigned)
          && asgMdCheck.cardAssigned.includes('&lt;script&gt;alert(1)&lt;/script&gt;')
          && asgMdCheck.compHtml.includes('id="board-new-assignee"')
          && !/id="board-new-assignee"[^>]*\brequired\b/.test(asgMdCheck.compHtml)
          && asgMdCheck.editHtml.includes('id="board-drawer-assignee-input"')
          && asgMdCheck.readHtml.includes('board-assignee-badge')
          && asgMdCheck.filteredByAsg.includes('b-20261223-aa11bb')
          && !asgMdCheck.filteredByAsg.includes('b-20261223-aa11cc');

        h34VmOk = !vmCheck.threwWithoutBoard
          && regFilterFocusOk
          && regLightBorderContrastOk
          && regCustomDropdownOk
          && regInlineArchivedOk
          && regCardClickOpenOk
          && regDelete2StepOk
          && regCatalogDropdownsOk
          && regComposerAndScrollOk
          && regNarrowKanbanOk
          && regKanbanDndOk
          && regGitSyncVmOk
          && regAssigneeAndMdPreviewOk
          && !vmCheck.minOvHtml.includes('kpi-strip')
          && vmCheck.kpiTileCount === 0
          && vmCheck.boardTabCountText === '2'
          && !vmCheck.boardHtml.includes('Tracked in git · omagy_board/')
          && !vmCheck.boardHtml.includes('board-provenance-pill')
          && vmCheck.boardHtml.includes('data-board-card-open=')
          && !vmCheck.boardHtml.includes('>Open</button>')
          && vmCheck.boardHtml.includes('data-board-action="open-composer"')
          && vmCheck.boardHtml.includes('+ New Note')
          && !vmCheck.boardHtml.includes('+ Bug Report')
          && !vmCheck.boardHtml.includes('open-preset')
          && vmCheck.boardHtml.includes('id="board-status-filter"')
          && vmCheck.boardHtml.includes('id="board-items-region"')
          && vmCheck.boardHtml.includes('data-board-action="toggle-archived-view"')
          && !vmCheck.boardHtml.includes('data-board-action="list-archived-chat"')
          && vmCheck.boardHtml.includes('<select id="board-status-filter" class="board-status-select catalog-filter-select"')
          && vmCheck.boardHtml.includes('data-board-action="archive-note"')
          && !vmCheck.boardHtml.includes('data-board-action="delete-note"')
          && vmCheck.boardHtml.includes('data-board-action="autopilot-note"')
          && !vmCheck.boardHtml.includes('data-board-action="plan-note"')
          && vmCheck.palHtml.includes(boardIconPath)
          && vmCheck.palHtml.includes('board')
          && vmCheck.protoKindBadge.includes('>NOTE<')
          && !vmCheck.protoKindBadge.includes('native code')
          && editInput === true
          && editTextarea === true
          && editSelect === true
          && editOutside === false
          && reg422Ok
          && regEnterCreateOk
          && regBgDeferOk
          && regMoveOk
          && regArchiveOk
          && regDrawerCloseOk
          && regKey6Ok
          && regAutopilotFenceOk
          && regSlashBoardOk
          && regDrawerA11yOk
          && regSc214Ok
          && regDraftSyncOk
          && regPartialSearchOk
          && Boolean(palListEl && ovEl);
      }

      // 8. Dedicated-repo Git Sync HTTP E2E (omagy_board/.git & omagy_wiki/.git: non-dedicated 409, cold 403, query token 401, confirm 400, secret 422, commit-push, peer push -> pull, dirty pull 409)
      const gsWs = path.join(h34Root, 'ws-git-sync');
      const gsParentOnlyWs = path.join(h34Root, 'ws-parent-git-only');
      const gsBoardRemote = path.join(h34Root, 'board-remote.git');
      const gsWikiRemote = path.join(h34Root, 'wiki-remote.git');
      const gsPeerBoard = path.join(h34Root, 'peer-board');
      fs.mkdirSync(gsWs, { recursive: true });
      fs.mkdirSync(path.join(gsParentOnlyWs, 'omagy_board'), { recursive: true });
      fs.mkdirSync(gsBoardRemote, { recursive: true });
      fs.mkdirSync(gsWikiRemote, { recursive: true });
      const gitSyncRun = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' });
      // Parent-only git repo (NO omagy_board/.git) must NOT activate dedicated git sync
      gitSyncRun(gsParentOnlyWs, ['init', '-q', '-b', 'main']);
      gitSyncRun(gsParentOnlyWs, ['config', 'user.email', 'gs@example.com']);
      gitSyncRun(gsParentOnlyWs, ['config', 'user.name', 'GS Test']);
      fs.writeFileSync(path.join(gsParentOnlyWs, 'omagy_board', '20261223-aabbcc-parent.md'), '---\nid: b-20261223-aabbcc\ntitle: Parent\nstatus: todo\nkind: note\n---\n', 'utf8');
      // Dedicated board & wiki repos backed by local bare remotes
      gitSyncRun(gsBoardRemote, ['init', '--bare', '-q', '-b', 'main']);
      gitSyncRun(gsWikiRemote, ['init', '--bare', '-q', '-b', 'main']);
      const gsBoardDir = path.join(gsWs, 'omagy_board');
      const gsWikiDir = path.join(gsWs, 'omagy_wiki');
      fs.mkdirSync(gsBoardDir, { recursive: true });
      fs.mkdirSync(gsWikiDir, { recursive: true });
      for (const [dir, remote, initFile, initBody] of [
        [gsBoardDir, gsBoardRemote, '20261223-100001-seed.md', '---\nid: b-20261223-100001\ntitle: Seed\nstatus: todo\nkind: note\n---\nSeed\n'],
        [gsWikiDir, gsWikiRemote, 'index.md', '# Wiki Index\n'],
      ]) {
        gitSyncRun(dir, ['init', '-q', '-b', 'main']);
        gitSyncRun(dir, ['config', 'user.email', 'gs@example.com']);
        gitSyncRun(dir, ['config', 'user.name', 'GS Test']);
        gitSyncRun(dir, ['config', 'commit.gpgsign', 'false']);
        fs.writeFileSync(path.join(dir, initFile), initBody, 'utf8');
        gitSyncRun(dir, ['add', '.']);
        gitSyncRun(dir, ['commit', '-qm', 'init']);
        gitSyncRun(dir, ['remote', 'add', 'origin', remote]);
        gitSyncRun(dir, ['push', '-qu', 'origin', 'main']);
      }
      const gsTok = 'h34-git-sync-tok';
      const gsSrv = createHudServer(gsTok, { allowFileProtocol: true });
      const gsWsQuery = encodeURIComponent(JSON.stringify([gsWs, gsParentOnlyWs]));
      const gsPostHdrs = { 'X-Sidecar-Token': gsTok, 'Content-Type': 'application/json' };
      const gsColdPost = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'pull' }, gsSrv);
      const gsQTokPost = await invokeHttp('POST', `/api/folder-git-sync?token=${gsTok}`, { 'Content-Type': 'application/json' }, { target: 'board', action: 'pull' }, gsSrv);
      // Vet both workspaces via GET /api/status
      const gsParentStatus = await invokeHttp('GET', `/api/status?workspaces=${gsWsQuery}&activeRoot=${encodeURIComponent(gsParentOnlyWs)}`, { 'X-Sidecar-Token': gsTok }, undefined, gsSrv);
      const gsParentDeny = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsParentOnlyWs)}`, gsPostHdrs, { target: 'board', action: 'commit-push', confirm: true, message: 'nope' }, gsSrv);
      // Create dirty board note + test missing confirm (400) + secret gate (422) + commit-push (200)
      fs.writeFileSync(path.join(gsBoardDir, '20261223-200002-new.md'), '---\nid: b-20261223-200002\ntitle: New Note\nstatus: todo\nkind: task\n---\nBody\n', 'utf8');
      const gsDirtyStatus = await invokeHttp('GET', `/api/status?workspaces=${gsWsQuery}&activeRoot=${encodeURIComponent(gsWs)}`, { 'X-Sidecar-Token': gsTok }, undefined, gsSrv);
      const gsNoConfirm = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'commit-push', message: 'no confirm' }, gsSrv);
      const gsDirtyPull = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'pull' }, gsSrv);
      const secretNotePath = path.join(gsBoardDir, '20261223-200003-secret.md');
      fs.writeFileSync(secretNotePath, 'AWS key: AKIA' + 'IOSFODNN7EXAMPLE\n', 'utf8');
      const gsSecretBlocked = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'commit-push', confirm: true, message: 'leak' }, gsSrv);
      fs.unlinkSync(secretNotePath);
      const gsCommitPush = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'commit-push', confirm: true, message: 'chore(board): sync test note' }, gsSrv);
      // Peer clone pushes a new note to remote; then HUD Pull fetches + fast-forwards cleanly
      gitSyncRun(h34Root, ['clone', '-q', '--branch', 'main', gsBoardRemote, gsPeerBoard]);
      gitSyncRun(gsPeerBoard, ['config', 'user.email', 'peer@example.com']);
      gitSyncRun(gsPeerBoard, ['config', 'user.name', 'Peer']);
      fs.writeFileSync(path.join(gsPeerBoard, '20261223-300003-peer.md'), '---\nid: b-20261223-300003\ntitle: From Peer\nstatus: idea\nkind: idea\n---\nHello\n', 'utf8');
      gitSyncRun(gsPeerBoard, ['add', '.']);
      gitSyncRun(gsPeerBoard, ['commit', '-qm', 'peer note']);
      gitSyncRun(gsPeerBoard, ['push', '-q', 'origin', 'main']);
      const gsPullRes = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'board', action: 'pull' }, gsSrv);
      // Wiki dedicated repo commit-push parity
      fs.writeFileSync(path.join(gsWikiDir, 'guide.md'), '---\ncategory: reference\n---\n# Guide\n', 'utf8');
      const gsWikiCommitPush = await invokeHttp('POST', `/api/folder-git-sync?activeRoot=${encodeURIComponent(gsWs)}`, gsPostHdrs, { target: 'wiki', action: 'commit-push', confirm: true, message: 'docs(wiki): add guide' }, gsSrv);
      const h34GitSyncOk = gsColdPost.status === 403 && gsColdPost.json?.error === 'forbidden_workspace'
        && gsQTokPost.status === 401 && gsQTokPost.json?.error === 'unauthorized'
        && gsParentStatus.json?.board?.gitSync?.isDedicatedRepo === false
        && gsParentDeny.status === 409 && gsParentDeny.json?.error === 'not_dedicated_repo'
        && gsDirtyStatus.json?.board?.gitSync?.isDedicatedRepo === true
        && gsDirtyStatus.json?.board?.gitSync?.changedCount === 1
        && gsDirtyStatus.json?.wiki?.gitSync?.isDedicatedRepo === true
        && gsNoConfirm.status === 400 && gsNoConfirm.json?.error === 'confirmation_required'
        && gsDirtyPull.status === 409 && gsDirtyPull.json?.error === 'dirty_worktree'
        && gsSecretBlocked.status === 422 && gsSecretBlocked.json?.error === 'secret_detected'
        && gsCommitPush.status === 200 && gsCommitPush.json?.ok === true && gsCommitPush.json?.committed === true && gsCommitPush.json?.pushed === true
        && gsPullRes.status === 200 && gsPullRes.json?.ok === true && gsPullRes.json?.pulled === true && gsPullRes.json?.updated === true
        && fs.existsSync(path.join(gsBoardDir, '20261223-300003-peer.md'))
        && gsWikiCommitPush.status === 200 && gsWikiCommitPush.json?.ok === true && gsWikiCommitPush.json?.pushed === true;
      h34VmOk = h34VmOk && h34GitSyncOk;
    } finally {
      h34SseSrv?.closeAllSseClients?.();
      if (prevOmagyWorkspaceH34 === undefined) delete process.env.OMAGY_WORKSPACE;
      else process.env.OMAGY_WORKSPACE = prevOmagyWorkspaceH34;
      rmDirSafe(h34Root);
    }
    const h34Ok = h34StaticOk && h34ZeroMutAndColdOk && h34CrudOk && h34XssOk && h34SseOk && h34VmOk;

    // H35: HUD Overview Plugin & Updates card, 4 update routes, hermetic opt-in auto-check,
    // split-brain HTML freeze, watcher teardown + resync, sibling Claude drift, client VM, & static ceilings.
    const h35Root = fs.mkdtempSync(path.join(os.tmpdir(), 'omagy-hud-h35-'));
    let h35StubServer = null;
    let h35Srv = null;
    let h35BootSseSrv = null;
    let h35SwrSrv = null;
    let h35DeskAuto = null;
    let h35AutoSrv = null;
    let h35AutoOffSrv = null;
    let h35StatusAndSseOk = false;
    let h35SettingsAndCheckOk = false;
    let h35NotesOk = false;
    let h35UpdateAndFreezeOk = false;
    let h35AutoCheckOk = false;
    let h35BootWarmAndSwrOk = false;
    let h35VmOk = false;
    let h35StaticOk = false;
    try {
      const cleanH35Env = { ...process.env };
      delete cleanH35Env.OMAGY_SELFTEST;
      delete cleanH35Env.CI;
      delete cleanH35Env.DO_NOT_TRACK;
      delete cleanH35Env.OMAGY_DISABLE_UPDATE_CHECK;

      let stubCheckHits = 0;
      let stubNotesHits = 0;
      const stubNotesPayload = {
        tag_name: 'v0.16.0',
        name: 'Release v0.16.0',
        published_at: '2026-12-23T02:00:00Z',
        html_url: 'https://github.com/Yomudogly/oh-my-agy/releases/tag/v0.16.0',
        body: '## Highlights\n\n- Added **Shared Board**\n- XSS check: <script>alert(1)</script><img src=x onerror=alert(2)>\n',
      };
      let stubBaseUrl = '';
      let stubFetchFallback = null;
      h35StubServer = http.createServer((req, res) => {
        if (req.method === 'HEAD' && req.url === '/releases/latest') {
          stubCheckHits += 1;
          res.writeHead(302, { Location: 'https://github.com/Yomudogly/oh-my-agy/releases/tag/v0.16.0' });
          res.end();
          return;
        }
        if (req.method === 'GET' && req.url === '/api/releases/tags/v0.16.0') {
          stubNotesHits += 1;
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(stubNotesPayload));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ message: 'Not Found' }));
      });
      try {
        await new Promise((resolve, reject) => {
          h35StubServer.once('error', reject);
          h35StubServer.listen(0, BIND_HOST, () => resolve());
        });
        const sAddr = h35StubServer.address();
        stubBaseUrl = `http://${BIND_HOST}:${sAddr.port}`;
      } catch (err) { /* fail open: sandbox may block loopback bind; fall back to in-process stub fetch */
        if (err?.code === 'EPERM' || err?.code === 'EACCES') {
          h35StubServer = null;
          stubBaseUrl = 'http://127.0.0.1:49999';
          stubFetchFallback = async (url, init = {}) => {
            const u = new URL(String(url));
            if (String(init.method || 'GET').toUpperCase() === 'HEAD' && u.pathname === '/releases/latest') {
              stubCheckHits += 1;
              return new Response(null, { status: 302, headers: { location: 'https://github.com/Yomudogly/oh-my-agy/releases/tag/v0.16.0' } });
            }
            if (u.pathname === '/api/releases/tags/v0.16.0') {
              stubNotesHits += 1;
              return new Response(JSON.stringify(stubNotesPayload), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response('{}', { status: 404 });
          };
        } else {
          throw err;
        }
      }

      // Build local bare git fixture: v0.15.2 -> annotated v0.16.0 touching sidecars/hud/main.mjs
      const h35Remote = path.join(h35Root, 'remote.git');
      const h35Seed = path.join(h35Root, 'seed');
      const h35Ws = path.join(h35Root, 'workspace-parent');
      const h35PluginDir = path.join(h35Ws, 'plugins', 'oh-my-agy');
      const h35PluginDataDir = path.join(h35Root, 'plugin-data');
      const h35ClaudeCfg = path.join(h35Root, 'claude-cfg');
      fs.mkdirSync(h35Remote, { recursive: true });
      fs.mkdirSync(h35Seed, { recursive: true });
      fs.mkdirSync(path.dirname(h35PluginDir), { recursive: true });
      fs.mkdirSync(h35PluginDataDir, { recursive: true });
      fs.mkdirSync(path.join(h35ClaudeCfg, 'plugins', 'oh-my-agy'), { recursive: true });

      const gitRun = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' });
      gitRun(h35Remote, ['init', '--bare', '-q', '-b', 'main']);
      gitRun(h35Seed, ['init', '-q', '-b', 'main']);
      gitRun(h35Seed, ['config', 'user.email', 'h35@example.com']);
      gitRun(h35Seed, ['config', 'user.name', 'H35 Test']);
      fs.mkdirSync(path.join(h35Seed, 'sidecars', 'hud'), { recursive: true });
      fs.writeFileSync(path.join(h35Seed, '.gitignore'), '.omagy/\n', 'utf8');
      fs.writeFileSync(path.join(h35Seed, 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '0.15.2' }, null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(h35Seed, 'sidecars', 'hud', 'main.mjs'), 'export const VER = "0.15.2";\n', 'utf8');
      fs.writeFileSync(path.join(h35Seed, 'sidecars', 'hud', 'ui.mjs'), 'export function renderHudHtml() { return "<html>H35-ui-0.15.2</html>"; }\n', 'utf8');
      fs.writeFileSync(path.join(h35Seed, 'sidecars', 'hud', 'client.mjs'), 'export function renderHudClientScript() { return "client-0.15.2"; }\n', 'utf8');
      gitRun(h35Seed, ['add', '.']);
      gitRun(h35Seed, ['commit', '-qm', 'v0.15.2']);
      gitRun(h35Seed, ['tag', 'v0.15.2']);
      gitRun(h35Seed, ['remote', 'add', 'origin', h35Remote]);
      gitRun(h35Seed, ['push', '-q', 'origin', 'main', '--tags']);

      fs.writeFileSync(path.join(h35Seed, 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '0.16.0' }, null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(h35Seed, 'sidecars', 'hud', 'main.mjs'), 'export const VER = "0.16.0";\n', 'utf8');
      gitRun(h35Seed, ['add', '.']);
      gitRun(h35Seed, ['commit', '-qm', 'v0.16.0']);
      gitRun(h35Seed, ['tag', '-a', 'v0.16.0', '-m', 'Release v0.16.0']);
      gitRun(h35Seed, ['push', '-q', 'origin', 'main', '--tags']);

      gitRun(path.dirname(h35PluginDir), ['clone', '-q', '--branch', 'main', h35Remote, h35PluginDir]);
      gitRun(h35PluginDir, ['reset', '--hard', '-q', 'v0.15.2']);
      // Gitignored .omagy/state inside plugin checkout allows SSE on parent workspace to watch a subdir inside h35PluginDir while keeping git status clean!
      fs.mkdirSync(path.join(h35PluginDir, '.omagy', 'state'), { recursive: true });
      // Stale sibling Claude host bundle (v0.15.0)
      fs.writeFileSync(path.join(h35ClaudeCfg, 'plugins', 'oh-my-agy', 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '0.15.0' }), 'utf8');
      fs.writeFileSync(path.join(h35ClaudeCfg, 'plugins', 'oh-my-agy', 'host-bundle.json'), JSON.stringify({
        host: 'claude', sourceVersion: '0.15.0', pluginRoot: h35PluginDir,
      }), 'utf8');

      const h35UiPath = path.join(h35PluginDir, 'sidecars', 'hud', 'ui.mjs');
      const h35ClientPath = path.join(h35PluginDir, 'sidecars', 'hud', 'client.mjs');
      const h35Argv1 = path.join(h35PluginDir, 'sidecars', 'hud', 'main.mjs');
      const h35UpdateOps = {
        releaseLatestUrl: `${stubBaseUrl}/releases/latest`,
        releaseNotesApiBase: `${stubBaseUrl}/api/releases/tags/`,
        originAllowlistRe: /.*/,
        allowFileProtocol: true,
        ...(stubFetchFallback ? { fetchImpl: stubFetchFallback } : {}),
      };
      const h35Tok = 'h35-update-tok';
      const h35PostHdrs = { 'X-Sidecar-Token': h35Tok, 'Content-Type': 'application/json' };
      h35Srv = createHudServer(h35Tok, {
        workspaceRoot: h35Ws,
        pluginRoot: h35PluginDir,
        bootPluginVersion: '0.15.2',
        uiModulePath: h35UiPath,
        clientModulePath: h35ClientPath,
        initialHtml: '<html>H35-frozen-0.15.2</html>',
        pluginDataDir: h35PluginDataDir,
        argv1: h35Argv1,
        env: cleanH35Env,
        hostDriftOpts: { claudeConfigDir: h35ClaudeCfg },
        updateOps: h35UpdateOps,
      });
      const h35DeskTok = 'h35-desk-tok';
      const h35DeskSrv = createHudServer(h35DeskTok, {
        desktopServe: true,
        workspaceRoot: h35Ws,
        pluginRoot: h35PluginDir,
        bootPluginVersion: '0.15.2',
        pluginDataDir: h35PluginDataDir,
        argv1: h35Argv1,
        env: cleanH35Env,
        hostDriftOpts: { claudeConfigDir: h35ClaudeCfg },
        updateOps: h35UpdateOps,
        sameUidVerifier: () => true,
      });

      // 1. GET /api/status + SSE initial frame thread pluginUpdate with 0 stub hits and 0 PLUGIN_DATA mutations
      const pdataBefore = snapshotTreeDigest(h35PluginDataDir);
      const st1 = await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35Tok }, undefined, h35Srv);
      const pdataAfter = snapshotTreeDigest(h35PluginDataDir);
      const sseH35 = openSseClient('/api/events', { 'X-Sidecar-Token': h35Tok }, h35Srv);
      const sseFrame1 = await sseH35.waitForFrame(1);
      h35StatusAndSseOk = h35Srv.autoCheckUpdates === false
        && h35DeskSrv.autoCheckUpdates === false
        && st1.status === 200
        && st1.json?.pluginUpdate?.installedVersion === '0.15.2'
        && st1.json?.pluginUpdate?.bootVersion === '0.15.2'
        && st1.json?.pluginUpdate?.diskVersion === '0.15.2'
        && st1.json?.pluginUpdate?.autoCheckOnRestart === true
        && st1.json?.pluginUpdate?.reloadRequired === false
        && Array.isArray(st1.json?.pluginUpdate?.hostBundleDrift)
        && st1.json.pluginUpdate.hostBundleDrift.some((d) => d.host === 'claude' && d.bundleVersion === '0.15.0')
        && stubCheckHits === 0
        && pdataBefore === pdataAfter
        && fs.readdirSync(h35PluginDataDir).length === 0
        && sseFrame1?.pluginUpdate?.installedVersion === '0.15.2'
        && sseFrame1?.pluginUpdate?.bootVersion === '0.15.2';

      // 2. POST /api/plugin-update-settings toggles 0o600 persistence + POST /api/plugin-update-check
      const setBad = await invokeHttp('POST', '/api/plugin-update-settings', h35PostHdrs, { autoCheckOnRestart: 'nope' }, h35Srv);
      const setOff = await invokeHttp('POST', '/api/plugin-update-settings', h35PostHdrs, { autoCheckOnRestart: false }, h35Srv);
      const settingsFile = path.join(h35PluginDataDir, 'update-settings.json');
      const settingsModeOk = process.platform === 'win32'
        ? true
        : (fs.existsSync(settingsFile) && ((fs.statSync(settingsFile).mode & 0o777) === 0o600));
      const settingsJson = readJson(settingsFile);
      const setOn = await invokeHttp('POST', '/api/plugin-update-settings', h35PostHdrs, { autoCheckOnRestart: true }, h35Srv);
      const chkRes = await invokeHttp('POST', '/api/plugin-update-check', h35PostHdrs, { force: true }, h35Srv);
      const stAfterChk = await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35Tok }, undefined, h35Srv);
      h35SettingsAndCheckOk = setBad.status === 400
        && setOff.status === 200 && setOff.json?.autoCheckOnRestart === false
        && settingsModeOk && settingsJson?.autoCheckOnRestart === false
        && setOn.status === 200 && setOn.json?.autoCheckOnRestart === true
        && chkRes.status === 200
        && chkRes.json?.latestVersion === '0.16.0'
        && chkRes.json?.updateAvailable === true
        && chkRes.json?.source === 'github-302'
        && chkRes.json?.topology === 'git-clone-clean'
        && chkRes.json?.canSelfUpdate === true
        && stAfterChk.json?.pluginUpdate?.latestVersion === '0.16.0'
        && stAfterChk.json?.pluginUpdate?.canSelfUpdate === true;

      // 3. GET /api/plugin-release-notes: auth, validation, & renderSafeMarkdown XSS escape
      const notesUnauth = await invokeHttp('GET', '/api/plugin-release-notes?version=0.16.0', {}, undefined, h35Srv);
      const notesBadVer = await invokeHttp('GET', '/api/plugin-release-notes?version=bad-ver', { 'X-Sidecar-Token': h35Tok }, undefined, h35Srv);
      const notesOkRes = await invokeHttp('GET', '/api/plugin-release-notes?version=0.16.0', { 'X-Sidecar-Token': h35Tok }, undefined, h35Srv);
      const notesHdrs = Object.fromEntries(Object.entries(notesOkRes.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      const notesRendered = renderSafeMarkdown(notesOkRes.json?.body || '');
      h35NotesOk = notesUnauth.status === 401
        && notesBadVer.status === 400 && notesBadVer.json?.error === 'invalid_version'
        && notesOkRes.status === 200
        && notesHdrs['cache-control'] === 'no-store'
        && notesHdrs['x-content-type-options'] === 'nosniff'
        && String(notesOkRes.json?.body || '').includes('<script>alert(1)</script>')
        && !/<script\b/i.test(notesRendered)
        && !/<img\b/i.test(notesRendered)
        && notesRendered.includes('&lt;script&gt;alert(1)&lt;/script&gt;');

      // 4. POST /api/plugin-update: confirm guard, query-token 401 in BOTH modes, Host/Origin 403,
      // closeWatchersForPath teardown + resync, disk bump 0.16.0, reloadRequired, frozen getLiveHtml(), & Claude drift
      const updNoConfirm = await invokeHttp('POST', '/api/plugin-update', h35PostHdrs, { targetVersion: '0.16.0' }, h35Srv);
      const updQTokAgy = await invokeHttp('POST', `/api/plugin-update?token=${h35Tok}`, { 'Content-Type': 'application/json' }, { confirm: true, targetVersion: '0.16.0' }, h35Srv);
      const updQTokDesk = await invokeHttp('POST', `/api/plugin-update?token=${h35DeskTok}`, { 'Content-Type': 'application/json' }, { confirm: true, targetVersion: '0.16.0' }, h35DeskSrv);
      const updEvilHost = await invokeHttp('POST', '/api/plugin-update', { ...h35PostHdrs, Host: 'evil.com:43123' }, { confirm: true, targetVersion: '0.16.0' }, h35Srv);
      const updEvilOrigin = await invokeHttp('POST', '/api/plugin-update', { ...h35PostHdrs, Origin: 'http://evil.com' }, { confirm: true, targetVersion: '0.16.0' }, h35Srv);

      const origCloseWatchers = h35Srv.closeWatchersForPath;
      let spyClosedCount = 0;
      let spyDiskBefore = '';
      let spyDiskAtResync = '';
      let spyResyncCalled = false;
      h35Srv.closeWatchersForPath = (targetDir) => {
        spyDiskBefore = readJson(path.join(h35PluginDir, 'plugin.json'))?.version || '';
        const handle = origCloseWatchers(targetDir);
        spyClosedCount = handle.closedCount;
        return {
          closedCount: handle.closedCount,
          resync: () => {
            spyDiskAtResync = readJson(path.join(h35PluginDir, 'plugin.json'))?.version || '';
            spyResyncCalled = true;
            handle.resync();
          },
        };
      };
      const framesBeforeUpd = sseH35.frames.length;
      const updOkRes = await invokeHttp('POST', '/api/plugin-update', h35PostHdrs, { confirm: true, targetVersion: '0.16.0' }, h35Srv);
      const postUpdFrame = await sseH35.waitForFrame(framesBeforeUpd + 1);
      await sseH35.closeAndWait();

      // Bump temp ui.mjs mtime after 0.15.2 -> 0.16.0 update and verify getLiveHtml() stays FROZEN!
      const tPlus3 = new Date(Date.now() + 3000);
      fs.writeFileSync(h35UiPath, 'export function renderHudHtml() { return "<html>H35-UNFROZEN-NEW</html>"; }\n', 'utf8');
      fs.utimesSync(h35UiPath, tPlus3, tPlus3);
      const frozenHtmlAfterUpd = await h35Srv.getHtmlLoader().getLiveHtml();
      gitRun(h35PluginDir, ['checkout', '--', 'sidecars/hud/ui.mjs']);
      const stAfterUpd = await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35Tok }, undefined, h35Srv);
      h35UpdateAndFreezeOk = updNoConfirm.status === 400 && updNoConfirm.json?.error === 'confirmation_required'
        && updQTokAgy.status === 401 && updQTokAgy.json?.error === 'unauthorized'
        && updQTokDesk.status === 401 && updQTokDesk.json?.error === 'unauthorized'
        && updEvilHost.status === 403 && updEvilHost.json?.error === 'forbidden_host'
        && updEvilOrigin.status === 403 && updEvilOrigin.json?.error === 'forbidden_origin'
        && updOkRes.status === 200
        && updOkRes.json?.ok === true
        && updOkRes.json?.previousVersion === '0.15.2'
        && updOkRes.json?.newVersion === '0.16.0'
        && updOkRes.json?.reloadRequired === true
        && updOkRes.json?.reloadBoundary === 'hud-or-mcp'
        && Array.isArray(updOkRes.json?.hostBundleDrift)
        && updOkRes.json.hostBundleDrift.some((d) => d.host === 'claude' && d.bundleVersion === '0.15.0' && d.refreshCommand === 'sh hooks/run.sh host-setup claude')
        && spyClosedCount >= 1
        && spyDiskBefore === '0.15.2'
        && spyResyncCalled === true
        && spyDiskAtResync === '0.16.0'
        && readJson(path.join(h35PluginDir, 'plugin.json'))?.version === '0.16.0'
        && h35Srv.isHudReloadRequired() === true
        && frozenHtmlAfterUpd === '<html>H35-frozen-0.15.2</html>'
        && postUpdFrame?.pluginUpdate?.reloadRequired === true
        && postUpdFrame?.pluginUpdate?.diskVersion === '0.16.0'
        && stAfterUpd.json?.pluginUpdate?.reloadRequired === true
        && stAfterUpd.json?.pluginUpdate?.bootVersion === '0.15.2'
        && stAfterUpd.json?.pluginUpdate?.diskVersion === '0.16.0';

      // 5. Hermetic autoCheckUpdates opt-in isolation (default false on createHudServer & startDesktopHudServer = 0 hits; opt-in true = <= 1 hit)
      const h35AutoDataDir = path.join(h35Root, 'auto-pdata');
      const h35AutoOffDataDir = path.join(h35Root, 'auto-off-pdata');
      fs.mkdirSync(h35AutoDataDir, { recursive: true });
      fs.mkdirSync(h35AutoOffDataDir, { recursive: true });
      fs.writeFileSync(path.join(h35AutoOffDataDir, 'update-settings.json'), JSON.stringify({ schemaVersion: 1, autoCheckOnRestart: false }), { mode: 0o600 });

      const hitsBeforeDefault = stubCheckHits;
      const defAutoSrv = createHudServer('h35-def-tok', {
        workspaceRoot: h35Ws, pluginRoot: h35PluginDir, pluginDataDir: h35AutoDataDir, env: cleanH35Env, updateOps: h35UpdateOps,
      });
      await invokeHttp('GET', '/', {}, undefined, defAutoSrv);
      await defAutoSrv.triggerAutoUpdateCheckIfEnabled();
      let deskDefaultHitsOk = true;
      try {
        h35DeskAuto = await startDesktopHudServer({
          workspace: h35Ws, port: 0, registry: false,
          pluginRoot: h35PluginDir, pluginDataDir: h35AutoDataDir, env: cleanH35Env, updateOps: h35UpdateOps, sameUidVerifier: () => true,
        });
        await invokeHttp('GET', '/', {}, undefined, h35DeskAuto.server);
        await h35DeskAuto.server.triggerAutoUpdateCheckIfEnabled();
        deskDefaultHitsOk = h35DeskAuto.server.autoCheckUpdates === false && stubCheckHits === hitsBeforeDefault;
      } catch (err) { /* fail open: sandbox may disallow loopback bind */
        if (err?.code !== 'EPERM' && err?.code !== 'EACCES') deskDefaultHitsOk = false;
      }
      const hitsAfterDefault = stubCheckHits;

      h35AutoOffSrv = createHudServer('h35-off-tok', {
        workspaceRoot: h35Ws, pluginRoot: h35PluginDir, pluginDataDir: h35AutoOffDataDir, env: cleanH35Env, autoCheckUpdates: true, updateOps: h35UpdateOps,
      });
      await invokeHttp('GET', '/', {}, undefined, h35AutoOffSrv);
      await h35AutoOffSrv.triggerAutoUpdateCheckIfEnabled();
      const hitsAfterSettingOff = stubCheckHits;

      const h35AutoTok = 'h35-auto-tok';
      h35AutoSrv = createHudServer(h35AutoTok, {
        workspaceRoot: h35Ws, pluginRoot: h35PluginDir, pluginDataDir: h35AutoDataDir, env: cleanH35Env, autoCheckUpdates: true, updateOps: h35UpdateOps,
      });
      await invokeHttp('GET', '/', {}, undefined, h35AutoSrv);
      await h35AutoSrv.triggerAutoUpdateCheckIfEnabled();
      const autoSse = openSseClient('/api/events', { 'X-Sidecar-Token': h35AutoTok }, h35AutoSrv);
      await autoSse.waitForFrame(1);
      await autoSse.closeAndWait();
      const hitsAfterOptIn = stubCheckHits;
      const autoCacheJson = readJson(path.join(h35AutoDataDir, 'update-cache.json'));
      h35AutoCheckOk = defAutoSrv.autoCheckUpdates === false
        && deskDefaultHitsOk
        && hitsAfterDefault === hitsBeforeDefault
        && hitsAfterSettingOff === hitsBeforeDefault
        && hitsAfterOptIn === hitsBeforeDefault + 1
        && autoCacheJson?.latestVersion === '0.16.0';

      // 5b. Boot-time SSE topology warm + broadcast (no Check Now) & stale-while-revalidate across >TTL poll ticks
      const h35BootTok = 'h35-boot-tok';
      h35BootSseSrv = createHudServer(h35BootTok, {
        workspaceRoot: h35Ws,
        pluginRoot: h35PluginDir,
        bootPluginVersion: '0.16.0',
        pluginDataDir: h35PluginDataDir,
        argv1: h35Argv1,
        env: cleanH35Env,
        hostDriftOpts: { claudeConfigDir: h35ClaudeCfg },
        updateOps: h35UpdateOps,
      });
      const bootSse = openSseClient('/api/events', { 'X-Sidecar-Token': h35BootTok }, h35BootSseSrv);
      const bootFrame1 = await bootSse.waitForFrame(1);
      let bootWarmCanSelfUpdate = Boolean(bootFrame1?.pluginUpdate?.canSelfUpdate === true && bootFrame1?.pluginUpdate?.topologyPending === false);
      if (!bootWarmCanSelfUpdate) {
        for (let fi = 2; fi <= 4; fi += 1) {
          const bf = await bootSse.waitForFrame(fi);
          if (bf?.pluginUpdate?.canSelfUpdate === true && bf?.pluginUpdate?.topologyPending === false) {
            bootWarmCanSelfUpdate = true;
            break;
          }
        }
      }
      await bootSse.closeAndWait();

      let swrCalls = 0;
      let releaseSwrCall2 = null;
      const h35SwrTok = 'h35-swr-tok';
      h35SwrSrv = createHudServer(h35SwrTok, {
        workspaceRoot: h35Ws,
        pluginRoot: h35PluginDir,
        bootPluginVersion: '0.16.0',
        pluginDataDir: h35PluginDataDir,
        argv1: h35Argv1,
        env: cleanH35Env,
        topologyTtlMs: 2,
        updateOps: {
          ...h35UpdateOps,
          detectInstallTopology: async () => {
            swrCalls += 1;
            const cleanTopo = { topology: 'git-clone-clean', canSelfUpdate: true, blockedReason: null, guidance: '', pending: false };
            if (swrCalls === 1) return cleanTopo;
            return new Promise((resolve) => { releaseSwrCall2 = () => resolve(cleanTopo); });
          },
        },
      });
      const waitUntilMs = async (targetMs) => {
        while (Date.now() < targetMs) await new Promise((r) => setImmediate(r));
      };
      await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35SwrTok }, undefined, h35SwrSrv);
      await new Promise((r) => setImmediate(r));
      const swrWarmSt = await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35SwrTok }, undefined, h35SwrSrv);
      await waitUntilMs(Date.now() + 5);
      const swrStaleTickSt = await invokeHttp('GET', '/api/status', { 'X-Sidecar-Token': h35SwrTok }, undefined, h35SwrSrv);
      await new Promise((r) => setImmediate(r));
      if (typeof releaseSwrCall2 === 'function') releaseSwrCall2();
      let h35OverlaySrv = null;
      let h35UpToDateSrv = null;
      const h35OverlayPlug = path.join(h35Root, 'overlay-plugin');
      const h35OtherWs = path.join(h35Root, 'other-app-ws');
      const h35DecoyWs = path.join(h35Root, 'decoy-ws');
      const h35OverlayData = path.join(h35Root, 'overlay-pdata');
      fs.mkdirSync(h35OtherWs, { recursive: true });
      fs.mkdirSync(h35DecoyWs, { recursive: true });
      fs.mkdirSync(h35OverlayData, { recursive: true });
      gitRun(h35Root, ['clone', '-q', '--branch', 'main', h35Remote, h35OverlayPlug]);
      gitRun(h35OverlayPlug, ['reset', '--hard', '-q', 'v0.15.2']);
      const h35OvTok = 'h35-overlay-tok';
      const h35OvPostHdrs = { 'X-Sidecar-Token': h35OvTok, 'Content-Type': 'application/json' };
      h35OverlaySrv = createHudServer(h35OvTok, {
        pluginRoot: h35OverlayPlug,
        bootPluginVersion: '0.15.2',
        pluginDataDir: h35OverlayData,
        argv1: path.join(h35OverlayPlug, 'sidecars', 'hud', 'main.mjs'),
        env: cleanH35Env,
        hostDriftOpts: { workspaceDirs: [] },
        updateOps: h35UpdateOps,
      });
      // (c) Cold POST /api/plugin-update-check does NOT poison immediate GET /api/status?workspaces=[plugin]
      const coldChkOv = await invokeHttp('POST', '/api/plugin-update-check', h35OvPostHdrs, { force: true }, h35OverlaySrv);
      const pluginWsQ = encodeURIComponent(JSON.stringify([h35OverlayPlug]));
      const pluginSubWsQ = encodeURIComponent(JSON.stringify([path.join(h35OverlayPlug, 'sidecars', 'hud')]));
      const decoyWsQ = encodeURIComponent(JSON.stringify([h35DecoyWs]));
      const otherWsQ = encodeURIComponent(JSON.stringify([h35OtherWs]));
      const stPluginOpen = await invokeHttp('GET', `/api/status?workspaces=${pluginWsQ}`, { 'X-Sidecar-Token': h35OvTok }, undefined, h35OverlaySrv);
      // (a) Attacker passing ?workspaces=[decoy] CANNOT bypass active-workspace-is-plugin while plugin repo is open
      const updDecoyBypass = await invokeHttp('POST', `/api/plugin-update?workspaces=${decoyWsQ}`, h35OvPostHdrs, { confirm: true, targetVersion: '0.16.0' }, h35OverlaySrv);
      const stPluginSub = await invokeHttp('GET', `/api/status?workspaces=${pluginSubWsQ}`, { 'X-Sidecar-Token': h35OvTok }, undefined, h35OverlaySrv);
      // (b) Switching away to [other-app] restores POST /api/plugin-update (200 ok: true)
      const stOtherOpen = await invokeHttp('GET', `/api/status?workspaces=${otherWsQ}`, { 'X-Sidecar-Token': h35OvTok }, undefined, h35OverlaySrv);
      const updAfterSwitch = await invokeHttp('POST', `/api/plugin-update?workspaces=${otherWsQ}`, h35OvPostHdrs, { confirm: true, targetVersion: '0.16.0' }, h35OverlaySrv);

      // Startup auto-check up-to-date DOES call broadcastSnapshot
      const h35UpToDateData = path.join(h35Root, 'uptodate-pdata');
      fs.mkdirSync(h35UpToDateData, { recursive: true });
      h35UpToDateSrv = createHudServer('h35-utd-tok', {
        workspaceRoot: h35OtherWs,
        pluginRoot: h35PluginDir,
        pluginDataDir: h35UpToDateData,
        env: cleanH35Env,
        autoCheckUpdates: true,
        updateOps: h35UpdateOps,
      });
      let upToDateBroadcasts = 0;
      const origUtdBroadcast = h35UpToDateSrv.broadcastSnapshot;
      h35UpToDateSrv.broadcastSnapshot = (f) => {
        upToDateBroadcasts += 1;
        return origUtdBroadcast(f);
      };
      await h35UpToDateSrv.triggerAutoUpdateCheckIfEnabled();

      // Managed / Marketplace (non-git-managed) install skips default startup outbound check,
      // while explicit POST /api/plugin-update-check still runs on demand.
      const h35ManagedDir = path.join(h35Root, 'managed-plug');
      const h35ManagedData = path.join(h35Root, 'managed-pdata');
      fs.mkdirSync(h35ManagedDir, { recursive: true });
      fs.mkdirSync(h35ManagedData, { recursive: true });
      fs.writeFileSync(path.join(h35ManagedDir, 'plugin.json'), JSON.stringify({ name: 'oh-my-agy', version: '0.15.2' }), 'utf8');
      let managedCheckCalls = 0;
      const h35ManagedSrv = createHudServer('h35-mgd-tok', {
        workspaceRoot: h35OtherWs,
        pluginRoot: h35ManagedDir,
        pluginDataDir: h35ManagedData,
        env: cleanH35Env,
        autoCheckUpdates: true,
        updateOps: {
          ...h35UpdateOps,
          checkLatestRelease: async () => {
            managedCheckCalls += 1;
            return { ok: true, skipped: false, installedVersion: '0.15.2', latestVersion: '0.16.0', updateAvailable: true, source: 'github-302' };
          },
        },
      });
      const managedAutoRes = await h35ManagedSrv.triggerAutoUpdateCheckIfEnabled();
      const managedAutoSkipped = Boolean(managedAutoRes && managedAutoRes.skipped === true && managedAutoRes.disabledReason === 'non_git_managed' && managedCheckCalls === 0);
      const managedManualRes = await invokeHttp('POST', '/api/plugin-update-check', { 'X-Sidecar-Token': 'h35-mgd-tok', 'Content-Type': 'application/json' }, { force: true }, h35ManagedSrv);
      const managedManualOk = managedManualRes.status === 200 && managedCheckCalls === 1;
      h35ManagedSrv.closeAllSseClients();

      // htmlLoader.freeze() + fail-closed when plugin.json is missing/unreadable
      const freezeDir = path.join(h35Root, 'freeze-check-plug');
      fs.mkdirSync(freezeDir, { recursive: true });
      const freezeManifest = path.join(freezeDir, 'plugin.json');
      fs.writeFileSync(freezeManifest, JSON.stringify({ name: 'oh-my-agy', version: '0.15.2' }), 'utf8');
      const freezeLoader = createLiveHudHtmlLoader({ pluginRoot: freezeDir, bootVersion: '0.15.2', initialHtml: '<html>freeze</html>' });
      const beforeMissingReload = freezeLoader.isReloadRequired();
      fs.unlinkSync(freezeManifest);
      const missingReloadFailsClosed = freezeLoader.isReloadRequired();
      fs.writeFileSync(freezeManifest, JSON.stringify({ name: 'oh-my-agy', version: '0.15.2' }), 'utf8');
      const restoredReload = freezeLoader.isReloadRequired();
      freezeLoader.freeze();
      const explicitFreezeReload = freezeLoader.isReloadRequired();
      h35OverlaySrv.closeAllSseClients();
      h35UpToDateSrv.closeAllSseClients();

      h35BootWarmAndSwrOk = bootWarmCanSelfUpdate
        && swrWarmSt.json?.pluginUpdate?.canSelfUpdate === true
        && swrWarmSt.json?.pluginUpdate?.topologyPending === false
        && swrStaleTickSt.json?.pluginUpdate?.canSelfUpdate === true
        && swrStaleTickSt.json?.pluginUpdate?.topologyPending === false
        && swrCalls >= 2
        && coldChkOv.status === 200 && coldChkOv.json?.topology === 'git-clone-clean'
        && stPluginOpen.status === 200
        && stPluginOpen.json?.pluginUpdate?.topology === 'active-workspace-is-plugin'
        && stPluginOpen.json?.pluginUpdate?.canSelfUpdate === false
        && updDecoyBypass.status === 409
        && updDecoyBypass.json?.error === 'topology_blocked'
        && updDecoyBypass.json?.topology === 'active-workspace-is-plugin'
        && stPluginSub.json?.pluginUpdate?.topology === 'active-workspace-is-plugin'
        && stPluginSub.json?.pluginUpdate?.canSelfUpdate === false
        && stOtherOpen.json?.pluginUpdate?.topology === 'git-clone-clean'
        && stOtherOpen.json?.pluginUpdate?.canSelfUpdate === true
        && updAfterSwitch.status === 200
        && updAfterSwitch.json?.ok === true
        && updAfterSwitch.json?.newVersion === '0.16.0'
        && upToDateBroadcasts >= 1
        && managedAutoSkipped
        && managedManualOk
        && beforeMissingReload === false
        && missingReloadFailsClosed === true
        && restoredReload === false
        && explicitFreezeReload === true;

      // 6. Client VM tests: H32d missing pluginUpdate, Overview footer card, 2-step update, release notes drawer XSS,
      // auto-check toggle, Reload Required banner, sibling drift command, blocked topology guidance, & H18/H31/T52 checks
      const scriptMatchH35 = /<script>\s*([\s\S]*?)\s*<\/script>\s*<\/body>/i.exec(HUD_HTML);
      if (scriptMatchH35) {
        const makeCl = (init = []) => {
          const s = new Set(init);
          return {
            add: (...c) => c.forEach((x) => s.add(x)),
            remove: (...c) => c.forEach((x) => s.delete(x)),
            toggle: (c, f) => { if (f === undefined) { if (s.has(c)) { s.delete(c); return false; } s.add(c); return true; } if (f) s.add(c); else s.delete(c); return Boolean(f); },
            contains: (c) => s.has(c),
          };
        };
        const makeEl = (id, tag = 'DIV', opts = {}) => ({
          id,
          tagName: String(tag).toUpperCase(),
          dataset: { ...(opts.dataset || {}) },
          style: { setProperty: () => {} },
          classList: makeCl(opts.classes || []),
          innerHTML: '',
          textContent: '',
          value: '',
          title: '',
          addEventListener: () => {},
          setAttribute: () => {},
          removeAttribute: () => {},
          getAttribute: () => null,
          querySelector: () => null,
          querySelectorAll: () => [],
          focus: () => {},
          contains: () => false,
        });
        const nodes = new Map();
        const addEl = (id, tag = 'DIV', opts = {}) => { const e = makeEl(id, tag, opts); nodes.set(id, e); return e; };
        for (const id of ['hud-main-shell', 'status-line', 'sse-status-pill', 'workspace-select-wrap', 'workspace-root-select', 'main-tab-bar', 'refresh-btn', 'hud-live-polite', 'hud-live-assertive', 'artifact-drawer', 'artifact-drawer-backdrop', 'artifact-drawer-title', 'artifact-drawer-sub', 'artifact-drawer-controls', 'artifact-drawer-body', 'artifact-drawer-close', 'cmd-palette', 'cmd-palette-backdrop', 'cmd-palette-input', 'cmd-palette-list', 'view-overview', 'view-workflows', 'view-skills', 'view-subagents', 'view-wiki', 'view-board']) {
          addEl(id);
        }
        const docListenersH35 = new Map();
        const vmDocH35 = {
          visibilityState: 'visible',
          hidden: false,
          activeElement: null,
          documentElement: makeEl('html', 'HTML'),
          getElementById: (id) => nodes.get(id) || null,
          querySelector: () => null,
          querySelectorAll: () => [],
          createElement: (tag) => makeEl('', tag),
          addEventListener: (type, fn) => {
            if (!docListenersH35.has(type)) docListenersH35.set(type, []);
            docListenersH35.get(type).push(fn);
          },
          contains: () => true,
        };
        const fireH35 = async (type, ev) => {
          for (const fn of docListenersH35.get(type) || []) await fn(ev);
        };
        class VmEl35 {}
        class VmEs35 { constructor() { this.readyState = 0; } addEventListener() {} close() {} }
        const vmWinH35 = {
          location: { search: '?view=overview' },
          history: { replaceState: () => {} },
          scrollX: 0, scrollY: 0, scrollTo: () => {},
          addEventListener: () => {}, EventSource: VmEs35,
          matchMedia: () => ({ matches: true }),
        };
        vmWinH35.parent = vmWinH35;
        vmWinH35.top = vmWinH35;

        const baseSnapH35 = {
          digest: 'dig-h35-1',
          workspace: '/ws/demo',
          workspaces: ['/ws/demo'],
          trackedScopes: [{ scope: '.', path: '/ws/demo' }],
          allowedViews: ALLOWED_VIEWS,
          modes: [],
          catalog: { skills: [], subagents: [], workflows: [] },
          wiki: { entries: [], lint: {}, agreements: [] },
          pluginUpdate: {
            installedVersion: '0.15.2',
            bootVersion: '0.15.2',
            diskVersion: '0.15.2',
            latestVersion: '0.16.0',
            updateAvailable: true,
            checkedAt: '2026-12-23T02:00:00Z',
            source: 'github-302',
            autoCheckOnRestart: true,
            topology: 'git-clone-clean',
            canSelfUpdate: true,
            blockedReason: null,
            guidance: '',
            reloadRequired: false,
            reloadInstructions: '',
            hostBundleDrift: [],
          },
        };
        let vmSnapH35 = baseSnapH35;
        const vmPosted = [];
        let releaseDeferredNotesJson = null;
        const vmFetchH35 = async (url, opts = {}) => {
          const u = String(url);
          if (u.startsWith('/api/status')) return { ok: true, status: 200, json: async () => vmSnapH35 };
          if (u.startsWith('/api/plugin-release-notes')) {
            if (u.includes('version=0.16.2')) {
              return {
                ok: true, status: 200,
                json: async () => ({
                  ok: true, version: '0.16.2', tag: 'v0.16.2',
                  releaseUrl: 'https://evil.example/releases/tag/v0.16.2',
                  body: 'Evil URL host should be stripped.', truncated: false,
                }),
              };
            }
            if (u.includes('version=0.16.1')) {
              return {
                ok: true,
                status: 200,
                json: () => new Promise((resolve) => {
                  releaseDeferredNotesJson = () => resolve({
                    ok: true, version: '0.16.1', tag: 'v0.16.1', body: 'STALE OVERWRITE SHOULD NOT APPEAR',
                  });
                }),
              };
            }
            return {
              ok: true, status: 200,
              json: async () => ({
                ok: true, version: '0.16.0', tag: 'v0.16.0', publishedAt: '2026-12-23T02:00:00Z',
                releaseUrl: stubNotesPayload.html_url, body: stubNotesPayload.body, truncated: false,
              }),
            };
          }
          if (u === '/api/plugin-update') {
            vmPosted.push({ url: u, body: JSON.parse(opts.body || '{}') });
            vmSnapH35 = {
              ...vmSnapH35,
              digest: 'dig-h35-2',
              pluginUpdate: {
                ...vmSnapH35.pluginUpdate,
                installedVersion: '0.16.0',
                diskVersion: '0.16.0',
                updateAvailable: false,
                reloadRequired: true,
                reloadInstructions: 'Toggle [oh-my-agy](customization://oh-my-agy) off and on (or reload Antigravity).',
                hostBundleDrift: [{ host: 'claude', bundleVersion: '0.15.0', canonicalVersion: '0.16.0', refreshCommand: 'sh hooks/run.sh host-setup claude' }],
              },
            };
            return { ok: true, status: 200, json: async () => ({ ok: true, previousVersion: '0.15.2', newVersion: '0.16.0', reloadRequired: true }) };
          }
          if (u === '/api/plugin-update-settings') {
            const parsed = JSON.parse(opts.body || '{}');
            vmPosted.push({ url: u, body: parsed });
            vmSnapH35 = { ...vmSnapH35, digest: 'dig-h35-3', pluginUpdate: { ...vmSnapH35.pluginUpdate, autoCheckOnRestart: Boolean(parsed.autoCheckOnRestart) } };
            return { ok: true, status: 200, json: async () => ({ ok: true, autoCheckOnRestart: Boolean(parsed.autoCheckOnRestart) }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
        const vmCtxH35 = vm.createContext({
          window: vmWinH35,
          document: vmDocH35,
          URL,
          URLSearchParams,
          Element: VmEl35,
          HTMLElement: VmEl35,
          EventSource: VmEs35,
          CSS: { escape: (s) => String(s) },
          getComputedStyle: () => ({ getPropertyValue: () => '' }),
          setTimeout: () => 0, clearTimeout: () => {},
          setInterval: () => 0, clearInterval: () => {},
          requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
          fetch: vmFetchH35,
          console,
        });
        vm.runInContext(scriptMatchH35[1], vmCtxH35);

        const minCheck = vm.runInContext(`(() => {
          let threw = false;
          try {
            renderOverview({ workspace: '/ws/min', workspaces: ['/ws/min'], trackedScopes: [{ scope: '.', path: '/ws/min' }], modes: [], catalog: { skills: [], subagents: [], workflows: [] }, wiki: { entries: [], lint: {}, agreements: [] } });
          } catch { threw = true; }
          const minHtml = document.getElementById('view-overview').innerHTML;
          return { threw, hasCard: minHtml.includes('plugin-update-card') };
        })()`, vmCtxH35);

        vm.runInContext(`latestData = ${JSON.stringify(baseSnapH35)}; renderOverview(latestData);`, vmCtxH35);
        const initOvHtml = nodes.get('view-overview').innerHTML;

        // Release notes drawer XSS check + evil host URL rejection
        await fireH35('click', { target: { closest: () => ({ tagName: 'BUTTON', dataset: { updateAction: 'release-notes', version: '0.16.0' } }) } });
        await new Promise((r) => setImmediate(r));
        const drawerBodyHtml = nodes.get('artifact-drawer-body').innerHTML;
        await fireH35('click', { target: { closest: () => ({ tagName: 'BUTTON', dataset: { updateAction: 'release-notes', version: '0.16.2' } }) } });
        await new Promise((r) => setImmediate(r));
        const drawerEvilHostHtml = nodes.get('artifact-drawer-body').innerHTML;

        // Stale release-notes res.json() race regression: closing drawer before res.json() resolves must NOT overwrite #artifact-drawer-body
        const deferredNotesClick = fireH35('click', { target: { closest: () => ({ tagName: 'BUTTON', dataset: { updateAction: 'release-notes', version: '0.16.1' } }) } });
        await new Promise((r) => setImmediate(r));
        vm.runInContext('window.closeArtifactDrawer();', vmCtxH35);
        if (typeof releaseDeferredNotesJson === 'function') releaseDeferredNotesJson();
        await deferredNotesClick;
        await new Promise((r) => setImmediate(r));
        const drawerBodyAfterClose = nodes.get('artifact-drawer-body').innerHTML;

        // 2-step arm-update -> confirm-update flow
        await fireH35('click', { target: { closest: () => ({ tagName: 'BUTTON', dataset: { updateAction: 'arm-update', version: '0.16.0' } }) } });
        const armedHtml = nodes.get('view-overview').innerHTML;
        await fireH35('click', { target: { closest: () => ({ tagName: 'BUTTON', dataset: { updateAction: 'confirm-update', version: '0.16.0' } }) } });
        await new Promise((r) => setImmediate(r));
        const afterUpdOvHtml = nodes.get('view-overview').innerHTML;
        const busyAfterUpd = vm.runInContext('updateBusy', vmCtxH35);

        // Toggle auto-check on restart checkbox
        await fireH35('change', { target: { dataset: { updateAction: 'toggle-auto-check' }, checked: false } });
        await new Promise((r) => setImmediate(r));
        const busyAfterToggle = vm.runInContext('updateBusy', vmCtxH35);

        // Non-git blocked topology guidance check (updateAvailable: true -> guidance renders)
        const blockedOvHtml = vm.runInContext(`(() => {
          renderOverview({
            ...latestData,
            pluginUpdate: { ...latestData.pluginUpdate, reloadRequired: false, updateAvailable: true, canSelfUpdate: false, topology: 'non-git-managed', blockedReason: 'non_git_managed', guidance: 'Manage updates via [oh-my-agy](customization://oh-my-agy).' },
          });
          return document.getElementById('view-overview').innerHTML;
        })()`, vmCtxH35);

        // Already up-to-date with active-workspace-is-plugin -> NO guidance box & NO git fetch downgrade command; humanized label rendered
        const upToDatePluginRepoHtml = vm.runInContext(`(() => {
          renderOverview({
            ...latestData,
            pluginUpdate: {
              ...latestData.pluginUpdate,
              installedVersion: '0.16.0',
              latestVersion: '0.15.2',
              reloadRequired: false,
              updateAvailable: false,
              canSelfUpdate: false,
              topology: 'active-workspace-is-plugin',
              blockedReason: 'active_workspace_is_plugin',
              guidance: 'Self-update disabled while the plugin repository is open.',
            },
          });
          return document.getElementById('view-overview').innerHTML;
        })()`, vmCtxH35);

        const cmdPaletteSlice = HUD_HTML.slice(HUD_HTML.indexOf('id="cmd-palette"'), HUD_HTML.indexOf('id="hud-dd-portal"'));
        h35VmOk = !minCheck.threw && !minCheck.hasCard
          && initOvHtml.includes('plugin-update-card')
          && initOvHtml.includes('Plugin &amp; Updates')
          && initOvHtml.includes('v0.15.2')
          && initOvHtml.includes('v0.16.0 available')
          && initOvHtml.includes('data-topology="git-clone-clean"')
          && initOvHtml.includes('>Git clone<')
          && !initOvHtml.includes('update-shortcuts-toggle-input')
          && cmdPaletteSlice.includes('id="update-shortcuts-toggle-input"')
          && initOvHtml.includes('data-update-action="check-now"')
          && initOvHtml.includes('data-update-action="release-notes"')
          && initOvHtml.includes('data-update-action="arm-update"')
          && initOvHtml.includes('data-update-action="toggle-auto-check"')
          && armedHtml.includes('data-update-action="confirm-update"')
          && armedHtml.includes('Confirm Update')
          && vmPosted.some((p) => p.url === '/api/plugin-update' && p.body.confirm === true && p.body.targetVersion === '0.16.0')
          && vmPosted.some((p) => p.url === '/api/plugin-update-settings' && p.body.autoCheckOnRestart === false)
          && busyAfterUpd === false
          && busyAfterToggle === false
          && !/\bdisabled\b/.test(afterUpdOvHtml.slice(afterUpdOvHtml.indexOf('plugin-update-card')))
          && afterUpdOvHtml.includes('Reload Required')
          && afterUpdOvHtml.includes('customization://oh-my-agy')
          && afterUpdOvHtml.includes('Manage plugin')
          && afterUpdOvHtml.includes('<details class="update-drift-details" data-hud-key="ov-update-drift"')
          && afterUpdOvHtml.includes('sh hooks/run.sh host-setup claude')
          && !afterUpdOvHtml.includes('Plugin Settings')
          && !afterUpdOvHtml.includes('plugin://')
          && !blockedOvHtml.includes('data-update-action="arm-update"')
          && blockedOvHtml.includes('update-guidance-box')
          && blockedOvHtml.includes('customization://oh-my-agy')
          && !upToDatePluginRepoHtml.includes('update-guidance-box')
          && !upToDatePluginRepoHtml.includes('git fetch')
          && upToDatePluginRepoHtml.includes('data-topology="active-workspace-is-plugin"')
          && upToDatePluginRepoHtml.includes('>Plugin repo open<')
          && drawerBodyHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;')
          && drawerBodyHtml.includes('Open Release')
          && !drawerEvilHostHtml.includes('evil.example')
          && !drawerEvilHostHtml.includes('Open Release')
          && !/<script\b/i.test(drawerBodyHtml)
          && !/<img\b/i.test(drawerBodyHtml)
          && typeof releaseDeferredNotesJson === 'function'
          && drawerBodyAfterClose === '';
      }

      // 7. Static byte ceilings & invariants on main.mjs, ui.mjs, client.mjs, HUD_HTML
      const hudDir = path.dirname(fileURLToPath(import.meta.url));
      const mainRaw = fs.readFileSync(path.join(hudDir, 'main.mjs'), 'utf8');
      const uiBytes = fs.statSync(path.join(hudDir, 'ui.mjs')).size;
      const clientBytes = fs.statSync(path.join(hudDir, 'client.mjs')).size;
      const mainBytes = Buffer.byteLength(mainRaw, 'utf8');
      const updHandlerIdx = mainRaw.indexOf("'/api/plugin-update-check'");
      const updHandlerEnd = mainRaw.indexOf("'/api/wiki-search'", Math.max(0, updHandlerIdx));
      const updHandlerSlice = updHandlerIdx >= 0 && updHandlerEnd > updHandlerIdx ? mainRaw.slice(updHandlerIdx, updHandlerEnd) : '';
      h35StaticOk = mainBytes < 170_000
        && uiBytes < 256_000
        && clientBytes < 256_000
        && !/execFileSync\(\s*['"]git['"]/.test(mainRaw)
        && updHandlerSlice.length > 0
        && !/process\.exit\b/.test(updHandlerSlice)
        && !/font-size\s*:\s*(?:[0-9]|1[01])(?:\.[0-9]+)?px\b/i.test(HUD_HTML)
        && !/https?:\/\//i.test(HUD_HTML)
        && !/onclick="[^"]*\$\{/.test(HUD_HTML)
        && !HUD_HTML.includes('Plugin Settings')
        && !HUD_HTML.includes('plugin://');
    } finally {
      h35Srv?.closeAllSseClients?.();
      h35BootSseSrv?.closeAllSseClients?.();
      h35SwrSrv?.closeAllSseClients?.();
      h35AutoSrv?.closeAllSseClients?.();
      h35AutoOffSrv?.closeAllSseClients?.();
      if (h35DeskAuto?.server) {
        h35DeskAuto.server.closeAllSseClients?.();
        await new Promise((resolve) => h35DeskAuto.server.close(resolve));
      }
      if (h35StubServer) {
        await new Promise((resolve) => h35StubServer.close(resolve));
      }
      rmDirSafe(h35Root);
    }
    const h35Ok = h35StatusAndSseOk && h35SettingsAndCheckOk && h35NotesOk && h35UpdateAndFreezeOk && h35AutoCheckOk && h35BootWarmAndSwrOk && h35VmOk && h35StaticOk;
    const h35Err = h35Ok ? '' : JSON.stringify({ h35StatusAndSseOk, h35SettingsAndCheckOk, h35NotesOk, h35UpdateAndFreezeOk, h35AutoCheckOk, h35BootWarmAndSwrOk, h35VmOk, h35StaticOk });

    const namedChecks = {
      coreSnapHttp,
      floorCacheOk,
      innerSnapOk,
      h13Ok,
      h14Ok,
      h15Ok,
      h16Ok,
      h17Ok,
      h18Ok,
      h19Ok,
      h20Ok,
      h21Ok,
      h22Ok,
      h23Ok,
      h24Ok,
      h25Ok,
      h26Ok,
      h27Ok,
      h28Ok,
      h29Ok,
      h30Ok,
      h31Ok,
      h32Ok,
      h33Ok,
      h34Ok,
      h35Ok,
    };
    const failedChecks = Object.entries(namedChecks)
      .filter(([, v]) => !v)
      .map(([k]) => (k === 'h27Ok' && h27Err ? `h27Ok:${h27Err}` : (k === 'h35Ok' && h35Err ? `h35Ok:${h35Err}` : k)));
    const ok = failedChecks.length === 0;

    process.stdout.write(`${JSON.stringify({
      selftest: ok ? 'PASS' : 'FAIL',
      views: snap.allowedViews.length,
      skills: snap.catalog?.skills?.length || 0,
      subagents: snap.catalog?.subagents?.length || 0,
      workflows: snap.catalog?.workflows?.length || 0,
      dispatchChecks: calls.length,
      statusLine: snap.statusLine,
      ...(sandboxLoopbackSkipped ? { sandboxLoopbackSkipped: true } : {}),
      ...(ok ? {} : { failedChecks }),
    })}\n`);
    process.exitCode = ok ? 0 : 1;
  } finally {
    if (prevOmagySelftest === undefined) delete process.env.OMAGY_SELFTEST;
    else process.env.OMAGY_SELFTEST = prevOmagySelftest;
    if (origRuntimeDir === undefined) delete process.env.OMAGY_RUNTIME_DIR;
    else process.env.OMAGY_RUNTIME_DIR = origRuntimeDir;
    if (origPluginData === undefined) delete process.env.PLUGIN_DATA;
    else process.env.PLUGIN_DATA = origPluginData;
    if (rtDir) rmDirSafe(rtDir);
    if (ws) rmDirSafe(ws);
  }
}
