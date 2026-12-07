// Cold-path repository audit CLI and wiki/structure scanners for oh-my-agy.
// Loaded lazily from `omagy-cli.mjs` and `omagy-skill.mjs`; never imported statically by `omagy-hook.mjs`.
// Zero external npm dependencies (Node.js >= 18 built-in modules only).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODE_EXTENSIONS, hasSymlinkSegment, normalizeFailureSignature, readJsonlRecords, readStdin, redactSecrets, stripUtf8Bom } from './omagy-hook.mjs';
import { defaultRuntimeDir, execGitSafe } from './omagy-host.mjs';

export function githubSlugger(rawHeading, seenCounts = null) {
  const stripped = String(rawHeading || '').replace(/^\s*#{1,6}\s+/, '').replace(/\s+#+\s*$/, '');
  const flattened = stripped.replace(/(`+)([\s\S]*?)\1|!?\[([^\]]*)\]\([^)]*\)|<[!\/a-zA-Z][^>]*>/g, (_m, ticks, code, label) => {
    if (ticks !== undefined) {
      return code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code) ? code.slice(1, -1) : code;
    }
    return label !== undefined ? label : '';
  });
  const base = flattened.trim().toLowerCase().replace(/[*~`]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');
  if (!(seenCounts instanceof Map)) return base;
  const prev = seenCounts.get(base);
  if (prev === undefined) { seenCounts.set(base, 0); return base; }
  seenCounts.set(base, prev + 1);
  return `${base}-${prev + 1}`;
}

const SKIP_SCAN_DIRS = new Set([
  '.git', '.hg', '.svn', '.omagy', 'omagy_wiki', 'node_modules', 'dist', 'build', 'out',
  'coverage', 'vendor', 'target', '__pycache__', '.next', '.nuxt', '.venv', 'venv',
]);
const META_WIKI_PAGES = new Set(['index.md', 'agreements.md', 'log.md']);
const MIGRATION_FILE_RE = /\.(?:sql|ts|js|mjs|cjs|py)$/i;
const WORKFLOW_FILE_RE = /\.ya?ml$/i;
const TEST_FILE_RE = /(?:^|[/\\])(?:__tests__[/\\]|tests?[/\\])|\.(?:test|spec)\.[cm]?[jt]sx?$|\b(?:selftest|test_[a-z0-9_]+|[a-z0-9_]+_test)\.[cm]?[jt]s$|(?:^|[/\\])test_[^/\\]+\.py$|\b_test\.py$/i;
const RUNTIME_ENV_IGNORE = new Set([
  'NODE_ENV', 'PATH', 'HOME', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'TERM', 'PWD',
  'OLDPWD', 'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL', 'CI', 'COLORTERM', 'FORCE_COLOR',
  'NO_COLOR', 'TZ', 'HOSTNAME', 'PORT', 'HOST', 'COMSPEC', 'SYSTEMROOT', 'USERPROFILE',
]);

const strArg = (x) => (typeof x === 'string' ? x.trim() : '');
const toPosix = (p) => p.replace(/\\/g, '/');
const isDir = (p) => { try { return Boolean(p) && fs.statSync(p).isDirectory(); } catch { /* fail open: missing dir */ return false; } };
const isFile = (p) => { try { return Boolean(p) && fs.statSync(p).isFile(); } catch { /* fail open: missing file */ return false; } };
const listEntries = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => !e.isSymbolicLink()); } catch { /* fail open: unreadable dir */ return []; } };
const readUtf8 = (p) => stripUtf8Bom(fs.readFileSync(p, 'utf8'));
const gitOut = (cwd, args, extra = {}) => execGitSafe(args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 16 * 1024 * 1024, ...extra });
const scrubHome = (s) => redactSecrets(String(s || '')).replace(/\/(?:Users|home)\/[A-Za-z0-9._-]+/g, '<HOME>').replace(/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/gi, '<HOME>');

function blankFencedLines(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  let fence = '';
  return lines.map((line) => {
    const trimmed = line.trim();
    const open = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (!fence && open) { fence = open[1][0].repeat(open[1].length); return ''; }
    if (fence && trimmed.startsWith(fence) && trimmed.slice(fence.length).trim() === '') { fence = ''; return ''; }
    return fence ? '' : line;
  });
}

function collectFiles(absRoot, filterFn, limit = 3000) {
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= limit || depth > 8) return;
    for (const e of listEntries(dir)) {
      if (out.length >= limit) break;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || SKIP_SCAN_DIRS.has(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && filterFn(full, e.name)) {
        out.push(full);
      }
    }
  };
  walk(absRoot, 0);
  return out;
}

function parseAuditArgs(rawArgs = []) {
  let dir = '';
  let rootArgExplicit = false;
  let baseRef = '';
  let json = false;
  let gitStaleness = false;
  let help = false;
  let endOfFlags = false;
  const positional = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = String(rawArgs[i] ?? '');
    if (!endOfFlags && a === '--') { endOfFlags = true; continue; }
    if (!endOfFlags && (a === '--help' || a === '-h')) { help = true; continue; }
    if (!endOfFlags && a === '--json') { json = true; continue; }
    if (!endOfFlags && a === '--git-staleness') { gitStaleness = true; continue; }
    if (!endOfFlags && (a === '-C' || a === '--dir' || a === '--root')) {
      if (i + 1 >= rawArgs.length || String(rawArgs[i + 1] ?? '').startsWith('-')) return { ok: false, help, error: `missing_flag_value:${a}` };
      dir = rawArgs[++i];
      rootArgExplicit = true;
      continue;
    }
    if (!endOfFlags && (a.startsWith('--dir=') || a.startsWith('--root='))) {
      const val = a.slice(a.indexOf('=') + 1);
      if (!val) return { ok: false, help, error: `missing_flag_value:${a.split('=')[0]}` };
      dir = val;
      rootArgExplicit = true;
      continue;
    }
    if (!endOfFlags && (a === '--base' || a === '--base-ref')) {
      if (i + 1 >= rawArgs.length || String(rawArgs[i + 1] ?? '').startsWith('-')) return { ok: false, help, error: `missing_flag_value:${a}` };
      baseRef = rawArgs[++i];
      continue;
    }
    if (!endOfFlags && (a.startsWith('--base=') || a.startsWith('--base-ref='))) {
      const val = a.slice(a.indexOf('=') + 1);
      if (!val || val.startsWith('-')) return { ok: false, help, error: val ? `invalid_base_ref:${val}` : `missing_flag_value:${a.split('=')[0]}` };
      baseRef = val;
      continue;
    }
    if (!endOfFlags && a.startsWith('-')) return { ok: false, help, error: `unknown_flag:${a}` };
    positional.push(a);
  }
  const explicitDir = dir;
  if (!dir && positional[0]) { dir = positional[0]; rootArgExplicit = true; }
  if (!baseRef && positional[1]) baseRef = positional[1];
  if (baseRef && baseRef.startsWith('-')) return { ok: false, help, error: `invalid_base_ref:${baseRef}` };
  return { ok: true, help, rootArgExplicit, rootDir: dir || process.cwd(), explicitDir, positional, baseRef, json, gitStaleness };
}

export function walkWikiMd(absWiki, skipIndex = false) {
  const out = [];
  const walk = (d) => {
    for (const e of listEntries(d)) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile() && e.name.endsWith('.md') && (!skipIndex || e.name !== 'index.md')) out.push(f);
    }
  };
  walk(absWiki);
  return out;
}

export function scanInitDeepCandidates(rootDir = process.cwd()) {
  if (!strArg(rootDir)) return { ok: false, exitCode: 2, root: '', commitCount: 0, candidates: [], error: 'missing_root_dir' };
  const absRoot = path.resolve(rootDir);
  if (!isDir(absRoot)) return { ok: false, exitCode: 2, root: absRoot, commitCount: 0, candidates: [], error: 'missing_root_dir' };

  const stats = new Map();
  const opsDirs = new Map();
  let files = 0;

  const bumpStat = (key, loc) => {
    const r = stats.get(key) || { codeFiles: 0, loc: 0 };
    r.codeFiles += 1;
    r.loc += loc;
    stats.set(key, r);
  };

  const countLocSafe = (full) => {
    try {
      if (fs.statSync(full).size > 524288) return null;
      return fs.readFileSync(full, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length;
    } catch { /* fail open: unreadable file */ return null; }
  };

  const walk = (dir, parts) => {
    if (files >= 4000 || parts.length > 6) return;
    const inWf = parts[0] === '.github' && parts[1] === 'workflows';
    const inMig = parts.some((p) => p.toLowerCase() === 'migrations');
    for (const e of listEntries(dir)) {
      if (files >= 4000) break;
      if (e.isDirectory()) {
        const allowDot = parts.length === 0 && e.name === '.github';
        if ((allowDot || !e.name.startsWith('.')) && !SKIP_SCAN_DIRS.has(e.name)) {
          walk(path.join(dir, e.name), [...parts, e.name]);
        }
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        const isRootDocker = parts.length === 0 && /^(?:dockerfile(?:\.[^/]+)?|(?:docker-)?compose\.ya?ml)$/i.test(e.name);
        if (isRootDocker) {
          const loc = countLocSafe(path.join(dir, e.name));
          if (loc !== null) {
            files += 1;
            const cur = opsDirs.get('.') || { codeFiles: 0, loc: 0 };
            cur.codeFiles += 1; cur.loc += loc; opsDirs.set('.', cur);
          }
          continue;
        }
        if (inWf && WORKFLOW_FILE_RE.test(e.name)) {
          const loc = countLocSafe(path.join(dir, e.name));
          if (loc !== null) {
            files += 1;
            const k = '.github/workflows';
            const cur = opsDirs.get(k) || { codeFiles: 0, loc: 0 };
            cur.codeFiles += 1; cur.loc += loc; opsDirs.set(k, cur);
          }
          continue;
        }
        if (parts.length >= 1 && (CODE_EXTENSIONS.has(ext) || (inMig && MIGRATION_FILE_RE.test(e.name)))) {
          const loc = countLocSafe(path.join(dir, e.name));
          if (loc === null) continue;
          files += 1;
          for (let d = 1; d <= Math.min(3, parts.length); d += 1) bumpStat(parts.slice(0, d).join('/'), loc);
          if (inMig) {
            const migIdx = parts.findIndex((p) => p.toLowerCase() === 'migrations');
            const migKey = parts.slice(0, migIdx + 1).join('/');
            const cur = opsDirs.get(migKey) || { codeFiles: 0, loc: 0 };
            cur.codeFiles += 1; cur.loc += loc; opsDirs.set(migKey, cur);
          }
        }
      }
    }
  };
  walk(absRoot, []);

  let commitCount = 0; let sampled = 0; const touches = new Map();
  try {
    commitCount = Number(gitOut(absRoot, ['rev-list', '--count', 'HEAD']).trim()) || 0;
    if (commitCount > 0) {
      for (const blk of gitOut(absRoot, ['-c', 'core.quotepath=false', 'log', '-n', '100', '--pretty=format:__C__', '--name-only']).split('__C__').slice(1)) {
        sampled += 1;
        const hit = new Set();
        for (const f of blk.split(/\r?\n/)) {
          const s = f.trim().split('/').filter(Boolean);
          if (s.length >= 2 && (s[0] === '.github' || !s[0].startsWith('.')) && !SKIP_SCAN_DIRS.has(s[0])) {
            for (let d = 1; d <= Math.min(3, s.length - 1); d += 1) hit.add(s.slice(0, d).join('/'));
          }
        }
        for (const d of hit) touches.set(d, (touches.get(d) || 0) + 1);
      }
    }
  } catch { /* fail open: non-git directory has 0 churn */ }

  const allKeys = new Set([...stats.keys(), ...opsDirs.keys()]);
  const candidates = [];
  for (const dir of allKeys) {
    const info = stats.get(dir) || opsDirs.get(dir);
    const opsInfo = opsDirs.get(dir);
    const churnPct = sampled > 0 ? Math.round(((touches.get(dir) || 0) / sampled) * 1000) / 10 : 0;
    const reasons = [];
    if (info.codeFiles >= 8 && info.loc >= 500) reasons.push('density');
    if (commitCount >= 30 && churnPct >= 15 && info.codeFiles >= 1 && dir !== '.') reasons.push('churn');
    if (opsInfo && opsInfo.codeFiles >= 1) reasons.push('ops-boundary');
    if (reasons.length) {
      candidates.push({
        dir,
        codeFiles: info.codeFiles,
        loc: info.loc,
        churnPct,
        reasons,
        hasAgentsMd: isFile(path.join(absRoot, dir, 'AGENTS.md')),
      });
    }
  }
  candidates.sort((a, b) => (b.loc + b.churnPct * 20 + (b.reasons.includes('ops-boundary') ? 100 : 0)) - (a.loc + a.churnPct * 20 + (a.reasons.includes('ops-boundary') ? 100 : 0)) || a.dir.localeCompare(b.dir));
  return { ok: true, exitCode: 0, root: absRoot, commitCount, candidates };
}

export function lintWikiPages(wikiDir, repoRoot = '') {
  const rawWiki = strArg(wikiDir);
  if (!rawWiki) return { ok: false, exitCode: 2, wikiDir: '', pagesScanned: 0, brokenWikiLinks: [], brokenFileRefs: [], isolatedPages: [], error: 'missing_wiki_dir' };
  const absWiki = path.resolve(rawWiki);
  if (!isDir(absWiki)) return { ok: false, exitCode: 2, wikiDir: absWiki, pagesScanned: 0, brokenWikiLinks: [], brokenFileRefs: [], isolatedPages: [], error: 'missing_wiki_dir' };

  const absRepo = strArg(repoRoot) ? path.resolve(String(repoRoot)) : path.dirname(absWiki);
  const mdFiles = walkWikiMd(absWiki, false);
  const validSlugs = new Set(mdFiles.flatMap((f) => [path.basename(f, '.md'), toPosix(path.relative(absWiki, f)).replace(/\.md$/i, '')]));
  const brokenWikiLinks = [];
  const brokenFileRefs = [];
  const inbound = new Set();
  const outbound = new Set();
  const lineCache = new Map();
  const fileRefRe = /(?<![A-Za-z0-9_/:.@$<>-])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]*):(\d+)(?:-(\d+))?\b/g;

  for (const full of mdFiles) {
    const relPage = toPosix(path.relative(absWiki, full));
    const pageSlug = path.basename(relPage, '.md');
    const relSlug = relPage.replace(/\.md$/i, '');
    const raw = readUtf8(full).replace(/\r\n/g, '\n');
    const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw);
    const lines = blankFencedLines(fm ? `${'\n'.repeat(fm[0].split('\n').length - 1)}${raw.slice(fm[0].length)}` : raw);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim()) continue;
      const noCode = line.replace(/`+[^`]*`+/g, (m) => ' '.repeat(m.length));
      const wlRe = /\[\[([^\]|#\r\n]+)(?:[|#][^\]]*)?\]\]/g;
      let wm;
      while ((wm = wlRe.exec(noCode)) !== null) {
        const t = wm[1].trim().replace(/\.md$/i, '');
        if (!t || /[<>]/.test(t)) continue;
        if (validSlugs.has(t) || validSlugs.has(path.basename(t))) {
          const targetBase = path.basename(t);
          if (targetBase !== pageSlug && t !== relSlug) {
            inbound.add(targetBase);
            outbound.add(pageSlug);
          }
        } else {
          brokenWikiLinks.push({ page: relPage, line: i + 1, target: t, raw: wm[0] });
        }
      }
      fileRefRe.lastIndex = 0;
      let fr;
      while ((fr = fileRefRe.exec(line)) !== null) {
        const rf = fr[1];
        if (rf.includes('..') || /[*<>{}$]/.test(rf)) continue;
        const start = Number(fr[2]);
        const end = fr[3] ? Number(fr[3]) : start;
        const cand = path.resolve(absRepo, rf);
        if (cand !== absRepo && !cand.startsWith(absRepo + path.sep)) continue;
        if (!isFile(cand)) brokenFileRefs.push({ page: relPage, line: i + 1, ref: fr[0], file: rf, refLine: start, reason: 'missing_file' });
        else {
          if (!lineCache.has(cand)) lineCache.set(cand, readUtf8(cand).split(/\r?\n/).length);
          const tot = lineCache.get(cand);
          if (start < 1 || start > tot || end < start || end > tot) brokenFileRefs.push({ page: relPage, line: i + 1, ref: fr[0], file: rf, refLine: start, reason: 'line_out_of_range' });
        }
      }
    }
  }

  const isolatedPages = [];
  for (const full of mdFiles) {
    const relPage = toPosix(path.relative(absWiki, full));
    const baseName = path.basename(relPage).toLowerCase();
    if (META_WIKI_PAGES.has(baseName) || /^(?:archive|deleted)\//i.test(relPage)) continue;
    const slug = path.basename(relPage, '.md');
    if (!inbound.has(slug) && !outbound.has(slug)) isolatedPages.push(relPage);
  }
  isolatedPages.sort();

  const ok = !brokenWikiLinks.length && !brokenFileRefs.length;
  return { ok, exitCode: ok ? 0 : 1, wikiDir: absWiki, pagesScanned: mdFiles.length, brokenWikiLinks, brokenFileRefs, isolatedPages };
}

// ---------- docs-drift ----------
function extractRelativeImports(absFile, text) {
  const out = [];
  const re = /(?:import\s+(?:[^'"]+\s+from\s+)?|import\s*\(|require\s*\(|export\s+[^'"]*\s+from\s+)['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const base = path.resolve(path.dirname(absFile), m[1]);
    for (const c of [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.js'), path.join(base, 'index.mjs'), path.join(base, 'index.ts')]) {
      if (isFile(c)) { out.push(c); break; }
    }
  }
  return out;
}

export function runDocsDrift(rootDir = process.cwd(), opts = {}) {
  const checkGitStaleness = Boolean(opts && opts.gitStaleness);
  if (!strArg(rootDir)) return { ok: false, exitCode: 2, root: '', error: 'missing_root_dir' };
  const absRoot = path.resolve(rootDir);
  if (!isDir(absRoot)) return { ok: false, exitCode: 2, root: absRoot, error: 'missing_root_dir' };

  const pkgPath = path.join(absRoot, 'package.json');
  const pkg = isFile(pkgPath) ? (() => { try { return JSON.parse(readUtf8(pkgPath)); } catch { /* fail open: invalid package.json */ return null; } })() : null;
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? new Set(Object.keys(pkg.scripts)) : null;

  const makePath = path.join(absRoot, 'Makefile');
  let makeTargets = null;
  if (isFile(makePath)) {
    makeTargets = new Set();
    for (const line of readUtf8(makePath).split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_.-]+)\s*:/.exec(line);
      if (m && !m[1].startsWith('.')) makeTargets.add(m[1]);
    }
  }

  const docFiles = ['README.md', 'HOW_TO_USE.md', 'CONTRIBUTING.md'].map((n) => path.join(absRoot, n)).filter(isFile);
  if (isDir(path.join(absRoot, 'docs'))) {
    for (const f of collectFiles(path.join(absRoot, 'docs'), (p) => /\.md$/i.test(p), 500)) docFiles.push(f);
  }

  const brokenLinks = [];
  const missingScripts = [];
  const missingMakeTargets = [];
  const linkedRepoPairs = [];
  const seenLinkPairs = new Set();
  const mdAnchorCache = new Map();
  const anchorsForMd = (absMd) => {
    const key = path.resolve(absMd);
    if (mdAnchorCache.has(key)) return mdAnchorCache.get(key);
    const set = new Set();
    try {
      const ufLines = blankFencedLines(readUtf8(key));
      const seen = new Map();
      for (const l of ufLines) {
        const hm = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(l);
        if (hm) {
          const slug = githubSlugger(l, seen);
          if (slug) set.add(slug);
        }
        const idRe = /\b(?:id|name)\s*=\s*["']([^"']+)["']/gi;
        let am;
        while ((am = idRe.exec(l)) !== null) set.add(am[1].trim().toLowerCase());
      }
    } catch { /* fail open: unreadable markdown anchors */ }
    mdAnchorCache.set(key, set);
    return set;
  };

  for (const doc of docFiles) {
    const relDoc = toPosix(path.relative(absRoot, doc));
    const rawLines = readUtf8(doc).replace(/\r\n/g, '\n').split('\n');
    const lines = blankFencedLines(rawLines.join('\n'));
    const scanCommandsInSnippet = (snippet, lineNum, allowBareMake) => {
      if (scripts) {
        const npmRe = /\b(?:npm|pnpm)\s+run\s+([A-Za-z0-9_:-]+)/g;
        let sm;
        while ((sm = npmRe.exec(snippet)) !== null) {
          if (!scripts.has(sm[1])) missingScripts.push({ file: relDoc, line: lineNum, script: sm[1] });
        }
      }
      if (makeTargets && allowBareMake) {
        const mkRe = /(?:^|[\s$|&;(])make\s+(?!-)(?!sure\b|sense\b|clear\b|changes\b|it\b)([A-Za-z0-9_.-]+)\b/g;
        let mm;
        while ((mm = mkRe.exec(snippet)) !== null) {
          if (!makeTargets.has(mm[1])) missingMakeTargets.push({ file: relDoc, line: lineNum, target: mm[1] });
        }
      }
    };
    for (let i = 0; i < rawLines.length; i += 1) {
      const rawLine = rawLines[i];
      const unfenced = lines[i] || '';
      const trimmed = rawLine.trim();
      const inFencedCode = Boolean(trimmed) && !unfenced && !/^(?:`{3,}|~{3,})/.test(trimmed);
      if (inFencedCode) {
        scanCommandsInSnippet(rawLine, i + 1, true);
        continue;
      }
      const noInlineCode = unfenced.replace(/`+([^`]*)`+/g, (m, inner) => {
        scanCommandsInSnippet(inner, i + 1, true);
        return ' '.repeat(m.length);
      });
      const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      let lm;
      while ((lm = linkRe.exec(noInlineCode)) !== null) {
        const href = lm[1].replace(/^<|>$/g, '');
        if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue;
        const hashIdx = href.indexOf('#');
        const rawFrag = hashIdx >= 0 ? href.slice(hashIdx + 1) : '';
        const rawBeforeHash = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
        const rawPathPart = rawBeforeHash.split('?')[0];
        if (!rawPathPart && !rawFrag) continue;
        if (rawPathPart && /[*<>{}$]/.test(rawPathPart)) continue;
        let cand = doc;
        if (rawPathPart) {
          let decoded = rawPathPart;
          try { decoded = decodeURIComponent(rawPathPart); } catch { /* fail open: literal href */ }
          cand = path.resolve(path.dirname(doc), decoded);
          if (!fs.existsSync(cand)) {
            brokenLinks.push({ file: relDoc, line: i + 1, href, resolved: toPosix(path.relative(absRoot, cand)) });
            continue;
          }
          if (checkGitStaleness && isFile(cand) && cand !== doc) {
            const relTarget = toPosix(path.relative(absRoot, cand));
            if (relTarget && !relTarget.startsWith('../') && !path.isAbsolute(relTarget)) {
              const pairKey = `${relDoc}=>${relTarget}`;
              if (!seenLinkPairs.has(pairKey) && linkedRepoPairs.length < 50) {
                seenLinkPairs.add(pairKey);
                linkedRepoPairs.push({ doc: relDoc, target: relTarget });
              }
            }
          }
        }
        if (rawFrag && !/[*<>{}$]/.test(rawFrag) && !/^L\d+(?:-L?\d+)?$/.test(rawFrag) && isFile(cand) && /\.(?:md|markdown)$/i.test(cand)) {
          let frag = rawFrag;
          try { frag = decodeURIComponent(rawFrag); } catch { /* fail open: literal fragment */ }
          const targetSlug = frag.trim().toLowerCase();
          if (targetSlug && !anchorsForMd(cand).has(targetSlug)) {
            brokenLinks.push({
              file: relDoc,
              line: i + 1,
              href,
              resolved: `${toPosix(path.relative(absRoot, cand))}#${targetSlug}`,
              reason: 'missing_anchor',
            });
          }
        }
      }
      scanCommandsInSnippet(noInlineCode, i + 1, /^\s*(?:\$\s+)?make\s+/i.test(noInlineCode));
    }
  }

  // Env key-only drift & dead-module env detection (NEVER read .env files or values right of '=')
  const envExampleFile = ['.env.example', '.env.sample', '.env.template'].map((n) => path.join(absRoot, n)).find(isFile) || '';
  const exampleEnvKeys = new Set();
  if (envExampleFile) {
    for (const line of readUtf8(envExampleFile).split(/\r?\n/)) {
      const m = /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=/.exec(line);
      if (m) exampleEnvKeys.add(m[1]);
    }
  }

  const codeFiles = collectFiles(absRoot, (f) => /\.(?:[cm]?[jt]sx?|py|sh)$/i.test(f));
  const envUsage = new Map();
  const importedTargets = new Set();
  const fileImports = new Map();
  const nonTestCode = [];

  for (const cf of codeFiles) {
    const rel = toPosix(path.relative(absRoot, cf));
    const isTest = TEST_FILE_RE.test(rel);
    let body = '';
    try {
      if (fs.statSync(cf).size > 524288) continue;
      body = readUtf8(cf);
    } catch { /* fail open: unreadable code file */ continue; }
    for (const imp of extractRelativeImports(cf, body)) {
      importedTargets.add(imp);
      const list = fileImports.get(cf) || [];
      list.push(imp);
      fileImports.set(cf, list);
    }
    if (isTest) continue;
    nonTestCode.push(cf);
    const reEnv = /\bprocess\.env\.([A-Z][A-Z0-9_]*)\b|\bprocess\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]|\bos\.(?:environ\.get|getenv)\(['"]([A-Z][A-Z0-9_]*)['"]\)/g;
    let em;
    while ((em = reEnv.exec(body)) !== null) {
      const key = em[1] || em[2] || em[3];
      if (!key || RUNTIME_ENV_IGNORE.has(key) || key.startsWith('GITHUB_')) continue;
      const s = envUsage.get(key) || new Set();
      s.add(cf);
      envUsage.set(key, s);
    }
  }

  const undocumentedEnvVars = [];
  const unusedEnvExampleVars = [];
  if (envExampleFile) {
    for (const k of [...envUsage.keys()].sort()) {
      if (!exampleEnvKeys.has(k)) undocumentedEnvVars.push(k);
    }
    for (const k of [...exampleEnvKeys].sort()) {
      if (!envUsage.has(k)) unusedEnvExampleVars.push(k);
    }
  }

  const deadModuleEnvVars = [];
  if (nonTestCode.length > 1) {
    for (const [k, files] of [...envUsage.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const onlyUnreferenced = [...files].every((f) => {
        const base = path.basename(f);
        const rel = toPosix(path.relative(absRoot, f));
        const looksEntry = /^(?:index|main|cli|server|app|run)\./i.test(base) || /^(?:hooks|bin|scripts|sidecars)\//.test(rel);
        return !importedTargets.has(f) && !looksEntry;
      });
      if (onlyUnreferenced) {
        deadModuleEnvVars.push({ key: k, files: [...files].map((f) => toPosix(path.relative(absRoot, f))) });
      }
    }
  }

  let gitStaleness = [];
  if (checkGitStaleness && linkedRepoPairs.length > 0) {
    let isGitRepo = false;
    let isShallow = false;
    try {
      isGitRepo = gitOut(absRoot, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
      if (isGitRepo) {
        isShallow = gitOut(absRoot, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
      }
    } catch { /* fail open: non-git workspace */ }
    const lastCommitCache = new Map();
    const lastCommitOf = (relPath) => {
      if (lastCommitCache.has(relPath)) return lastCommitCache.get(relPath);
      let sha = '';
      if (isGitRepo) {
        try { sha = gitOut(absRoot, ['log', '-1', '--format=%H', '--', relPath]).trim(); } catch { /* fail open: untracked or unreadable git log */ }
      }
      lastCommitCache.set(relPath, sha);
      return sha;
    };
    const isAncestor = (anc, desc) => {
      try { gitOut(absRoot, ['merge-base', '--is-ancestor', anc, desc]); return true; } catch { /* fail open: not ancestor or divergent */ return false; }
    };
    gitStaleness = linkedRepoPairs.map(({ doc, target }) => {
      if (!isGitRepo || isShallow) return { doc, target, status: "can't tell", docCommit: '', targetCommit: '' };
      const docCommit = lastCommitOf(doc);
      const targetCommit = lastCommitOf(target);
      if (!docCommit || !targetCommit) return { doc, target, status: "can't tell", docCommit, targetCommit };
      if (docCommit === targetCommit || isAncestor(targetCommit, docCommit)) {
        return { doc, target, status: 'current', docCommit, targetCommit };
      }
      if (isAncestor(docCommit, targetCommit)) {
        return { doc, target, status: 'stale', docCommit, targetCommit };
      }
      return { doc, target, status: "can't tell", docCommit, targetCommit };
    });
  }

  const ok = !brokenLinks.length && !missingScripts.length && !missingMakeTargets.length
    && !undocumentedEnvVars.length && !unusedEnvExampleVars.length;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    root: absRoot,
    docsScanned: docFiles.length,
    envExamplePresent: Boolean(envExampleFile),
    brokenLinks,
    missingScripts,
    missingMakeTargets,
    undocumentedEnvVars,
    unusedEnvExampleVars,
    deadModuleEnvVars,
    ...(checkGitStaleness ? { gitStaleness } : {}),
  };
}

// ---------- coverage-map ----------
function parseCoverageData(absRoot) {
  const byFile = new Map();
  const sumPath = path.join(absRoot, 'coverage', 'coverage-summary.json');
  if (isFile(sumPath)) {
    try {
      const json = JSON.parse(readUtf8(sumPath));
      for (const [k, v] of Object.entries(json || {})) {
        if (k === 'total' || !v || typeof v !== 'object') continue;
        const pct = v.lines?.pct ?? v.statements?.pct;
        if (typeof pct === 'number') byFile.set(toPosix(path.isAbsolute(k) ? path.relative(absRoot, k) : k), pct);
      }
      return { source: 'coverage/coverage-summary.json', byFile };
    } catch { /* fail open: malformed coverage summary */ }
  }
  const lcovPath = path.join(absRoot, 'coverage', 'lcov.info');
  if (isFile(lcovPath)) {
    try {
      let cur = '';
      for (const line of readUtf8(lcovPath).split(/\r?\n/)) {
        if (line.startsWith('SF:')) cur = line.slice(3).trim();
        else if (line.startsWith('end_of_record')) cur = '';
        else if (cur && line.startsWith('LF:')) {
          const lf = Number(line.slice(3)) || 0;
          byFile.set(toPosix(path.isAbsolute(cur) ? path.relative(absRoot, cur) : cur), { lf, lh: 0 });
        } else if (cur && line.startsWith('LH:')) {
          const rec = byFile.get(toPosix(path.isAbsolute(cur) ? path.relative(absRoot, cur) : cur));
          if (rec && typeof rec === 'object') {
            rec.lh = Number(line.slice(3)) || 0;
            byFile.set(toPosix(path.isAbsolute(cur) ? path.relative(absRoot, cur) : cur), rec.lf > 0 ? Math.round((rec.lh / rec.lf) * 1000) / 10 : 100);
          }
        }
      }
      return { source: 'coverage/lcov.info', byFile };
    } catch { /* fail open: malformed lcov */ }
  }
  return { source: null, byFile };
}

export function runCoverageMap(rootDir = process.cwd()) {
  if (!strArg(rootDir)) return { ok: false, exitCode: 2, root: '', error: 'missing_root_dir' };
  const absRoot = path.resolve(rootDir);
  if (!isDir(absRoot)) return { ok: false, exitCode: 2, root: absRoot, error: 'missing_root_dir' };

  const allFiles = collectFiles(absRoot, (f) => /\.(?:[cm]?[jt]sx?|py|go|rs)$/i.test(f));
  const cov = parseCoverageData(absRoot);
  const testContents = [];
  const zeroAssertionTests = [];
  const sourceModules = [];

  for (const full of allFiles) {
    const rel = toPosix(path.relative(absRoot, full));
    let body = '';
    try {
      if (fs.statSync(full).size > 524288) continue;
      body = readUtf8(full);
    } catch { /* fail open: unreadable module */ continue; }

    const isSelfTestHost = /selftest/i.test(rel) || (path.basename(full) === 'main.mjs' && /\bH1\b/.test(body));
    const isTest = TEST_FILE_RE.test(rel) || isSelfTestHost;
    if (isTest) {
      testContents.push({ rel, body });
      const looksUnitFile = TEST_FILE_RE.test(rel) && !isSelfTestHost;
      if (looksUnitFile) {
        const hasTestCases = /\b(?:it|test|describe)\s*\(|\bdef\s+test_/i.test(body);
        const hasAssert = /\b(?:assert|expect|should)\b|\bt\.(?:ok|equal|deepEqual|throws|match|assert)\b|node:assert|\bassert_/i.test(body);
        if (hasTestCases && !hasAssert) zeroAssertionTests.push(rel);
      }
      if (isSelfTestHost) continue;
    } else {
      const loc = body.split(/\r?\n/).filter((l) => l.trim()).length;
      const exportMatches = body.match(/\bexport\s+(?:async\s+)?(?:function|const|let|var|class|type|interface|default)\b|\bmodule\.exports\b|\bdef\s+[A-Za-z0-9_]+/g);
      sourceModules.push({
        file: rel,
        baseNoExt: path.basename(rel, path.extname(rel)),
        loc,
        exports: exportMatches ? exportMatches.length : 0,
      });
    }
  }

  const uncoveredModules = [];
  let coveredCount = 0;
  for (const mod of sourceModules) {
    const covPct = cov.byFile.get(mod.file);
    const stem = mod.baseNoExt.replace(/[^A-Za-z0-9._-]/g, '');
    const stemRe = stem ? new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) : null;
    const matchingTests = testContents.filter((t) => stemRe && (t.body.includes(mod.file) || t.body.includes(mod.baseNoExt) && stemRe.test(t.body))).map((t) => t.rel);
    const hasCoverage = typeof covPct === 'number' ? covPct > 0 : matchingTests.length > 0;
    if (hasCoverage) {
      coveredCount += 1;
    } else {
      uncoveredModules.push({
        file: mod.file,
        loc: mod.loc,
        exports: mod.exports,
        riskScore: mod.loc + mod.exports * 15,
      });
    }
  }
  uncoveredModules.sort((a, b) => b.riskScore - a.riskScore || a.file.localeCompare(b.file));

  return {
    ok: true,
    exitCode: 0,
    root: absRoot,
    coverageReportUsed: cov.source,
    summary: {
      sourceFilesScanned: sourceModules.length,
      testFilesScanned: testContents.length,
      coveredModules: coveredCount,
      totalUncovered: uncoveredModules.length,
      zeroAssertionCount: zeroAssertionTests.length,
    },
    uncoveredModules: uncoveredModules.slice(0, 25),
    zeroAssertionTests,
  };
}

// ---------- dep-license-diff ----------
const STRONG_COPYLEFT_RE = /^(?:AGPL|GPL|LGPL|SSPL|EUPL)(?:-|$)/i;
const PERMISSIVE_RE = /^(?:MIT|ISC|0BSD|BSD-2-Clause|BSD-3-Clause|BSD-0-Clause|Apache-2\.0|Unlicense|CC0-1\.0|Zlib|WTFPL|Python-2\.0|PSF-2\.0|BlueOak-1\.0\.0|Artistic-2\.0|MPL-2\.0)$/i;

function tokenizeSpdx(expr) {
  const raw = String(expr || '').trim();
  const tokens = [];
  let i = 0;
  while (i < raw.length) {
    if (/\s/.test(raw[i])) { i += 1; continue; }
    if (raw[i] === '(' || raw[i] === ')') { tokens.push(raw[i]); i += 1; continue; }
    let j = i;
    while (j < raw.length && !/[\s()]/.test(raw[j])) j += 1;
    tokens.push(raw.slice(i, j));
    i = j;
  }
  return tokens;
}

export function classifySpdxLicense(expr) {
  const s = String(expr || '').trim();
  if (!s) return 'unknown';
  const tokens = tokenizeSpdx(s);
  let pos = 0;
  const evalAtom = (id) => {
    const clean = id.replace(/\+$/, '');
    if (STRONG_COPYLEFT_RE.test(clean)) return 'copyleft';
    if (PERMISSIVE_RE.test(clean)) return 'permissive';
    return 'unknown';
  };
  const combineAnd = (a, b) => (a === 'copyleft' || b === 'copyleft' ? 'copyleft' : (a === 'permissive' && b === 'permissive' ? 'permissive' : 'unknown'));
  const combineOr = (a, b) => (a === 'permissive' || b === 'permissive' ? 'permissive' : (a === 'copyleft' && b === 'copyleft' ? 'copyleft' : 'unknown'));

  const parseOr = () => {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos].toUpperCase() === 'OR') {
      pos += 1;
      left = combineOr(left, parseAnd());
    }
    return left;
  };
  const parseAnd = () => {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos].toUpperCase() === 'AND') {
      pos += 1;
      left = combineAnd(left, parsePrimary());
    }
    return left;
  };
  const parsePrimary = () => {
    const t = tokens[pos];
    if (!t) return 'unknown';
    if (t === '(') {
      pos += 1;
      const v = parseOr();
      if (tokens[pos] === ')') pos += 1;
      return v;
    }
    pos += 1;
    if (tokens[pos] && tokens[pos].toUpperCase() === 'WITH') {
      pos += 1;
      if (tokens[pos]) pos += 1;
    }
    return evalAtom(t);
  };
  return parseOr();
}

export function runDepLicenseDiff(rootDir = process.cwd(), options = {}) {
  if (!strArg(rootDir)) return { ok: false, exitCode: 2, root: '', error: 'missing_root_dir' };
  const absRoot = path.resolve(rootDir);
  if (!isDir(absRoot)) return { ok: false, exitCode: 2, root: absRoot, error: 'missing_root_dir' };

  const copyleftFindings = [];
  const unpinnedSpecs = [];
  const missingLockfiles = [];
  const addedDeps = [];
  const removedDeps = [];

  const checkPkgLicense = (pkgName, licField, source) => {
    if (!licField) return;
    const raw = typeof licField === 'string'
      ? licField
      : (Array.isArray(licField) ? licField.map((l) => l?.type || l).filter(Boolean).join(' OR ') : String(licField.type || ''));
    if (!raw) return;
    const cls = classifySpdxLicense(raw);
    if (cls === 'copyleft') copyleftFindings.push({ package: pkgName, license: raw, classification: cls, source });
  };

  const pkgPath = path.join(absRoot, 'package.json');
  if (isFile(pkgPath)) {
    try {
      const pkg = JSON.parse(readUtf8(pkgPath));
      checkPkgLicense(pkg.name || '.', pkg.license || pkg.licenses, 'package.json');
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [name, ver] of Object.entries(deps)) {
        const s = String(ver || '').trim();
        if (!s || s === '*' || /^latest$/i.test(s) || /^git\+|^https?:/i.test(s)) {
          unpinnedSpecs.push({ file: 'package.json', package: name, spec: s || '(empty)' });
        }
      }
      const hasAnyLock = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'].some((n) => isFile(path.join(absRoot, n)));
      if (Object.keys(deps).length > 0 && !hasAnyLock) {
        missingLockfiles.push({ manifest: 'package.json', expected: 'package-lock.json | pnpm-lock.yaml | yarn.lock' });
      }
    } catch { /* fail open: invalid package.json */ }
  }

  const lockPath = path.join(absRoot, 'package-lock.json');
  if (isFile(lockPath)) {
    try {
      const lock = JSON.parse(readUtf8(lockPath));
      for (const [k, info] of Object.entries(lock.packages || {})) {
        if (k && info && typeof info === 'object') checkPkgLicense(k.replace(/^.*node_modules\//, ''), info.license, 'package-lock.json');
      }
    } catch { /* fail open: malformed lockfile */ }
  }

  const reqPath = path.join(absRoot, 'requirements.txt');
  if (isFile(reqPath)) {
    for (const line of readUtf8(reqPath).split(/\r?\n/)) {
      const clean = line.split('#')[0].trim();
      if (!clean || clean.startsWith('-')) continue;
      if (/^git\+|^https?:/i.test(clean) || !/[=~<>!]/.test(clean)) {
        unpinnedSpecs.push({ file: 'requirements.txt', package: clean.split(/[@;\s]/)[0], spec: clean });
      }
    }
  }

  const nmDir = path.join(absRoot, 'node_modules');
  if (isDir(nmDir)) {
    for (const e of listEntries(nmDir)) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (e.name.startsWith('@')) {
        for (const sub of listEntries(path.join(nmDir, e.name))) {
          if (!sub.isDirectory()) continue;
          const p = path.join(nmDir, e.name, sub.name, 'package.json');
          if (isFile(p)) {
            try { const d = JSON.parse(readUtf8(p)); checkPkgLicense(`${e.name}/${sub.name}`, d.license || d.licenses, `node_modules/${e.name}/${sub.name}/package.json`); } catch { /* fail open */ }
          }
        }
      } else {
        const p = path.join(nmDir, e.name, 'package.json');
        if (isFile(p)) {
          try { const d = JSON.parse(readUtf8(p)); checkPkgLicense(e.name, d.license || d.licenses, `node_modules/${e.name}/package.json`); } catch { /* fail open */ }
        }
      }
    }
  }

  const safeBaseRef = strArg(options?.baseRef);
  if (safeBaseRef && !safeBaseRef.startsWith('-')) {
    try {
      const prevPkgRaw = gitOut(absRoot, ['show', `${safeBaseRef}:package.json`]);
      const prevPkg = JSON.parse(prevPkgRaw);
      const prevDeps = { ...(prevPkg.dependencies || {}), ...(prevPkg.devDependencies || {}) };
      const curPkg = isFile(pkgPath) ? JSON.parse(readUtf8(pkgPath)) : {};
      const curDeps = { ...(curPkg.dependencies || {}), ...(curPkg.devDependencies || {}) };
      for (const k of Object.keys(curDeps)) { if (!(k in prevDeps)) addedDeps.push({ package: k, version: curDeps[k] }); }
      for (const k of Object.keys(prevDeps)) { if (!(k in curDeps)) removedDeps.push({ package: k, version: prevDeps[k] }); }
    } catch { /* fail open: no baseRef or non-git */ }
  }

  const ok = !copyleftFindings.length && !unpinnedSpecs.length && !missingLockfiles.length;
  return { ok, exitCode: ok ? 0 : 1, root: absRoot, copyleftFindings, unpinnedSpecs, missingLockfiles, addedDeps, removedDeps };
}

// ---------- mcp-audit ----------
function isSafeEnvPlaceholder(v) {
  const s = String(v || '').trim();
  return !s || /^(?:(?:Bearer|Basic|Token|ApiKey)\s+)?(?:\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|<[^<>]+>|process\.env\.[A-Za-z0-9_]+)$/i.test(s)
    || /^\[REDACTED/.test(s);
}

function isLoopbackHttp(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:') return true;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1';
  } catch { /* fail open */ return false; }
}

export function runMcpAudit(targetPath = process.cwd()) {
  if (!strArg(targetPath)) return { ok: false, exitCode: 2, root: '', filesScanned: 0, serversScanned: 0, findings: [], error: 'missing_target_path' };
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) return { ok: false, exitCode: 2, root: abs, filesScanned: 0, serversScanned: 0, findings: [], error: 'target_not_found' };

  const files = isFile(abs)
    ? [abs]
    : ['mcp_config.json', '.mcp.json', 'mcp.json', '.cursor/mcp.json', '.vscode/mcp.json'].map((n) => path.join(abs, n)).filter(isFile);

  const findings = [];
  let serversScanned = 0;

  for (const cfgFile of files) {
    const rel = isFile(abs) ? path.basename(cfgFile) : toPosix(path.relative(abs, cfgFile));
    let data = null;
    try { data = JSON.parse(readUtf8(cfgFile)); } catch (err) {
      findings.push({ file: rel, server: '-', code: 'invalid_mcp_json', severity: 'high', detail: err.message });
      continue;
    }
    const serverMap = (data && typeof data === 'object' && (data.mcpServers || data.servers)) || {};
    for (const [name, def] of Object.entries(serverMap)) {
      if (!def || typeof def !== 'object') continue;
      serversScanned += 1;
      const args = Array.isArray(def.args) ? def.args.map(String) : [];
      const cmd = String(def.command || '');
      const cmdBase = path.basename(cmd).toLowerCase();

      for (const [bagName, bag] of [['env', def.env], ['headers', def.headers]]) {
        if (!bag || typeof bag !== 'object') continue;
        for (const [k, rawV] of Object.entries(bag)) {
          const val = String(rawV || '');
          if (isSafeEnvPlaceholder(val)) continue;
          const isSecretVal = redactSecrets(val) !== val || (/(?:key|token|secret|password|auth|credential)/i.test(k) && val.length >= 8 && !/^(?:true|false|bearer\s+\$)$/i.test(val));
          if (isSecretVal) {
            findings.push({ file: rel, server: name, code: 'hardcoded_secret', severity: 'high', detail: `${bagName}.${k} contains a literal credential instead of an env placeholder` });
          }
        }
      }

      const urlCandidates = [def.url, def.serverUrl, def.endpoint, ...args].filter((u) => typeof u === 'string' && /^http:\/\//i.test(u));
      for (const u of urlCandidates) {
        if (!isLoopbackHttp(u)) findings.push({ file: rel, server: name, code: 'insecure_http_url', severity: 'high', detail: `Non-loopback plaintext HTTP URL: ${redactSecrets(u)}` });
      }

      const pathCandidates = [...(typeof def.cwd === 'string' ? [['cwd', def.cwd]] : []), ...args.map((a, idx) => [`args[${idx}]`, a])];
      for (const [loc, p] of pathCandidates) {
        if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(p) || /^\/$/.test(p.trim()) || /^[A-Za-z]:\\?$/.test(p.trim()) || /^~\/?$/.test(p.trim()) || /^\$\{?HOME\}?\/?$/.test(p.trim())) {
          findings.push({ file: rel, server: name, code: 'unsafe_path_mount', severity: 'high', detail: `${loc} uses path traversal or broad filesystem root: ${p}` });
        }
      }

      if (/^(?:npx|uvx|pipx|dlx)$/.test(cmdBase)) {
        for (const a of args) {
          if (a.startsWith('-')) continue;
          if (/@latest$/i.test(a) || /^https?:\/\//i.test(a)) {
            findings.push({ file: rel, server: name, code: 'unpinned_remote_exec', severity: 'high', detail: `Unpinned remote package execution in ${cmdBase}: ${a}` });
          } else if (cmdBase === 'npx' && !a.includes('@', 1) && !/^(?:\.\.?[/\\]|[/\\]|~[/\\]|[A-Za-z]:[/\\])/.test(a)) {
            findings.push({ file: rel, server: name, code: 'unpinned_remote_exec', severity: 'high', detail: `Unpinned npx package without version pin: ${a}` });
          }
          break;
        }
      }

      if (/^(?:sh|bash|zsh|dash|fish|cmd|cmd\.exe|powershell|pwsh)$/.test(cmdBase)) {
        for (const a of args) {
          if (/(?:;|&&|\|\||\||`|\$\()/.test(a)) {
            findings.push({ file: rel, server: name, code: 'shell_injection_risk', severity: 'high', detail: `Shell metacharacters in ${cmdBase} args: ${redactSecrets(a).slice(0, 80)}` });
          }
        }
      }
    }
  }

  const ok = findings.length === 0;
  return { ok, exitCode: ok ? 0 : 1, root: abs, filesScanned: files.length, serversScanned, findings };
}

/** Verify runtime directory and ancestor chain are free of symlinks, foreign UIDs, and non-sticky world-writable dirs. */
export function auditTmpdirTrust(targetDir = '') {
  const resolved = path.resolve(strArg(targetDir) || defaultRuntimeDir());
  const findings = [];
  const leafSt = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (leafSt?.isSymbolicLink()) {
    const isSystemDarwinRootSym = process.platform === 'darwin' && (resolved === '/tmp' || resolved === '/var');
    if (!isSystemDarwinRootSym) {
      findings.push({ path: resolved, reason: 'symlink_segment' });
    }
  }
  let walkTarget = resolved;
  if (process.platform === 'darwin') {
    for (const [sysAlias, realAlias] of [['/tmp', '/private/tmp'], ['/var', '/private/var']]) {
      if ((walkTarget === sysAlias || walkTarget.startsWith(`${sysAlias}/`)) && fs.lstatSync(sysAlias, { throwIfNoEntry: false })?.isSymbolicLink()) {
        walkTarget = `${realAlias}${walkTarget.slice(sysAlias.length)}`;
        break;
      }
    }
  }
  const parsed = path.parse(walkTarget);
  const tailParts = walkTarget.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cur = parsed.root;
  const checkSeg = (segPath) => {
    const st = fs.lstatSync(segPath, { throwIfNoEntry: false });
    if (!st) return true;
    if (st.isSymbolicLink()) {
      findings.push({ path: segPath, reason: 'symlink_segment' });
      return false;
    }
    if (typeof process.getuid === 'function' && st.uid !== 0 && st.uid !== process.getuid()) {
      findings.push({ path: segPath, reason: 'foreign_owner', uid: st.uid });
    }
    if (process.platform !== 'win32' && (st.mode & 0o002) !== 0 && (st.mode & 0o1000) === 0) {
      findings.push({ path: segPath, reason: 'world_writable_without_sticky', mode: (st.mode & 0o7777).toString(8) });
    }
    return true;
  };
  if (checkSeg(cur)) {
    for (const part of tailParts) {
      cur = path.join(cur, part);
      if (!checkSeg(cur)) break;
    }
  }
  const sysTmpReal = (() => {
    try { return fs.realpathSync(os.tmpdir()); } catch { /* fail open: fallback to unresolved os.tmpdir */ return path.resolve(os.tmpdir()); }
  })();
  const isSystemRoot = walkTarget === '/' || walkTarget === '/tmp' || walkTarget === '/private/tmp'
    || walkTarget === '/var' || walkTarget === '/private/var' || walkTarget === sysTmpReal;
  if (!isSystemRoot && leafSt && !leafSt.isSymbolicLink()) {
    if (typeof process.getuid === 'function' && leafSt.uid !== process.getuid()) {
      findings.push({ path: resolved, reason: 'foreign_owner', uid: leafSt.uid });
    }
    if (process.platform !== 'win32' && (leafSt.mode & 0o077) !== 0) {
      findings.push({ path: resolved, reason: 'non_private_runtime_mode', mode: (leafSt.mode & 0o7777).toString(8) });
    }
  }
  const unique = [];
  const seen = new Set();
  for (const f of findings) {
    const k = `${f.path}::${f.reason}`;
    if (!seen.has(k)) { seen.add(k); unique.push(f); }
  }
  const ok = unique.length === 0;
  return { ok, exitCode: ok ? 0 : 1, targetDir: resolved, findings: unique };
}

export function scanSessionTranscripts(targetPath = process.cwd(), opts = {}) {
  const emptyUsage = () => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, total_tokens: 0 });
  const empty = (exitCode, error = '') => ({ ok: exitCode === 0, exitCode, filesScanned: 0, totalSteps: 0, compactions: 0, orphanToolCalls: 0, failedToolCalls: 0, topFailureClusters: [], tokenUsage: emptyUsage(), ...(error ? { error } : {}) });
  if (!strArg(targetPath) || !fs.existsSync(path.resolve(targetPath))) return empty(2, 'missing_session_target');
  const absTarget = path.resolve(targetPath);
  const maxTailBytes = Number(opts?.maxTailBytes) > 0 ? Math.floor(Number(opts.maxTailBytes)) : 2 * 1024 * 1024;

  const files = [];
  if (isFile(absTarget)) files.push(absTarget);
  else if (isDir(absTarget)) {
    const skip = new Set(['.git', 'node_modules', 'dist', 'build']); const excl = new Set(['ledger.jsonl', 'hook-errors.jsonl']);
    const walk = (d, depth) => {
      if (depth > 6 || files.length >= 100) return;
      const entries = listEntries(d); const names = new Set(entries.map((e) => e.name));
      for (const e of entries) {
        if (files.length >= 100) break;
        const full = path.join(d, e.name);
        if (e.isDirectory()) { if (!skip.has(e.name)) walk(full, depth + 1); }
        else if (e.isFile() && e.name.endsWith('.jsonl') && !excl.has(e.name) && !(e.name === 'transcript_full.jsonl' && names.has('transcript.jsonl'))) files.push(full);
      }
    };
    walk(absTarget, 0);
  }

  let totalSteps = 0; let compactions = 0; let orphanToolCalls = 0; let failedToolCalls = 0;
  const tokenUsage = emptyUsage();
  const posNum = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const addTok = (u) => {
    const inp = posNum(u.input_tokens ?? u.inputTokens); const out = posNum(u.output_tokens ?? u.outputTokens);
    const cr = posNum(u.cache_read_input_tokens ?? u.cacheReadInputTokens ?? u.cached_input_tokens);
    const cw = posNum(u.cache_creation_input_tokens ?? u.cacheCreationInputTokens ?? u.cache_write_input_tokens);
    tokenUsage.input_tokens += inp; tokenUsage.output_tokens += out; tokenUsage.cache_read_input_tokens += cr;
    tokenUsage.cache_creation_input_tokens += cw;
    tokenUsage.total_tokens += (posNum(u.total_tokens ?? u.totalTokens) || (inp + out + cr + cw));
  };
  const clusters = new Map();
  const bump = (tool, rawErr) => {
    const ct = String(tool || 'unknown').replace(/[^A-Za-z0-9_:-]/g, '') || 'unknown';
    const lines = scrubHome(normalizeFailureSignature(String(rawErr || ''))).replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const sig = (lines.find((l) => /(?:Error|Exception|FAIL|exited with code|ENOENT|EACCES|ETIMEDOUT|SyntaxError|TypeError|AssertionError)/i.test(l)) || lines[0] || `${ct}:error`).replace(/\s+/g, ' ').slice(0, 120);
    const prev = clusters.get(`${ct}::${sig}`) || { tool: ct, signature: sig, count: 0 };
    prev.count += 1; clusters.set(`${ct}::${sig}`, prev);
  };
  const errText = (st, obj, txt, fb) => {
    const badCode = typeof obj.exitCode === 'number' && obj.exitCode !== 0;
    const badOut = typeof txt === 'string' && /Command exited with code [1-9]\d*/.test(txt);
    return (st === 'ERROR' || st === 'FAILED' || obj.error || obj.is_error === true || obj.isError === true || badCode || badOut)
      ? (obj.error || txt || (badCode ? `exit code ${obj.exitCode}` : fb))
      : '';
  };

  for (const file of files) {
    let records = [];
    try { records = readJsonlRecords(file, { maxTailBytes }).records || []; } catch { /* fail open: skip unreadable jsonl */ continue; }
    totalSteps += records.length;
    const pending = new Map(); const idToTool = new Map(); const unidQueue = []; const failedIds = new Set();
    const hasLastTok = records.some((r) => r && typeof r === 'object' && r.payload?.info?.last_token_usage);
    let lastCumTok = null;
    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const type = String(rec.type || '').toUpperCase(); const status = String(rec.status || '').toUpperCase();
      const isUser = type === 'USER_INPUT' || rec.role === 'user' || rec.source === 'USER_EXPLICIT';
      if (isUser && unidQueue.length) { orphanToolCalls += unidQueue.length; unidQueue.length = 0; }
      if (type.includes('COMPACT') || (!Array.isArray(rec.tool_calls) && rec.role !== 'assistant' && rec.source !== 'MODEL' && typeof rec.content === 'string' && (rec.content.includes('<CONTEXT_SUMMARY') || /(?:^|\s)\/compact\b/i.test(rec.content)))) compactions += 1;
      const tu = rec.usage || rec.message?.usage || rec.token_usage || rec.payload?.info?.last_token_usage || null;
      if (tu && typeof tu === 'object') addTok(tu);
      else if (!hasLastTok && rec.payload?.info?.total_token_usage && typeof rec.payload.info.total_token_usage === 'object') lastCumTok = rec.payload.info.total_token_usage;

      const respId = String(rec.tool_call_id || rec.call_id || '').trim();
      if (respId) pending.delete(respId);
      const blocks = Array.isArray(rec.message?.content) ? rec.message.content : (Array.isArray(rec.content) ? rec.content : []);
      for (const blk of blocks) {
        if (blk?.type === 'tool_use' && blk.id) {
          const bId = String(blk.id).trim();
          const bName = String(blk.name || 'unknown').replace(/[^A-Za-z0-9_:-]/g, '') || 'unknown';
          if (bId && !idToTool.has(bId)) { idToTool.set(bId, bName); pending.set(bId, bName); }
        }
      }
      const resItems = [...(Array.isArray(rec.tool_results) ? rec.tool_results : []), ...blocks.filter((b) => b && b.type === 'tool_result')];
      let counted = false;
      for (const tc of Array.isArray(rec.tool_calls) ? rec.tool_calls : []) {
        if (!tc || typeof tc !== 'object') continue;
        const tName = String(tc.name || tc.toolName || tc.function?.name || 'unknown').replace(/[^A-Za-z0-9_:-]/g, '') || 'unknown';
        const tSt = String(tc.status || '').toUpperCase(); const tId = String(tc.id || tc.tool_use_id || tc.call_id || '').trim();
        if (tId) idToTool.set(tId, tName);
        const done = tc.output !== undefined || tc.result !== undefined || tc.exitCode !== undefined || tc.isError === true || tc.is_error === true || ['DONE', 'COMPLETED', 'ERROR', 'FAILED'].includes(tSt);
        if (['PENDING', 'RUNNING', 'IN_PROGRESS', 'CANCELLED', 'ORPHANED'].includes(tSt)) orphanToolCalls += 1;
        else if (tId && !done) pending.set(tId, tName);
        else if (!tId && !done) { if (['PENDING', 'RUNNING', 'IN_PROGRESS', 'CANCELLED', 'INTERRUPTED'].includes(status)) orphanToolCalls += 1; else unidQueue.push(tName); }
        const e = errText(tSt, tc, tc.output, 'tool_error');
        if (e) { failedToolCalls += 1; counted = true; if (tId) failedIds.add(tId); bump(tName, e); }
      }
      for (const tr of resItems) {
        if (!tr || typeof tr !== 'object') continue;
        const tid = String(tr.tool_use_id || tr.tool_call_id || tr.call_id || tr.id || '').trim();
        if (tid) pending.delete(tid);
        const trTxt = typeof tr.content === 'string' ? tr.content : '';
        const e = errText(String(tr.status || '').toUpperCase(), tr, trTxt, 'tool_result_error');
        if (e && (!tid || !failedIds.has(tid))) {
          failedToolCalls += 1; counted = true;
          if (tid) failedIds.add(tid);
          bump((tid && idToTool.get(tid)) || tr.name || 'tool', e);
        }
      }
      if (type === 'TOOL_RESULT' || type === 'TOOL_RESPONSE' || type === 'GENERIC' || rec.role === 'tool') {
        const matchedUnid = !respId && unidQueue.length ? unidQueue.shift() : '';
        const e = errText(status, rec, rec.content, 'tool_result_error');
        if (e && (!respId || !failedIds.has(respId))) { failedToolCalls += 1; counted = true; if (respId) failedIds.add(respId); bump((respId && idToTool.get(respId)) || matchedUnid || rec.name || 'tool', e); }
      } else if (!isUser && !counted && (status === 'ERROR' || status === 'FAILED' || rec.error || rec.is_error === true || rec.isError === true)) {
        failedToolCalls += 1; bump(rec.toolName || 'step', rec.error || `step_${status ? status.toLowerCase() : 'error'}`);
      }
    }
    if (lastCumTok) addTok(lastCumTok);
    orphanToolCalls += pending.size + unidQueue.length;
  }
  const topFailureClusters = [...clusters.values()].sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature)).slice(0, 10);
  return { ok: true, exitCode: 0, filesScanned: files.length, totalSteps, compactions, orphanToolCalls, failedToolCalls, topFailureClusters, tokenUsage };
}

// ---------- ci-audit & ci-triage ----------
const MAX_CI_AUDIT_FILE_BYTES = 1024 * 1024;
const MAX_CI_TRIAGE_LOG_BYTES = 2 * 1024 * 1024;
const VALID_CI_PROVIDERS = new Set(['auto', 'github', 'bitbucket', 'gitlab', 'generic']);
const DOCKERFILE_NAME_RE = /^(?:dockerfile(?:\.(?!md$|txt$|json$|ya?ml$|lock$|bak$|orig$|swp$|png$|jpg$|svg$|pdf$)[^/\\]+)?|[^/\\]+\.dockerfile)$/i;
const GHA_UNTRUSTED_CONTEXT_RE = /\b(?:github\.event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body)|comment\.body|review\.body|head_commit\.(?:message|author\.name)|commits\.[\w.*[\]]+\.message)|github\.head_ref)\b/;
const GHA_PR_HEAD_REF_RE = /github\.event\.pull_request\.head\.(?:sha|ref)\b|github\.head_ref\b|refs\/pull\/[^/\s]+\/(?:head|merge)/i;
const GITLAB_GLOBAL_KEYS = new Set([
  'default', 'image', 'services', 'stages', 'variables', 'before_script', 'after_script',
  'cache', 'include', 'workflow', 'spec',
]);

function scrubUnquotedSecrets(text) {
  return String(text || '')
    .replace(
      /((?<![A-Za-z0-9_-])[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|secret|token)\b['"]?[ \t]*[:=][ \t]*)(['"])(?!\$|\{\{|\[REDACTED|<|process\.env\.|null\b|true\b|false\b|example\b|placeholder\b|changeme\b)[^'"\r\n]{8,}(\2)/gi,
      '$1$2[REDACTED_SECRET]$3',
    )
    .replace(
      /((?<![A-Za-z0-9_-])[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd|secret|token)\b[ \t]*[:=][ \t]*)(?!['"]|\$|\{\{|\[REDACTED|<|process\.env\.|null\b|true\b|false\b|example\b|placeholder\b|changeme\b)([^\s'"`#,;]{8,})/gi,
      '$1[REDACTED_SECRET]',
    );
}

const scrubCiText = (s) => scrubHome(scrubUnquotedSecrets(redactSecrets(String(s || ''))));

function safeRealpathAudit(p) {
  try { return fs.realpathSync(p); } catch { /* fail open: unresolvable path */ return null; }
}

function isInsideRealDir(candReal, baseReal) {
  return Boolean(candReal && baseReal && (candReal === baseReal || candReal.startsWith(baseReal + path.sep)));
}

function yamlLineIndent(line) {
  let n = 0;
  while (n < line.length && line[n] === ' ') n += 1;
  return n;
}

function stripYamlInlineComment(val) {
  const s = String(val || '');
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
    if (ch === '"' && !inSingle && s[i - 1] !== '\\') { inDouble = !inDouble; continue; }
    if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trim();
    }
  }
  return s.trim();
}

function unquoteYamlScalar(raw) {
  const s = stripYamlInlineComment(raw);
  if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function isYamlBlockScalarIndicator(val) {
  const s = stripYamlInlineComment(val);
  return /^[|>](?:[+-]\d*|\d+[+-]?)?$/.test(s);
}

/** Annotate each YAML line with whether it lies inside a block scalar (`|`/`>`). */
function annotateYamlLines(rawLines) {
  const out = [];
  let inBlock = false;
  let blockParentCol = -1;
  let blockKey = '';
  let blockMinIndent = -1;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const trimmed = line.trim();
    const indent = yamlLineIndent(line);

    if (inBlock) {
      if (!trimmed) {
        out.push({ line, trimmed, indent, inBlock: true, blockKey, lineNum: i + 1 });
        continue;
      }
      if (blockMinIndent === -1) {
        if (indent > blockParentCol || (indent === blockParentCol && !/^(?:-\s|["']?[A-Za-z0-9_.:-]+["']?\s*:)/.test(trimmed))) {
          blockMinIndent = indent;
          out.push({ line, trimmed, indent, inBlock: true, blockKey, lineNum: i + 1 });
          continue;
        }
        inBlock = false;
        blockParentCol = -1;
        blockKey = '';
        blockMinIndent = -1;
      } else if (indent >= blockMinIndent) {
        out.push({ line, trimmed, indent, inBlock: true, blockKey, lineNum: i + 1 });
        continue;
      } else {
        inBlock = false;
        blockParentCol = -1;
        blockKey = '';
        blockMinIndent = -1;
      }
    }

    const isComment = trimmed.startsWith('#');
    let key = '';
    let value = '';
    let keyCol = indent;
    if (!isComment && trimmed) {
      const km = /^(\s*(?:-\s+)?)["']?([A-Za-z0-9_.:-]+)["']?\s*:(?:\s+(.*)|\s*)$/.exec(line);
      if (km) {
        keyCol = km[1].length;
        key = km[2];
        value = km[3] ?? '';
        if (isYamlBlockScalarIndicator(value)) {
          inBlock = true;
          blockParentCol = keyCol;
          blockKey = key;
          blockMinIndent = -1;
        }
      } else if (/^(\s*-\s+)([|>](?:[+-]\d*|\d+[+-]?)?)(?:\s+#.*)?$/.test(line)) {
        inBlock = true;
        blockParentCol = indent;
        blockKey = '-';
        blockMinIndent = -1;
      }
    }
    out.push({ line, trimmed, indent, keyCol, key, value, isComment, inBlock: false, blockKey: '', lineNum: i + 1 });
  }
  return out;
}

function detectMalformedYaml(annotated) {
  let squareDepth = 0;
  let braceDepth = 0;
  let validYamlStructLines = 0;

  for (const row of annotated) {
    if (row.inBlock) continue;
    if (!row.trimmed || row.isComment) continue;
    if (/^\t/.test(row.line)) return true;
    if (/^:{2,}/.test(row.trimmed)) return true;
    if (row.key || /^-\s+/.test(row.trimmed) || row.trimmed === '-' || row.trimmed === '---' || row.trimmed === '...') {
      validYamlStructLines += 1;
    }

    const noExpr = stripYamlInlineComment(row.line).replace(/\$\{\{[\s\S]*?\}\}/g, '');
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < noExpr.length; i += 1) {
      const ch = noExpr[i];
      if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
      if (ch === '"' && !inSingle && noExpr[i - 1] !== '\\') { inDouble = !inDouble; continue; }
      if (inSingle || inDouble) continue;
      if (ch === '[') squareDepth += 1;
      else if (ch === ']') squareDepth -= 1;
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth -= 1;
      if (squareDepth < 0 || braceDepth < 0) return true;
    }
  }
  if (squareDepth !== 0 || braceDepth !== 0) return true;
  if (validYamlStructLines === 0) return true;
  return false;
}

function isPinnedContainerImage(rawImg) {
  const img = String(rawImg || '').trim();
  if (!img || img.includes('$') || img.includes('${{')) return true;
  if (/@sha256:[0-9a-f]{64}$/i.test(img)) return true;
  const lastSeg = img.split('/').pop() || '';
  const colonIdx = lastSeg.lastIndexOf(':');
  if (colonIdx === -1) return false;
  const tag = lastSeg.slice(colonIdx + 1).trim();
  if (!tag || /^latest$/i.test(tag)) return false;
  return true;
}

/** Return location-only secret descriptor (pattern or key name, NEVER the matched value). */
function detectHardcodedSecretOnLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  const tokenShapes = [
    [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_-]{16,}\b/, 'GitHub token'],
    [/\bglpat-[A-Za-z0-9_-]{16,}\b/, 'GitLab personal access token'],
    [/\bxox[baprs]-[A-Za-z0-9_-]{16,}\b/, 'Slack token'],
    [/\bA(?:KIA|SIA)[0-9A-Z]{16}\b/, 'AWS access key'],
    [/\bsk-(?:proj-|ant-[a-z0-9-]+-)?[A-Za-z0-9_-]{20,}\b/, 'API secret key'],
    [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/, 'private key block'],
  ];
  for (const [re, label] of tokenShapes) {
    if (re.test(trimmed)) return { kind: 'pattern', name: label };
  }

  const isHarmlessVal = (v) => {
    const val = String(v || '').trim();
    if (val.length < 12) return true;
    if (/^(?:\$|\{\{|\[REDACTED|<|process\.env\.)/.test(val)) return true;
    if (/^(?:true|false|null|none|empty|changeme|example|placeholder|your[_-])/i.test(val)) return true;
    return false;
  };

  const quotedRe = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|PRIVATE[_-]?KEY|SECRET[_-]?KEY|PASSWORD|PASSWD|SECRET|TOKEN))\b['"]?[ \t]*[:=][ \t]*(['"])([^'"\r\n]+)\2/gi;
  let m;
  while ((m = quotedRe.exec(trimmed)) !== null) {
    if (!isHarmlessVal(m[3])) return { kind: 'key', name: m[1] };
  }

  const unquotedRe = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|PRIVATE[_-]?KEY|SECRET[_-]?KEY|PASSWORD|PASSWD|SECRET|TOKEN))\b[ \t]*[:=][ \t]*([^\s'"`#,;]+)/gi;
  while ((m = unquotedRe.exec(trimmed)) !== null) {
    if (!isHarmlessVal(m[2])) return { kind: 'key', name: m[1] };
  }
  return null;
}

function hasUntrustedGhaExpr(text) {
  const re = /\$\{\{([\s\S]*?)\}\}/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    if (GHA_UNTRUSTED_CONTEXT_RE.test(m[1])) return true;
  }
  return false;
}

function auditGithubActionsFile(rel, raw, findings, warnings) {
  const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
  const annotated = annotateYamlLines(rawLines);
  if (detectMalformedYaml(annotated)) {
    warnings.push(`malformed_yaml:${rel}`);
    return;
  }

  const pushFinding = (ruleId, severity, line, message, remediation) => {
    findings.push({ ruleId, provider: 'github_actions', severity, file: rel, line, message: scrubCiText(message), remediation });
  };

  let onLine = 0;
  let hasPrTarget = false;
  let hasPushOrPr = false;
  let hasConcurrency = false;
  let hasTopPermissions = false;
  let topPermFlaggedBroad = false;

  // Track top-level `on:`, `permissions:`, `concurrency:`, `jobs:`
  let inTopOn = false;
  let inTopPerms = false;
  let jobsStartIdx = -1;
  let jobsLine = 1;

  for (let i = 0; i < annotated.length; i += 1) {
    const row = annotated[i];
    if (row.inBlock || !row.trimmed || row.isComment) continue;

    if (row.indent === 0) {
      inTopOn = false;
      inTopPerms = false;
      if (row.key === 'on') {
        onLine = row.lineNum;
        const val = stripYamlInlineComment(row.value);
        if (val) {
          if (/\bpull_request_target\b/.test(val)) { hasPrTarget = true; hasPushOrPr = true; }
          if (/\b(?:push|pull_request)\b/.test(val)) hasPushOrPr = true;
        } else {
          inTopOn = true;
        }
      } else if (row.key === 'concurrency') {
        hasConcurrency = true;
      } else if (row.key === 'permissions') {
        hasTopPermissions = true;
        const val = unquoteYamlScalar(row.value);
        if (/^write-all$/i.test(val) || /contents\s*:\s*write\b/i.test(val)) {
          topPermFlaggedBroad = true;
          pushFinding(
            'gha-broad-or-missing-permissions',
            'high',
            row.lineNum,
            `Top-level permissions '${val}' grants broad write access.`,
            'Set top-level permissions: { contents: read } and grant write scopes only on specific jobs that require them.',
          );
        } else if (!val) {
          inTopPerms = true;
        }
      } else if (row.key === 'jobs') {
        jobsStartIdx = i;
        jobsLine = row.lineNum;
      }
      continue;
    }

    if (inTopOn) {
      const clean = stripYamlInlineComment(row.trimmed);
      if (/^(?:-\s*)?["']?pull_request_target["']?(?:\s*:|$)/.test(clean)) { hasPrTarget = true; hasPushOrPr = true; }
      if (/^(?:-\s*)?["']?(?:push|pull_request)["']?(?:\s*:|$)/.test(clean)) hasPushOrPr = true;
    } else if (inTopPerms) {
      if (row.key === 'contents' && /^write$/i.test(unquoteYamlScalar(row.value))) {
        if (!topPermFlaggedBroad) {
          topPermFlaggedBroad = true;
          pushFinding(
            'gha-broad-or-missing-permissions',
            'high',
            row.lineNum,
            "Top-level 'permissions:' grants 'contents: write'; scope write permissions to individual jobs only.",
            'Set top-level permissions: contents: read and declare write scopes per job only when required.',
          );
        }
      }
    }
  }

  // Rule 1: gha-unpinned-action & Rule 4: gha-script-injection across whole workflow
  for (let i = 0; i < annotated.length; i += 1) {
    const row = annotated[i];
    if (row.inBlock) {
      if (row.blockKey === 'run' && row.trimmed && !row.trimmed.startsWith('#') && hasUntrustedGhaExpr(row.line)) {
        pushFinding(
          'gha-script-injection',
          'critical',
          row.lineNum,
          'Untrusted GitHub event expression interpolated directly inside a multiline run: block.',
          'Pass untrusted event fields through a step env: variable and reference them as quoted shell variables (e.g., "$PR_TITLE").',
        );
      }
      continue;
    }
    if (!row.trimmed || row.isComment) continue;

    if (row.key === 'run') {
      const val = stripYamlInlineComment(row.value);
      if (val && !isYamlBlockScalarIndicator(val) && hasUntrustedGhaExpr(val)) {
        pushFinding(
          'gha-script-injection',
          'critical',
          row.lineNum,
          'Untrusted GitHub event expression interpolated directly in a run: command.',
          'Pass untrusted event fields through a step env: variable and reference them as quoted shell variables (e.g., "$PR_TITLE").',
        );
      }
    }

    if (row.key === 'uses') {
      const ref = unquoteYamlScalar(row.value);
      if (ref && !ref.startsWith('./') && !ref.startsWith('docker://') && !ref.includes('${{')) {
        const atIdx = ref.lastIndexOf('@');
        const sha = atIdx >= 0 ? ref.slice(atIdx + 1) : '';
        if (atIdx === -1 || !/^[0-9a-f]{40}$/i.test(sha)) {
          pushFinding(
            'gha-unpinned-action',
            'high',
            row.lineNum,
            `Third-party action '${ref}' is not pinned to a full 40-char commit SHA.`,
            'Pin to a verified 40-character commit SHA with a version comment (e.g., actions/checkout@<40-hex> # v4).',
          );
        }
      }
    }
  }

  // Parse jobs under top-level `jobs:` for job-level permissions, timeout-minutes, concurrency, and checkout steps
  const jobs = [];
  if (jobsStartIdx >= 0) {
    let jobIndent = -1;
    let curJob = null;

    for (let i = jobsStartIdx + 1; i < annotated.length; i += 1) {
      const row = annotated[i];
      if (!row.inBlock && row.trimmed && !row.isComment && row.indent === 0) break;
      if (!row.inBlock && row.trimmed && !row.isComment) {
        if (jobIndent === -1 && row.key) jobIndent = row.indent;
        if (row.indent === jobIndent && row.key) {
          curJob = { name: row.key, startLine: row.lineNum, startIdx: i, endIdx: i, hasPermissions: false, hasTimeout: false, isReusableCall: false, hasStepsOrRunsOn: false };
          jobs.push(curJob);
          continue;
        }
      }
      if (curJob) curJob.endIdx = i;
    }

    for (const job of jobs) {
      let jobPropIndent = -1;
      let stepsStartIdx = -1;
      let stepsIndent = -1;

      for (let i = job.startIdx + 1; i <= job.endIdx; i += 1) {
        const row = annotated[i];
        if (row.inBlock || !row.trimmed || row.isComment) continue;
        if (jobPropIndent === -1 && row.indent > jobIndent && row.key) jobPropIndent = row.indent;
        if (row.indent === jobPropIndent && row.key) {
          if (row.key === 'permissions') {
            job.hasPermissions = true;
            const val = unquoteYamlScalar(row.value);
            if (/^write-all$/i.test(val)) {
              pushFinding(
                'gha-broad-or-missing-permissions',
                'high',
                row.lineNum,
                `Job '${job.name}' declares overly broad 'permissions: write-all'.`,
                'Grant only the minimal permissions required by this job.',
              );
            }
          } else if (row.key === 'timeout-minutes') {
            job.hasTimeout = true;
          } else if (row.key === 'concurrency') {
            hasConcurrency = true;
          } else if (row.key === 'uses') {
            job.isReusableCall = true;
          } else if (row.key === 'runs-on' || row.key === 'steps') {
            job.hasStepsOrRunsOn = true;
            if (row.key === 'steps') {
              stepsStartIdx = i;
              stepsIndent = row.indent;
            }
          }
        }
      }

      if (!job.hasTimeout && (!job.isReusableCall || job.hasStepsOrRunsOn)) {
        pushFinding(
          'gha-missing-timeout',
          'low',
          job.startLine,
          `Job '${job.name}' does not declare timeout-minutes.`,
          'Add timeout-minutes (e.g., timeout-minutes: 15) to prevent hung jobs from consuming runner minutes.',
        );
      }

      // Inspect steps for actions/checkout persist-credentials & pull_request_target head checkout
      if (stepsStartIdx >= 0) {
        const steps = [];
        let stepDashIndent = -1;
        let curStep = null;
        for (let i = stepsStartIdx + 1; i <= job.endIdx; i += 1) {
          const row = annotated[i];
          if (!row.inBlock && row.trimmed && !row.isComment && row.indent <= stepsIndent) break;
          if (!row.inBlock && row.trimmed && !row.isComment) {
            if (stepDashIndent === -1 && /^-\s/.test(row.trimmed)) stepDashIndent = row.indent;
            if (row.indent === stepDashIndent && /^-\s/.test(row.trimmed)) {
              curStep = { startIdx: i, endIdx: i };
              steps.push(curStep);
              continue;
            }
          }
          if (curStep) curStep.endIdx = i;
        }

        for (const step of steps) {
          let checkoutUsesLine = 0;
          let hasPersistFalse = false;
          let unsafeRefLine = 0;
          let inWith = false;
          let withCol = -1;

          for (let i = step.startIdx; i <= step.endIdx; i += 1) {
            const row = annotated[i];
            if (row.inBlock || !row.trimmed || row.isComment) continue;
            if (inWith && row.keyCol <= withCol) { inWith = false; withCol = -1; }

            if (row.key === 'uses') {
              const ref = unquoteYamlScalar(row.value);
              if (/^actions\/checkout(?:@|$)/i.test(ref)) checkoutUsesLine = row.lineNum;
            } else if (row.key === 'with') {
              const inlineVal = stripYamlInlineComment(row.value);
              if (inlineVal) {
                if (/\bpersist-credentials\s*:\s*false\b/i.test(inlineVal)) hasPersistFalse = true;
                if (/\bref\s*:\s*[^,}]*/i.test(inlineVal) && GHA_PR_HEAD_REF_RE.test(inlineVal)) unsafeRefLine = row.lineNum;
              } else {
                inWith = true;
                withCol = row.keyCol;
              }
            } else if (inWith) {
              if (row.key === 'persist-credentials' && /^false$/i.test(unquoteYamlScalar(row.value))) {
                hasPersistFalse = true;
              }
              if (row.key === 'ref' && GHA_PR_HEAD_REF_RE.test(unquoteYamlScalar(row.value))) {
                unsafeRefLine = row.lineNum;
              }
            }
          }

          if (checkoutUsesLine) {
            if (!hasPersistFalse) {
              pushFinding(
                'gha-missing-persist-credentials-false',
                'medium',
                checkoutUsesLine,
                'actions/checkout step does not set persist-credentials: false.',
                'Add with: { persist-credentials: false } to prevent GITHUB_TOKEN from persisting in .git/config.',
              );
            }
            if (hasPrTarget && unsafeRefLine) {
              pushFinding(
                'gha-pr-target-head-checkout',
                'critical',
                unsafeRefLine,
                'Workflow triggered by pull_request_target checks out untrusted PR head ref.',
                'Use pull_request instead of pull_request_target, or never check out untrusted PR head refs with privileged tokens.',
              );
            }
          }
        }
      }
    }
  }

  if (!hasTopPermissions && (jobs.length === 0 || jobs.some((j) => !j.hasPermissions))) {
    pushFinding(
      'gha-broad-or-missing-permissions',
      'medium',
      jobsLine,
      'Workflow and jobs lack an explicit least-privilege permissions: block.',
      'Add top-level permissions: contents: read and grant narrower write scopes per job only when needed.',
    );
  }

  if (hasPushOrPr && !hasConcurrency) {
    pushFinding(
      'gha-missing-concurrency',
      'low',
      onLine || 1,
      'Workflow triggered on push/pull_request lacks a concurrency: block.',
      'Add a concurrency: group with cancel-in-progress to avoid redundant CI runs.',
    );
  }
}

function checkImagePinRow(row, imageState, pushFinding, cfg) {
  if (imageState.inObj && row.keyCol <= imageState.col) {
    imageState.inObj = false;
    imageState.col = -1;
  }
  const flagImg = (img) => {
    if (img && !isPinnedContainerImage(img)) {
      pushFinding(cfg.ruleId, 'high', row.lineNum, `${cfg.label} image '${img}' is unpinned or uses ':latest'.`, cfg.remediation);
    }
  };
  if (row.key === 'image') {
    const val = stripYamlInlineComment(row.value);
    if (!val) {
      imageState.inObj = true;
      imageState.col = row.keyCol;
    } else if (val.startsWith('{')) {
      const nm = /\bname\s*:\s*['"]?([^,'"\s}]+)['"]?/.exec(val);
      if (nm) flagImg(nm[1]);
    } else {
      flagImg(unquoteYamlScalar(val));
    }
  } else if (imageState.inObj && row.key === 'name') {
    flagImg(unquoteYamlScalar(row.value));
  }
}

function auditBitbucketFile(rel, raw, findings, warnings) {
  const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
  const annotated = annotateYamlLines(rawLines);
  if (detectMalformedYaml(annotated)) {
    warnings.push(`malformed_yaml:${rel}`);
    return;
  }

  const pushFinding = (ruleId, severity, line, message, remediation) => {
    findings.push({ ruleId, provider: 'bitbucket', severity, file: rel, line, message: scrubCiText(message), remediation });
  };

  let hasCaches = false;
  let hasMaxTime = false;
  let firstPkgScriptLine = 0;
  const imageState = { inObj: false, col: -1 };
  let inScript = false;
  let scriptCol = -1;

  for (let i = 0; i < annotated.length; i += 1) {
    const row = annotated[i];
    if (row.inBlock) {
      if (inScript) {
        const secretHit = detectHardcodedSecretOnLine(row.line);
        if (secretHit) {
          const detail = secretHit.kind === 'key' ? `for key '${secretHit.name}'` : `(${secretHit.name})`;
          pushFinding(
            'bb-hardcoded-secret',
            'critical',
            row.lineNum,
            `Hardcoded credential detected ${detail} in Bitbucket Pipelines script.`,
            'Move credentials to Bitbucket Repository/Deployment secured variables and reference them via $VAR.',
          );
        }
        if (!firstPkgScriptLine && /\b(?:npm|pnpm|yarn|pip|pip3|poetry|mvn|gradle|cargo|go)\b/.test(row.line)) {
          firstPkgScriptLine = row.lineNum;
        }
      }
      continue;
    }
    if (!row.trimmed || row.isComment) continue;

    if (inScript && (row.indent < scriptCol || (row.indent === scriptCol && !row.trimmed.startsWith('-')))) {
      inScript = false;
      scriptCol = -1;
    }

    if (row.key === 'caches') hasCaches = true;
    if (row.key === 'max-time' || /\bmax-time\s*:\s*\d+/.test(stripYamlInlineComment(row.line))) hasMaxTime = true;

    checkImagePinRow(row, imageState, pushFinding, {
      ruleId: 'bb-unpinned-image',
      label: 'Bitbucket Pipelines',
      remediation: 'Pin the container image to an explicit version tag or @sha256 digest (e.g., node:20.18.0-alpine).',
    });

    if (row.key === 'script' || row.key === 'after-script') {
      inScript = true;
      scriptCol = row.keyCol;
      continue;
    }

    if (inScript && /^-\s+/.test(row.trimmed)) {
      const cmd = row.trimmed.replace(/^-\s+/, '');
      if (!firstPkgScriptLine && /\b(?:npm|pnpm|yarn|pip|pip3|poetry|mvn|gradle|cargo|go)\b/.test(cmd)) {
        firstPkgScriptLine = row.lineNum;
      }
      const secretHit = detectHardcodedSecretOnLine(cmd);
      if (secretHit) {
        const detail = secretHit.kind === 'key' ? `for key '${secretHit.name}'` : `(${secretHit.name})`;
        pushFinding(
          'bb-hardcoded-secret',
          'critical',
          row.lineNum,
          `Hardcoded credential detected ${detail} in Bitbucket Pipelines script.`,
          'Move credentials to Bitbucket Repository/Deployment secured variables and reference them via $VAR.',
        );
      }
    }
  }

  if (firstPkgScriptLine && !hasCaches) {
    pushFinding(
      'bb-missing-caches',
      'low',
      firstPkgScriptLine,
      'Bitbucket Pipelines installs or builds dependencies without declaring caches:.',
      'Add a caches: list (e.g., caches: [node]) to speed up builds and reduce registry traffic.',
    );
  }
  if (!hasMaxTime) {
    pushFinding(
      'bb-missing-max-time',
      'low',
      1,
      'Bitbucket Pipelines configuration lacks options.max-time or step max-time.',
      'Configure options: { max-time: 15 } (or step-level max-time:) to bound runaway builds.',
    );
  }
}

function auditGitlabFile(rel, raw, findings, warnings) {
  const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
  const annotated = annotateYamlLines(rawLines);
  if (detectMalformedYaml(annotated)) {
    warnings.push(`malformed_yaml:${rel}`);
    return;
  }

  const pushFinding = (ruleId, severity, line, message, remediation) => {
    findings.push({ ruleId, provider: 'gitlab', severity, file: rel, line, message: scrubCiText(message), remediation });
  };

  const imageState = { inObj: false, col: -1 };
  let inVarsOrScript = false;
  let varsOrScriptCol = -1;
  let varsOrScriptKind = '';

  const jobs = [];
  let curJob = null;

  for (let i = 0; i < annotated.length; i += 1) {
    const row = annotated[i];
    if (row.inBlock) {
      if (inVarsOrScript) {
        const secretHit = detectHardcodedSecretOnLine(row.line);
        if (secretHit) {
          const detail = secretHit.kind === 'key' ? `for key '${secretHit.name}'` : `(${secretHit.name})`;
          pushFinding(
            'gl-hardcoded-secret',
            'critical',
            row.lineNum,
            `Hardcoded credential detected ${detail} in GitLab CI ${varsOrScriptKind}.`,
            'Store secrets in masked, protected GitLab CI/CD Variables instead of committing literal values.',
          );
        }
      }
      continue;
    }
    if (!row.trimmed || row.isComment) continue;

    if (inVarsOrScript && (row.indent < varsOrScriptCol || (row.indent === varsOrScriptCol && !(varsOrScriptKind !== 'variables' && row.trimmed.startsWith('-'))))) {
      inVarsOrScript = false;
      varsOrScriptCol = -1;
      varsOrScriptKind = '';
    }

    if (row.indent === 0 && row.key) {
      if (!GITLAB_GLOBAL_KEYS.has(row.key) && !row.key.startsWith('.')) {
        curJob = { name: row.key, startLine: row.lineNum, allowFailureLine: 0, hasDeployGuard: false };
        jobs.push(curJob);
      } else {
        curJob = null;
      }
    }

    checkImagePinRow(row, imageState, pushFinding, {
      ruleId: 'gl-unpinned-image',
      label: 'GitLab CI',
      remediation: 'Pin the image to an explicit version tag or @sha256 digest (e.g., python:3.12-slim).',
    });

    if (curJob && row.indent > 0) {
      if (row.key === 'allow_failure' && /^true$/i.test(unquoteYamlScalar(row.value))) {
        curJob.allowFailureLine = row.lineNum;
      }
      if (row.key === 'rules' || row.key === 'only' || row.key === 'environment') {
        curJob.hasDeployGuard = true;
      }
    }

    if (row.key === 'variables' || row.key === 'script' || row.key === 'before_script' || row.key === 'after_script') {
      const val = stripYamlInlineComment(row.value);
      if (val) {
        const secretHit = detectHardcodedSecretOnLine(val);
        if (secretHit) {
          const detail = secretHit.kind === 'key' ? `for key '${secretHit.name}'` : `(${secretHit.name})`;
          pushFinding(
            'gl-hardcoded-secret',
            'critical',
            row.lineNum,
            `Hardcoded credential detected ${detail} in GitLab CI ${row.key}.`,
            'Store secrets in masked, protected GitLab CI/CD Variables instead of committing literal values.',
          );
        }
      } else {
        inVarsOrScript = true;
        varsOrScriptCol = row.keyCol;
        varsOrScriptKind = row.key;
      }
      continue;
    }

    if (inVarsOrScript) {
      const candidate = row.trimmed.replace(/^-\s+/, '');
      const secretHit = detectHardcodedSecretOnLine(candidate);
      if (secretHit) {
        const detail = secretHit.kind === 'key' ? `for key '${secretHit.name}'` : `(${secretHit.name})`;
        pushFinding(
          'gl-hardcoded-secret',
          'critical',
          row.lineNum,
          `Hardcoded credential detected ${detail} in GitLab CI ${varsOrScriptKind}.`,
          'Store secrets in masked, protected GitLab CI/CD Variables instead of committing literal values.',
        );
      }
    }
  }

  for (const job of jobs) {
    if (job.allowFailureLine && /test|security|audit|lint|sast|scan|verify/i.test(job.name)) {
      pushFinding(
        'gl-allow-failure-on-gate',
        'high',
        job.allowFailureLine,
        `Gate job '${job.name}' sets allow_failure: true, allowing failures to bypass CI.`,
        'Remove allow_failure: true (or set allow_failure: false) on test, lint, and security gate jobs.',
      );
    }
    if (!job.hasDeployGuard && /deploy|release|publish|prod/i.test(job.name)) {
      pushFinding(
        'gl-unprotected-deploy-rules',
        'medium',
        job.startLine,
        `Deploy/release job '${job.name}' lacks rules:, only:, or environment: branch/tag guards.`,
        'Add explicit rules: (protected branch/tag conditions) and environment: to restrict deployment execution.',
      );
    }
  }
}

function parseDockerfileInstructions(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const instructions = [];
  let buf = '';
  let startLine = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!buf) {
      if (!trimmed || trimmed.startsWith('#')) continue;
      startLine = i + 1;
    } else if (trimmed.startsWith('#')) {
      continue;
    }
    if (/\\$/.test(trimmed)) {
      buf += `${trimmed.slice(0, -1)} `;
      continue;
    }
    buf += trimmed;
    const m = /^([A-Za-z]+)\s+([\s\S]*)$/.exec(buf.trim());
    if (m) instructions.push({ instr: m[1].toUpperCase(), args: m[2].trim(), line: startLine });
    buf = '';
    startLine = 0;
  }
  if (buf.trim()) {
    const m = /^([A-Za-z]+)\s+([\s\S]*)$/.exec(buf.trim());
    if (m) instructions.push({ instr: m[1].toUpperCase(), args: m[2].trim(), line: startLine });
  }
  return instructions;
}

function auditDockerfile(rel, raw, findings, warnings) {
  const instructions = parseDockerfileInstructions(raw);
  if (instructions.length === 0) {
    warnings.push(`malformed_dockerfile:${rel}`);
    return;
  }

  const pushFinding = (ruleId, severity, line, message, remediation) => {
    findings.push({ ruleId, provider: 'dockerfile', severity, file: rel, line, message: scrubCiText(message), remediation });
  };

  const stageAliases = new Set();
  let lastFromLine = 0;
  let finalStageUser = '';
  let finalStageUserLine = 0;

  for (const inst of instructions) {
    if (inst.instr === 'FROM') {
      lastFromLine = inst.line;
      finalStageUser = '';
      finalStageUserLine = 0;

      const cleaned = inst.args.replace(/(?:--[a-z0-9_-]+=\S+\s*)+/gi, '').trim();
      const fm = /^(\S+)(?:\s+AS\s+([A-Za-z0-9._-]+))?/i.exec(cleaned);
      if (fm) {
        const baseImg = fm[1];
        const alias = fm[2] ? fm[2].toLowerCase() : '';
        const lowerBase = baseImg.toLowerCase();
        if (lowerBase !== 'scratch' && !stageAliases.has(lowerBase) && !baseImg.includes('$')) {
          if (!isPinnedContainerImage(baseImg)) {
            pushFinding(
              'docker-unpinned-base',
              'high',
              inst.line,
              `Dockerfile base image '${baseImg}' is unpinned or uses ':latest'.`,
              'Pin FROM to an explicit version tag or @sha256 digest (e.g., node:20.18-alpine).',
            );
          }
        }
        if (alias) stageAliases.add(alias);
      }
    } else if (inst.instr === 'USER') {
      finalStageUser = inst.args.split(/\s+/)[0] || '';
      finalStageUserLine = inst.line;
    } else if (inst.instr === 'RUN') {
      const pipesRemoteShell = /\b(?:curl|wget)\b[^\r\n;]*\|\s*(?:env\s+)?(?:\/(?:usr\/)?(?:local\/)?bin\/)?(?:ba|da|z|k|a)?sh\b/i.test(inst.args);
      const hasChecksum = /\b(?:sha256sum|sha512sum|shasum|md5sum|gpg\s+--verify)\b/i.test(inst.args);
      if (pipesRemoteShell && !hasChecksum) {
        pushFinding(
          'docker-curl-pipe-shell',
          'critical',
          inst.line,
          'RUN instruction pipes remote curl/wget output directly into a shell without checksum verification.',
          'Download to a file, verify its SHA-256 checksum, then execute or install via an OS package manager.',
        );
      }
    } else if (inst.instr === 'ADD') {
      const cleaned = inst.args.replace(/(?:--[a-z0-9_-]+(?:=\S+)?\s*)+/gi, '').trim();
      if (/\bhttps?:\/\//i.test(cleaned)) {
        pushFinding(
          'docker-add-remote-url',
          'medium',
          inst.line,
          'ADD instruction fetches a remote HTTP(S) URL directly without checksum verification.',
          'Use COPY for local files, or fetch remote artifacts in RUN with SHA-256 checksum verification.',
        );
      }
    }
  }

  if (lastFromLine) {
    const userOnly = finalStageUser.split(':')[0].trim().toLowerCase();
    if (!userOnly || userOnly === 'root' || userOnly === '0') {
      pushFinding(
        'docker-missing-non-root-user',
        'medium',
        finalStageUserLine || lastFromLine,
        'Final Dockerfile stage runs as root (missing non-root USER instruction).',
        'Add a non-root USER instruction (e.g., USER node or USER 10001:10001) in the final build stage.',
      );
    }
  }
}

function classifySingleCiFile(absFile, raw = '') {
  const norm = toPosix(absFile);
  const base = path.basename(absFile);
  if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(norm)) return 'github_actions';
  if (/^bitbucket-pipelines\.ya?ml$/i.test(base)) return 'bitbucket';
  if (/^\.gitlab-ci\.ya?ml$/i.test(base)) return 'gitlab';
  if (DOCKERFILE_NAME_RE.test(base)) return 'dockerfile';
  if (/\.ya?ml$/i.test(base)) {
    if (/^\s*pipelines\s*:/m.test(raw)) return 'bitbucket';
    if (/^\s*["']?on["']?\s*:/m.test(raw) && /^\s*jobs\s*:/m.test(raw)) return 'github_actions';
    if (/^\s*(?:stages|before_script|script)\s*:/m.test(raw)) return 'gitlab';
    return 'github_actions';
  }
  return '';
}

export function runCiAudit(targetPath = process.cwd(), options = {}) {
  const emptySummary = () => ({ critical: 0, high: 0, medium: 0, low: 0, total: 0 });
  const fail = (error, root = '') => ({
    ok: false,
    exitCode: 2,
    root,
    filesScanned: 0,
    providers: [],
    summary: emptySummary(),
    findings: [],
    warnings: [],
    error,
  });

  if (!strArg(targetPath)) return fail('missing_target_path', '');
  const absTarget = path.resolve(targetPath);
  const leafSt = fs.lstatSync(absTarget, { throwIfNoEntry: false });
  if (!leafSt) return fail('target_not_found', absTarget);

  // Direct symlink escape protection
  if (leafSt.isSymbolicLink()) {
    const realTarget = safeRealpathAudit(absTarget);
    const realParent = safeRealpathAudit(path.dirname(absTarget));
    const optRootReal = strArg(options?.rootDir) ? safeRealpathAudit(path.resolve(options.rootDir)) : null;
    const escapesParent = !isInsideRealDir(realTarget, realParent);
    const escapesOptRoot = optRootReal ? !isInsideRealDir(realTarget, optRootReal) : false;
    if (!realTarget || escapesParent || escapesOptRoot) {
      return fail('symlink_escape', absTarget);
    }
  } else {
    const checkBase = strArg(options?.rootDir) ? path.resolve(options.rootDir) : process.cwd();
    const realBase = safeRealpathAudit(checkBase);
    const realTarget = safeRealpathAudit(absTarget);
    if (hasSymlinkSegment(checkBase, absTarget) && !isInsideRealDir(realTarget, realBase)) {
      return fail('symlink_escape', absTarget);
    }
  }

  const warnings = [];
  const targets = [];

  if (leafSt.isFile() || (leafSt.isSymbolicLink() && isFile(absTarget))) {
    const relFromCwd = toPosix(path.relative(process.cwd(), absTarget));
    const rel = relFromCwd && !relFromCwd.startsWith('../') && !path.isAbsolute(relFromCwd) ? relFromCwd : path.basename(absTarget);
    targets.push({ abs: absTarget, rel, provider: classifySingleCiFile(absTarget) });
  } else if (leafSt.isDirectory() || (leafSt.isSymbolicLink() && isDir(absTarget))) {
    const realRoot = safeRealpathAudit(absTarget);
    if (!realRoot) return fail('target_not_found', absTarget);

    const safeAddFile = (full, rel, provider) => {
      const st = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!st) return;
      if (st.isSymbolicLink() || hasSymlinkSegment(realRoot, full)) {
        warnings.push(`symlink_skipped:${rel}`);
        return;
      }
      if (!st.isFile()) return;
      const realFull = safeRealpathAudit(full);
      if (!isInsideRealDir(realFull, realRoot)) {
        warnings.push(`symlink_skipped:${rel}`);
        return;
      }
      targets.push({ abs: full, rel, provider });
    };

    // 1. .github/workflows/*.yml|yaml (dot-dir aware & symlink-safe)
    const ghDir = path.join(absTarget, '.github');
    const ghSt = fs.lstatSync(ghDir, { throwIfNoEntry: false });
    if (ghSt) {
      if (ghSt.isSymbolicLink()) {
        warnings.push('symlink_skipped:.github');
      } else if (ghSt.isDirectory()) {
        const wfDir = path.join(ghDir, 'workflows');
        const wfSt = fs.lstatSync(wfDir, { throwIfNoEntry: false });
        if (wfSt) {
          if (wfSt.isSymbolicLink()) {
            warnings.push('symlink_skipped:.github/workflows');
          } else if (wfSt.isDirectory()) {
            let entries = [];
            try { entries = fs.readdirSync(wfDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { /* fail open */ }
            for (const e of entries) {
              if (!WORKFLOW_FILE_RE.test(e.name)) continue;
              const rel = `.github/workflows/${e.name}`;
              const full = path.join(wfDir, e.name);
              if (e.isSymbolicLink()) { warnings.push(`symlink_skipped:${rel}`); continue; }
              if (e.isFile()) safeAddFile(full, rel, 'github_actions');
            }
          }
        }
      }
    }

    // 2. bitbucket-pipelines.yml & 3. .gitlab-ci.yml at repo root
    safeAddFile(path.join(absTarget, 'bitbucket-pipelines.yml'), 'bitbucket-pipelines.yml', 'bitbucket');
    safeAddFile(path.join(absTarget, '.gitlab-ci.yml'), '.gitlab-ci.yml', 'gitlab');

    // 4. Dockerfiles (depth <= 5, skip SKIP_SCAN_DIRS and hidden dirs, symlink-safe)
    const walkDocker = (dir, depth) => {
      if (depth > 5) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { /* fail open */ return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const rel = toPosix(path.relative(absTarget, full));
        if (e.isSymbolicLink()) {
          if (DOCKERFILE_NAME_RE.test(e.name)) warnings.push(`symlink_skipped:${rel}`);
          continue;
        }
        if (e.isDirectory()) {
          if (e.name.startsWith('.') || SKIP_SCAN_DIRS.has(e.name)) continue;
          if (depth < 5) walkDocker(full, depth + 1);
        } else if (e.isFile() && DOCKERFILE_NAME_RE.test(e.name)) {
          safeAddFile(full, rel, 'dockerfile');
        }
      }
    };
    walkDocker(absTarget, 0);
  } else {
    return fail('unsupported_target_type', absTarget);
  }

  const findings = [];
  const providersSet = new Set();
  let filesScanned = 0;

  for (const t of targets) {
    let st;
    try { st = fs.statSync(t.abs); } catch { /* fail open */ warnings.push(`unreadable_file:${t.rel}`); continue; }
    if (st.size > MAX_CI_AUDIT_FILE_BYTES) {
      warnings.push(`file_too_large:${t.rel}`);
      continue;
    }
    let raw = '';
    try { raw = readUtf8(t.abs); } catch { /* fail open */ warnings.push(`unreadable_file:${t.rel}`); continue; }
    const provider = t.provider || classifySingleCiFile(t.abs, raw);
    if (!provider) {
      warnings.push(`unsupported_file:${t.rel}`);
      continue;
    }
    filesScanned += 1;
    providersSet.add(provider);

    if (!raw.trim()) {
      warnings.push(`empty_file:${t.rel}`);
      continue;
    }

    try {
      if (provider === 'github_actions') auditGithubActionsFile(t.rel, raw, findings, warnings);
      else if (provider === 'bitbucket') auditBitbucketFile(t.rel, raw, findings, warnings);
      else if (provider === 'gitlab') auditGitlabFile(t.rel, raw, findings, warnings);
      else if (provider === 'dockerfile') auditDockerfile(t.rel, raw, findings, warnings);
    } catch { /* fail open: malformed file must never throw */
      warnings.push(`malformed_yaml:${t.rel}`);
    }
  }

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));
  const summary = emptySummary();
  for (const f of findings) {
    if (f.severity in summary) summary[f.severity] += 1;
    summary.total += 1;
  }
  const hasBlocking = summary.critical > 0 || summary.high > 0;
  return {
    ok: !hasBlocking,
    exitCode: hasBlocking ? 1 : 0,
    root: absTarget,
    filesScanned,
    providers: [...providersSet],
    summary,
    findings,
    warnings,
  };
}

const CI_TRIAGE_RULES = [
  {
    category: 'oom_137',
    re: /\bexit code[:\s]+137\b|\bSIGKILL\b|\bKilled\b|JavaScript heap out of memory|FATAL ERROR:\s*Reached heap limit|exceeded memory limit|\bOOMKilled\b/i,
    nextAction: 'Increase runner memory or Node heap (--max-old-space-size), check for unbounded test concurrency, and add job timeout/memory guards.',
  },
  {
    category: 'timeout',
    re: /operation was canceled|exceeded the maximum execution time|Job failed:\s*execution took longer than|build minutes limit|\bETIMEDOUT\b|\btimeout-minutes\b|timed out after \d+/i,
    nextAction: 'Profile the slowest CI step, split long test suites into parallel shards, and adjust timeout-minutes or max-time bounds.',
  },
  {
    category: 'auth_secret',
    re: /\b401\s+Unauthorized\b|\b403\s+Forbidden\b|Resource not accessible by integration|Bad credentials|Permission denied \(publickey\)|could not read Username|\bsecret\b[^\r\n]{0,40}\bnot set\b|authentication failed/i,
    nextAction: 'Verify CI secret names, OIDC/GITHUB_TOKEN permissions, SSH deploy keys, and protected branch secret availability.',
  },
  {
    category: 'dependency_install',
    re: /\bERESOLVE\b|npm ERR!|\bERR_PNPM_[A-Z0-9_]+\b|frozen-lockfile|lockfile is out of date|Could not find a version that satisfies|pip[^\r\n]*ResolutionImpossible|go:\s+[^\r\n]*\bmodule\b|cargo[^\r\n]*failed to select a version|ENOENT[^\r\n]*package-lock/i,
    nextAction: 'Verify lockfile synchronization locally, resolve dependency tree conflicts, and pin package manager versions.',
  },
  {
    category: 'lint_typecheck',
    re: /\beslint\b|\bprettier\b|\berror TS\d{4}:|tsc --noEmit|\bruff\b|\bflake8\b|\bmypy\b|\bgolangci-lint\b|\bclippy\b/i,
    nextAction: 'Run the linter or typechecker locally on the flagged files and fix the reported diagnostics before re-running CI.',
  },
  {
    category: 'build_compile',
    re: /\bSyntaxError\b|\bModuleNotFoundError\b|Cannot find module|\bwebpack\b|\bvite build\b|\besbuild\b|\b(?:gcc|clang|rustc)\b[^\r\n]*\berror\b|failed to solve\b/i,
    nextAction: 'Reproduce the build command locally in a clean workspace to resolve syntax, missing module, or Docker build errors.',
  },
  {
    category: 'test_failure',
    re: /(?:^|\s)FAIL\s+\S|\bAssertionError\b|^\s*Expected:|\bpytest\b[^\r\n]*(?:failed|error)|\bFAILED\s+tests\/|--- FAIL:|test result:\s*FAILED|^not ok \d+|Tests:[^\r\n]*\bfailed\b/im,
    nextAction: 'Reproduce the failing test suite locally, isolate deterministic vs flaky failures, and inspect assertion diffs.',
  },
  {
    category: 'infra_runner',
    re: /runner has received a shutdown signal|lost communication with the server|Unable to pull image|no space left on device|\b502 Bad Gateway\b|\b503 Service Unavailable\b|\bgitlab-runner\b[^\r\n]*\b(?:error|failed)\b/i,
    nextAction: 'Check runner disk space, container registry availability, and provider health; re-run only after confirming transient infra failure.',
  },
];

function detectCiLogProvider(cleanText) {
  if (/##\[(?:error|group|warning|endgroup)\]|^::(?:error|warning|group)(?:\s|,|::)|Error: Process completed with exit code \d+|\bRun actions\//m.test(cleanText)) {
    return 'github';
  }
  if (/section_start:\d+:|Running with gitlab-runner|ERROR: Job failed:\s*(?:exit code|execution took longer)|Using docker executor with image/m.test(cleanText)) {
    return 'gitlab';
  }
  if (/^\s*Build setup\b|atlassian\/pipelines|Container ['"][^'"]+['"] exceeded memory limit|^\s*Build teardown\b/m.test(cleanText)
    || (/^\+ .+/m.test(cleanText) && /(?:returned exit code|build minutes)/i.test(cleanText))) {
    return 'bitbucket';
  }
  return 'generic';
}

function buildCiFailureSig(category, rawExcerpt) {
  const scrubbed = scrubCiText(rawExcerpt);
  const norm = normalizeFailureSignature(scrubbed)
    .replace(/^##\[[a-z]+\]/i, '')
    .replace(/^::(?:error|warning)[^:]*::/i, '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\bpid[=:\s]*\d+\b/gi, '')
    .replace(/\[\d{3,}\]/g, '')
    .replace(/\(\d+,\d+\)/g, '')
    .replace(/:\d+(?::\d+)?\b/g, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|sec|secs|s|min|m)\b/gi, '')
    .toLowerCase();
  const slug = norm.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return `${category}:${slug || 'unclassified'}`;
}

function readTailUtf8(absFile, maxBytes) {
  const fd = fs.openSync(absFile, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const truncated = size > maxBytes;
    const toRead = truncated ? maxBytes : size;
    const offset = truncated ? size - maxBytes : 0;
    const buf = Buffer.alloc(toRead);
    const bytesRead = toRead > 0 ? fs.readSync(fd, buf, 0, toRead, offset) : 0;
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (truncated) {
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return { text, truncated };
  } finally {
    fs.closeSync(fd);
  }
}

function truncateTailUtf8(raw, maxBytes) {
  const text = String(raw || '');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  const buf = Buffer.from(text, 'utf8');
  return { text: buf.subarray(buf.length - maxBytes).toString('utf8'), truncated: true };
}

export function runCiTriage(inputSpec = '-', options = {}) {
  const providerOpt = String(options?.provider || 'auto').trim().toLowerCase();
  if (!VALID_CI_PROVIDERS.has(providerOpt)) {
    return { ok: false, exitCode: 2, error: `invalid_provider:${providerOpt}` };
  }

  let raw = '';
  let truncated = false;
  if (typeof options?.text === 'string') {
    ({ text: raw, truncated } = truncateTailUtf8(options.text, MAX_CI_TRIAGE_LOG_BYTES));
  } else if (!inputSpec || inputSpec === '-') {
    ({ text: raw, truncated } = truncateTailUtf8(readStdin(), MAX_CI_TRIAGE_LOG_BYTES));
  } else {
    const absFile = path.resolve(String(inputSpec));
    const st = fs.lstatSync(absFile, { throwIfNoEntry: false });
    if (!st) return { ok: false, exitCode: 2, error: 'log_file_not_found' };
    if (st.isSymbolicLink()) return { ok: false, exitCode: 2, error: 'symlink_not_allowed' };
    if (!st.isFile()) return { ok: false, exitCode: 2, error: 'log_path_not_file' };
    try {
      const r = readTailUtf8(absFile, MAX_CI_TRIAGE_LOG_BYTES);
      raw = r.text;
      truncated = r.truncated;
    } catch { /* fail open: unreadable file */
      return { ok: false, exitCode: 2, error: 'log_file_unreadable' };
    }
  }

  const clean = stripUtf8Bom(raw).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  if (!clean.trim()) {
    return {
      ok: true,
      exitCode: 0,
      provider: providerOpt === 'auto' ? 'generic' : providerOpt,
      root_category: 'unknown',
      confidence: 'low',
      exit_code: null,
      failed_jobs: [],
      error_annotations: [],
      failure_sig: 'unknown:empty-log',
      next_action: 'Log input was empty; verify log capture or fetch the full failed step log from the CI provider.',
      linesScanned: 0,
      truncated,
      warnings: ['empty_log'],
    };
  }

  const lines = clean.split('\n');
  const provider = providerOpt === 'auto' ? detectCiLogProvider(clean) : providerOpt;

  let rootCategory = 'unknown';
  let nextAction = 'Inspect the final failing command output in the full CI log, reproduce locally with verbose output, and narrow down the first non-zero step.';
  let matchedLine = '';
  for (const rule of CI_TRIAGE_RULES) {
    const hit = lines.find((l) => rule.re.test(l));
    if (hit) {
      rootCategory = rule.category;
      nextAction = rule.nextAction;
      matchedLine = hit;
      break;
    }
  }

  // Extract exit_code (preserve 137 on OOM even if trailing npm ERR! code 1 appears)
  let exitCode = null;
  let saw137 = false;
  const exitPatterns = [
    /Process completed with exit code (\d+)/i,
    /Job failed:\s*exit code\s*(\d+)/i,
    /returned exit code (\d+)/i,
    /\bexit code[:\s]+(\d+)\b/i,
    /\bexited with (?:code|status)\s+(\d+)\b/i,
  ];
  for (const line of lines) {
    for (const re of exitPatterns) {
      const m = re.exec(line);
      if (m) {
        const code = Number(m[1]);
        if (Number.isInteger(code)) {
          if (code === 137) saw137 = true;
          if (code !== 0 || exitCode === null) exitCode = code;
        }
      }
    }
  }
  if (rootCategory === 'oom_137' && saw137) exitCode = 137;

  // Extract failed_jobs and error_annotations (all scrubbed with scrubCiText)
  const failedJobsSet = new Set();
  const annotations = [];
  const seenAnnotations = new Set();
  let activeGroup = '';
  let activeSection = '';

  const pushAnnotation = (file, lineNum, message) => {
    const cleanFile = scrubCiText(file || '');
    const cleanMsg = scrubCiText(message || '').trim();
    if (!cleanMsg) return;
    const key = `${cleanFile}:${lineNum ?? ''}:${cleanMsg}`;
    if (seenAnnotations.has(key) || annotations.length >= 25) return;
    seenAnnotations.add(key);
    annotations.push({ file: cleanFile, line: Number.isInteger(lineNum) ? lineNum : null, message: cleanMsg });
  };

  for (const line of lines) {
    const gm = /^##\[group\](.+)$/.exec(line.trim());
    if (gm) { activeGroup = gm[1].trim(); continue; }
    if (/^##\[endgroup\]/.test(line.trim())) { activeGroup = ''; continue; }

    const secM = /section_start:\d+:([A-Za-z0-9_.-]+)/.exec(line);
    if (secM) { activeSection = secM[1]; }

    const ghCmd = /^::error\s+([^:]+)::(.+)$/.exec(line.trim());
    if (ghCmd) {
      const meta = ghCmd[1];
      const fM = /\bfile=([^,]+)/.exec(meta);
      const lM = /\bline=(\d+)/.exec(meta);
      pushAnnotation(fM ? fM[1].trim() : '', lM ? Number(lM[1]) : null, ghCmd[2]);
      if (activeGroup) failedJobsSet.add(scrubCiText(activeGroup));
      continue;
    }

    const ghErr = /^##\[error\](.+)$/.exec(line.trim());
    if (ghErr) {
      pushAnnotation('', null, ghErr[1]);
      if (activeGroup) failedJobsSet.add(scrubCiText(activeGroup));
      continue;
    }

    const tsErr = /^([^\s:(]+\.[A-Za-z0-9]+)\((\d+),\d+\):\s*error\s+(TS\d+:.*)$/.exec(line.trim());
    if (tsErr) {
      pushAnnotation(tsErr[1], Number(tsErr[2]), tsErr[3]);
      continue;
    }

    const compErr = /^([^\s:]+\.[A-Za-z0-9]+):(\d+)(?::\d+)?:\s*(?:error|fatal error):\s*(.+)$/i.exec(line.trim());
    if (compErr) {
      pushAnnotation(compErr[1], Number(compErr[2]), compErr[3]);
      continue;
    }

    if (/ERROR:\s*Job failed:/i.test(line) && activeSection) {
      failedJobsSet.add(scrubCiText(activeSection));
    }
    const bbCont = /Container ['"]([^'"]+)['"] exceeded memory limit/i.exec(line);
    if (bbCont) failedJobsSet.add(scrubCiText(`container:${bbCont[1]}`));
    const jobFail = /\bJob ['"]([^'"]+)['"] failed/i.exec(line);
    if (jobFail) failedJobsSet.add(scrubCiText(jobFail[1]));
    const testFail = /^(?:FAIL|FAILED)\s+([^\s:]+)/.exec(line.trim());
    if (testFail) failedJobsSet.add(scrubCiText(testFail[1]));
  }

  if (annotations.length === 0 && matchedLine) {
    pushAnnotation('', null, matchedLine);
  }

  const sigSource = matchedLine || annotations[0]?.message || lines.find((l) => l.trim()) || '';
  const failureSig = buildCiFailureSig(rootCategory, sigSource);
  const confidence = rootCategory === 'unknown' ? 'low' : ((annotations.length > 0 || exitCode !== null) ? 'high' : 'medium');

  return {
    ok: true,
    exitCode: 0,
    provider,
    root_category: rootCategory,
    confidence,
    exit_code: exitCode,
    failed_jobs: [...failedJobsSet].slice(0, 20),
    error_annotations: annotations,
    failure_sig: failureSig,
    next_action: nextAction,
    linesScanned: lines.length,
    truncated,
    warnings: [],
  };
}

function parseCiTriageArgs(rawArgs = []) {
  let provider = 'auto';
  let json = false;
  let help = false;
  let endOfFlags = false;
  const positional = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = String(rawArgs[i] ?? '');
    if (!endOfFlags && a === '--') { endOfFlags = true; continue; }
    if (!endOfFlags && (a === '--help' || a === '-h')) { help = true; continue; }
    if (!endOfFlags && a === '--json') { json = true; continue; }
    if (!endOfFlags && a === '-') { positional.push('-'); continue; }
    if (!endOfFlags && a === '--provider') {
      if (i + 1 >= rawArgs.length || String(rawArgs[i + 1] ?? '').startsWith('-')) {
        return { ok: false, help, error: 'missing_flag_value:--provider' };
      }
      provider = String(rawArgs[++i]).trim().toLowerCase();
      if (!VALID_CI_PROVIDERS.has(provider)) return { ok: false, help, error: `invalid_provider:${provider}` };
      continue;
    }
    if (!endOfFlags && a.startsWith('--provider=')) {
      provider = a.slice(11).trim().toLowerCase();
      if (!provider) return { ok: false, help, error: 'missing_flag_value:--provider' };
      if (!VALID_CI_PROVIDERS.has(provider)) return { ok: false, help, error: `invalid_provider:${provider}` };
      continue;
    }
    if (!endOfFlags && a.startsWith('-')) return { ok: false, help, error: `unknown_flag:${a}` };
    positional.push(a);
  }
  if (positional.length > 1) return { ok: false, help, error: `unexpected_argument:${positional[1]}` };
  return { ok: true, help, provider, json, inputSpec: positional[0] || '-' };
}

function auditUsageText(event) {
  const usage = {
    'docs-drift': 'Usage: sh hooks/run.sh docs-drift [rootDir] [-C <dir>] [--git-staleness] [--json]',
    'coverage-map': 'Usage: sh hooks/run.sh coverage-map [rootDir] [-C <dir>] [--json]',
    'dep-license-diff': 'Usage: sh hooks/run.sh dep-license-diff [rootDir] [--base <ref>] [--json]',
    'mcp-audit': 'Usage: sh hooks/run.sh mcp-audit [rootDir] [-C <dir>] [--json]',
    'tmpdir-audit': 'Usage: sh hooks/run.sh tmpdir-audit [targetDir] [-C <dir>] [--json]',
    'ci-audit': 'Usage: sh hooks/run.sh ci-audit [path] [-C <dir>] [--json]',
    'ci-triage': 'Usage: sh hooks/run.sh ci-triage [logFile | -] [--provider auto|github|bitbucket|gitlab|generic] [--json]',
  };
  return usage[event] || `Usage: sh hooks/run.sh ${event} [rootDir] [--json]`;
}

export async function runAuditCli(event, rawArgs = []) {
  if (event === 'ci-triage') {
    const parsedTriage = parseCiTriageArgs(rawArgs);
    if (parsedTriage.help) {
      process.stdout.write(`${auditUsageText(event)}\n`);
      return 0;
    }
    const res = parsedTriage.ok
      ? runCiTriage(parsedTriage.inputSpec, { provider: parsedTriage.provider })
      : { ok: false, exitCode: 2, error: parsedTriage.error };
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return Number.isInteger(res.exitCode) ? res.exitCode : (res.ok ? 0 : 1);
  }

  const parsed = parseAuditArgs(rawArgs);
  if (parsed.help) {
    process.stdout.write(`${auditUsageText(event)}\n`);
    return 0;
  }
  let res;
  if (!parsed.ok) res = { ok: false, exitCode: 2, error: parsed.error };
  else if (event === 'docs-drift') res = runDocsDrift(parsed.rootDir, { gitStaleness: parsed.gitStaleness });
  else if (event === 'coverage-map') res = runCoverageMap(parsed.rootDir);
  else if (event === 'dep-license-diff') res = runDepLicenseDiff(parsed.rootDir, { baseRef: parsed.baseRef });
  else if (event === 'mcp-audit') res = runMcpAudit(parsed.rootDir);
  else if (event === 'tmpdir-audit') res = auditTmpdirTrust(parsed.rootArgExplicit ? parsed.rootDir : '');
  else if (event === 'ci-audit') {
    const target = parsed.explicitDir && parsed.positional?.[0]
      ? path.resolve(parsed.explicitDir, parsed.positional[0])
      : parsed.rootDir;
    res = runCiAudit(target, parsed.explicitDir ? { rootDir: parsed.explicitDir } : {});
  } else res = { ok: false, exitCode: 2, error: `unknown_audit_event:${event}` };

  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  return Number.isInteger(res.exitCode) ? res.exitCode : (res.ok ? 0 : 1);
}
