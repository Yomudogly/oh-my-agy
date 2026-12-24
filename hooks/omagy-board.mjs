// Shared git-tracked project board runtime (omagy_board/*.md), CLI runner, and HUD offload helpers.
// Zero external npm dependencies (Node.js >= 18 built-in modules only).
// Acyclic DAG invariant: loads omagy-hook.mjs & omagy-host.mjs (never statically imported by omagy-hook.mjs).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalizePath,
  redactSecrets,
  stripUtf8Bom,
} from './omagy-hook.mjs';
import {
  blankFencedLines,
  verifyDirChainSafe,
  writeFileAtomicWithMode,
} from './omagy-host.mjs';

export const BOARD_STATUSES = Object.freeze(['idea', 'todo', 'in-progress', 'blocked', 'done', 'archived']);
export const BOARD_KINDS = Object.freeze(['note', 'idea', 'bug-report', 'task']);
export const BOARD_PRIORITIES = Object.freeze(['low', 'medium', 'high', 'critical']);
export const BOARD_FILENAME_RE = /^[0-9]{8}-[a-f0-9]{6,8}-[a-z0-9-]{1,64}\.md$/;
export const BOARD_ID_RE = /^b-[0-9]{8}-[a-f0-9]{6,8}$/;
export const MAX_BOARD_NOTE_BYTES = 128 * 1024;

const STATUS_SET = new Set(BOARD_STATUSES);
const KIND_SET = new Set(BOARD_KINDS);
const PRIORITY_SET = new Set(BOARD_PRIORITIES);
const MAX_TITLE_CHARS = 200;
const MAX_AUTHOR_CHARS = 64;
const MAX_ASSIGNEE_CHARS = 64;
const MAX_TAGS = 20;
const MAX_TAG_CHARS = 40;
const MAX_PREVIEW_CHARS = 420;
const MAX_PREVIEW_LINES = 8;
const MAX_BOARD_CACHE_ENTRIES = 256;
const FORBIDDEN_SCALAR_RE = /[\r\n\0]/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function sameCanonicalPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function uriToFsPath(uriOrPath) {
  const raw = String(uriOrPath || '').trim();
  if (!raw || raw.includes('\0')) return '';
  if (raw.startsWith('file://')) {
    try { return fileURLToPath(raw); } catch { /* fail open: malformed file URI */ return ''; }
  }
  return path.isAbsolute(raw) ? raw : '';
}

function emptyCounts() {
  return {
    total: 0,
    active: 0,
    archived: 0,
    byStatus: {
      idea: 0,
      todo: 0,
      'in-progress': 0,
      blocked: 0,
      done: 0,
      archived: 0,
    },
    byKind: {
      note: 0,
      idea: 0,
      'bug-report': 0,
      task: 0,
    },
  };
}

function formatUtcIso(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function makeBodyPreview(body, maxChars = MAX_PREVIEW_CHARS) {
  const safe = redactSecrets(String(body || ''))
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!safe) return '';
  const allLines = safe.split('\n');
  let out = '';
  let truncated = false;
  for (let i = 0; i < allLines.length; i += 1) {
    if (i >= MAX_PREVIEW_LINES) { truncated = true; break; }
    const next = out ? `${out}\n${allLines[i]}` : allLines[i];
    if (next.length > maxChars) {
      if (!out) {
        const cut = allLines[i].slice(0, maxChars);
        const sp = cut.lastIndexOf(' ');
        out = (sp > Math.floor(maxChars * 0.6) ? cut.slice(0, sp) : cut).trimEnd();
      }
      truncated = true;
      break;
    }
    out = next;
  }
  const fenceCount = (out.match(/^```/gm) || []).length;
  if (fenceCount % 2 === 1) {
    out = `${out}\n\`\`\``;
  }
  if (truncated && !out.endsWith('```') && !out.endsWith('\u2026')) {
    out = `${out}\u2026`;
  }
  return out;
}

// ---------- Strict round-trip YAML frontmatter parser & serializer ----------

function unescapeYamlDoubleQuoted(inner) {
  let out = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= inner.length) return { ok: false };
    const next = inner[i + 1];
    i += 1;
    switch (next) {
      case '"': out += '"'; break;
      case '\\': out += '\\'; break;
      case '/': out += '/'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case '0': out += '\0'; break;
      case ' ': out += ' '; break;
      case 'x': {
        const hex = inner.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return { ok: false };
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        break;
      }
      case 'u': {
        const hex = inner.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { ok: false };
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return { ok: true, value: out };
}

function scanDoubleQuoted(str, startIdx) {
  let i = startIdx + 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\') {
      if (i + 1 >= str.length) return { ok: false };
      i += 2;
      continue;
    }
    if (ch === '"') {
      const slice = str.slice(startIdx, i + 1);
      try {
        return { ok: true, value: JSON.parse(slice), nextIdx: i + 1 };
      } catch {
        const dec = unescapeYamlDoubleQuoted(str.slice(startIdx + 1, i));
        if (!dec.ok) return { ok: false };
        return { ok: true, value: dec.value, nextIdx: i + 1 };
      }
    }
    i += 1;
  }
  return { ok: false };
}

function scanSingleQuoted(str, startIdx) {
  let i = startIdx + 1;
  let out = '';
  while (i < str.length) {
    const ch = str[i];
    if (ch === "'") {
      if (str[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return { ok: true, value: out, nextIdx: i + 1 };
    }
    out += ch;
    i += 1;
  }
  return { ok: false };
}

function isValidTrailingYaml(rest) {
  const trimmed = rest.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function stripBareInlineComment(val) {
  for (let i = 0; i < val.length; i += 1) {
    if (val[i] === '#' && i > 0 && /\s/.test(val[i - 1])) {
      return val.slice(0, i).trim();
    }
  }
  return val.trim();
}

function parseYamlFlowArray(str) {
  let i = 1; // skip '['
  const items = [];
  const skipWs = () => { while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i += 1; };
  skipWs();
  if (i < str.length && str[i] === ']') {
    if (!isValidTrailingYaml(str.slice(i + 1))) return { ok: false };
    return { ok: true, value: items };
  }
  while (i < str.length) {
    skipWs();
    if (i >= str.length) return { ok: false };
    let parsedItem;
    if (str[i] === '"') {
      const dq = scanDoubleQuoted(str, i);
      if (!dq.ok) return { ok: false };
      parsedItem = dq.value;
      i = dq.nextIdx;
    } else if (str[i] === "'") {
      const sq = scanSingleQuoted(str, i);
      if (!sq.ok) return { ok: false };
      parsedItem = sq.value;
      i = sq.nextIdx;
    } else {
      const start = i;
      while (i < str.length && str[i] !== ',' && str[i] !== ']') i += 1;
      parsedItem = str.slice(start, i).trim();
    }
    items.push(parsedItem);
    skipWs();
    if (i >= str.length) return { ok: false };
    if (str[i] === ',') {
      i += 1;
      skipWs();
      if (i < str.length && str[i] === ']') {
        if (!isValidTrailingYaml(str.slice(i + 1))) return { ok: false };
        return { ok: true, value: items };
      }
      continue;
    }
    if (str[i] === ']') {
      if (!isValidTrailingYaml(str.slice(i + 1))) return { ok: false };
      return { ok: true, value: items };
    }
    return { ok: false };
  }
  return { ok: false };
}

function parseYamlValue(rawVal) {
  const trimmedStart = String(rawVal ?? '').replace(/^[ \t]+/, '');
  if (!trimmedStart) return { ok: true, value: '', empty: true };
  if (trimmedStart[0] === '"') {
    const dq = scanDoubleQuoted(trimmedStart, 0);
    if (!dq.ok || !isValidTrailingYaml(trimmedStart.slice(dq.nextIdx))) return { ok: false };
    return { ok: true, value: dq.value };
  }
  if (trimmedStart[0] === "'") {
    const sq = scanSingleQuoted(trimmedStart, 0);
    if (!sq.ok || !isValidTrailingYaml(trimmedStart.slice(sq.nextIdx))) return { ok: false };
    return { ok: true, value: sq.value };
  }
  if (trimmedStart[0] === '[') {
    return parseYamlFlowArray(trimmedStart);
  }
  return { ok: true, value: stripBareInlineComment(trimmedStart) };
}

export function parseBoardFrontmatter(raw) {
  const normalized = stripUtf8Bom(String(raw ?? '')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length < 2 || lines[0].trimEnd() !== '---') {
    return { ok: false, error: 'missing_frontmatter', meta: {}, body: normalized };
  }

  let closeLineIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === '---') {
      closeLineIdx = i;
      break;
    }
  }
  if (closeLineIdx === -1) {
    return { ok: false, error: 'unterminated_frontmatter', meta: {}, body: normalized };
  }

  const fmLines = lines.slice(1, closeLineIdx);
  const bodyLines = lines.slice(closeLineIdx + 1);
  let afterClose = bodyLines.join('\n');
  if (bodyLines.length > 0 && bodyLines[0] === '' && !(bodyLines.length === 1 && bodyLines[0] === '')) {
    afterClose = bodyLines.slice(1).join('\n');
  }

  const meta = Object.create(null);
  let activeBlockListKey = '';
  for (let i = 0; i < fmLines.length; i += 1) {
    const line = fmLines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const listMatch = /^\s*-\s+(.*)$/.exec(line);
    if (listMatch && activeBlockListKey) {
      const elem = parseYamlValue(listMatch[1]);
      if (!elem.ok || Array.isArray(elem.value)) {
        return { ok: false, error: 'invalid_frontmatter_syntax', line: i + 2, meta: {}, body: afterClose };
      }
      if (!Array.isArray(meta[activeBlockListKey])) meta[activeBlockListKey] = [];
      meta[activeBlockListKey].push(String(elem.value));
      continue;
    }
    activeBlockListKey = '';
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/.exec(line);
    if (!kv) {
      return { ok: false, error: 'invalid_frontmatter_syntax', line: i + 2, meta: {}, body: afterClose };
    }
    const key = kv[1];
    const parsed = parseYamlValue(kv[2]);
    if (!parsed.ok) {
      return { ok: false, error: 'invalid_frontmatter_syntax', line: i + 2, field: key, meta: {}, body: afterClose };
    }
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    if (parsed.empty) {
      meta[key] = key === 'tags' ? [] : '';
      activeBlockListKey = key;
    } else {
      meta[key] = parsed.value;
    }
  }

  return {
    ok: true,
    meta,
    body: afterClose,
    rawFrontmatter: fmLines.join('\n'),
  };
}

function invalidField(field, message) {
  return { ok: false, status: 400, error: 'invalid_field', field, message };
}

function validateBoardMeta(meta) {
  if (!isPlainObject(meta)) return invalidField('meta', 'Metadata must be an object');
  if (typeof meta.id !== 'string' || !BOARD_ID_RE.test(meta.id)) {
    return invalidField('id', 'Invalid board note ID');
  }
  if (typeof meta.title !== 'string' || FORBIDDEN_SCALAR_RE.test(meta.title) || meta.title.trim().length === 0 || meta.title.length > MAX_TITLE_CHARS) {
    return invalidField('title', `Title must be a single-line string of 1..${MAX_TITLE_CHARS} chars without newlines`);
  }
  if (typeof meta.status !== 'string' || !STATUS_SET.has(meta.status)) {
    return invalidField('status', `Status must be one of: ${BOARD_STATUSES.join(', ')}`);
  }
  if (typeof meta.kind !== 'string' || !KIND_SET.has(meta.kind)) {
    return invalidField('kind', `Kind must be one of: ${BOARD_KINDS.join(', ')}`);
  }
  const priority = (meta.priority === undefined || meta.priority === null || meta.priority === '')
    ? 'medium'
    : meta.priority;
  if (typeof priority !== 'string' || !PRIORITY_SET.has(priority)) {
    return invalidField('priority', `Priority must be one of: ${BOARD_PRIORITIES.join(', ')}`);
  }
  const rawTags = (meta.tags === undefined || meta.tags === null) ? [] : meta.tags;
  if (!Array.isArray(rawTags) || rawTags.length > MAX_TAGS) {
    return invalidField('tags', `Tags must be an array of at most ${MAX_TAGS} items`);
  }
  const tags = [];
  for (let i = 0; i < rawTags.length; i += 1) {
    const t = rawTags[i];
    if (typeof t !== 'string' || FORBIDDEN_SCALAR_RE.test(t) || t.trim().length === 0 || t.length > MAX_TAG_CHARS) {
      return invalidField('tags', `Each tag must be a single-line string of 1..${MAX_TAG_CHARS} chars without newlines`);
    }
    tags.push(t);
  }
  const author = (meta.author === undefined || meta.author === null) ? '' : meta.author;
  if (typeof author !== 'string' || FORBIDDEN_SCALAR_RE.test(author) || author.length > MAX_AUTHOR_CHARS) {
    return invalidField('author', `Author must be a single-line string of at most ${MAX_AUTHOR_CHARS} chars without newlines`);
  }
  const assignee = (meta.assignee === undefined || meta.assignee === null) ? '' : meta.assignee;
  if (typeof assignee !== 'string' || FORBIDDEN_SCALAR_RE.test(assignee) || assignee.length > MAX_ASSIGNEE_CHARS) {
    return invalidField('assignee', `Assignee must be a single-line string of at most ${MAX_ASSIGNEE_CHARS} chars without newlines`);
  }
  if (typeof meta.created !== 'string' || FORBIDDEN_SCALAR_RE.test(meta.created) || !meta.created.trim() || !Number.isFinite(Date.parse(meta.created))) {
    return invalidField('created', 'Created must be a valid ISO-8601 timestamp');
  }
  if (typeof meta.updated !== 'string' || FORBIDDEN_SCALAR_RE.test(meta.updated) || !meta.updated.trim() || !Number.isFinite(Date.parse(meta.updated))) {
    return invalidField('updated', 'Updated must be a valid ISO-8601 timestamp');
  }
  return {
    ok: true,
    meta: {
      id: meta.id,
      title: meta.title,
      status: meta.status,
      kind: meta.kind,
      priority,
      tags,
      author,
      assignee,
      created: meta.created,
      updated: meta.updated,
    },
  };
}

export function serializeBoardNote(meta, body = '') {
  const checked = validateBoardMeta(meta);
  if (!checked.ok) return checked;
  const rawBody = (body === undefined || body === null) ? '' : body;
  if (typeof rawBody !== 'string' || rawBody.includes('\0')) {
    return invalidField('body', 'Body must be a UTF-8 string without NUL bytes');
  }
  const normalizedBody = rawBody.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const m = checked.meta;
  const q = (v) => JSON.stringify(String(v));
  const headerLines = [
    '---',
    `id: ${q(m.id)}`,
    `title: ${q(m.title)}`,
    `status: ${q(m.status)}`,
    `kind: ${q(m.kind)}`,
    `priority: ${q(m.priority)}`,
    `tags: [${m.tags.map((t) => q(t)).join(', ')}]`,
    `author: ${q(m.author)}`,
    `assignee: ${q(m.assignee)}`,
    `created: ${q(m.created)}`,
    `updated: ${q(m.updated)}`,
    '---',
  ];
  const header = headerLines.join('\n');
  const content = normalizedBody.length > 0 ? `${header}\n\n${normalizedBody}` : `${header}\n`;
  return { ok: true, content, meta: m, body: normalizedBody };
}

// ---------- Collision-free IDs & hashing ----------

export function hashNoteContent(rawUtf8) {
  return crypto.createHash('sha256').update(Buffer.from(String(rawUtf8 ?? ''), 'utf8')).digest('hex');
}

function slugifyBoardTitle(title) {
  const ascii = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return ascii || 'note';
}

export function generateBoardNoteId(title, boardDir = '', nowDate = new Date()) {
  let targetDir = '';
  let dateObj = nowDate;
  if (boardDir instanceof Date) {
    dateObj = boardDir;
    targetDir = '';
  } else if (typeof boardDir === 'string') {
    targetDir = boardDir;
  }
  const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  const slug = slugifyBoardTitle(title);

  let existingNames = null;
  if (targetDir) {
    try {
      existingNames = new Set(fs.readdirSync(targetDir));
    } catch { /* fail open: board dir may not exist yet */
      existingNames = null;
    }
  }
  const hasCollision = (hex, file) => {
    if (!targetDir) return false;
    if (existingNames) {
      if (existingNames.has(file)) return true;
      const prefix = `${ymd}-${hex}-`;
      for (const name of existingNames) {
        if (name.startsWith(prefix)) return true;
      }
      return false;
    }
    return fs.existsSync(path.join(targetDir, file));
  };

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const hex = crypto.randomBytes(3).toString('hex');
    const id = `b-${ymd}-${hex}`;
    const file = `${ymd}-${hex}-${slug}.md`;
    if (!hasCollision(hex, file)) {
      return { id, file, slug, date: ymd };
    }
  }
  // Fallback to 8 hex chars (still valid under BOARD_ID_RE & BOARD_FILENAME_RE)
  const hex8 = crypto.randomBytes(4).toString('hex');
  return {
    id: `b-${ymd}-${hex8}`,
    file: `${ymd}-${hex8}-${slug}.md`,
    slug,
    date: ymd,
  };
}

// ---------- Filesystem & note loading helpers ----------

function resolveBoardDirSafe(workspaceRoot) {
  const canonRoot = canonicalizePath(workspaceRoot || process.cwd());
  const boardDir = path.join(canonRoot, 'omagy_board');
  let st;
  try {
    st = fs.lstatSync(boardDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, blocked: false, boardDir, root: canonRoot };
    }
    return { exists: false, blocked: true, error: `lstat_failed:${err?.code || 'error'}`, boardDir, root: canonRoot };
  }
  if (st.isSymbolicLink()) {
    return { exists: false, blocked: true, error: 'symlink_blocked', boardDir, root: canonRoot };
  }
  if (!st.isDirectory()) {
    return { exists: false, blocked: true, error: 'not_directory', boardDir, root: canonRoot };
  }
  return { exists: true, blocked: false, boardDir, root: canonRoot };
}

function readRegularBoardFile(filePath) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, reason: 'not_found' };
    return { ok: false, reason: 'lstat_failed' };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_blocked' };
  if (!st.isFile()) return { ok: false, reason: 'not_file' };
  if (st.size > MAX_BOARD_NOTE_BYTES) return { ok: false, reason: 'file_too_large', size: st.size };
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch {
    return { ok: false, reason: 'read_failed' };
  }
  if (buf.length > MAX_BOARD_NOTE_BYTES) return { ok: false, reason: 'file_too_large', size: buf.length };
  const raw = buf.toString('utf8');
  return {
    ok: true,
    raw,
    fileHash: hashNoteContent(raw),
    size: buf.length,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    ino: st.ino,
  };
}

function normalizeLoadedNote(entry, parsed, fileHash, { redact = true } = {}) {
  const checked = validateBoardMeta(parsed.meta);
  if (!checked.ok) return null;
  const m = checked.meta;
  const red = (s) => (redact ? redactSecrets(s) : s);
  const body = red(parsed.body);
  return {
    id: m.id,
    file: entry,
    title: red(m.title),
    status: m.status,
    kind: m.kind,
    priority: m.priority,
    tags: m.tags.map((t) => red(t)),
    author: red(m.author),
    assignee: red(m.assignee),
    created: m.created,
    updated: m.updated,
    body,
    bodyPreview: makeBodyPreview(parsed.body),
    fileHash,
  };
}

function stripBodyFromNote(note) {
  return {
    id: note.id,
    file: note.file,
    title: note.title,
    status: note.status,
    kind: note.kind,
    priority: note.priority,
    tags: note.tags,
    author: note.author,
    assignee: note.assignee,
    created: note.created,
    updated: note.updated,
    bodyPreview: note.bodyPreview,
    fileHash: note.fileHash,
  };
}

function sortBoardNotes(a, b) {
  return String(b.updated || '').localeCompare(String(a.updated || ''))
    || String(b.created || '').localeCompare(String(a.created || ''))
    || String(a.id || '').localeCompare(String(b.id || ''));
}

function matchesBoardFilters(note, opts = {}) {
  const includeArchived = Boolean(opts.includeArchived) || opts.status === 'archived';
  if (!includeArchived && note.status === 'archived') return false;
  if (opts.status && note.status !== opts.status) return false;
  if (opts.kind && note.kind !== opts.kind) return false;
  if (opts.priority && note.priority !== opts.priority) return false;
  if (opts.tag) {
    const want = String(opts.tag).trim().toLowerCase();
    if (!note.tags.some((t) => t.toLowerCase() === want)) return false;
  }
  if (opts.author) {
    const want = String(opts.author).trim().toLowerCase();
    if (String(note.author || '').trim().toLowerCase() !== want) return false;
  }
  if (opts.assignee) {
    const want = String(opts.assignee).trim().toLowerCase();
    if (String(note.assignee || '').trim().toLowerCase() !== want) return false;
  }
  return true;
}

function scanValidBoardNotes(boardDir, { redact = true, cache = null } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(boardDir).sort();
  } catch {
    return { notes: [], counts: emptyCounts(), totalScanned: 0 };
  }
  const counts = emptyCounts();
  const notes = [];
  let totalScanned = 0;

  for (const entry of entries) {
    if (!entry.endsWith('.md')) continue;
    if (entry.toLowerCase() === 'index.md') continue;
    const fullPath = path.join(boardDir, entry);

    let loaded = null;
    if (cache instanceof Map) {
      let st;
      try { st = fs.lstatSync(fullPath); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_BOARD_NOTE_BYTES) continue;
      const hit = cache.get(fullPath);
      if (
        hit
        && hit.mtimeMs === st.mtimeMs
        && hit.ctimeMs === st.ctimeMs
        && hit.ino === st.ino
        && hit.size === st.size
        && hit.redact === redact
      ) {
        loaded = hit.note;
      } else {
        const readRes = readRegularBoardFile(fullPath);
        if (!readRes.ok) continue;
        const parsed = parseBoardFrontmatter(readRes.raw);
        loaded = parsed.ok ? normalizeLoadedNote(entry, parsed, readRes.fileHash, { redact }) : null;
        if (cache.size >= MAX_BOARD_CACHE_ENTRIES) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(fullPath, {
          mtimeMs: readRes.mtimeMs,
          ctimeMs: readRes.ctimeMs,
          ino: readRes.ino,
          size: readRes.size,
          redact,
          note: loaded,
        });
      }
    } else {
      const readRes = readRegularBoardFile(fullPath);
      if (!readRes.ok) continue;
      const parsed = parseBoardFrontmatter(readRes.raw);
      if (parsed.ok) loaded = normalizeLoadedNote(entry, parsed, readRes.fileHash, { redact });
    }

    if (!loaded) continue;
    totalScanned += 1;
    counts.total += 1;
    if (loaded.status === 'archived') counts.archived += 1;
    else counts.active += 1;
    if (Object.prototype.hasOwnProperty.call(counts.byStatus, loaded.status)) {
      counts.byStatus[loaded.status] += 1;
    }
    if (Object.prototype.hasOwnProperty.call(counts.byKind, loaded.kind)) {
      counts.byKind[loaded.kind] += 1;
    }
    notes.push(loaded);
  }

  return { notes, counts, totalScanned };
}

function findNoteFileById(boardDir, id) {
  let entries;
  try {
    entries = fs.readdirSync(boardDir).sort();
  } catch {
    return { ok: false, status: 404, error: 'note_not_found' };
  }
  const idPrefix = `${id.slice(2)}-`;
  const prefixed = [];
  const others = [];
  for (const entry of entries) {
    if (!entry.endsWith('.md') || entry.toLowerCase() === 'index.md') continue;
    if (entry.startsWith(idPrefix)) prefixed.push(entry);
    else others.push(entry);
  }
  for (const entry of prefixed) {
    const fullPath = path.join(boardDir, entry);
    const readRes = readRegularBoardFile(fullPath);
    if (!readRes.ok) {
      if (readRes.reason === 'symlink_blocked') return { ok: false, status: 403, error: 'symlink_blocked' };
      if (readRes.reason === 'file_too_large') return { ok: false, status: 413, error: 'note_too_large' };
      continue;
    }
    const parsed = parseBoardFrontmatter(readRes.raw);
    if (parsed.ok && parsed.meta.id === id) {
      return { ok: true, file: entry, filePath: fullPath, readRes, parsed };
    }
  }
  for (const entry of others) {
    const fullPath = path.join(boardDir, entry);
    const readRes = readRegularBoardFile(fullPath);
    if (!readRes.ok) continue;
    const parsed = parseBoardFrontmatter(readRes.raw);
    if (parsed.ok && parsed.meta.id === id) {
      return { ok: true, file: entry, filePath: fullPath, readRes, parsed };
    }
  }
  return { ok: false, status: 404, error: 'note_not_found' };
}

// ---------- Read / List / Query / Lint ----------

export function listBoardNotes(workspaceRoot, opts = {}) {
  const info = resolveBoardDirSafe(workspaceRoot);
  if (info.blocked) {
    return { ok: false, status: 403, error: info.error, exists: false, boardDir: info.boardDir, notes: [], counts: emptyCounts() };
  }
  if (!info.exists) {
    return { ok: true, exists: false, boardDir: info.boardDir, notes: [], counts: emptyCounts() };
  }
  const redact = opts.redact !== false;
  const { notes, counts } = scanValidBoardNotes(info.boardDir, { redact, cache: opts.cache || null });
  const filtered = notes
    .filter((n) => matchesBoardFilters(n, opts))
    .sort(sortBoardNotes)
    .map(stripBodyFromNote);
  return {
    ok: true,
    exists: true,
    boardDir: info.boardDir,
    notes: filtered,
    counts,
  };
}

export function readBoardNote(workspaceRoot, idOrFile, opts = {}) {
  const key = typeof idOrFile === 'string' ? idOrFile.trim() : '';
  if (!key || key.includes('\0') || key.includes('/') || key.includes('\\')) {
    return { ok: false, status: 400, error: 'invalid_id' };
  }
  const isId = BOARD_ID_RE.test(key);
  const isFile = !isId && BOARD_FILENAME_RE.test(key);
  if (!isId && !isFile) {
    return { ok: false, status: 400, error: 'invalid_id' };
  }
  const info = resolveBoardDirSafe(workspaceRoot);
  if (info.blocked) return { ok: false, status: 403, error: info.error };
  if (!info.exists) return { ok: false, status: 404, error: 'note_not_found' };

  let found;
  if (isFile) {
    const fullPath = path.join(info.boardDir, key);
    const readRes = readRegularBoardFile(fullPath);
    if (!readRes.ok) {
      if (readRes.reason === 'not_found') return { ok: false, status: 404, error: 'note_not_found' };
      if (readRes.reason === 'symlink_blocked') return { ok: false, status: 403, error: 'symlink_blocked' };
      if (readRes.reason === 'file_too_large') return { ok: false, status: 413, error: 'note_too_large' };
      return { ok: false, status: 403, error: readRes.reason };
    }
    const parsed = parseBoardFrontmatter(readRes.raw);
    if (!parsed.ok) return { ok: false, status: 422, error: 'invalid_frontmatter' };
    found = { file: key, readRes, parsed };
  } else {
    const res = findNoteFileById(info.boardDir, key);
    if (!res.ok) return res;
    found = res;
  }

  const note = normalizeLoadedNote(found.file, found.parsed, found.readRes.fileHash, { redact: opts.redact !== false });
  if (!note) return { ok: false, status: 422, error: 'invalid_frontmatter' };
  return { ok: true, status: 200, note };
}

function tokenizeBoardText(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  let m;
  const asciiRe = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
  while ((m = asciiRe.exec(s)) !== null) {
    out.push(m[0]);
    if (m[0].includes('-')) {
      for (const part of m[0].split('-')) {
        if (part) out.push(part);
      }
    }
  }
  // CJK Hiragana/Katakana/Unified Ideographs + Korean Hangul syllables
  const cjkHangulRe = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g;
  while ((m = cjkHangulRe.exec(s)) !== null) {
    const chars = [...m[0]];
    if (chars.length === 1) {
      out.push(chars[0]);
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        out.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return out;
}

function extractQuerySnippet(body, qTokens) {
  const lines = String(body || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  if (qTokens.length > 0) {
    for (const line of lines) {
      const lineTokens = new Set(tokenizeBoardText(line));
      if (qTokens.some((qt) => lineTokens.has(qt))) {
        return redactSecrets(line).slice(0, 160);
      }
    }
  }
  const firstProse = lines.find((l) => !l.startsWith('#')) || lines[0];
  return redactSecrets(firstProse).slice(0, 160);
}

export function queryBoardNotes(workspaceRoot, query = '', opts = {}) {
  const rawQ = typeof query === 'string' ? query.trim() : '';
  const info = resolveBoardDirSafe(workspaceRoot);
  if (info.blocked) {
    return {
      ok: false,
      status: 403,
      error: info.error,
      exists: false,
      boardDir: info.boardDir,
      query: rawQ,
      totalScanned: 0,
      totalMatches: 0,
      results: [],
    };
  }
  if (!info.exists) {
    return {
      ok: true,
      exists: false,
      boardDir: info.boardDir,
      query: rawQ,
      totalScanned: 0,
      totalMatches: 0,
      results: [],
    };
  }

  const limitRaw = Number(opts.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 100) : 50;
  const { notes, totalScanned } = scanValidBoardNotes(info.boardDir, { redact: true });
  const qTokens = rawQ ? [...new Set(tokenizeBoardText(rawQ))] : [];

  const matched = [];
  for (const note of notes) {
    if (!matchesBoardFilters(note, opts)) continue;
    let score = 0;
    if (rawQ) {
      if (!qTokens.length) continue;
      const tagSet = new Set(note.tags.flatMap((t) => [t.toLowerCase(), ...tokenizeBoardText(t)]));
      const titleSet = new Set([
        ...tokenizeBoardText(note.title),
        note.id.toLowerCase(),
        ...(note.assignee ? [note.assignee.toLowerCase(), ...tokenizeBoardText(note.assignee)] : []),
      ]);
      const bodySet = new Set(tokenizeBoardText(note.body));
      for (const qt of qTokens) {
        score += (tagSet.has(qt) ? 3 : 0) + (titleSet.has(qt) ? 2 : 0) + (bodySet.has(qt) ? 1 : 0);
      }
      if (score <= 0) continue;
    }
    matched.push({
      id: note.id,
      file: note.file,
      title: note.title,
      status: note.status,
      kind: note.kind,
      priority: note.priority,
      tags: note.tags,
      author: note.author,
      assignee: note.assignee,
      created: note.created,
      updated: note.updated,
      score,
      snippet: extractQuerySnippet(note.body, qTokens),
    });
  }

  matched.sort((a, b) => (
    b.score - a.score
    || String(b.updated || '').localeCompare(String(a.updated || ''))
    || String(a.id || '').localeCompare(String(b.id || ''))
  ));

  return {
    ok: true,
    exists: true,
    boardDir: info.boardDir,
    query: rawQ,
    totalScanned,
    totalMatches: matched.length,
    results: matched.slice(0, limit),
  };
}

function collectWikiSlugsSafe(rootDir) {
  const wikiDir = path.join(rootDir, 'omagy_wiki');
  let st;
  try { st = fs.lstatSync(wikiDir); } catch { return null; }
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  const slugs = new Set();
  const walk = (cur, relPrefix, depth) => {
    if (depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(cur); } catch { return; }
    for (const name of entries) {
      const full = path.join(cur, name);
      let est;
      try { est = fs.lstatSync(full); } catch { continue; }
      if (est.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (est.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (est.isFile() && name.endsWith('.md')) {
        slugs.add(name.slice(0, -3));
        slugs.add(rel.slice(0, -3));
      }
    }
  };
  walk(wikiDir, '', 0);
  return slugs;
}

export function lintBoardNotes(workspaceRoot) {
  const info = resolveBoardDirSafe(workspaceRoot);
  if (info.blocked) {
    return {
      ok: false,
      exitCode: 1,
      exists: false,
      boardDir: info.boardDir,
      totalNotes: 0,
      errors: [{ code: info.error, file: 'omagy_board', message: `omagy_board blocked: ${info.error}` }],
      warnings: [],
    };
  }
  if (!info.exists) {
    return {
      ok: true,
      exitCode: 0,
      exists: false,
      boardDir: info.boardDir,
      totalNotes: 0,
      errors: [],
      warnings: [],
    };
  }

  const errors = [];
  const warnings = [];
  const seenIds = new Map();
  const wikiSlugs = collectWikiSlugsSafe(info.root);
  let totalNotes = 0;

  let entries = [];
  try {
    entries = fs.readdirSync(info.boardDir).sort();
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      exists: true,
      boardDir: info.boardDir,
      totalNotes: 0,
      errors: [{ code: 'read_dir_failed', file: 'omagy_board', message: err instanceof Error ? err.message : String(err) }],
      warnings: [],
    };
  }

  for (const entry of entries) {
    const fullPath = path.join(info.boardDir, entry);
    let st;
    try {
      st = fs.lstatSync(fullPath);
    } catch {
      errors.push({ code: 'lstat_failed', file: entry, message: `Unable to stat ${entry}` });
      continue;
    }
    if (entry.toLowerCase() === 'index.md') {
      errors.push({ code: 'forbidden_index_md', file: entry, message: 'omagy_board/index.md must not be committed (board index is runtime-only to prevent Git merge conflicts)' });
      continue;
    }
    if (st.isSymbolicLink()) {
      errors.push({ code: 'symlink_blocked', file: entry, message: `Symlink entry is not allowed in omagy_board/: ${entry}` });
      continue;
    }
    if (st.isDirectory()) {
      warnings.push({ code: 'nested_directory', file: entry, message: `omagy_board/ should stay flat; unexpected subdirectory: ${entry}` });
      continue;
    }
    if (!st.isFile() || !entry.endsWith('.md')) {
      if (entry !== '.gitkeep') {
        warnings.push({ code: 'unexpected_entry', file: entry, message: `Non-markdown file in omagy_board/: ${entry}` });
      }
      continue;
    }

    totalNotes += 1;
    if (!BOARD_FILENAME_RE.test(entry)) {
      warnings.push({ code: 'nonstandard_filename', file: entry, message: `Filename does not match YYYYMMDD-6hex-slug.md: ${entry}` });
    }
    if (st.size > MAX_BOARD_NOTE_BYTES) {
      errors.push({ code: 'file_too_large', file: entry, size: st.size, message: `Board note exceeds ${MAX_BOARD_NOTE_BYTES} bytes (${st.size} bytes)` });
      continue;
    }

    let raw;
    try {
      raw = fs.readFileSync(fullPath, 'utf8');
    } catch {
      errors.push({ code: 'read_failed', file: entry, message: `Unable to read ${entry}` });
      continue;
    }

    if (redactSecrets(raw) !== raw) {
      errors.push({ code: 'secret_detected', file: entry, message: `Potential secret detected in ${entry}` });
    }

    const parsed = parseBoardFrontmatter(raw);
    if (!parsed.ok) {
      errors.push({ code: parsed.error || 'invalid_frontmatter', file: entry, message: `Invalid or missing YAML frontmatter in ${entry}` });
      continue;
    }

    const m = parsed.meta;
    if (typeof m.id !== 'string' || !BOARD_ID_RE.test(m.id)) {
      errors.push({ code: 'invalid_id', file: entry, message: `Missing or invalid id in ${entry}` });
    } else if (seenIds.has(m.id)) {
      errors.push({ code: 'duplicate_id', file: entry, id: m.id, firstFile: seenIds.get(m.id), message: `Duplicate board note id ${m.id} (also in ${seenIds.get(m.id)})` });
    } else {
      seenIds.set(m.id, entry);
    }

    if (typeof m.title !== 'string' || FORBIDDEN_SCALAR_RE.test(m.title) || !m.title.trim() || m.title.length > MAX_TITLE_CHARS) {
      errors.push({ code: 'invalid_title', file: entry, message: `Missing or invalid title in ${entry}` });
    }
    if (typeof m.status !== 'string' || !STATUS_SET.has(m.status)) {
      errors.push({ code: 'invalid_status', file: entry, status: m.status, message: `Unknown status in ${entry}` });
    }
    if (typeof m.kind !== 'string' || !KIND_SET.has(m.kind)) {
      errors.push({ code: 'invalid_kind', file: entry, kind: m.kind, message: `Unknown kind in ${entry}` });
    }
    if (m.priority !== undefined && m.priority !== '' && (typeof m.priority !== 'string' || !PRIORITY_SET.has(m.priority))) {
      errors.push({ code: 'invalid_priority', file: entry, priority: m.priority, message: `Unknown priority in ${entry}` });
    }
    if (m.tags !== undefined && (!Array.isArray(m.tags) || m.tags.length > MAX_TAGS || m.tags.some((t) => typeof t !== 'string' || FORBIDDEN_SCALAR_RE.test(t) || !t.trim() || t.length > MAX_TAG_CHARS))) {
      errors.push({ code: 'invalid_tags', file: entry, message: `Invalid tags array in ${entry}` });
    }
    if (m.author !== undefined && (typeof m.author !== 'string' || FORBIDDEN_SCALAR_RE.test(m.author) || m.author.length > MAX_AUTHOR_CHARS)) {
      errors.push({ code: 'invalid_author', file: entry, message: `Invalid author in ${entry}` });
    }
    if (m.assignee !== undefined && (typeof m.assignee !== 'string' || FORBIDDEN_SCALAR_RE.test(m.assignee) || m.assignee.length > MAX_ASSIGNEE_CHARS)) {
      errors.push({ code: 'invalid_assignee', file: entry, message: `Invalid assignee in ${entry}` });
    }
    if (typeof m.created !== 'string' || !Number.isFinite(Date.parse(m.created))) {
      errors.push({ code: 'invalid_created', file: entry, message: `Missing or invalid created timestamp in ${entry}` });
    }
    if (typeof m.updated !== 'string' || !Number.isFinite(Date.parse(m.updated))) {
      errors.push({ code: 'invalid_updated', file: entry, message: `Missing or invalid updated timestamp in ${entry}` });
    }

    if (wikiSlugs) {
      const proseLines = blankFencedLines(parsed.body);
      for (let i = 0; i < proseLines.length; i += 1) {
        const line = proseLines[i];
        if (!line.trim()) continue;
        const noCode = line.replace(/`+[^`]*`+/g, (s) => ' '.repeat(s.length));
        const wlRe = /\[\[([^\]|#\r\n]+)(?:[|#][^\]]*)?\]\]/g;
        let wm;
        while ((wm = wlRe.exec(noCode)) !== null) {
          const slug = wm[1].trim().replace(/\.md$/i, '');
          if (!slug || /[<>]/.test(slug)) continue;
          if (!wikiSlugs.has(slug) && !wikiSlugs.has(path.basename(slug))) {
            warnings.push({
              code: 'dangling_wiki_ref',
              file: entry,
              target: slug,
              line: i + 1,
              message: `Dangling [[${slug}]] reference in ${entry} (no matching page in omagy_wiki/)`,
            });
          }
        }
      }
    }
  }

  const ok = errors.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    exists: true,
    boardDir: info.boardDir,
    totalNotes,
    errors,
    warnings,
  };
}

// ---------- Pre-write secret gate & atomic mutations ----------

function detectSecretsInNote(meta, body, serialized) {
  const fields = [];
  if (typeof meta.title === 'string' && redactSecrets(meta.title) !== meta.title) fields.push('title');
  if (typeof meta.author === 'string' && meta.author && redactSecrets(meta.author) !== meta.author) fields.push('author');
  if (typeof meta.assignee === 'string' && meta.assignee && redactSecrets(meta.assignee) !== meta.assignee) fields.push('assignee');
  if (Array.isArray(meta.tags) && meta.tags.some((t) => redactSecrets(t) !== t)) fields.push('tags');
  if (typeof body === 'string' && body && redactSecrets(body) !== body) fields.push('body');
  if (fields.length === 0 && typeof serialized === 'string' && redactSecrets(serialized) !== serialized) {
    fields.push('content');
  }
  return fields;
}

export function createBoardNote(workspaceRoot, input = {}, opts = {}) {
  if (!isPlainObject(input)) {
    return invalidField('input', 'Board note payload must be an object');
  }
  const canonRoot = canonicalizePath(workspaceRoot || process.cwd());
  try {
    if (!fs.statSync(canonRoot).isDirectory()) {
      return { ok: false, status: 400, error: 'invalid_workspace' };
    }
  } catch {
    return { ok: false, status: 400, error: 'invalid_workspace' };
  }

  const dirPrecheck = verifyDirChainSafe(canonRoot, ['omagy_board'], { createMissing: false });
  if (!dirPrecheck.ok) {
    return {
      ok: false,
      status: 403,
      error: dirPrecheck.error.startsWith('symlink_blocked') ? 'symlink_blocked' : dirPrecheck.error,
    };
  }

  const nowDate = opts.now instanceof Date ? opts.now : new Date();
  const nowIso = formatUtcIso(nowDate);
  const kind = (input.kind === undefined || input.kind === null || input.kind === '') ? 'note' : input.kind;
  const status = (input.status === undefined || input.status === null || input.status === '')
    ? (kind === 'idea' ? 'idea' : 'todo')
    : input.status;
  const priority = (input.priority === undefined || input.priority === null || input.priority === '')
    ? 'medium'
    : input.priority;
  const tags = (input.tags === undefined || input.tags === null) ? [] : input.tags;
  const author = (input.author === undefined || input.author === null) ? '' : input.author;
  const assignee = (input.assignee === undefined || input.assignee === null) ? '' : input.assignee;
  const body = (input.body === undefined || input.body === null) ? '' : input.body;

  // Validate title early before generating filename slug
  if (typeof input.title !== 'string' || FORBIDDEN_SCALAR_RE.test(input.title) || input.title.trim().length === 0 || input.title.length > MAX_TITLE_CHARS) {
    return invalidField('title', `Title must be a single-line string of 1..${MAX_TITLE_CHARS} chars without newlines`);
  }

  const generated = generateBoardNoteId(input.title, dirPrecheck.missing ? '' : dirPrecheck.path, nowDate);
  const meta = {
    id: generated.id,
    title: input.title,
    status,
    kind,
    priority,
    tags,
    author,
    assignee,
    created: nowIso,
    updated: nowIso,
  };

  const ser = serializeBoardNote(meta, body);
  if (!ser.ok) return ser;

  if (Buffer.byteLength(ser.content, 'utf8') > MAX_BOARD_NOTE_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }

  const secretFields = detectSecretsInNote(ser.meta, ser.body, ser.content);
  if (secretFields.length > 0) {
    return { ok: false, status: 422, error: 'secret_detected', fields: secretFields };
  }

  const dirReady = verifyDirChainSafe(canonRoot, ['omagy_board'], { createMissing: true });
  if (!dirReady.ok) {
    return {
      ok: false,
      status: 403,
      error: dirReady.error.startsWith('symlink_blocked') ? 'symlink_blocked' : dirReady.error,
    };
  }

  let file = generated.file;
  let finalMeta = ser.meta;
  let finalContent = ser.content;
  let filePath = path.join(dirReady.path, file);
  if (fs.existsSync(filePath)) {
    const retry = generateBoardNoteId(input.title, dirReady.path, nowDate);
    file = retry.file;
    finalMeta = { ...ser.meta, id: retry.id };
    const reSer = serializeBoardNote(finalMeta, ser.body);
    if (!reSer.ok) return reSer;
    finalContent = reSer.content;
    filePath = path.join(dirReady.path, file);
  }

  try {
    writeFileAtomicWithMode(filePath, finalContent, { defaultMode: 0o644 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('refusing_symlink_overwrite:')) {
      return { ok: false, status: 403, error: 'symlink_blocked' };
    }
    return { ok: false, status: 500, error: 'write_failed', message: redactSecrets(msg) };
  }

  const fileHash = hashNoteContent(finalContent);
  return {
    ok: true,
    status: 201,
    note: {
      ...finalMeta,
      file,
      body: ser.body,
      bodyPreview: makeBodyPreview(ser.body),
      fileHash,
    },
  };
}

export function updateBoardNote(workspaceRoot, id, patch, opts = {}) {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!BOARD_ID_RE.test(cleanId)) {
    return { ok: false, status: 400, error: 'invalid_id' };
  }
  if (!isPlainObject(patch)) {
    return invalidField('patch', 'Patch must be an object');
  }

  const canonRoot = canonicalizePath(workspaceRoot || process.cwd());
  const dirCheck = verifyDirChainSafe(canonRoot, ['omagy_board'], { createMissing: false });
  if (!dirCheck.ok) {
    return {
      ok: false,
      status: 403,
      error: dirCheck.error.startsWith('symlink_blocked') ? 'symlink_blocked' : dirCheck.error,
    };
  }
  if (dirCheck.missing) {
    return { ok: false, status: 404, error: 'note_not_found' };
  }

  const found = findNoteFileById(dirCheck.path, cleanId);
  if (!found.ok) return found;

  const currentHash = found.readRes.fileHash;
  const expectedHash = opts.expectedHash !== undefined ? opts.expectedHash : undefined;
  if (opts.requireExpectedHash && (typeof expectedHash !== 'string' || !expectedHash.trim())) {
    return invalidField('expectedHash', 'expectedHash is required for optimistic concurrency');
  }
  if (expectedHash !== undefined && expectedHash !== null && expectedHash !== '') {
    if (String(expectedHash).trim() !== currentHash) {
      return {
        ok: false,
        status: 409,
        error: 'conflict',
        currentHash,
        currentUpdated: String(found.parsed.meta.updated || ''),
      };
    }
  }

  const existing = found.parsed.meta;
  const nowIso = formatUtcIso(opts.now instanceof Date ? opts.now : new Date());
  const created = String(existing.created || nowIso);
  const updated = nowIso >= created ? nowIso : created;

  let nextBody = found.parsed.body;
  if (patch.body !== undefined) {
    nextBody = patch.body;
  } else if (patch.append !== undefined) {
    if (typeof patch.append !== 'string' || patch.append.includes('\0')) {
      return invalidField('append', 'Append text must be a valid UTF-8 string');
    }
    const normAppend = patch.append.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    nextBody = found.parsed.body ? `${found.parsed.body}\n\n${normAppend}` : normAppend;
  }

  const mergedMeta = {
    id: existing.id,
    title: patch.title !== undefined ? patch.title : existing.title,
    status: patch.status !== undefined ? patch.status : existing.status,
    kind: patch.kind !== undefined ? patch.kind : existing.kind,
    priority: patch.priority !== undefined ? patch.priority : (existing.priority || 'medium'),
    tags: patch.tags !== undefined ? patch.tags : (Array.isArray(existing.tags) ? existing.tags : []),
    author: patch.author !== undefined ? patch.author : (existing.author ?? ''),
    assignee: patch.assignee !== undefined ? patch.assignee : (existing.assignee ?? ''),
    created,
    updated,
  };

  const ser = serializeBoardNote(mergedMeta, nextBody);
  if (!ser.ok) return ser;

  if (Buffer.byteLength(ser.content, 'utf8') > MAX_BOARD_NOTE_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }

  const secretFields = detectSecretsInNote(ser.meta, ser.body, ser.content);
  if (secretFields.length > 0) {
    return { ok: false, status: 422, error: 'secret_detected', fields: secretFields };
  }

  try {
    writeFileAtomicWithMode(found.filePath, ser.content, { defaultMode: 0o644 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('refusing_symlink_overwrite:')) {
      return { ok: false, status: 403, error: 'symlink_blocked' };
    }
    return { ok: false, status: 500, error: 'write_failed', message: redactSecrets(msg) };
  }

  const newHash = hashNoteContent(ser.content);
  return {
    ok: true,
    status: 200,
    note: {
      ...ser.meta,
      file: found.file,
      body: ser.body,
      bodyPreview: makeBodyPreview(ser.body),
      fileHash: newHash,
    },
  };
}

export function archiveBoardNote(workspaceRoot, id, opts = {}) {
  return updateBoardNote(workspaceRoot, id, { status: 'archived' }, opts);
}

export function deleteBoardNote(workspaceRoot, id, opts = {}) {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!BOARD_ID_RE.test(cleanId)) {
    return { ok: false, status: 400, error: 'invalid_id' };
  }
  const info = resolveBoardDirSafe(workspaceRoot);
  if (info.blocked) {
    return { ok: false, status: 403, error: info.error };
  }
  const dirCheck = verifyDirChainSafe(info.root, ['omagy_board'], { createMissing: false });
  if (!dirCheck.ok) {
    return {
      ok: false,
      status: 403,
      error: dirCheck.error.startsWith('symlink_blocked') ? 'symlink_blocked' : dirCheck.error,
    };
  }
  if (!info.exists || dirCheck.missing) {
    return { ok: false, status: 404, error: 'note_not_found' };
  }

  const found = findNoteFileById(dirCheck.path, cleanId);
  if (!found.ok) return found;

  let st;
  try {
    st = fs.lstatSync(found.filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, status: 404, error: 'note_not_found' };
    return { ok: false, status: 403, error: 'lstat_failed' };
  }
  if (st.isSymbolicLink()) return { ok: false, status: 403, error: 'symlink_blocked' };
  if (!st.isFile()) return { ok: false, status: 403, error: 'not_file' };
  const canonBoardDir = canonicalizePath(dirCheck.path);
  const canonFilePath = canonicalizePath(found.filePath);
  if (!sameCanonicalPath(canonicalizePath(path.dirname(canonFilePath)), canonBoardDir)) {
    return { ok: false, status: 403, error: 'symlink_blocked' };
  }

  const currentHash = found.readRes.fileHash;
  const expectedHash = opts.expectedHash !== undefined ? opts.expectedHash : undefined;
  if (opts.requireExpectedHash && (typeof expectedHash !== 'string' || !expectedHash.trim())) {
    return invalidField('expectedHash', 'expectedHash is required for optimistic concurrency');
  }
  if (expectedHash !== undefined && expectedHash !== null && expectedHash !== '') {
    if (String(expectedHash).trim() !== currentHash) {
      return {
        ok: false,
        status: 409,
        error: 'conflict',
        currentHash,
        currentUpdated: String(found.parsed.meta.updated || ''),
      };
    }
  }

  try {
    fs.unlinkSync(found.filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, status: 404, error: 'note_not_found' };
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 500, error: 'delete_failed', message: redactSecrets(msg) };
  }
  return { ok: true, status: 200, deleted: true, id: cleanId, file: found.file };
}

// ---------- Up-front HUD offload helpers ----------

export function buildBoardSnapshotSection(primaryRoot, boardNoteCache = null) {
  if (!primaryRoot || typeof primaryRoot !== 'string') {
    return {
      exists: false,
      counts: emptyCounts(),
      archivedCount: 0,
      notes: [],
      archivedNotes: [],
    };
  }
  const info = resolveBoardDirSafe(primaryRoot);
  if (info.blocked || !info.exists) {
    return {
      exists: false,
      counts: emptyCounts(),
      archivedCount: 0,
      notes: [],
      archivedNotes: [],
    };
  }
  const cache = boardNoteCache instanceof Map ? boardNoteCache : null;
  const { notes, counts } = scanValidBoardNotes(info.boardDir, { redact: true, cache });
  const activeNotes = notes
    .filter((n) => n.status !== 'archived')
    .sort(sortBoardNotes)
    .map(stripBodyFromNote);
  const archivedNotes = notes
    .filter((n) => n.status === 'archived')
    .sort(sortBoardNotes)
    .map(stripBodyFromNote);
  return {
    exists: true,
    counts,
    archivedCount: counts.archived,
    notes: activeNotes,
    archivedNotes,
  };
}

function resolveVettedBoardWorkspace(rawRequested, opts = {}) {
  const rawVetted = Array.isArray(opts.vettedRoots) ? opts.vettedRoots : [];
  const vettedCanons = [];
  for (const r of rawVetted) {
    const fsPath = uriToFsPath(r) || (typeof r === 'string' && path.isAbsolute(r.trim()) ? r.trim() : '');
    if (!fsPath || fsPath.includes('\0')) continue;
    const canon = canonicalizePath(fsPath);
    if (!vettedCanons.some((v) => sameCanonicalPath(v, canon))) {
      vettedCanons.push(canon);
    }
  }
  if (vettedCanons.length === 0) {
    return { ok: false, status: 403, error: 'forbidden_workspace' };
  }

  const reqStr = typeof rawRequested === 'string' ? rawRequested.trim() : '';
  if (reqStr) {
    if (reqStr.includes('\0')) return { ok: false, status: 403, error: 'forbidden_workspace' };
    const fsTarget = uriToFsPath(reqStr);
    if (!fsTarget) return { ok: false, status: 403, error: 'forbidden_workspace' };
    const targetCanon = canonicalizePath(fsTarget);
    const matched = vettedCanons.find((v) => sameCanonicalPath(v, targetCanon));
    if (!matched) return { ok: false, status: 403, error: 'forbidden_workspace' };
    return { ok: true, workspaceRoot: matched };
  }

  if (typeof opts.defaultWorkspace === 'string' && opts.defaultWorkspace.trim()) {
    const defFs = uriToFsPath(opts.defaultWorkspace);
    if (defFs) {
      const defCanon = canonicalizePath(defFs);
      const matched = vettedCanons.find((v) => sameCanonicalPath(v, defCanon));
      if (matched) return { ok: true, workspaceRoot: matched };
    }
  }
  return { ok: true, workspaceRoot: vettedCanons[0] };
}

export function handleBoardHttpAction(method, reqUrl, payload = {}, opts = {}) {
  const verb = String(method || '').toUpperCase();
  let urlObj = null;
  if (reqUrl instanceof URL) {
    urlObj = reqUrl;
  } else if (typeof reqUrl === 'string' && reqUrl) {
    try { urlObj = new URL(reqUrl, 'http://127.0.0.1'); } catch { urlObj = null; }
  }

  if (verb === 'GET') {
    const wsRes = resolveVettedBoardWorkspace(urlObj?.searchParams?.get('workspace') || '', opts);
    if (!wsRes.ok) return wsRes;
    const id = String(urlObj?.searchParams?.get('id') || '').trim();
    if (!BOARD_ID_RE.test(id)) {
      return { ok: false, status: 400, error: 'invalid_id' };
    }
    return readBoardNote(wsRes.workspaceRoot, id, { redact: true });
  }

  if (verb === 'POST') {
    if (!isPlainObject(payload)) {
      return { ok: false, status: 400, error: 'invalid_payload' };
    }
    const rawWs = typeof payload.workspace === 'string'
      ? payload.workspace
      : (urlObj?.searchParams?.get('workspace') || '');
    const wsRes = resolveVettedBoardWorkspace(rawWs, opts);
    if (!wsRes.ok) return wsRes;

    const action = typeof payload.action === 'string' ? payload.action.trim().toLowerCase() : '';
    if (action === 'create') {
      const res = createBoardNote(wsRes.workspaceRoot, {
        title: payload.title,
        kind: payload.kind,
        status: payload.status,
        priority: payload.priority,
        tags: payload.tags,
        author: payload.author,
        assignee: payload.assignee,
        body: payload.body,
      });
      if (!res.ok) return res;
      return { ok: true, status: 201, action: 'create', note: stripBodyFromNote(res.note) };
    }

    if (action === 'update' || action === 'move') {
      const id = typeof payload.id === 'string' ? payload.id.trim() : '';
      if (!BOARD_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid_id' };
      const expectedHash = typeof payload.expectedHash === 'string' ? payload.expectedHash.trim() : '';
      if (!expectedHash) return invalidField('expectedHash', 'expectedHash is required');
      let patchObj = payload.patch;
      if (action === 'move' && patchObj === undefined && typeof payload.status === 'string') {
        patchObj = { status: payload.status };
      }
      if (!isPlainObject(patchObj)) {
        return invalidField('patch', 'patch object is required');
      }
      const res = updateBoardNote(wsRes.workspaceRoot, id, patchObj, {
        expectedHash,
        requireExpectedHash: true,
      });
      if (!res.ok) return res;
      return { ok: true, status: 200, action, note: stripBodyFromNote(res.note) };
    }

    if (action === 'archive') {
      const id = typeof payload.id === 'string' ? payload.id.trim() : '';
      if (!BOARD_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid_id' };
      const expectedHash = typeof payload.expectedHash === 'string' ? payload.expectedHash.trim() : '';
      if (!expectedHash) return invalidField('expectedHash', 'expectedHash is required');
      if (payload.patch !== undefined && !isPlainObject(payload.patch)) {
        return invalidField('patch', 'patch must be an object when provided');
      }
      const res = isPlainObject(payload.patch)
        ? updateBoardNote(wsRes.workspaceRoot, id, { ...payload.patch, status: 'archived' }, { expectedHash, requireExpectedHash: true })
        : archiveBoardNote(wsRes.workspaceRoot, id, { expectedHash, requireExpectedHash: true });
      if (!res.ok) return res;
      return { ok: true, status: 200, action: 'archive', note: stripBodyFromNote(res.note) };
    }

    if (action === 'delete') {
      if (payload.confirm !== true) {
        return { ok: false, status: 400, error: 'confirmation_required' };
      }
      const id = typeof payload.id === 'string' ? payload.id.trim() : '';
      if (!BOARD_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid_id' };
      const expectedHash = typeof payload.expectedHash === 'string' ? payload.expectedHash.trim() : '';
      if (!expectedHash) return invalidField('expectedHash', 'expectedHash is required');
      const res = deleteBoardNote(wsRes.workspaceRoot, id, {
        expectedHash,
        requireExpectedHash: true,
      });
      if (!res.ok) return res;
      return { ok: true, status: 200, action: 'delete', deleted: true, id: res.id, file: res.file };
    }

    return { ok: false, status: 400, error: 'invalid_action' };
  }

  return { ok: false, status: 405, error: 'method_not_allowed' };
}

// ---------- CLI runner ----------

function boardUsageText(event) {
  const map = {
    'board-add': 'Usage: sh hooks/run.sh board-add "<title>" [--bug|--idea|--todo|--note] [--status <s>] [--kind <k>] [--priority <p>] [--tags a,b] [--author <a>] [--assignee <a>] [--body <text>] [-C <dir>] [--json]',
    'board-list': 'Usage: sh hooks/run.sh board-list [--status <s>] [--kind <k>] [--tag <t>] [--priority <p>] [--author <a>] [--assignee <a>] [--include-archived] [-C <dir>] [--json]',
    'board-query': 'Usage: sh hooks/run.sh board-query "<query>" [--status <s>] [--kind <k>] [--tag <t>] [--priority <p>] [--author <a>] [--assignee <a>] [--include-archived] [--limit <n>] [-C <dir>] [--json]',
    'board-update': 'Usage: sh hooks/run.sh board-update <id> [--title <t>] [--status <s>] [--kind <k>] [--priority <p>] [--tags a,b] [--author <a>] [--assignee <a>] [--body <text>|--append <text>] [--expected-hash <sha256>] [-C <dir>] [--json]',
    'board-archive': 'Usage: sh hooks/run.sh board-archive <id> [--expected-hash <sha256>] [-C <dir>] [--json]',
    'board-delete': 'Usage: sh hooks/run.sh board-delete <id> --confirm [--expected-hash <sha256>] [-C <dir>] [--json]',
    'board-lint': 'Usage: sh hooks/run.sh board-lint [-C <dir>] [--json]',
  };
  return map[event] || map['board-list'];
}

function parseBoardCliArgs(rawArgs = []) {
  const opts = {
    json: false,
    help: false,
    dashC: '',
    presetKind: '',
    presetStatus: '',
    status: undefined,
    kind: undefined,
    priority: undefined,
    tags: undefined,
    tag: undefined,
    author: undefined,
    assignee: undefined,
    title: undefined,
    body: undefined,
    append: undefined,
    includeArchived: false,
    confirm: false,
    limit: undefined,
    expectedHash: undefined,
    pos: [],
    error: '',
  };
  let endOfOpts = false;
  const takeValue = (args, idx, flagName, inlineVal) => {
    if (inlineVal !== undefined) return { val: inlineVal, nextIdx: idx };
    if (idx + 1 >= args.length) {
      if (!opts.error) opts.error = `missing_option_value:${flagName}`;
      return { val: undefined, nextIdx: idx };
    }
    return { val: args[idx + 1], nextIdx: idx + 1 };
  };

  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = rawArgs[i];
    if (!endOfOpts && a === '--') { endOfOpts = true; continue; }
    if (!endOfOpts && (a === '--help' || a === '-h')) { opts.help = true; continue; }
    if (!endOfOpts && a === '--json') { opts.json = true; continue; }
    if (!endOfOpts && a === '--include-archived') { opts.includeArchived = true; continue; }
    if (!endOfOpts && a === '--confirm') { opts.confirm = true; continue; }
    if (!endOfOpts && a === '--bug') { opts.presetKind = 'bug-report'; opts.presetStatus = 'todo'; continue; }
    if (!endOfOpts && a === '--idea') { opts.presetKind = 'idea'; opts.presetStatus = 'idea'; continue; }
    if (!endOfOpts && a === '--todo') { opts.presetKind = 'task'; opts.presetStatus = 'todo'; continue; }
    if (!endOfOpts && a === '--note') { opts.presetKind = 'note'; opts.presetStatus = 'todo'; continue; }
    if (!endOfOpts && a.startsWith('-')) {
      const eqIdx = a.indexOf('=');
      const flag = eqIdx > 0 ? a.slice(0, eqIdx) : a;
      const inlineVal = eqIdx > 0 ? a.slice(eqIdx + 1) : undefined;
      if (flag === '-C') {
        const t = takeValue(rawArgs, i, '-C', inlineVal);
        if (t.val !== undefined) opts.dashC = t.val;
        i = t.nextIdx;
      } else if (flag === '--status') {
        const t = takeValue(rawArgs, i, '--status', inlineVal);
        if (t.val !== undefined) opts.status = t.val;
        i = t.nextIdx;
      } else if (flag === '--kind') {
        const t = takeValue(rawArgs, i, '--kind', inlineVal);
        if (t.val !== undefined) opts.kind = t.val;
        i = t.nextIdx;
      } else if (flag === '--priority') {
        const t = takeValue(rawArgs, i, '--priority', inlineVal);
        if (t.val !== undefined) opts.priority = t.val;
        i = t.nextIdx;
      } else if (flag === '--tags') {
        const t = takeValue(rawArgs, i, '--tags', inlineVal);
        if (t.val !== undefined) {
          const parsedTags = String(t.val).split(',').map((s) => s.replace(/^[ \t]+|[ \t]+$/g, '')).filter((s) => s.length > 0);
          opts.tags = Array.isArray(opts.tags) ? [...opts.tags, ...parsedTags] : parsedTags;
        }
        i = t.nextIdx;
      } else if (flag === '--tag') {
        const t = takeValue(rawArgs, i, '--tag', inlineVal);
        if (t.val !== undefined) opts.tag = t.val;
        i = t.nextIdx;
      } else if (flag === '--author') {
        const t = takeValue(rawArgs, i, '--author', inlineVal);
        if (t.val !== undefined) opts.author = t.val;
        i = t.nextIdx;
      } else if (flag === '--assignee') {
        const t = takeValue(rawArgs, i, '--assignee', inlineVal);
        if (t.val !== undefined) opts.assignee = t.val;
        i = t.nextIdx;
      } else if (flag === '--title') {
        const t = takeValue(rawArgs, i, '--title', inlineVal);
        if (t.val !== undefined) opts.title = t.val;
        i = t.nextIdx;
      } else if (flag === '--body') {
        const t = takeValue(rawArgs, i, '--body', inlineVal);
        if (t.val !== undefined) opts.body = t.val;
        i = t.nextIdx;
      } else if (flag === '--append') {
        const t = takeValue(rawArgs, i, '--append', inlineVal);
        if (t.val !== undefined) opts.append = t.val;
        i = t.nextIdx;
      } else if (flag === '--limit') {
        const t = takeValue(rawArgs, i, '--limit', inlineVal);
        if (t.val !== undefined) {
          const n = Number(String(t.val).trim());
          if (!Number.isInteger(n) || n < 1 || n > 100) {
            if (!opts.error) opts.error = `invalid_limit:${t.val}`;
          } else {
            opts.limit = n;
          }
        }
        i = t.nextIdx;
      } else if (flag === '--expected-hash') {
        const t = takeValue(rawArgs, i, '--expected-hash', inlineVal);
        if (t.val !== undefined) opts.expectedHash = t.val;
        i = t.nextIdx;
      } else if (!opts.error) {
        opts.error = `unknown_option:${flag}`;
      }
      continue;
    }
    opts.pos.push(a);
  }
  return opts;
}

function emitBoardCli(jsonMode, payload, textLines, exitCode) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${(Array.isArray(textLines) ? textLines.join('\n') : String(textLines))}\n`);
  }
  return exitCode;
}

export function runBoardCli(event, rawArgs = []) {
  const opts = parseBoardCliArgs(rawArgs);
  if (opts.help) {
    process.stdout.write(`${boardUsageText(event)}\n`);
    return 0;
  }
  if (opts.error) {
    return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: opts.error }, `BOARD ERROR: ${opts.error}`, 2);
  }
  const baseDir = opts.dashC ? path.resolve(opts.dashC) : process.cwd();

  if (event === 'board-add') {
    const title = opts.title !== undefined ? opts.title : opts.pos.join(' ');
    if (!title) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'missing_title' }, 'BOARD-ADD: missing <title>', 2);
    }
    const res = createBoardNote(baseDir, {
      title,
      kind: opts.kind !== undefined ? opts.kind : (opts.presetKind || undefined),
      status: opts.status !== undefined ? opts.status : (opts.presetStatus || undefined),
      priority: opts.priority,
      tags: opts.tags,
      author: opts.author,
      assignee: opts.assignee,
      body: opts.body,
    });
    const code = res.ok ? 0 : 1;
    const text = res.ok
      ? `BOARD-ADD: created ${res.note.id} (${res.note.file}) [${res.note.status}/${res.note.kind}] ${res.note.title}`
      : `BOARD-ADD: FAIL (${res.error}${res.field ? `:${res.field}` : ''}${Array.isArray(res.fields) ? `:${res.fields.join(',')}` : ''})`;
    return emitBoardCli(opts.json, { ...res, exitCode: code }, text, code);
  }

  if (event === 'board-list') {
    const res = listBoardNotes(baseDir, {
      status: opts.status,
      kind: opts.kind,
      tag: opts.tag,
      priority: opts.priority,
      author: opts.author,
      assignee: opts.assignee,
      includeArchived: opts.includeArchived,
    });
    const code = res.ok ? 0 : 1;
    const lines = res.ok
      ? [
          `BOARD-LIST: ${res.notes.length} shown (${res.counts.active} active, ${res.counts.archived} archived)`,
          ...res.notes.map((n) => `  ${n.id} [${n.status}] [${n.kind}] [${n.priority}]${n.assignee ? ` [assignee:${n.assignee}]` : ''} ${n.title}${n.tags.length ? ` (${n.tags.join(', ')})` : ''}`),
        ]
      : [`BOARD-LIST: FAIL (${res.error})`];
    return emitBoardCli(opts.json, { ...res, exitCode: code }, lines, code);
  }

  if (event === 'board-query') {
    const query = opts.pos.join(' ');
    const res = queryBoardNotes(baseDir, query, {
      status: opts.status,
      kind: opts.kind,
      tag: opts.tag,
      priority: opts.priority,
      author: opts.author,
      assignee: opts.assignee,
      includeArchived: opts.includeArchived,
      limit: opts.limit,
    });
    const code = res.ok ? 0 : 1;
    const lines = res.ok
      ? [
          `BOARD-QUERY: ${res.results.length}/${res.totalMatches} matches (scanned ${res.totalScanned})`,
          ...res.results.map((r) => `  ${r.id} (score=${r.score}) [${r.status}/${r.kind}] ${r.title}`),
        ]
      : [`BOARD-QUERY: FAIL (${res.error})`];
    return emitBoardCli(opts.json, { ...res, exitCode: code }, lines, code);
  }

  if (event === 'board-update') {
    const id = opts.pos[0] || '';
    if (!id) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'missing_id' }, 'BOARD-UPDATE: missing <id>', 2);
    }
    if (opts.body !== undefined && opts.append !== undefined) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'conflicting_body_and_append' }, 'BOARD-UPDATE: cannot pass both --body and --append', 2);
    }
    const patch = {};
    if (opts.title !== undefined) patch.title = opts.title;
    if (opts.status !== undefined) patch.status = opts.status;
    if (opts.kind !== undefined) patch.kind = opts.kind;
    if (opts.priority !== undefined) patch.priority = opts.priority;
    if (opts.tags !== undefined) patch.tags = opts.tags;
    if (opts.author !== undefined) patch.author = opts.author;
    if (opts.assignee !== undefined) patch.assignee = opts.assignee;
    if (opts.body !== undefined) patch.body = opts.body;
    if (opts.append !== undefined) patch.append = opts.append;
    if (Object.keys(patch).length === 0) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'empty_patch' }, 'BOARD-UPDATE: specify at least one field to update', 2);
    }
    const res = updateBoardNote(baseDir, id, patch, { expectedHash: opts.expectedHash });
    const code = res.ok ? 0 : 1;
    const text = res.ok
      ? `BOARD-UPDATE: updated ${res.note.id} (${res.note.file}) [${res.note.status}/${res.note.kind}]`
      : `BOARD-UPDATE: FAIL (${res.error}${res.field ? `:${res.field}` : ''}${Array.isArray(res.fields) ? `:${res.fields.join(',')}` : ''})`;
    return emitBoardCli(opts.json, { ...res, exitCode: code }, text, code);
  }

  if (event === 'board-archive') {
    const id = opts.pos[0] || '';
    if (!id) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'missing_id' }, 'BOARD-ARCHIVE: missing <id>', 2);
    }
    const res = archiveBoardNote(baseDir, id, { expectedHash: opts.expectedHash });
    const code = res.ok ? 0 : 1;
    const text = res.ok
      ? `BOARD-ARCHIVE: archived ${res.note.id} (${res.note.file})`
      : `BOARD-ARCHIVE: FAIL (${res.error})`;
    return emitBoardCli(opts.json, { ...res, exitCode: code }, text, code);
  }

  if (event === 'board-delete') {
    const id = opts.pos[0] || '';
    if (!id) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'missing_id' }, 'BOARD-DELETE: missing <id>', 2);
    }
    if (!opts.confirm) {
      return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: 'confirmation_required' }, 'BOARD-DELETE: pass --confirm to permanently delete a board note', 2);
    }
    const res = deleteBoardNote(baseDir, id, { expectedHash: opts.expectedHash });
    const code = res.ok ? 0 : 1;
    const text = res.ok
      ? `BOARD-DELETE: deleted ${res.id} (${res.file})`
      : `BOARD-DELETE: FAIL (${res.error})`;
    return emitBoardCli(opts.json, { ...res, exitCode: code }, text, code);
  }

  if (event === 'board-lint') {
    const targetDir = opts.dashC ? path.resolve(opts.dashC) : (opts.pos[0] ? path.resolve(opts.pos[0]) : process.cwd());
    const res = lintBoardNotes(targetDir);
    const lines = [
      `BOARD-LINT: ${res.ok ? 'PASS' : 'FAIL'} (exists=${res.exists}, notes=${res.totalNotes}, errors=${res.errors.length}, warnings=${res.warnings.length})`,
      ...res.errors.map((e) => `ERROR [${e.code}] ${e.file}: ${e.message}`),
      ...res.warnings.map((w) => `WARN [${w.code}] ${w.file}: ${w.message}`),
    ];
    return emitBoardCli(opts.json, res, lines, res.exitCode);
  }

  return emitBoardCli(opts.json, { ok: false, exitCode: 2, error: `unknown_board_command:${event}` }, `BOARD: unknown command ${event}`, 2);
}
