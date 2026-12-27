// oh-my-agy HUD UI Module (zero-dependency HTML/CSS/JS renderer for Antigravity Auxiliary Pane).
// Provides pure .toString()-shared helpers (buildSkillCommandWithFlags, buildSubagentInvokeSnippet,
// renderSafeMarkdown, prepareLoftSrcdoc) and interactive SSE + Slide-Over Artifact Drawer UI.

import { renderHudClientScript } from './client.mjs';

const ALLOWED_VIEWS = ['overview', 'board', 'wiki', 'workflows', 'skills', 'subagents'];

export function buildSkillCommandWithFlags(baseCmd, flags = [], knownFlags = []) {
  const selected = [];
  const seenSelected = new Set();
  for (const item of Array.isArray(flags) ? flags : []) {
    const clean = String(item || '').trim();
    if (clean && !seenSelected.has(clean)) {
      seenSelected.add(clean);
      selected.push(clean);
    }
  }
  const raw = String(baseCmd || '').trim();
  if (!raw) return selected.join(' ');
  const tokens = raw.split(/\s+/);
  const cmdToken = tokens[0];
  let rest = tokens.slice(1);
  const removable = new Set(selected);
  for (const k of Array.isArray(knownFlags) ? knownFlags : []) {
    const clean = String(k || '').trim();
    if (clean) removable.add(clean);
  }
  const hasWordSelection = selected.some((f) => !f.startsWith('-'));
  if (hasWordSelection && rest.length > 0 && !rest[0].startsWith('-') && removable.has(rest[0])) {
    rest = rest.slice(1);
  }
  rest = rest.filter((tok) => !removable.has(tok));
  return [cmdToken, ...selected, ...rest].join(' ').trim();
}

export function buildSubagentInvokeSnippet(agentName, model = 'inherit', prompt = '', host = 'antigravity') {
  const agent = String(agentName || 'executor').trim() || 'executor';
  const taskText = String(prompt || '').trim() || `Complete bounded slice for ${agent}`;
  if (host === 'codex') {
    const codexTask = taskText.replace(/^\/([a-z0-9-]+)(?=$|\s)/, (_m, slug) => '$' + slug);
    return `Use spawn_agent (agent_type: ${JSON.stringify(agent)}) to: ${codexTask}`;
  }
  if (host === 'claude') {
    const claudeTask = taskText.replace(/^\/([a-z0-9-]+)(?=$|\s)/, (_m, slug) => '$' + slug);
    return `Use the ${agent} subagent to: ${claudeTask}`;
  }
  const rawModel = String(model || 'inherit').trim();
  const allowedModels = ['inherit', 'flash_lite', 'flash', 'pro'];
  const tier = allowedModels.includes(rawModel) ? rawModel : 'inherit';
  return `invoke_subagent({ TypeName: ${JSON.stringify(agent)}, Model: ${JSON.stringify(tier)}, Prompt: ${JSON.stringify(taskText)} })`;
}

export function renderSafeMarkdown(md, opts = {}) {
  const isPreview = Boolean(opts && opts.preview);
  const escHtml = (val) => String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  let bodySrc = String(md ?? '').replace(/\0/g, '').replace(/\r\n/g, '\n');
  if (!bodySrc.trim()) return '<p class="md-p muted">Empty document.</p>';

  let frontmatterHtml = '';
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n+|$)/.exec(bodySrc);
  if (fmMatch) {
    const fmLines = fmMatch[1].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const looksLikeYaml = fmLines.length > 0 && fmLines.every((l) => /^[a-zA-Z0-9_-]+\s*:/.test(l) || /^-\s+/.test(l));
    if (looksLikeYaml) {
      const pairs = [];
      for (const fl of fmLines) {
        const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(fl);
        if (kv && kv[2].trim()) {
          const cleanVal = kv[2].trim().replace(/^['"]|['"]$/g, '');
          pairs.push(`<span class="md-fm-chip"><span class="md-fm-key">${escHtml(kv[1])}</span><span class="md-fm-val">${escHtml(cleanVal)}</span></span>`);
        }
      }
      if (pairs.length) {
        frontmatterHtml = `<div class="md-frontmatter">${pairs.join('')}</div>`;
      }
      bodySrc = bodySrc.slice(fmMatch[0].length);
    }
  }

  const codeBlocks = [];
  const withCodePlaceholders = bodySrc.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    if (isPreview) {
      codeBlocks.push(`<pre class="md-pre md-pre-preview"><code>${escHtml(code.replace(/\n$/, ''))}</code></pre>`);
    } else {
      const langText = lang ? escHtml(lang) : 'code';
      const langBar = `<div class="md-code-lang"><span>${langText}</span><button type="button" class="md-copy-btn" onclick="copyMdCodeBlock(this)">Copy</button></div>`;
      codeBlocks.push(`<div class="md-code-wrap">${langBar}<pre class="md-pre"><code>${escHtml(code.replace(/\n$/, ''))}</code></pre></div>`);
    }
    return `\n\u0000CODEBLOCK_${idx}\u0000\n`;
  });

  const formatInline = (rawLine) => {
    const inlineCodes = [];
    const tokenized = String(rawLine || '').replace(/`([^`\n]+)`/g, (_m, inner) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code class="md-inline-code">${escHtml(inner)}</code>`);
      return `\u0000INLINECODE_${idx}\u0000`;
    });

    let safe = escHtml(tokenized);

    safe = safe.replace(/\[\[([a-zA-Z0-9_-]+)(?:\|([^\]]+))?\]\]/g, (_m, slug, label) => {
      const display = label ? label.trim() : slug;
      if (isPreview) return `<span class="wiki-link-chip">[[${display}]]</span>`;
      return `<button type="button" class="wiki-link-pill" data-wiki-slug="${slug}" onclick="navigateToWikiSlug(this.dataset.wikiSlug)">[[${display}]]</button>`;
    });

    safe = safe.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, rawHref) => {
      const decodedHref = rawHref.replace(/&amp;/g, '&');
      if (/^(?:https?:\/\/[^\s"'<>\u0000]+|customization:\/\/oh-my-agy\/?)$/i.test(decodedHref)) {
        if (isPreview) return `<span class="md-link-preview">${label}</span>`;
        const hrefAttr = escHtml(decodedHref);
        const extAttrs = /^https?:\/\//i.test(decodedHref) ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a class="md-link" href="${hrefAttr}"${extAttrs}>${label}</a>`;
      }
      return full;
    });

    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    safe = safe.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

    return safe.replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, idx) => inlineCodes[Number(idx)] || '');
  };

  const lines = withCodePlaceholders.split('\n');
  const out = [];
  let i = 0;

  const isTableSep = (line) => /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line || '');
  const protectTablePipes = (rawRow) => {
    const codeSpans = [];
    const withCode = String(rawRow || '').replace(/`([^`\n]+)`/g, (_m, inner) => {
      const idx = codeSpans.length;
      codeSpans.push('`' + inner.replace(/\\\|/g, '|') + '`');
      return `\u0000TCODE_${idx}\u0000`;
    });
    return {
      protectedRow: withCode.replace(/\\\|/g, '\u0000ESCPIPE\u0000'),
      restoreCell: (cell) => cell
        .replace(/\u0000ESCPIPE\u0000/g, '|')
        .replace(/\u0000TCODE_(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] || ''),
    };
  };
  const splitTableRow = (line) => {
    const { protectedRow, restoreCell } = protectTablePipes(line);
    return protectedRow
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => formatInline(restoreCell(c).trim()));
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const cbMatch = /^\u0000CODEBLOCK_(\d+)\u0000$/.exec(trimmed);
    if (cbMatch) {
      out.push(codeBlocks[Number(cbMatch[1])] || '');
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length);
      out.push(`<h${level} class="md-h${level}">${formatInline(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^<\/[A-Z][a-z]+(?:_[A-Z][a-z]+)*>$/.test(trimmed)) {
      i += 1;
      continue;
    }

    const sdoTagMatch = /^<([A-Z][a-z]+(?:_[A-Z][a-z]+)*)>$/.exec(trimmed);
    if (sdoTagMatch) {
      const rawTag = sdoTagMatch[1];
      const tagLevel = (rawTag === 'Good' || rawTag === 'Bad') ? 4 : 3;
      out.push(`<h${tagLevel} class="md-h${tagLevel}">${escHtml(rawTag.replace(/_/g, ' '))}</h${tagLevel}>`);
      i += 1;
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="md-hr" />');
      i += 1;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headerCells = splitTableRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !/^\u0000CODEBLOCK_/.test(lines[i].trim())) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thHtml = headerCells.map((c) => `<th>${c}</th>`).join('');
      const tbHtml = bodyRows.map((row) => `<tr>${headerCells.map((_h, colIdx) => `<td>${row[colIdx] ?? ''}</td>`).join('')}</tr>`).join('');
      out.push(`<div class="table-wrap"><table class="hud-table md-table"><thead><tr>${thHtml}</tr></thead><tbody>${tbHtml}</tbody></table></div>`);
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(formatInline(lines[i].trim().replace(/^>\s?/, '')));
        i += 1;
      }
      out.push(`<blockquote class="md-quote">${quoteLines.join('<br />')}</blockquote>`);
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      let hasTask = false;
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        const rawL = lines[i];
        const indentMatch = /^( +|\t+)/.exec(rawL);
        const indentCols = indentMatch ? indentMatch[1].replace(/\t/g, '  ').length : 0;
        const itemBody = rawL.trim().replace(/^[-*+]\s+/, '');
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(itemBody);
        if (taskMatch) {
          hasTask = true;
          const checked = taskMatch[1].toLowerCase() === 'x';
          const cls = [indentCols >= 2 ? 'md-subitem' : '', 'md-task-item', checked ? 'md-task-done' : ''].filter(Boolean).join(' ');
          items.push(`<li class="${cls}"><span class="md-task-box${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? '&#x2713;' : ''}</span><span>${formatInline(taskMatch[2])}</span></li>`);
        } else {
          const subCls = indentCols >= 2 ? ' class="md-subitem"' : '';
          items.push(`<li${subCls}>${formatInline(itemBody)}</li>`);
        }
        i += 1;
      }
      out.push(`<ul class="md-list${hasTask ? ' md-task-list' : ''}">${items.join('')}</ul>`);
      continue;
    }

    const olStartMatch = /^(\d+)\.\s+/.exec(trimmed);
    if (olStartMatch) {
      const startNum = Number(olStartMatch[1]) || 1;
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i += 1;
      }
      const startAttr = startNum > 1 ? ` start="${startNum}"` : '';
      out.push(`<ol class="md-list"${startAttr}>${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !/^\u0000CODEBLOCK_/.test(lines[i].trim())
      && !/^(#{1,6})\s+/.test(lines[i].trim())
      && !/^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
      && !/^>\s?/.test(lines[i].trim())
      && !/^[-*+]\s+/.test(lines[i].trim())
      && !/^\d+\.\s+/.test(lines[i].trim())
      && !/^<\/?[A-Z][a-z]+(?:_[A-Z][a-z]+)*>$/.test(lines[i].trim())
      && !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      paraLines.push(formatInline(lines[i].trim()));
      i += 1;
    }
    if (paraLines.length) {
      out.push(`<p class="md-p">${paraLines.join(' ')}</p>`);
    } else {
      i += 1;
    }
  }

  if (frontmatterHtml) out.unshift(frontmatterHtml);
  return out.join('\n');
}

export function fenceUntrustedContext(tag, text, maxLen = 1200) {
  const safeTag = String(tag || 'untrusted_context')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '') || 'untrusted_context';
  const capNum = Number(maxLen);
  const cap = Number.isFinite(capNum) && capNum > 0 ? Math.min(Math.floor(capNum), 16000) : 1200;
  const escChar = String.fromCharCode(27);
  const ansiRe = new RegExp(escChar + '\\[[0-9;?]*[ -/]*[@-~]', 'g');
  const raw = String(text ?? '').replace(ansiRe, '').replace(/\p{Cf}/gu, '');
  let clean = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (ch === '\n' || ch === '\r' || ch === '\t' || (code >= 0x20 && code !== 0x7f)) {
      clean += ch;
    }
  }
  clean = clean.trim();
  if (clean.length > cap) {
    clean = clean.slice(0, cap).trimEnd() + '\u2026 [truncated]';
  }
  const closeTagRe = new RegExp('<\\s*/\\s*' + safeTag + '\\s*>', 'gi');
  const fencedBody = clean
    .replace(closeTagRe, '&lt;/' + safeTag + '&gt;')
    .replace(/```/g, '` ` `');
  return `<${safeTag}>\n${fencedBody}\n</${safeTag}>`;
}

export function prepareLoftSrcdoc(rawHtml, entrySubPath = 'index.html', assetMap = {}, cssVarsText = '') {
  const normAssetKey = (baseDir, spec) => {
    const cleanSpec = String(spec || '').trim().split(/[?#]/)[0];
    if (!cleanSpec || /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(cleanSpec)) return '';
    const combined = (baseDir ? `${baseDir}/${cleanSpec}` : cleanSpec).replace(/\\/g, '/');
    const parts = [];
    for (const seg of combined.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length) parts.pop();
      } else {
        parts.push(seg);
      }
    }
    return `./${parts.join('/')}`;
  };

  const dirOfKey = (assetKey) => {
    const stripped = String(assetKey || '').replace(/^\.\//, '');
    const slashIdx = stripped.lastIndexOf('/');
    return slashIdx === -1 ? '' : stripped.slice(0, slashIdx);
  };

  const bundleModuleSource = (sourceCode, currentDir) => {
    const moduleOrder = [];
    const moduleBodies = new Map();
    const visiting = new Set();

    const maskModuleCommentsAndStrings = (src) => {
      const s = String(src || '');
      const literals = [];
      let out = '';
      let i = 0;
      const n = s.length;
      const isRegexStartContext = () => {
        for (let k = out.length - 1; k >= 0; k -= 1) {
          const ch = out[k];
          if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;
          if ('=(,[!&|?:;{}~^+-*%<>'.includes(ch)) return true;
          if (/[A-Za-z0-9_$]/.test(ch)) {
            let start = k;
            while (start > 0 && /[A-Za-z0-9_$]/.test(out[start - 1])) start -= 1;
            const word = out.slice(start, k + 1);
            return word === 'return' || word === 'throw' || word === 'case' || word === 'yield' || word === 'await' || word === 'typeof' || word === 'void' || word === 'delete' || word === 'in' || word === 'of';
          }
          return false;
        }
        return true;
      };
      const pushMasked = (rawLit) => {
        const idx = literals.length;
        literals.push(rawLit);
        return '\u0000MODSTR_' + idx + '\u0000';
      };
      while (i < n) {
        const ch = s[i];
        const next = s[i + 1] || '';
        if (ch === '/' && next === '/') {
          i += 2;
          while (i < n && s[i] !== '\n') i += 1;
          out += ' ';
          continue;
        }
        if (ch === '/' && next === '*') {
          i += 2;
          out += ' ';
          while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
            if (s[i] === '\n') out += '\n';
            i += 1;
          }
          if (i < n) i += 2;
          continue;
        }
        if (ch === "'" || ch === '"') {
          const quote = ch;
          const start = i;
          i += 1;
          while (i < n && s[i] !== quote) {
            if (s[i] === '\\' && i + 1 < n) i += 2;
            else if (s[i] === '\n') break;
            else i += 1;
          }
          if (i < n && s[i] === quote) i += 1;
          out += pushMasked(s.slice(start, i));
          continue;
        }
        if (ch === '`') {
          const start = i;
          i += 1;
          let exprDepth = 0;
          while (i < n) {
            const c = s[i];
            if (c === '\\' && i + 1 < n) { i += 2; continue; }
            if (c === '`' && exprDepth === 0) { i += 1; break; }
            if (c === '$' && s[i + 1] === '{') { exprDepth += 1; i += 2; continue; }
            if (exprDepth > 0 && c === '{') { exprDepth += 1; i += 1; continue; }
            if (exprDepth > 0 && c === '}') { exprDepth -= 1; i += 1; continue; }
            i += 1;
          }
          out += pushMasked(s.slice(start, i));
          continue;
        }
        if (ch === '/' && isRegexStartContext()) {
          const start = i;
          i += 1;
          let inClass = false;
          while (i < n) {
            const c = s[i];
            if (c === '\\' && i + 1 < n) { i += 2; continue; }
            if (c === '\n') break;
            if (c === '[' && !inClass) inClass = true;
            else if (c === ']' && inClass) inClass = false;
            else if (c === '/' && !inClass) { i += 1; while (i < n && /[a-z]/i.test(s[i])) i += 1; break; }
            i += 1;
          }
          out += pushMasked(s.slice(start, i));
          continue;
        }
        out += ch;
        i += 1;
      }
      return { masked: out, literals };
    };

    const unmaskLiterals = (text, literals) => String(text || '').replace(/\u0000MODSTR_(\d+)\u0000/g, (full, idStr) => {
      const idx = Number(idStr);
      return Number.isInteger(idx) && idx >= 0 && idx < literals.length ? literals[idx] : full;
    });

    const extractSpecFromToken = (tokenOrSpec, literals) => {
      const m = /^\u0000MODSTR_(\d+)\u0000$/.exec(String(tokenOrSpec || '').trim());
      if (!m) return '';
      const rawLit = literals[Number(m[1])] || '';
      if ((rawLit.startsWith("'") && rawLit.endsWith("'")) || (rawLit.startsWith('"') && rawLit.endsWith('"'))) {
        return rawLit.slice(1, -1);
      }
      return '';
    };

    const compileDepModule = (assetKey) => {
      if (moduleBodies.has(assetKey)) return `__omagy_mod_${moduleOrder.indexOf(assetKey)}`;
      if (visiting.has(assetKey)) return '{}';
      const rawMod = Object.prototype.hasOwnProperty.call(assetMap, assetKey) ? String(assetMap[assetKey] || '') : null;
      if (rawMod === null) return null;
      visiting.add(assetKey);
      const modDir = dirOfKey(assetKey);
      const { masked, literals } = maskModuleCommentsAndStrings(rawMod);
      let body = rewriteMaskedImports(masked, literals, modDir);
      const exportedPairs = [];
      let hasDefault = false;

      body = body.replace(/^\s*export\s+default\s+function\s+([A-Za-z_$][\w$]*)/gm, (_m, fnName) => {
        hasDefault = true;
        exportedPairs.push(`default: ${fnName}`);
        return `function ${fnName}`;
      });
      body = body.replace(/^\s*export\s+default\s+/gm, () => {
        hasDefault = true;
        return 'const __omagy_default = ';
      });
      if (hasDefault && !exportedPairs.some((p) => p.startsWith('default:'))) {
        exportedPairs.push('default: __omagy_default');
      }

      body = body.replace(/^\s*export\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm, (_m, kw, name) => {
        exportedPairs.push(`${name}: ${name}`);
        return `${kw} ${name}`;
      });
      body = body.replace(/^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (_m, kw, name) => {
        exportedPairs.push(`${name}: ${name}`);
        return `${kw} ${name}`;
      });
      body = body.replace(/^\s*export\s*\{\s*([^}]+)\s*\}\s*;?/gm, (_m, list) => {
        for (const item of list.split(',')) {
          const t = item.trim();
          if (!t) continue;
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(t);
          if (asMatch) exportedPairs.push(`${asMatch[2]}: ${asMatch[1]}`);
          else exportedPairs.push(`${t}: ${t}`);
        }
        return '';
      });

      body = unmaskLiterals(body, literals);
      visiting.delete(assetKey);
      const idx = moduleOrder.length;
      moduleOrder.push(assetKey);
      const varName = `__omagy_mod_${idx}`;
      moduleBodies.set(assetKey, `const ${varName} = (() => {\n${body}\nreturn { ${exportedPairs.join(', ')} };\n})();`);
      return varName;
    };

    function rewriteMaskedImports(maskedCode, literals, baseDir) {
      let next = String(maskedCode || '');
      next = next.replace(/^\s*import\s+((?:[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}\u0000]+\}))?|\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}\u0000]+\}))\s+from\s+(\u0000MODSTR_\d+\u0000)\s*;?/gm, (full, clause, tok) => {
        const spec = extractSpecFromToken(tok, literals);
        if (!/^\.\.?\//.test(spec)) return full;
        const key = normAssetKey(baseDir, spec);
        const modVar = key ? compileDepModule(key) : null;
        if (!modVar) return `/* unresolved local module ${spec} */`;
        const c = clause.trim();
        const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(c);
        if (nsMatch) return `const ${nsMatch[1]} = ${modVar};`;
        const namedOnly = /^\{\s*([^}]+)\s*\}$/.exec(c);
        if (namedOnly) {
          const destruct = namedOnly[1].replace(/\b([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\b/g, '$1: $2');
          return `const { ${destruct} } = ${modVar};`;
        }
        const defAndNamed = /^([A-Za-z_$][\w$]*)\s*,\s*\{\s*([^}]+)\s*\}$/.exec(c);
        if (defAndNamed) {
          const destruct = defAndNamed[2].replace(/\b([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\b/g, '$1: $2');
          return `const ${defAndNamed[1]} = ${modVar}.default; const { ${destruct} } = ${modVar};`;
        }
        if (/^[A-Za-z_$][\w$]*$/.test(c)) {
          return `const ${c} = ${modVar}.default;`;
        }
        return full;
      });
      next = next.replace(/^\s*import\s+(\u0000MODSTR_\d+\u0000)\s*;?/gm, (full, tok) => {
        const spec = extractSpecFromToken(tok, literals);
        if (!/^\.\.?\//.test(spec)) return full;
        const key = normAssetKey(baseDir, spec);
        const modVar = key ? compileDepModule(key) : null;
        return modVar ? `${modVar};` : `/* unresolved side-effect module ${spec} */`;
      });
      return next;
    }

    const entryMask = maskModuleCommentsAndStrings(sourceCode);
    const entryTransformed = unmaskLiterals(rewriteMaskedImports(entryMask.masked, entryMask.literals, currentDir), entryMask.literals);
    const prelude = moduleOrder.map((k) => moduleBodies.get(k)).join('\n');
    return prelude ? `${prelude}\n${entryTransformed}` : entryTransformed;
  };

  const entryKey = normAssetKey('', entrySubPath || 'index.html');
  const entryDir = dirOfKey(entryKey);
  const closeScriptTag = '</scr' + 'ipt>';
  const safeInlineJs = (js) => String(js || '').replace(/<\/script/gi, '<\\/script');
  const safeInlineCss = (css) => String(css || '').replace(/<\/style/gi, '<\\/style');
  const extractHtmlAttr = (attrs, attrName) => {
    const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
    const m = re.exec(String(attrs || ''));
    if (!m) return null;
    return (m[1] ?? m[2] ?? m[3] ?? '').trim();
  };
  const isExternalOrBlockedUrl = (u) => /^(?:https?:\/\/|\/\/|javascript:|vbscript:)/i.test(String(u || '').trim());

  let html = String(rawHtml || '');

  // Strip self-closing external <script src=... /> tags
  html = html.replace(/<script\b([^>]*?)\/>/gi, (full, attrs) => {
    const srcVal = extractHtmlAttr(attrs, 'src');
    return srcVal !== null && isExternalOrBlockedUrl(srcVal) ? '<!-- stripped external script -->' : full;
  });

  // Strip external <link href=...> and inline local <link rel="stylesheet" href="./...">
  html = html.replace(/<link\b([^>]*?)>/gi, (full, attrs) => {
    const hrefVal = extractHtmlAttr(attrs, 'href');
    if (hrefVal !== null && isExternalOrBlockedUrl(hrefVal)) {
      return '<!-- stripped external link -->';
    }
    const relVal = extractHtmlAttr(attrs, 'rel') || '';
    if (!/\bstylesheet\b/i.test(relVal) || !hrefVal) return full;
    const key = normAssetKey(entryDir, hrefVal);
    if (!key || !Object.prototype.hasOwnProperty.call(assetMap, key)) return full;
    return `<style data-inlined-asset="${key}">\n${safeInlineCss(assetMap[key])}\n</style>`;
  });

  // Strip external <script src=...>, inline local <script src="./...">, and bundle relative ES module imports [W-1]
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs, inlineBody) => {
    const typeVal = extractHtmlAttr(attrs, 'type') || '';
    const isModule = /^module$/i.test(typeVal);
    const srcVal = extractHtmlAttr(attrs, 'src');
    if (srcVal !== null) {
      if (isExternalOrBlockedUrl(srcVal)) return '<!-- stripped external script -->';
      const key = normAssetKey(entryDir, srcVal);
      if (!key || !Object.prototype.hasOwnProperty.call(assetMap, key)) return '<!-- missing local script asset -->';
      const rawJs = String(assetMap[key] || '');
      const bundled = isModule || /\.mjs$/i.test(key) ? bundleModuleSource(rawJs, dirOfKey(key)) : rawJs;
      const typeAttr = isModule ? ' type="module"' : '';
      return `<script${typeAttr} data-inlined-asset="${key}">\n${safeInlineJs(bundled)}\n${closeScriptTag}`;
    }
    if (isModule && inlineBody.trim()) {
      const bundledInline = bundleModuleSource(inlineBody, entryDir);
      return `<script type="module">\n${safeInlineJs(bundledInline)}\n${closeScriptTag}`;
    }
    return full;
  });

  const openScriptTag = '<scr' + 'ipt';
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:">`;
  const themeStyle = cssVarsText
    ? `<style id="omagy-hud-theme-vars">:root { ${safeInlineCss(cssVarsText)} }</style>`
    : '';
  const loftErrorBridge = [
    openScriptTag + ' id="omagy-loft-error-bridge">',
    '(function(){',
    'var sent=0;',
    'function postErr(msg,src,line,col,stack){',
    'if(sent>=6)return;sent+=1;',
    'try{if(window.parent&&window.parent!==window){',
    'window.parent.postMessage({type:"omagy-loft-error",entry:' + JSON.stringify(String(entrySubPath || 'index.html')) + ',message:String(msg||"Runtime error").slice(0,500),source:String(src||"").slice(0,240),line:Number(line)||0,col:Number(col)||0,stack:String(stack||"").slice(0,900)},"*");',
    '}}catch(_){}',
    '}',
    'window.addEventListener("error",function(e){',
    'postErr(e&&(e.message||(e.error&&e.error.message))||"Script error",e&&e.filename,e&&e.lineno,e&&e.colno,e&&e.error&&e.error.stack);',
    '});',
    'window.addEventListener("unhandledrejection",function(e){',
    'var r=e&&e.reason;',
    'postErr(r&&(r.message||String(r))||"Unhandled promise rejection","",0,0,r&&r.stack);',
    '});',
    '})();',
    closeScriptTag,
  ].join('');
  const injectedHead = `${cspMeta}\n${themeStyle}\n${loftErrorBridge}`;

  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${injectedHead}`);
  } else {
    html = `<!DOCTYPE html><html><head>${injectedHead}</head><body>${html}</body></html>`;
  }
  return html;
}

export function formatWorkspaceName(ws) {
  const clean = String(ws || '').replace(/\\/g, '/').replace(/\/+$/, '').trim();
  if (!clean) return 'workspace';
  const parts = clean.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : clean;
}

export function formatScopeLabel(scope) {
  const clean = String(scope || '').replace(/\\/g, '/').replace(/\/+$/, '').trim();
  if (!clean || clean === '.') return 'workspace';
  const parts = clean.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : clean;
}

export function formatShortTime(ts) {
  const raw = String(ts || '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw);
  return m ? `${m[1]} ${m[2]}` : raw;
}

export function formatShortRelPath(rel) {
  return String(rel || '').replace(/^(?:[^/]+\/)?\.omagy\//, '');
}

export function getFreshRoutingHint(data, nowMs = Date.now()) {
  const lr = data?.doctor?.latestRouting;
  if (!lr || !Array.isArray(lr.skills) || !lr.skills.length) return null;
  const ts = lr.at ? Date.parse(lr.at) : NaN;
  if (!Number.isFinite(ts) || (nowMs - ts) > 30 * 60 * 1000) return null;
  return lr;
}

export function selectCurrentMode(modes) {
  const list = Array.isArray(modes) ? [...modes] : [];
  if (!list.length) return { current: null, lastCompleted: null };
  const byUpdatedDesc = (a, b) => (Number(b.updatedMs) || 0) - (Number(a.updatedMs) || 0);
  const liveModes = list.filter((m) => m.active && !m.stale && !m.paused).sort(byUpdatedDesc);
  if (liveModes.length) {
    const topAuto = liveModes.find((m) => m.mode === 'autopilot');
    return { current: topAuto || liveModes[0], lastCompleted: null };
  }
  const pausedModes = list.filter((m) => m.paused).sort(byUpdatedDesc);
  if (pausedModes.length) {
    const topAuto = pausedModes.find((m) => m.mode === 'autopilot');
    return { current: topAuto || pausedModes[0], lastCompleted: null };
  }
  const staleActive = list.filter((m) => m.active).sort(byUpdatedDesc);
  if (staleActive.length) {
    const topAuto = staleActive.find((m) => m.mode === 'autopilot');
    return { current: topAuto || staleActive[0], lastCompleted: null };
  }
  const finished = list.sort(byUpdatedDesc);
  return { current: null, lastCompleted: finished[0] || null };
}

export function resolveWorkspaceControlState(data, activeScopeFilter = 'all', nowMs = Date.now()) {
  const scope = String(activeScopeFilter || 'all');
  const matchesScope = (item) => !scope || scope === 'all' || ((item && item.scope) || '.') === scope;
  const modes = (Array.isArray(data?.modes) ? data.modes : []).filter(matchesScope);
  const byScope = data?.pauseStatesByScope && typeof data.pauseStatesByScope === 'object' ? data.pauseStatesByScope : null;
  const scopedPause = scope === 'all'
    ? Boolean(data?.pauseState?.paused || (byScope && Object.values(byScope).some((ps) => ps && ps.paused)))
    : Boolean(byScope ? byScope[scope]?.paused : (scope === '.' && data?.pauseState?.paused));
  if (scopedPause || modes.some((m) => m && m.paused)) return 'paused';
  if (modes.some((m) => m && m.active && !m.stale)) return 'running';
  if ((scope === 'all' || scope === '.') && getFreshRoutingHint(data, nowMs)) return 'running';
  return 'idle';
}

export function formatAgreementCard(a, idx) {
  const escHtml = (val) => String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  let rest = String(a?.text || '').replace(/^-\s*/, '').trim();
  let verId = '';
  const verMatch = /^\[(v\d+)\]\s*/i.exec(rest);
  if (verMatch) {
    verId = verMatch[1];
    rest = rest.slice(verMatch[0].length).trim();
  }
  rest = rest.replace(/^(?:\[by:\s*(?:human|agent)\]|\(by:\s*(?:human|agent)\))\s*/i, '').trim();
  let expiresLabel = '';
  rest = rest.replace(/(?:\[|\()\s*expires\s*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[^\])\s]+)?)\s*(?:\]|\))/i, (_m, expDate) => {
    expiresLabel = expDate;
    return '';
  }).trim();
  let dateStr = '';
  const dateMatch = /\s+(?:\u2014|--)\s*([0-9]{4}-[0-9]{2}-[0-9]{2}(?:T\S+)?)\s*$/.exec(rest);
  if (dateMatch) {
    dateStr = dateMatch[1];
    rest = rest.slice(0, dateMatch.index).trim();
  }
  const inlineTokens = [];
  const tokenized = rest.replace(/`([^`\n]+)`/g, (_m, codeInner) => {
    const tIdx = inlineTokens.length;
    inlineTokens.push(`<code class="md-inline-code">${escHtml(codeInner)}</code>`);
    return `\u0000AGCODE_${tIdx}\u0000`;
  });
  const formattedBody = escHtml(tokenized).replace(/\u0000AGCODE_(\d+)\u0000/g, (_m, n) => inlineTokens[Number(n)] || '');
  const authorCls = a?.author === 'human' ? 'badge badge-active' : 'badge';
  return `<div class="agreement-box${a?.expired ? ' is-expired' : ''}">`
    + '<div class="row-between-sm mb-sm">'
    + '<div class="row-wrap">'
    + `<code class="badge">${escHtml(verId || `#${idx + 1}`)}</code>`
    + `<span class="${authorCls}">${escHtml(a?.author || 'agent')}</span>`
    + (a?.expired ? '<span class="badge badge-danger">expired</span>' : (expiresLabel ? `<span class="badge tabular">expires ${escHtml(expiresLabel)}</span>` : ''))
    + '</div>'
    + (dateStr ? `<span class="muted tabular fs-12">${escHtml(dateStr)}</span>` : '')
    + '</div>'
    + `<div class="agreement-body${a?.expired ? ' line-through' : ''}">${formattedBody}</div>`
    + '</div>';
}

export function parseWorkflowStageLabel(rawStage) {
  const text = String(rawStage || '').trim();
  const parenMatch = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(text);
  if (!parenMatch) return { title: text, sub: '' };
  return {
    title: parenMatch[1].trim(),
    sub: parenMatch[2].trim().replace(/\s*->\s*/g, ' \u00b7 '),
  };
}

export function resolveWorkflowStageState(stages = [], currentPhase = '', active = false) {
  const list = Array.isArray(stages) ? stages.map((s) => String(s || '')) : [];
  if (!list.length) return { activeIndex: -1, states: [], arrowStates: [] };
  const norm = (v) => String(v || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
  const phase = norm(currentPhase);
  if (!active || !phase) {
    return {
      activeIndex: -1,
      states: list.map(() => 'idle'),
      arrowStates: list.slice(0, -1).map(() => 'idle'),
    };
  }
  const normStages = list.map((s) => norm(s.replace(/^\$/, '')));
  let activeIndex = normStages.findIndex((st) => {
    if (!st) return false;
    if (st.includes(phase)) return true;
    const headTok = st.replace(/^[^a-z0-9]+/, '').split(/[^a-z0-9-]+/)[0] || '';
    return headTok.length >= 3 && phase.includes(headTok);
  });
  if (activeIndex < 0) {
    const synonymGroups = [
      { re: /(?:interview|clarif|preflight|context|scope|lens|contract|fidelity)/, target: /(?:interview|preflight|context|lens|contract|fidelity|decompose|dag)/, fallback: 0 },
      { re: /(?:plan|ralplan|prd|architect|hyperplan|matrix|brief|baseline)/, target: /(?:ralplan|planner|prd|architect|matrix|brief|baseline|wave)/, fallback: Math.min(1, list.length - 1) },
      { re: /(?:critic)/, target: /(?:critic|ralplan)/, fallback: Math.min(2, list.length - 1) },
      { re: /(?:optimiz|hillclimb)/, target: /(?:optimiz)/, fallback: Math.min(2, list.length - 1) },
      { re: /(?:evaluat|checkpoint)/, target: /(?:evaluat|checkpoint)/, fallback: Math.min(3, list.length - 1) },
      { re: /(?:validat)/, target: /(?:validator|verify|audit)/, fallback: Math.min(2, list.length - 1) },
      { re: /(?:ultragoal|exec|implement|work|wave|harvest|synth|qa|research)/, target: /(?:ultragoal|execute|evidence|harvest|synth|qa|research)/, fallback: Math.min(2, list.length - 1) },
      { re: /(?:review|verif|audit|verdict|merge|report|ship|cleanup)/, target: /(?:review|verify|audit|verdict|merge|report|cleanup)/, fallback: list.length - 1 },
    ];
    for (const grp of synonymGroups) {
      if (grp.re.test(phase)) {
        const hit = normStages.findIndex((st) => grp.target.test(st));
        activeIndex = hit >= 0 ? hit : grp.fallback;
        break;
      }
    }
  }
  if (activeIndex < 0) activeIndex = 0;
  const states = list.map((_s, idx) => (idx < activeIndex ? 'done' : (idx === activeIndex ? 'current' : 'upcoming')));
  const arrowStates = list.slice(0, -1).map((_s, idx) => {
    if (activeIndex === list.length - 1 && list.length > 1) {
      return idx < activeIndex - 1 ? 'done' : 'active';
    }
    if (idx < activeIndex) return 'done';
    if (idx === activeIndex) return 'active';
    return 'upcoming';
  });
  return { activeIndex, states, arrowStates };
}

export function buildWikiMindMapGraph(entries = [], filterCategory = 'All') {
  const rawList = Array.isArray(entries) ? entries : [];
  const bySlug = new Map();
  for (const item of rawList) {
    const slug = String(item?.slug || '').trim();
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      title: String(item?.title || slug),
      category: String(item?.category || 'uncategorized'),
      tags: Array.isArray(item?.tags) ? item.tags.map(String) : [],
      expired: Boolean(item?.expired),
      rawLinks: Array.isArray(item?.links) ? item.links.map((l) => String(l || '').trim()).filter(Boolean) : [],
    });
  }
  const rawSlugs = [...bySlug.keys()];
  const n = rawSlugs.length;
  if (!n) return { nodes: [], edges: [], groups: [] };

  const directedSet = new Set();
  const inCountBySlug = new Map(rawSlugs.map((s) => [s, 0]));
  const outCountBySlug = new Map(rawSlugs.map((s) => [s, 0]));
  const pairSetBySlug = new Map(rawSlugs.map((s) => [s, new Set()]));
  for (const [src, item] of bySlug.entries()) {
    const seenOut = new Set();
    for (const dst of item.rawLinks) {
      if (dst !== src && bySlug.has(dst) && !seenOut.has(dst)) {
        seenOut.add(dst);
        directedSet.add(`${src}\u0000${dst}`);
        outCountBySlug.set(src, (outCountBySlug.get(src) || 0) + 1);
        inCountBySlug.set(dst, (inCountBySlug.get(dst) || 0) + 1);
        pairSetBySlug.get(src).add(dst);
        pairSetBySlug.get(dst).add(src);
      }
    }
  }

  const catGroups = new Map();
  for (const slug of rawSlugs) {
    const cat = bySlug.get(slug).category;
    if (!catGroups.has(cat)) catGroups.set(cat, []);
    catGroups.get(cat).push(slug);
  }
  const orderedCats = [...catGroups.entries()]
    .sort((a, b) => (b[1].length - a[1].length) || a[0].localeCompare(b[0]));

  const catFilter = String(filterCategory || 'All');
  const nodes = [];
  const groups = [];
  orderedCats.forEach(([category, catSlugs], groupIndex) => {
    const sorted = [...catSlugs].sort((a, b) => {
      const degDiff = (pairSetBySlug.get(b)?.size || 0) - (pairSetBySlug.get(a)?.size || 0);
      return degDiff || a.localeCompare(b);
    });
    const startIndex = nodes.length;
    for (const slug of sorted) {
      const info = bySlug.get(slug);
      nodes.push({
        slug,
        title: info.title,
        category: info.category,
        tags: info.tags,
        expired: info.expired,
        degree: pairSetBySlug.get(slug)?.size || 0,
        inDegree: inCountBySlug.get(slug) || 0,
        outDegree: outCountBySlug.get(slug) || 0,
        inFilter: catFilter === 'All' || info.category === catFilter,
        rowIndex: nodes.length,
        groupIndex,
      });
    }
    groups.push({
      category,
      count: sorted.length,
      startIndex,
      endIndex: nodes.length - 1,
    });
  });

  const idxBySlug = new Map(nodes.map((nd, idx) => [nd.slug, idx]));
  const pairMap = new Map();
  for (const key of directedSet) {
    const [src, dst] = key.split('\u0000');
    const a = src < dst ? src : dst;
    const b = src < dst ? dst : src;
    const pairKey = `${a}\u0000${b}`;
    if (!pairMap.has(pairKey)) {
      const srcIdx = idxBySlug.get(src);
      const dstIdx = idxBySlug.get(dst);
      pairMap.set(pairKey, {
        source: src,
        target: dst,
        sourceIndex: srcIdx,
        targetIndex: dstIdx,
        bidirectional: directedSet.has(`${dst}\u0000${src}`),
        span: Math.abs(dstIdx - srcIdx),
      });
    }
  }
  const edges = [...pairMap.values()].sort((a, b) => (a.span - b.span) || (a.sourceIndex - b.sourceIndex));

  return { nodes, edges, groups };
}

export function buildWikiFocusMindMap(entries = [], focusSlug = '') {
  const rawList = Array.isArray(entries) ? entries : [];
  const bySlug = new Map();
  for (const item of rawList) {
    const slug = String(item?.slug || '').trim();
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      title: String(item?.title || slug),
      category: String(item?.category || 'uncategorized'),
      tags: Array.isArray(item?.tags) ? item.tags.map(String) : [],
      expired: Boolean(item?.expired),
      links: Array.isArray(item?.links) ? [...new Set(item.links.map((l) => String(l || '').trim()).filter(Boolean))] : [],
    });
  }
  const slugs = [...bySlug.keys()];
  if (!slugs.length) {
    return {
      centerSlug: '',
      center: null,
      incoming: [],
      outgoing: [],
      mutual: [],
      incomingCount: 0,
      outgoingCount: 0,
      mutualCount: 0,
    };
  }
  const centerSlug = bySlug.has(String(focusSlug || '').trim()) ? String(focusSlug).trim() : slugs[0];
  const centerInfo = bySlug.get(centerSlug);
  const outSet = new Set(centerInfo.links.filter((dst) => dst !== centerSlug && bySlug.has(dst)));
  const inSet = new Set();
  for (const [src, info] of bySlug.entries()) {
    if (src !== centerSlug && info.links.includes(centerSlug)) {
      inSet.add(src);
    }
  }
  const toItem = (s) => {
    const info = bySlug.get(s);
    const mutual = outSet.has(s) && inSet.has(s);
    return {
      slug: s,
      title: info.title,
      category: info.category,
      mutual,
      linkCount: info.links.filter((dst) => dst !== s && bySlug.has(dst)).length,
    };
  };
  const mutual = [...outSet].filter((s) => inSet.has(s)).sort().map(toItem);
  const incoming = [...inSet].sort((a, b) => (Number(outSet.has(b)) - Number(outSet.has(a))) || a.localeCompare(b)).map(toItem);
  const outgoing = [...outSet].sort((a, b) => (Number(inSet.has(b)) - Number(inSet.has(a))) || a.localeCompare(b)).map(toItem);

  return {
    centerSlug,
    center: {
      slug: centerSlug,
      title: centerInfo.title,
      category: centerInfo.category,
      inDegree: inSet.size,
      outDegree: outSet.size,
      degree: new Set([...inSet, ...outSet]).size,
    },
    incoming,
    outgoing,
    mutual,
    incomingCount: inSet.size,
    outgoingCount: outSet.size,
    mutualCount: mutual.length,
  };
}

export function buildTaskDagWaves(tasks = []) {
  const list = Array.isArray(tasks) ? tasks.filter((t) => t && t.id) : [];
  if (!list.length) return [];
  const byId = new Map();
  for (const t of list) byId.set(String(t.id), t);
  const depsById = new Map();
  for (const t of list) {
    const id = String(t.id);
    const rawDeps = Array.isArray(t.dependsOn)
      ? t.dependsOn
      : (Array.isArray(t.depends_on) ? t.depends_on : (Array.isArray(t.blocked_by) ? t.blocked_by : []));
    const validDeps = [...new Set(rawDeps.map(String))].filter((d) => d !== id && byId.has(d));
    depsById.set(id, validDeps);
  }
  const placed = new Set();
  const waves = [];
  for (let pass = 0; pass < list.length && placed.size < list.length; pass += 1) {
    const wave = [];
    for (const t of list) {
      const id = String(t.id);
      if (placed.has(id)) continue;
      const deps = depsById.get(id) || [];
      if (deps.every((d) => placed.has(d))) wave.push(t);
    }
    if (!wave.length) break;
    waves.push(wave);
    for (const t of wave) placed.add(String(t.id));
  }
  const cyclic = list.filter((t) => !placed.has(String(t.id)));
  if (cyclic.length) {
    waves.push(cyclic.map((t) => ({ ...t, _cycle: true })));
  }
  return waves;
}

export function buildBacklinksIndex(wikiPages = []) {
  const pages = Array.isArray(wikiPages) ? wikiPages : [];
  const sets = new Map();
  const addEdge = (src, tgt) => {
    const s = String(src || '').trim();
    const t = String(tgt || '').trim();
    if (!s || !t || s === t) return;
    if (!sets.has(t)) sets.set(t, new Set());
    sets.get(t).add(s);
  };
  for (const p of pages) {
    if (!p || !p.slug) continue;
    const srcSlug = String(p.slug).trim();
    if (Array.isArray(p.links)) {
      for (const t of p.links) addEdge(srcSlug, t);
    } else {
      const rawBody = String(p.body || p.raw || '');
      if (rawBody) {
        const stripped = rawBody.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
        const re = /\[\[([a-zA-Z0-9_-]+)(?:\|[^\]\n]+)?\]\]/g;
        let m;
        while ((m = re.exec(stripped)) !== null) {
          addEdge(srcSlug, m[1]);
        }
      }
    }
  }
  const out = {};
  for (const [targetSlug, srcSet] of [...sets.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    out[targetSlug] = [...srcSet].sort();
  }
  return out;
}

export function extractMarkdownToc(markdownText = '') {
  let body = String(markdownText ?? '').replace(/\r\n/g, '\n');
  if (!body.trim()) return [];
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n+|$)/.exec(body);
  if (fmMatch) body = body.slice(fmMatch[0].length);
  const lines = body.split('\n');
  const toc = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hm = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (!hm) continue;
    const cleanText = hm[2]
      .replace(/\[\[([a-zA-Z0-9_-]+)(?:\|([^\]]+))?\]\]/g, (_m, s, lbl) => (lbl ? lbl.trim() : s))
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .trim();
    if (cleanText) {
      toc.push({ level: hm[1].length, text: cleanText, index: toc.length });
    }
  }
  return toc;
}

export function buildCommandPaletteItems(snapshot = {}) {
  const items = [];
  const views = Array.isArray(snapshot?.allowedViews) && snapshot.allowedViews.length
    ? snapshot.allowedViews
    : ['overview', 'board', 'wiki', 'workflows', 'skills', 'subagents'];
  for (const v of views) {
    const name = String(v || '').trim();
    if (!name) continue;
    items.push({
      id: `view:${name}`,
      title: `Switch to ${name.charAt(0).toUpperCase() + name.slice(1)}`,
      subtitle: 'HUD Tab',
      category: 'views',
      action: { type: 'view', target: name },
    });
  }
  for (const s of Array.isArray(snapshot?.catalog?.skills) ? snapshot.catalog.skills : []) {
    if (!s?.name) continue;
    items.push({
      id: `skill:${s.name}`,
      title: `/${s.name}`,
      subtitle: String(s.howToUse || s.category || 'Skill'),
      category: 'skills',
      action: { type: 'skill', target: String(s.name) },
    });
  }
  for (const a of Array.isArray(snapshot?.catalog?.subagents) ? snapshot.catalog.subagents : []) {
    if (!a?.name) continue;
    items.push({
      id: `subagent:${a.name}`,
      title: String(a.name),
      subtitle: String(a.whenToUse || a.lane || 'Role Subagent'),
      category: 'subagents',
      action: { type: 'subagent', target: String(a.name) },
    });
  }
  const seenArt = new Set();
  const addArt = (relFile, title, kind) => {
    const f = String(relFile || '').trim();
    if (!f || seenArt.has(f)) return;
    seenArt.add(f);
    items.push({
      id: `artifact:${f}`,
      title: String(title || f),
      subtitle: `${kind}: ${f}`,
      category: 'artifacts',
      action: { type: 'artifact', target: f, title: String(title || f), kind: String(kind || 'artifact') },
    });
  };
  for (const p of Array.isArray(snapshot?.reviews?.ralplan?.planningArtifacts) ? snapshot.reviews.ralplan.planningArtifacts : []) {
    addArt(p, p.split('/').pop(), 'ralplan');
  }
  for (const h of Array.isArray(snapshot?.reviews?.hyperplan) ? snapshot.reviews.hyperplan : []) {
    addArt(h?.file, h?.file?.split('/').pop(), 'hyperplan');
  }
  for (const c of Array.isArray(snapshot?.reviews?.codeReviews) ? snapshot.reviews.codeReviews : []) {
    addArt(c?.file, c?.file?.split('/').pop(), 'review');
  }
  for (const r of Array.isArray(snapshot?.research) ? snapshot.research : []) {
    addArt(r?.file, r?.title, 'research');
  }
  for (const kind of ['plans', 'specs', 'handoffs', 'ideas', 'asks']) {
    for (const item of Array.isArray(snapshot?.artifacts?.[kind]) ? snapshot.artifacts[kind] : []) {
      addArt(item?.file, item?.title, kind);
    }
  }
  if (snapshot?.ultragoal?.briefPath) addArt(snapshot.ultragoal.briefPath, 'Ultragoal Brief', 'ultragoal');
  if (snapshot?.ultragoal?.notepadPath) addArt(snapshot.ultragoal.notepadPath, 'Ultragoal Notepad', 'ultragoal');
  for (const e of Array.isArray(snapshot?.wiki?.entries) ? snapshot.wiki.entries : []) {
    if (!e?.slug) continue;
    items.push({
      id: `wiki:${e.slug}`,
      title: String(e.title || e.slug),
      subtitle: `omagy_wiki/${e.slug}.md (${e.category || 'wiki'})`,
      category: 'wiki',
      action: { type: 'wiki', target: String(e.slug) },
    });
  }
  for (const n of Array.isArray(snapshot?.board?.notes) ? snapshot.board.notes : []) {
    if (!n?.id) continue;
    const assigneeHint = n.assignee ? ` · ${n.assignee}` : '';
    const tagHint = Array.isArray(n.tags) && n.tags.length ? ` · ${n.tags.slice(0, 3).join(', ')}` : '';
    items.push({
      id: `board:${n.id}`,
      title: String(n.title || n.id),
      subtitle: `[${n.kind || 'note'}] ${n.status || 'todo'}${n.priority && n.priority !== 'medium' ? ` · ${n.priority}` : ''}${assigneeHint}${tagHint}`,
      category: 'board',
      action: { type: 'board', target: String(n.id) },
    });
  }
  return items;
}

export function highlightMatch(rawText, rawQuery) {
  const escHtml = (v) => String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const str = String(rawText ?? '');
  const q = String(rawQuery || '').trim();
  if (!q) return escHtml(str);
  const escapedRe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escapedRe})`, 'gi');
  return str.split(re).map((part, idx) => (
    idx % 2 === 1 ? `<mark class="hud-mark">${escHtml(part)}</mark>` : escHtml(part)
  )).join('');
}

export function renderHudIcon(name, size = 14, extraClass = '') {
  const escAttr = (v) => String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const px = Number.isFinite(Number(size)) ? Math.max(12, Math.min(32, Math.round(Number(size)))) : 14;
  const key = String(name || '').trim().toLowerCase();
  const paths = {
    brand: '<path d="M8 2.2 13 5v6l-5 2.8L3 11V5l5-2.8Z"/><path d="M8 7.8 12.8 5.1M8 7.8 3.2 5.1M8 7.8v5.8"/>',
    overview: '<rect x="2.25" y="2.25" width="4.75" height="5.25" rx="1.4"/><rect x="9" y="2.25" width="4.75" height="3.25" rx="1.4"/><rect x="9" y="7.5" width="4.75" height="6.25" rx="1.4"/><rect x="2.25" y="9.5" width="4.75" height="4.25" rx="1.4"/>',
    workflows: '<circle cx="3.5" cy="8" r="1.75"/><circle cx="8" cy="4" r="1.75"/><circle cx="12.5" cy="8" r="1.75"/><circle cx="8" cy="12" r="1.75"/><path d="M4.9 6.8 6.6 5.2M9.4 5.2l1.7 1.6M9.4 10.8l1.7-1.6M4.9 9.2l1.7 1.6"/>',
    skills: '<path d="M8.8 2 3.5 9h4.1l-.5 5 5.4-7H8.4l.4-5Z"/>',
    subagents: '<circle cx="8" cy="5.25" r="2.25"/><path d="M3.25 13a4.75 4.75 0 0 1 9.5 0"/><circle cx="13" cy="6.25" r="1.35"/><circle cx="3" cy="6.25" r="1.35"/>',
    wiki: '<path d="M2.75 3.75A1.75 1.75 0 0 1 4.5 2h3.5v11.5H4.5a1.75 1.75 0 0 0-1.75 1.75V3.75Z"/><path d="M13.25 3.75A1.75 1.75 0 0 0 11.5 2H8v11.5h3.5a1.75 1.75 0 0 1 1.75 1.75V3.75Z"/>',
    board: '<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M6 2.5v11M10 2.5v7.5"/>',
    search: '<circle cx="7.25" cy="7.25" r="4.5"/><path d="m10.7 10.7 2.8 2.8"/>',
    handoff: '<path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M8.5 2.5h5v5"/><path d="M7.5 8.5 13.3 2.7"/>',
    pause: '<rect x="4" y="3" width="2.75" height="10" rx="1"/><rect x="9.25" y="3" width="2.75" height="10" rx="1"/>',
    play: '<path d="M4.75 3.3 12.6 8l-7.85 4.7V3.3Z"/>',
    cancel: '<circle cx="8" cy="8" r="5.5"/><path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/>',
    copy: '<rect x="5.5" y="5.5" width="7.75" height="7.75" rx="1.6"/><path d="M3.75 10.5H3.5A1.5 1.5 0 0 1 2 9V3.5A1.5 1.5 0 0 1 3.5 2H9a1.5 1.5 0 0 1 1.5 1.5v.25"/>',
    preview: '<path d="M1.75 8s2.4-4.25 6.25-4.25S14.25 8 14.25 8s-2.4 4.25-6.25 4.25S1.75 8 1.75 8Z"/><circle cx="8" cy="8" r="1.75"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8"/>',
    doctor: '<path d="M8 2.25 13 4.3v3.6c0 3.05-2.1 5.3-5 6.1-2.9-.8-5-3.05-5-6.1V4.3L8 2.25Z"/><path d="M8 5.6v4.6M5.7 7.9h4.6"/>',
    orbit: '<circle cx="8" cy="8" r="2"/><ellipse cx="8" cy="8" rx="6" ry="2.6" transform="rotate(-28 8 8)"/>',
    reset: '<path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L2.8 6.3"/><path d="M2.8 3.2v3.1h3.1"/>',
    map: '<circle cx="8" cy="8" r="2"/><circle cx="3" cy="3.8" r="1.5"/><circle cx="13" cy="3.8" r="1.5"/><circle cx="3" cy="12.2" r="1.5"/><circle cx="13" cy="12.2" r="1.5"/><path d="M4.2 4.8 6.4 6.7M11.8 4.8 9.6 6.7M4.2 11.2 6.4 9.3M11.8 11.2 9.6 9.3"/>',
    focus: '<circle cx="8" cy="8" r="2.1"/><circle cx="8" cy="8" r="5.25"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6"/>',
    fit: '<path d="M2.5 5.5v-3h3M13.5 5.5v-3h-3M2.5 10.5v3h3M13.5 10.5v3h-3"/>',
    list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.75" cy="4" r=".75" fill="currentColor" stroke="none"/><circle cx="2.75" cy="8" r=".75" fill="currentColor" stroke="none"/><circle cx="2.75" cy="12" r=".75" fill="currentColor" stroke="none"/>',
    check: '<path d="m3.25 8.25 3.1 3.1 6.4-6.7"/>',
    pulse: '<path d="M1.75 8.25h2.6l1.7-4 2.4 7.5 1.85-4.25h3.95"/>',
    warn: '<path d="M8 2.4 14 13H2L8 2.4Z"/><path d="M8 6.4v3"/><circle cx="8" cy="11.2" r=".6" fill="currentColor" stroke="none"/>',
    shield: '<path d="M8 2.25 13 4.2v3.7c0 3.05-2.1 5.25-5 6.05-2.9-.8-5-3-5-6.05V4.2L8 2.25Z"/><path d="m5.8 8.1 1.5 1.5 3.1-3.2"/>',
    spark: '<path d="M8 2 9.4 6.6 14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4L8 2Z"/>',
    link: '<path d="M6.4 9.6 9.6 6.4"/><path d="M5.5 11.7a2.6 2.6 0 0 1-1.8-4.4l1.5-1.5a2.6 2.6 0 0 1 3.7 0"/><path d="M10.5 4.3a2.6 2.6 0 0 1 1.8 4.4l-1.5 1.5a2.6 2.6 0 0 1-3.7 0"/>',
    book: '<path d="M3.25 2.75h8.25a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H3.25v-12Z"/><path d="M5.75 2.75v12"/>',
    layers: '<path d="m8 2.25 5.5 3-5.5 3-5.5-3 5.5-3Z"/><path d="m2.5 8.1 5.5 3 5.5-3"/><path d="m2.5 10.9 5.5 3 5.5-3"/>',
    folder: '<path d="M2 4.3A1.4 1.4 0 0 1 3.4 2.9h2.7l1.5 1.6h5A1.4 1.4 0 0 1 14 5.9v5.8a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 11.7V4.3Z"/>',
    activity: '<path d="M2.5 12.5h11"/><path d="M4.2 10.2V7.2M8 10.2V4.2M11.8 10.2V6"/>',
    branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7v1a2.5 2.5 0 0 1-2.5 2.5H4.5"/>',
    pull: '<path d="M8 2.5v7.5M5 7.5 8 10.5l3-3"/><path d="M3 13h10"/>',
    push: '<path d="M8 10.5V3M5 5.5 8 2.5l3 3"/><path d="M3 13h10"/>',
    user: '<circle cx="8" cy="5.25" r="2.5"/><path d="M3 13.25a5 5 0 0 1 10 0"/>',
  };
  const body = Object.prototype.hasOwnProperty.call(paths, key) ? paths[key] : '<circle cx="8" cy="8" r="5"/>';
  const cls = extraClass ? ('hud-icon ' + String(extraClass).replace(/[^a-zA-Z0-9 _-]/g, '').trim()) : 'hud-icon';
  return `<svg class="${escAttr(cls)}" width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function renderRadialGaugeSvg(pct, label = '', sublabel = '', tone = 'primary', size = 64) {
  const escHtml = (v) => String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const rawNum = Number(pct);
  const clamped = Number.isFinite(rawNum) ? Math.max(0, Math.min(100, Math.round(rawNum))) : 0;
  const px = Number.isFinite(Number(size)) ? Math.max(52, Math.min(96, Math.round(Number(size)))) : 64;
  const r = 26;
  const circ = Number((2 * Math.PI * r).toFixed(2));
  const offset = Number((circ * (1 - clamped / 100)).toFixed(2));
  const toneKey = ['primary', 'ok', 'warn', 'danger'].includes(String(tone)) ? String(tone) : 'primary';
  const safeLabel = escHtml(label);
  const safeSub = escHtml(sublabel);
  const aria = escHtml((label ? String(label) + ': ' : '') + clamped + '%' + (sublabel ? ' (' + String(sublabel) + ')' : ''));
  const metaHtml = (safeLabel || safeSub)
    ? `<span class="radial-gauge-meta">${safeLabel ? `<span class="radial-gauge-label">${safeLabel}</span>` : ''}${safeSub ? `<span class="radial-gauge-sub">${safeSub}</span>` : ''}</span>`
    : '';
  return `<div class="radial-gauge radial-gauge-${toneKey}"><svg class="radial-gauge-svg" width="${px}" height="${px}" viewBox="0 0 64 64" role="img" aria-label="${aria}"><circle class="radial-gauge-track" cx="32" cy="32" r="${r}"/><circle class="radial-gauge-arc" cx="32" cy="32" r="${r}" stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 32 32)"/><text class="radial-gauge-pct" x="32" y="32">${clamped}%</text></svg>${metaHtml}</div>`;
}

export function computeWikiVisualMetrics(entries = [], lint = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.slug) : [];
  const totalPages = list.length;
  const slugSet = new Set(list.map((e) => String(e.slug).trim()).filter(Boolean));
  const degreeBySlug = new Map();
  for (const s of slugSet) degreeBySlug.set(s, 0);
  const edgeSeen = new Set();
  for (const item of list) {
    const src = String(item.slug).trim();
    if (!slugSet.has(src)) continue;
    const rawLinks = Array.isArray(item.links) ? item.links : [];
    for (const rawTgt of rawLinks) {
      const tgt = String(rawTgt || '').trim();
      if (!tgt || tgt === src || !slugSet.has(tgt)) continue;
      const key = src < tgt ? `${src}|${tgt}` : `${tgt}|${src}`;
      if (edgeSeen.has(key)) continue;
      edgeSeen.add(key);
      degreeBySlug.set(src, (degreeBySlug.get(src) || 0) + 1);
      degreeBySlug.set(tgt, (degreeBySlug.get(tgt) || 0) + 1);
    }
  }
  const totalEdges = edgeSeen.size;
  const avgDegree = totalPages > 0 ? Number(((totalEdges * 2) / totalPages).toFixed(1)) : 0;
  let connectedPages = 0;
  let zeroDegreePages = 0;
  for (const deg of degreeBySlug.values()) {
    if (deg > 0) connectedPages += 1;
    else zeroDegreePages += 1;
  }
  const safeLint = lint && typeof lint === 'object' ? lint : {};
  const lintArrays = [
    safeLint.missingFrontmatter,
    safeLint.unknownCategories,
    safeLint.danglingLinks,
    safeLint.orphanPages,
    safeLint.expiredPages,
  ];
  const lintIssueCount = lintArrays.reduce((acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
  const orphanCount = Array.isArray(safeLint.orphanPages) ? safeLint.orphanPages.length : zeroDegreePages;
  const penaltyPerIssue = totalPages > 0 ? Math.min(25, Math.ceil(100 / Math.max(4, totalPages))) : 15;
  const healthScore = Math.max(0, Math.min(100, Math.round(100 - lintIssueCount * penaltyPerIssue)));
  const catCounts = new Map();
  for (const item of list) {
    const cat = String(item.category || 'default').trim() || 'default';
    catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
  }
  const categories = [...catCounts.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .map(([category, count]) => ({
      category,
      count,
      pct: totalPages > 0 ? Math.round((count / totalPages) * 100) : 0,
    }));
  return {
    totalPages,
    totalEdges,
    avgDegree,
    connectedPages,
    orphanCount,
    lintIssueCount,
    healthScore,
    categories,
  };
}

export function renderModelTierMeter(tier = 'inherit') {
  const levels = { flash_lite: 1, flash: 2, inherit: 3, pro: 4 };
  const raw = String(tier || 'inherit').trim();
  const key = Object.prototype.hasOwnProperty.call(levels, raw) ? raw : 'inherit';
  const active = levels[key];
  const segs = [1, 2, 3, 4]
    .map((n) => `<span class="model-tier-seg${n <= active ? ' is-on' : ''}" aria-hidden="true"></span>`)
    .join('');
  return `<span class="model-tier-meter" data-tier="${key}" role="img" aria-label="Model tier ${key}, level ${active} of 4">${segs}<span class="model-tier-label">${key}</span></span>`;
}

export function getCategoryAccentKey(label = '') {
  const s = String(label || '').trim().toLowerCase();
  if (!s) return 'default';
  if (s.includes('orchestrat')) return 'orchestration';
  if (s.includes('plan') || s.includes('architect')) return 'planning';
  if (s.includes('execut') || s.includes('team') || s.includes('debug')) return 'execution';
  if (s.includes('discover')) return 'discovery';
  if (s.includes('research') || s.includes('analy')) return 'research';
  if (s.includes('review') || s.includes('verif') || s.includes('qa') || s.includes('clean')) return 'review';
  if (s.includes('design') || s.includes('visual') || s.includes('proto')) return 'design';
  if (s.includes('knowledge') || s.includes('control') || s.includes('setup')) return 'knowledge';
  return 'default';
}

export function escapeHudHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBoardStatusLabel(status) {
  const labels = {
    idea: 'Idea',
    todo: 'Todo',
    'in-progress': 'In Progress',
    blocked: 'Blocked',
    done: 'Done',
    archived: 'Archived',
  };
  const k = String(status || 'todo');
  return Object.prototype.hasOwnProperty.call(labels, k) ? labels[k] : k;
}

export function formatBoardKindBadge(kind) {
  const metaMap = {
    'bug-report': { label: 'BUG', cls: 'board-kind-bug' },
    idea: { label: 'IDEA', cls: 'board-kind-idea' },
    task: { label: 'TASK', cls: 'board-kind-task' },
    note: { label: 'NOTE', cls: 'board-kind-note' },
  };
  const k = String(kind || 'note');
  const meta = Object.prototype.hasOwnProperty.call(metaMap, k) ? metaMap[k] : metaMap.note;
  return `<span class="board-kind-badge ${meta.cls}">${meta.label}</span>`;
}

export function formatBoardPriorityPill(priority) {
  const p = String(priority || 'medium').toLowerCase();
  const cls = p === 'critical' ? 'board-prio-critical' : (p === 'high' ? 'board-prio-high' : '');
  return `<span class="badge ${cls}">${escapeHudHtml(p)}</span>`;
}

export function renderBoardAlertHtml(err, inDrawer = false) {
  if (!err) return '';
  const isConflict = err.code === 'conflict';
  const tone = isConflict ? 'board-alert-warn' : 'board-alert-danger';
  const alertId = inDrawer ? 'board-drawer-error' : 'board-form-error';
  const reloadAction = inDrawer ? 'reload-drawer-note' : 'reload-conflict';
  const dismissAction = inDrawer ? 'dismiss-drawer-error' : 'dismiss-error';
  const reloadBtn = isConflict
    ? `<button type="button" class="action-btn" data-board-action="${reloadAction}" data-note-id="${escapeHudHtml(err.noteId || '')}">Reload Latest</button>`
    : '';
  return `
    <div id="${alertId}" class="board-alert ${tone}" role="alert">
      <span>${escapeHudHtml(err.message)}</span>
      <div class="row-wrap-sm">
        ${reloadBtn}
        <button type="button" class="action-btn" data-board-action="${dismissAction}" aria-label="Dismiss alert">Dismiss</button>
      </div>
    </div>`;
}

export function renderBoardComposerHtml(draft = {}, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const d = draft && typeof draft === 'object' ? draft : {};
  const busy = Boolean(opts && opts.boardBusy);
  const errFields = Array.isArray(opts?.errorState?.fields) ? opts.errorState.fields : [];
  const titleInvalidAttr = errFields.includes('title') ? ' aria-invalid="true" aria-describedby="board-form-error"' : '';
  const assigneeInvalidAttr = errFields.includes('assignee') ? ' aria-invalid="true" aria-describedby="board-form-error"' : '';
  const bodyInvalidAttr = (errFields.includes('body') || errFields.includes('content'))
    ? ' aria-invalid="true" aria-describedby="board-form-error"'
    : '';
  const dis = busy ? ' disabled' : '';
  return `
    <div class="board-composer-panel">
      <h3 class="fw-600 fs-13 hud-heading-reset mb-sm">New Board Note</h3>
      <form class="board-form-grid" data-board-form="create">
        <div class="board-form-field">
          <label class="board-form-label" for="board-new-title">Title <span class="muted">(required)</span></label>
          <input id="board-new-title" name="title" data-board-draft="title" type="text" class="board-input" maxlength="200" required${titleInvalidAttr} value="${escapeHudHtml(d.title || '')}" placeholder="Short single-line summary\u2026" />
        </div>
        <div class="board-form-row">
          <div class="board-form-field">
            <label class="board-form-label" for="board-new-kind">Kind</label>
            <select id="board-new-kind" name="kind" data-board-draft="kind" class="board-select">
              ${['bug-report', 'idea', 'task', 'note'].map((k) => `<option value="${k}" ${d.kind === k ? 'selected' : ''}>${escapeHudHtml(k)}</option>`).join('')}
            </select>
          </div>
          <div class="board-form-field">
            <label class="board-form-label" for="board-new-status">Status</label>
            <select id="board-new-status" name="status" data-board-draft="status" class="board-select">
              ${activeStatuses.map((st) => `<option value="${st}" ${d.status === st ? 'selected' : ''}>${escapeHudHtml(formatBoardStatusLabel(st))}</option>`).join('')}
            </select>
          </div>
          <div class="board-form-field">
            <label class="board-form-label" for="board-new-priority">Priority</label>
            <select id="board-new-priority" name="priority" data-board-draft="priority" class="board-select">
              ${['low', 'medium', 'high', 'critical'].map((p) => `<option value="${p}" ${d.priority === p ? 'selected' : ''}>${escapeHudHtml(p)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="board-form-row-2">
          <div class="board-form-field">
            <label class="board-form-label" for="board-new-assignee">Assignee <span class="muted">(optional)</span></label>
            <input id="board-new-assignee" name="assignee" data-board-draft="assignee" type="text" class="board-input" maxlength="64" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"${assigneeInvalidAttr} value="${escapeHudHtml(d.assignee || '')}" placeholder="@alice or Alex Kim" />
          </div>
          <div class="board-form-field">
            <label class="board-form-label" for="board-new-tags">Tags (comma-separated)</label>
            <input id="board-new-tags" name="tags" data-board-draft="tags" type="text" class="board-input" value="${escapeHudHtml(d.tags || '')}" placeholder="hud, bug, v0.16" />
          </div>
        </div>
        <div class="board-form-field">
          <label class="board-form-label" for="board-new-body">Markdown Details</label>
          <textarea id="board-new-body" name="body" data-board-draft="body" class="board-textarea" rows="5"${bodyInvalidAttr} placeholder="Context, repro steps, acceptance criteria\u2026">${escapeHudHtml(d.body || '')}</textarea>
        </div>
        <div class="row-wrap-sm">
          <button type="submit" class="action-btn action-btn-primary"${dis}>${busy ? 'Creating\u2026' : 'Create Note'}</button>
          <button type="button" class="action-btn" data-board-action="cancel-composer"${dis}>Cancel</button>
        </div>
      </form>
    </div>`;
}

export function renderBoardCardHtml(note, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const busy = Boolean(opts && opts.boardBusy);
  const pendingArchiveId = String(opts?.pendingArchiveId || '');
  const dis = busy ? ' disabled' : '';
  const tags = (Array.isArray(note.tags) ? note.tags : []).slice(0, 5);
  const assigneeText = String(note.assignee || '').trim();
  const assigneeHtml = assigneeText
    ? `<span class="badge board-assignee-badge" title="Assignee: ${escapeHudHtml(assigneeText)}">${renderHudIcon('user', 12)}<span>${escapeHudHtml(assigneeText)}</span></span>`
    : '';
  const previewSrc = String(note.bodyPreview || '').trim();
  const previewHtml = previewSrc
    ? `<div class="board-card-preview">${renderSafeMarkdown(previewSrc, { preview: true })}</div>`
    : '';
  const titleText = String(note.title || note.id || '');
  const titleEsc = escapeHudHtml(titleText);
  const idEsc = escapeHudHtml(note.id || '');
  const hashEsc = escapeHudHtml(note.fileHash || '');
  const statusOptions = activeStatuses.map((st) =>
    `<option value="${st}" ${note.status === st ? 'selected' : ''}>${escapeHudHtml(formatBoardStatusLabel(st))}</option>`
  ).join('');
  const archivedOption = note.status === 'archived' ? '<option value="archived" selected>Archived</option>' : '';
  let archiveOrRestoreControl = '';
  if (note.status === 'archived') {
    archiveOrRestoreControl = `<button type="button" class="action-btn action-btn-primary" data-board-action="restore-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Restore ${titleEsc}"${dis}>Restore</button>`;
  } else if (pendingArchiveId && pendingArchiveId === note.id) {
    archiveOrRestoreControl = `<span class="update-confirm-bar">
      <span>Archive note?</span>
      <button type="button" class="action-btn action-btn-primary" data-board-action="confirm-archive-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Confirm Archive ${titleEsc}"${dis}>Confirm Archive</button>
      <button type="button" class="action-btn" data-board-action="cancel-archive-note" data-note-id="${idEsc}" aria-label="Cancel Archive ${titleEsc}"${dis}>Cancel</button>
    </span>`;
  } else {
    archiveOrRestoreControl = `<button type="button" class="action-btn" data-board-action="archive-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Archive ${titleEsc}"${dis}>Archive</button>`;
  }
  const canDrag = Boolean(opts?.draggable && note.status !== 'archived' && !busy);
  const dragAttrs = canDrag
    ? ` draggable="true" data-note-status="${escapeHudHtml(note.status || '')}" data-note-hash="${hashEsc}"`
    : '';
  return `
    <article class="board-card board-card-clickable${canDrag ? ' board-card-draggable' : ''}" data-note-id="${idEsc}" data-board-card-open="${idEsc}"${dragAttrs}>
      <div class="board-card-head">
        <div class="row-wrap-sm">
          ${formatBoardKindBadge(note.kind)}
          ${formatBoardPriorityPill(note.priority)}
          <code class="fs-12 muted">${idEsc}</code>
        </div>
        ${note.updated ? `<span class="muted fs-12 tabular">${escapeHudHtml(formatShortTime(note.updated))}</span>` : ''}
      </div>
      <button type="button" class="board-card-title board-card-title-btn" data-board-action="open-note" data-note-id="${idEsc}" aria-label="Open ${titleEsc}">${titleEsc}</button>
      ${previewHtml}
      ${(assigneeHtml || tags.length) ? `<div class="row-wrap-sm">${assigneeHtml}${tags.map((t) => `<span class="badge">${escapeHudHtml(t)}</span>`).join('')}</div>` : ''}
      <div class="board-card-actions">
        <select class="board-status-select" aria-label="Move ${titleEsc} to status" data-board-action="move-status" data-note-id="${idEsc}" data-note-hash="${hashEsc}"${dis}>
          ${statusOptions}${archivedOption}
        </select>
        <div class="board-card-action-btns">
          ${archiveOrRestoreControl}
          <button type="button" class="action-btn" data-board-action="autopilot-note" data-note-id="${idEsc}" data-note-title="${titleEsc}" aria-label="Start ($autopilot) ${titleEsc}" title="Launch /autopilot workflow (interview, plan, execute) from this note">${renderHudIcon('spark', 12)}<span>Autopilot</span></button>
        </div>
      </div>
    </article>`;
}

export function renderBoardDrawerReadHtml(note, opts = {}) {
  const alertHtml = renderBoardAlertHtml(opts?.errorState || null, true);
  const tagsHtml = (Array.isArray(note.tags) ? note.tags : [])
    .map((t) => `<span class="badge">${escapeHudHtml(t)}</span>`)
    .join('');
  const metaHtml = `
    <div class="board-drawer-meta">
      ${formatBoardKindBadge(note.kind)}
      <span class="badge badge-active">${escapeHudHtml(formatBoardStatusLabel(note.status))}</span>
      ${formatBoardPriorityPill(note.priority)}
      <code>${escapeHudHtml(note.id || '')}</code>
      ${note.assignee ? `<span class="badge board-assignee-badge" title="Assignee">${renderHudIcon('user', 12)}<span>${escapeHudHtml(note.assignee)}</span></span>` : ''}
      ${note.author ? `<span class="muted fs-12">${escapeHudHtml(note.author)}</span>` : ''}
      ${note.updated ? `<span class="muted fs-12 tabular">Updated ${escapeHudHtml(formatShortTime(note.updated))}</span>` : ''}
      ${tagsHtml}
    </div>`;
  const bodyMd = note.body && String(note.body).trim()
    ? '<div class="drawer-markdown-body md-reveal">' + renderSafeMarkdown(note.body) + '</div>'
    : '<div class="muted fs-12">No markdown body yet. Click Edit to add details.</div>';
  return alertHtml + metaHtml + bodyMd;
}

export function renderBoardDrawerEditHtml(note, draft, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const saving = Boolean(opts && opts.saving);
  const errState = opts?.errorState || null;
  const errFields = Array.isArray(errState?.fields) ? errState.fields : [];
  const titleInvalidAttr = errFields.includes('title') ? ' aria-invalid="true" aria-describedby="board-drawer-error"' : '';
  const assigneeInvalidAttr = errFields.includes('assignee') ? ' aria-invalid="true" aria-describedby="board-drawer-error"' : '';
  const bodyInvalidAttr = (errFields.includes('body') || errFields.includes('content'))
    ? ' aria-invalid="true" aria-describedby="board-drawer-error"'
    : '';
  const d = draft && typeof draft === 'object' ? draft : {};
  const statusChoices = [...activeStatuses, ...(d.status === 'archived' ? ['archived'] : [])];
  const dis = saving ? ' disabled' : '';
  return `
    ${renderBoardAlertHtml(errState, true)}
    <form class="board-form-grid" data-board-form="drawer-edit">
      <div class="board-form-field">
        <label class="board-form-label" for="board-drawer-title-input">Title <span class="muted">(required)</span></label>
        <input id="board-drawer-title-input" name="title" type="text" class="board-input" maxlength="200" required${titleInvalidAttr} value="${escapeHudHtml(d.title || '')}" />
      </div>
      <div class="board-form-row">
        <div class="board-form-field">
          <label class="board-form-label" for="board-drawer-kind-input">Kind</label>
          <select id="board-drawer-kind-input" name="kind" class="board-select">
            ${['bug-report', 'idea', 'task', 'note'].map((k) => `<option value="${k}" ${d.kind === k ? 'selected' : ''}>${escapeHudHtml(k)}</option>`).join('')}
          </select>
        </div>
        <div class="board-form-field">
          <label class="board-form-label" for="board-drawer-status-input">Status</label>
          <select id="board-drawer-status-input" name="status" class="board-select">
            ${statusChoices.map((st) => `<option value="${st}" ${d.status === st ? 'selected' : ''}>${escapeHudHtml(formatBoardStatusLabel(st))}</option>`).join('')}
          </select>
        </div>
        <div class="board-form-field">
          <label class="board-form-label" for="board-drawer-prio-input">Priority</label>
          <select id="board-drawer-prio-input" name="priority" class="board-select">
            ${['low', 'medium', 'high', 'critical'].map((p) => `<option value="${p}" ${d.priority === p ? 'selected' : ''}>${escapeHudHtml(p)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="board-form-row-2">
        <div class="board-form-field">
          <label class="board-form-label" for="board-drawer-assignee-input">Assignee <span class="muted">(optional)</span></label>
          <input id="board-drawer-assignee-input" name="assignee" type="text" class="board-input" maxlength="64" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next"${assigneeInvalidAttr} value="${escapeHudHtml(d.assignee || '')}" placeholder="@alice or Alex Kim" />
        </div>
        <div class="board-form-field">
          <label class="board-form-label" for="board-drawer-tags-input">Tags (comma-separated)</label>
          <input id="board-drawer-tags-input" name="tags" type="text" class="board-input" value="${escapeHudHtml(d.tags || '')}" placeholder="hud, sse, triage" />
        </div>
      </div>
      <div class="board-form-field">
        <label class="board-form-label" for="board-drawer-body-input">Markdown Body</label>
        <textarea id="board-drawer-body-input" name="body" class="board-textarea" rows="10"${bodyInvalidAttr}>${escapeHudHtml(d.body || '')}</textarea>
      </div>
      <div class="row-wrap-sm">
        <button type="submit" class="action-btn action-btn-primary"${dis}>${saving ? 'Saving\u2026' : 'Save Changes'}</button>
        <button type="button" class="action-btn" data-board-action="cancel-edit-drawer"${dis}>Cancel</button>
      </div>
    </form>`;
}

export function formatInstallTopologyLabel(raw) {
  const map = {
    'git-clone-clean': 'Git clone',
    'git-clone-dirty': 'Local edits',
    'active-workspace-is-plugin': 'Plugin repo open',
    'dev-symlink': 'Dev symlink',
    'copied-host-bundle': 'Host bundle',
    'non-git-managed': 'Managed install',
  };
  const k = String(raw || '').trim();
  if (!k) return 'Unknown';
  return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : k;
}

export function renderPluginUpdateCardHtml(u, opts = {}) {
  if (!u || typeof u !== 'object') return '';
  const updateBusy = Boolean(opts?.updateBusy);
  const updateConfirmTarget = String(opts?.updateConfirmTarget || '');
  const updateFeedback = opts?.updateFeedback || null;
  const latest = u.latestVersion ? String(u.latestVersion) : '';
  const rawTopo = String(u.topology || 'unknown');
  const topoLabel = formatInstallTopologyLabel(rawTopo);
  const dis = updateBusy ? ' disabled' : '';
  const uBtn = (act, inner, attr = '', pri = false) =>
    `<button type="button" class="action-btn${pri ? ' action-btn-primary' : ''}" data-update-action="${act}"${attr}${dis}>${inner}</button>`;
  const manageLink = `<a class="action-btn" href="customization://oh-my-agy">${renderHudIcon('link', 12)}<span>Manage plugin</span></a>`;
  const copyBtn = (cmd, ariaLabel = '') => {
    const ariaAttr = ariaLabel ? ` aria-label="${escapeHudHtml(ariaLabel)}"` : '';
    return uBtn('copy-cmd', renderHudIcon('copy', 12) + '<span>Copy</span>', ` data-copy-text="${escapeHudHtml(cmd)}"${ariaAttr}`);
  };
  const vAttr = latest ? ` data-version="${escapeHudHtml(latest)}"` : '';

  let badge = '<span class="badge">Not checked</span>';
  if (u.reloadRequired) {
    badge = `<span class="badge badge-warn tabular">Reload: v${escapeHudHtml(u.bootVersion || '?')} &rarr; v${escapeHudHtml(u.diskVersion || '?')}</span>`;
  } else if (u.updateAvailable && latest) {
    badge = `<span class="badge badge-active tabular">v${escapeHudHtml(latest)} available</span>`;
  } else if (latest) {
    badge = '<span class="badge badge-live tabular">Up to date</span>';
  } else if (u.lastError) {
    badge = '<span class="badge badge-warn">Offline</span>';
  }

  const canUp = Boolean(u.updateAvailable && u.canSelfUpdate && !u.reloadRequired && latest);
  let upHtml = '';
  if (canUp) {
    if (updateConfirmTarget === latest) {
      upHtml = `<span class="update-confirm-bar">
        <span>Apply v${escapeHudHtml(latest)}?</span>
        ${uBtn('confirm-update', updateBusy ? 'Updating&hellip;' : 'Confirm Update', vAttr, true)}
        ${uBtn('cancel-update', 'Cancel')}
      </span>`;
    } else {
      upHtml = uBtn('arm-update', renderHudIcon('spark', 13) + `<span>Update to v${escapeHudHtml(latest)}</span>`, vAttr, true);
    }
  }
  const notesBtn = latest ? uBtn('release-notes', renderHudIcon('book', 13) + '<span>Release Notes</span>', vAttr) : '';

  let guidanceHtml = '';
  if (u.updateAvailable && !u.canSelfUpdate && !u.reloadRequired && !u.topologyPending && (u.guidance || u.blockedReason)) {
    const isBundle = u.blockedReason === 'copied_host_bundle';
    const isNonGit = u.blockedReason === 'non_git_managed';
    const cmd = isBundle
      ? ('sh hooks/run.sh host-setup ' + (String(u.guidance || '').includes('codex') ? 'codex' : 'claude'))
      : (isNonGit ? '' : (latest ? ('git fetch --no-tags origin refs/tags/v' + latest + ':refs/tags/v' + latest) : 'git fetch --tags origin'));
    const guidanceText = u.guidance || ('Self-update unavailable (' + String(u.blockedReason || u.topology || 'blocked') + ').');
    guidanceHtml = `<div class="update-guidance-box">
      <div>${renderSafeMarkdown(guidanceText)}</div>
      <div class="row-wrap-sm">
        ${cmd ? `<code class="fs-12">${escapeHudHtml(cmd)}</code>${copyBtn(cmd, 'Copy update command')}` : ''}
        ${isNonGit ? manageLink : ''}
      </div>
    </div>`;
  }

  const reloadHtml = u.reloadRequired
    ? `<div class="update-reload-banner" role="region" aria-label="Reload required">
        <div class="row-between-sm">
          <strong>${renderHudIcon('warn', 13)} Reload Required</strong>
          <span class="badge badge-warn tabular">v${escapeHudHtml(u.bootVersion || '?')} &rarr; v${escapeHudHtml(u.diskVersion || '?')}</span>
        </div>
        <div>${renderSafeMarkdown(u.reloadInstructions || 'Toggle [oh-my-agy](customization://oh-my-agy) off and on (or reload Antigravity) so updates take effect.')}</div>
        <div class="row-wrap-sm">${manageLink}<span class="fs-12">Open oh-my-agy customization</span></div>
      </div>`
    : '';

  const drift = Array.isArray(u.hostBundleDrift) ? u.hostBundleDrift : [];
  const driftBadges = drift.map((d) => {
    const h = d?.host === 'codex' ? 'codex' : 'claude';
    return `<span class="badge badge-warn tabular">${escapeHudHtml(h)} v${escapeHudHtml(d?.bundleVersion || '?')}</span>`;
  }).join('');
  const driftHtml = drift.length
    ? `<details class="update-drift-details" data-hud-key="ov-update-drift"${u.reloadRequired ? ' open' : ''}>
        <summary class="update-drift-summary">
          <span class="fw-600">Host bundles behind (${drift.length})</span>
          <span class="row-wrap-sm">${driftBadges}</span>
        </summary>
        <div class="update-drift-list">
          ${drift.map((d) => {
            const h = d?.host === 'codex' ? 'codex' : 'claude';
            const cmd = String(d?.refreshCommand || ('sh hooks/run.sh host-setup ' + h));
            return `<div class="update-drift-row">
              <div class="row-wrap-sm min0 flex-1-min0">
                <span class="badge badge-warn">${escapeHudHtml(h)}</span>
                <span class="tabular">v${escapeHudHtml(d?.bundleVersion || '?')} &rarr; v${escapeHudHtml(d?.canonicalVersion || u.installedVersion || '?')}</span>
                <code class="fs-12 update-drift-cmd">${escapeHudHtml(cmd)}</code>
              </div>
              ${copyBtn(cmd, `Copy ${h} refresh command`)}
            </div>`;
          }).join('')}
        </div>
      </details>`
    : '';

  let fbHtml = '';
  if (updateFeedback) {
    const isDanger = updateFeedback.tone === 'danger';
    const fbCls = isDanger ? 'board-alert-danger' : (updateFeedback.tone === 'warn' ? 'board-alert-warn' : '');
    const fbRole = isDanger ? 'alert' : 'status';
    fbHtml = `<div class="board-alert ${fbCls} mt-sm" role="${fbRole}">${escapeHudHtml(updateFeedback.message)}</div>`;
  }

  return `<div class="card plugin-update-card">
    <div class="update-status-row">
      <h2 class="section-heading-row fw-600 fs-13 hud-heading-reset">
        <span class="section-icon-chip" aria-hidden="true">${renderHudIcon('layers', 13)}</span>
        <span>Plugin &amp; Updates</span>
      </h2>
      <div class="row-wrap-sm">
        <span class="badge tabular">${escapeHudHtml(u.installedVersion ? 'v' + u.installedVersion : 'unknown')}</span>
        ${badge}
        <span class="badge" data-topology="${escapeHudHtml(rawTopo)}" title="Install topology: ${escapeHudHtml(rawTopo)}">${escapeHudHtml(topoLabel)}</span>
      </div>
    </div>
    <div class="update-meta-row muted">
      <span class="tabular" title="${escapeHudHtml(u.checkedAt || '')}">Last checked: ${escapeHudHtml(u.checkedAt ? formatShortTime(u.checkedAt) : 'Not checked')}</span>
      ${u.source ? `<span>&middot; Source: <code>${escapeHudHtml(u.source)}</code></span>` : ''}
    </div>
    <div class="update-actions-row">
      ${uBtn('check-now', renderHudIcon('reset', 13) + `<span>${updateBusy ? 'Checking&hellip;' : 'Check Now'}</span>`)}
      ${notesBtn}
      ${upHtml}
    </div>
    <div class="update-toggles-row">
      <label class="update-toggle-label">
        <input id="update-auto-check-input" type="checkbox" role="switch" data-update-action="toggle-auto-check"${u.autoCheckOnRestart !== false ? ' checked' : ''}${dis} />
        <span>Auto-check on restart</span>
      </label>
    </div>
    ${fbHtml}
    ${guidanceHtml}
    ${reloadHtml}
    ${driftHtml}
  </div>`;
}

export function parseBoardTagsCsv(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export function buildBoardErrorState(httpStatus, data, noteId = '') {
  const code = String(data?.error || (httpStatus === 409 ? 'conflict' : (httpStatus === 422 ? 'secret_detected' : 'request_failed')));
  if (httpStatus === 409 || code === 'conflict') {
    return {
      code: 'conflict',
      noteId: String(noteId || ''),
      currentHash: String(data?.currentHash || ''),
      message: 'Conflict: this note was modified elsewhere before your save. Reload the latest version before retrying.',
      fields: [],
    };
  }
  if (httpStatus === 422 || code === 'secret_detected') {
    const fields = Array.isArray(data?.fields) && data.fields.length ? data.fields.map((f) => String(f)) : ['content'];
    return {
      code: 'secret_detected',
      noteId: String(noteId || ''),
      currentHash: '',
      message: 'Blocked: potential secret detected in ' + fields.join(', ') + '. Remove credentials or use symbolic placeholders before saving.',
      fields,
    };
  }
  return {
    code,
    noteId: String(noteId || ''),
    currentHash: '',
    message: String(data?.message || data?.error || ('Board request failed (HTTP ' + httpStatus + ').')),
    fields: [],
  };
}

export function formatUpdateErrorMsg(d) {
  const map = {
    non_fast_forward: 'Branch diverged from release tag (non-fast-forward). Reconcile via git.',
    update_in_progress: 'Another update is already in progress.',
    downgrade_blocked: 'Target version is not newer than installed.',
    forbidden_origin_url: 'Remote origin does not match the official repository.',
  };
  const c = String(d?.error || 'update_failed');
  if (Object.prototype.hasOwnProperty.call(map, c)) return map[c];
  if (c === 'post_update_validation_failed') return d?.rolledBack ? 'Validation failed; rolled back.' : 'Validation failed.';
  return String(d?.guidance || d?.detail || d?.error || 'Update request failed.');
}

export function renderBoardDrawerControlsHtml(note, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const editMode = Boolean(opts?.editMode);
  const saving = Boolean(opts?.saving);
  const confirmArchive = Boolean(opts?.confirmArchive);
  const confirmDelete = Boolean(opts?.confirmDelete);
  const titleEsc = escapeHudHtml(note.title || note.id || '');
  const idEsc = escapeHudHtml(note.id || '');
  const hashEsc = escapeHudHtml(note.fileHash || '');
  const dis = saving ? ' disabled' : '';
  const moveOptions = activeStatuses.map((st) =>
    `<option value="${st}" ${note.status === st ? 'selected' : ''}>${escapeHudHtml(formatBoardStatusLabel(st))}</option>`
  ).join('');
  const archivedOpt = note.status === 'archived' ? '<option value="archived" selected>Archived</option>' : '';
  let archiveBtnHtml = '';
  if (note.status !== 'archived') {
    archiveBtnHtml = confirmArchive
      ? `<span class="update-confirm-bar"><span>Archive note?</span><button type="button" class="action-btn action-btn-primary" data-board-action="confirm-archive-drawer-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Confirm Archive ${titleEsc}"${dis}>Confirm Archive</button><button type="button" class="action-btn" data-board-action="cancel-archive-drawer-note" aria-label="Cancel Archive ${titleEsc}"${dis}>Cancel</button></span>`
      : `<button type="button" class="action-btn" data-board-action="archive-drawer-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Archive ${titleEsc}"${dis}>Archive</button>`;
  }
  const deleteBtnHtml = confirmDelete
    ? `<span class="update-confirm-bar"><span>Delete permanently?</span><button type="button" class="action-btn action-btn-danger" data-board-action="confirm-delete-drawer-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Confirm Delete ${titleEsc}"${dis}>Confirm Delete</button><button type="button" class="action-btn" data-board-action="cancel-delete-drawer-note" aria-label="Cancel Delete ${titleEsc}"${dis}>Cancel</button></span>`
    : `<button type="button" class="action-btn" data-board-action="delete-drawer-note" data-note-id="${idEsc}" data-note-hash="${hashEsc}" aria-label="Delete ${titleEsc}"${dis}>Delete</button>`;
  return `
    <div class="row-wrap-sm">
      <button type="button" class="action-btn ${editMode ? 'action-btn-primary' : ''}" data-board-action="toggle-edit-drawer">${editMode ? 'Preview' : 'Edit'}</button>
      <select class="board-status-select" aria-label="Move note status" data-board-action="drawer-move-status" data-note-id="${idEsc}" data-note-hash="${hashEsc}"${dis}>
        ${moveOptions}${archivedOpt}
      </select>
      ${archiveBtnHtml}
      ${deleteBtnHtml}
      <button type="button" class="action-btn" data-board-action="autopilot-note" data-note-id="${idEsc}" data-note-title="${titleEsc}" aria-label="Start ($autopilot) ${titleEsc}" title="Launch /autopilot workflow (interview, plan, execute) from this note">${renderHudIcon('spark', 12)}<span>Autopilot</span></button>
      <button type="button" class="action-btn" data-board-action="reload-drawer-note" data-note-id="${idEsc}"${dis}>Reload</button>
    </div>`;
}

export function renderDesignSystemCardHtml(ds) {
  if (!ds || !ds.exists) return '';
  const dsChecks = Array.isArray(ds.contrastChecks) ? ds.contrastChecks : [];
  const dsErrors = Array.isArray(ds.errors) ? ds.errors : [];
  const dsWarnings = Array.isArray(ds.warnings) ? ds.warnings : [];
  const dsBadgeCls = ds.ok ? 'badge badge-live' : 'badge badge-danger';
  return `
    <div class="card">
      <div class="mb-sm">
        <div class="row-between">
          <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">${renderHudIcon('layers', 13)}</span><span>Design System Governance (<code>${escapeHudHtml(ds.file || 'DESIGN.md')}</code>)</span></div>
          <span class="${dsBadgeCls}">${ds.ok ? 'PASS' : 'FAIL'}</span>
        </div>
        <div class="muted fs-12 mt-xxs tabular">${(ds.sectionsFound || []).length}/8 sections &middot; ${Number(ds.tokenCount || 0)} token(s) &middot; ${(ds.categoriesFound || []).length} categories</div>
      </div>
      ${(ds.categoriesFound || []).length ? `<div class="row-wrap-sm mb-sm">${ds.categoriesFound.map((cat) => `<span class="badge">${escapeHudHtml(cat)}</span>`).join('')}</div>` : ''}
      ${dsChecks.length ? `
        <div class="health-section-title">WCAG Contrast Checks</div>
        ${dsChecks.map((cc) => `
          <div class="health-item fs-12">
            <div class="row-between-top">
              <span><code>${escapeHudHtml(cc.pair)}</code> <span class="muted">(${escapeHudHtml(cc.fg)} / ${escapeHudHtml(cc.bg)})</span></span>
              <span class="badge ${cc.pass ? 'badge-live' : 'badge-danger'} tabular">${Number(cc.ratio || 0).toFixed(2)}:1 (min ${Number(cc.minRequired || 4.5)}:1) ${cc.pass ? 'PASS' : 'FAIL'}</span>
            </div>
          </div>`).join('')}` : '<div class="muted fs-12">No automatic foreground/background contrast pairs detected.</div>'}
      ${dsErrors.length ? `<ul class="ul-compact mt-sm">${dsErrors.map((e) => `<li>${escapeHudHtml(e)}</li>`).join('')}</ul>` : ''}
      ${dsWarnings.length ? `<div class="muted fs-12 mt-xs">${dsWarnings.map((w) => escapeHudHtml(w)).join(' &middot; ')}</div>` : ''}
    </div>`;
}

export function renderForensicsNotifCardHtml(fxRaw, notifRaw, fxClustersOpen = false) {
  const fx = fxRaw && typeof fxRaw === 'object' ? fxRaw : {};
  const notif = notifRaw && typeof notifRaw === 'object' ? notifRaw : {};
  const notifChannels = [
    ['slack', 'Slack'],
    ['discord', 'Discord'],
    ['telegram', 'Telegram'],
    ['webhook', 'Webhook'],
    ['command', 'Command'],
  ];
  const fxClusters = Array.isArray(fx.topFailureClusters) ? fx.topFailureClusters : [];
  return `
    <div class="card">
      <div class="mb-sm">
        <div class="row-between">
          <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">${renderHudIcon('pulse', 13)}</span><span>Session Forensics &amp; Notification Channels</span></div>
          <span class="badge ${fx.available ? 'badge-active' : ''}">${fx.available ? 'TRANSCRIPT SCANNED' : 'NO TRANSCRIPT'}</span>
        </div>
        <div class="muted fs-12 mt-xxs">Transcript compaction/failure health and boolean channel readiness (no secrets surfaced)</div>
      </div>
      <div class="health-grid mb-sm">
        <div class="health-stat">
          <div class="health-stat-label">Steps Scanned</div>
          <div class="health-stat-val tabular">${Number(fx.totalSteps || 0)}</div>
          <div class="health-stat-sub tabular">${Number(fx.filesScanned || 0)} file(s)</div>
        </div>
        <div class="health-stat">
          <div class="health-stat-label">Compactions</div>
          <div class="health-stat-val tabular">${Number(fx.compactions || 0)}</div>
          <div class="health-stat-sub">context resets</div>
        </div>
        <div class="health-stat">
          <div class="health-stat-label">Orphan Tool Calls</div>
          <div class="health-stat-val tabular">${Number(fx.orphanToolCalls || 0)}</div>
          <div class="health-stat-sub">unmatched calls</div>
        </div>
        <div class="health-stat">
          <div class="health-stat-label">Failed Tool Calls</div>
          <div class="health-stat-val tabular">${Number(fx.failedToolCalls || 0)}</div>
          <div class="health-stat-sub">error responses</div>
        </div>
      </div>
      ${fxClusters.length ? `
        <details class="hud-details" data-hud-key="ov-failure-clusters" ${fxClustersOpen ? 'open' : ''}>
          <summary class="tabular">
            <span class="summary-label">Top Failure Clusters</span>
            <span class="badge tabular">${fxClusters.length}</span>
          </summary>
          <div class="mt-xs">
            ${fxClusters.map((c) => `
              <div class="health-item fs-12">
                <div class="row-wrap-sm"><code>${escapeHudHtml(c.tool)}</code><span class="badge tabular">${Number(c.count || 0)}x</span></div>
                <div class="muted mt-xxs">${escapeHudHtml(c.signature)}</div>
              </div>`).join('')}
          </div>
        </details>` : ''}
      <div class="row-wrap-sm mt-sm">
        <span class="muted fs-12">Notifications:</span>
        ${notifChannels.map(([key, label]) => `<span class="badge ${notif[key] ? 'badge-live' : ''}">${label}: ${notif[key] ? 'ON' : 'OFF'}</span>`).join('')}
      </div>
    </div>`;
}

export function renderFolderGitSyncHtml(target, gitSync, uiState = {}) {
  const g = gitSync && typeof gitSync === 'object' ? gitSync : null;
  if (!g || !g.isDedicatedRepo) return '';
  const t = target === 'wiki' ? 'wiki' : 'board';
  const ui = uiState && typeof uiState === 'object' ? uiState : {};
  const busy = Boolean(ui.busy);
  const mode = String(ui.mode || '');
  const dis = busy ? ' disabled' : '';
  const changed = Number(g.changedCount || 0);
  const ahead = Number(g.aheadCount || 0);
  const behind = Number(g.behindCount || 0);
  const hasRemote = Boolean(g.hasRemote);
  const remoteLabel = escapeHudHtml(g.remoteName || 'origin');
  const branchLabel = g.detached ? 'detached HEAD' : escapeHudHtml(g.branch || 'HEAD');
  const pills = [
    `<span class="badge">${renderHudIcon('branch', 12)}<span>${branchLabel}</span></span>`,
  ];
  if (changed > 0) pills.push(`<span class="badge badge-warn tabular">${changed} changed</span>`);
  if (ahead > 0) pills.push(`<span class="badge badge-active tabular">&uarr;${ahead} ahead</span>`);
  else if (g.unpushedNoUpstream && changed === 0) pills.push('<span class="badge badge-active">Unpushed</span>');
  if (behind > 0) pills.push(`<span class="badge badge-warn tabular">&darr;${behind} behind</span>`);
  if (changed === 0 && ahead === 0 && behind === 0 && !g.unpushedNoUpstream) {
    pills.push('<span class="badge badge-live">Synced</span>');
  }
  const pullBtn = g.canPull
    ? `<button type="button" class="action-btn" data-git-sync-action="pull" data-git-sync-target="${t}" title="Pull fast-forward updates from ${remoteLabel}"${dis}>${renderHudIcon('pull', 12)}<span>${busy && mode === 'pull' ? 'Pulling&hellip;' : (behind > 0 ? ('Pull (&darr;' + behind + ')') : 'Pull')}</span></button>`
    : '';
  let commitPushBtn = '';
  if (changed > 0) {
    const label = hasRemote && !g.detached ? `Commit &amp; Push (${changed})` : `Commit (${changed})`;
    commitPushBtn = `<button type="button" class="action-btn action-btn-primary" data-git-sync-action="arm-commit-push" data-git-sync-target="${t}" aria-expanded="${mode === 'commit-push' ? 'true' : 'false'}"${dis}>${renderHudIcon('push', 12)}<span>${label}</span></button>`;
  } else if (g.canPush && (ahead > 0 || g.unpushedNoUpstream)) {
    const label = ahead > 0 ? `Push (${ahead})` : 'Push';
    commitPushBtn = `<button type="button" class="action-btn action-btn-primary" data-git-sync-action="arm-push" data-git-sync-target="${t}" aria-expanded="${mode === 'push' ? 'true' : 'false'}"${dis}>${renderHudIcon('push', 12)}<span>${label}</span></button>`;
  }
  let confirmHtml = '';
  if (mode === 'commit-push') {
    const draft = typeof ui.draftMsg === 'string' && ui.draftMsg ? ui.draftMsg : String(g.defaultMessage || '');
    const confirmLabel = hasRemote && !g.detached ? (busy ? 'Pushing&hellip;' : 'Confirm &amp; Push') : (busy ? 'Committing&hellip;' : 'Confirm Commit');
    confirmHtml = `<div class="folder-git-sync-confirm">
      <input id="git-sync-msg-${t}" type="text" class="board-input git-sync-msg-input" maxlength="200" data-git-sync-msg="${t}" value="${escapeHudHtml(draft)}" placeholder="Commit message&hellip;" aria-label="Commit message for ${t}"${dis} />
      <div class="row-wrap-sm">
        <button type="button" class="action-btn action-btn-primary" data-git-sync-action="confirm-commit-push" data-git-sync-target="${t}"${dis}>${confirmLabel}</button>
        <button type="button" class="action-btn" data-git-sync-action="cancel-sync" data-git-sync-target="${t}"${dis}>Cancel</button>
      </div>
    </div>`;
  } else if (mode === 'push') {
    const pushCountTxt = ahead > 0 ? `${ahead} commit${ahead === 1 ? '' : 's'}` : 'local branch';
    confirmHtml = `<div class="folder-git-sync-confirm">
      <span class="fs-12">Push ${pushCountTxt} to <code>${remoteLabel}/${branchLabel}</code>?</span>
      <div class="row-wrap-sm">
        <button type="button" class="action-btn action-btn-primary" data-git-sync-action="confirm-push" data-git-sync-target="${t}"${dis}>${busy ? 'Pushing&hellip;' : 'Confirm Push'}</button>
        <button type="button" class="action-btn" data-git-sync-action="cancel-sync" data-git-sync-target="${t}"${dis}>Cancel</button>
      </div>
    </div>`;
  }
  let fbHtml = '';
  if (ui.feedback && ui.feedback.message) {
    const isDanger = ui.feedback.tone === 'danger';
    const cls = isDanger ? 'board-alert-danger' : (ui.feedback.tone === 'warn' ? 'board-alert-warn' : '');
    fbHtml = `<div class="board-alert ${cls} mt-sm mb-0" role="${isDanger ? 'alert' : 'status'}">
      <span>${escapeHudHtml(ui.feedback.message)}</span>
      <button type="button" class="action-btn" data-git-sync-action="dismiss-feedback" data-git-sync-target="${t}" aria-label="Dismiss git sync notice">Dismiss</button>
    </div>`;
  }
  return `<div class="folder-git-sync-bar" data-git-sync-bar="${t}">
    <div class="folder-git-sync-row">
      <div class="row-wrap-sm min0">${pills.join('')}</div>
      <div class="row-wrap-sm">${pullBtn}${commitPushBtn}</div>
    </div>
    ${confirmHtml}
    ${fbHtml}
  </div>`;
}

export function renderBoardHeaderHtml(board, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const allNotes = Array.isArray(board?.notes) ? board.notes : [];
  const activeCount = Number(board?.counts?.active ?? allNotes.filter((n) => n && n.status !== 'archived').length);
  const archivedCount = Number(board?.archivedCount ?? board?.counts?.archived ?? 0);
  const effectiveLayout = opts?.effectiveLayout === 'kanban' ? 'kanban' : 'list';
  const kindFilter = String(opts?.kindFilter || 'all');
  const statusFilter = String(opts?.statusFilter || 'all');
  const search = String(opts?.search || '');
  const showArchived = Boolean(opts?.showArchived);
  const composerHtml = opts?.composerOpen
    ? renderBoardComposerHtml(opts?.composerDraft, { boardBusy: opts?.boardBusy, errorState: opts?.errorState })
    : '';
  return `
    <div class="card">
      <div class="board-header-bar">
        <div class="row-wrap-sm">
          <h2 class="section-heading-row fw-600 fs-14 hud-heading-reset"><span class="section-icon-chip" aria-hidden="true">${renderHudIcon('board', 13)}</span><span>Project Board</span></h2>
          <span class="badge tabular">${activeCount} active</span>
        </div>
        <div class="board-header-controls">
          <div class="board-toggle-group" role="group" aria-label="Board layout mode">
            <button type="button" class="board-view-btn" data-board-action="set-layout" data-layout="list" aria-pressed="${effectiveLayout === 'list' ? 'true' : 'false'}">List</button>
            <button type="button" class="board-view-btn" data-board-action="set-layout" data-layout="kanban" aria-pressed="${effectiveLayout === 'kanban' ? 'true' : 'false'}">Kanban</button>
          </div>
          <button type="button" class="action-btn action-btn-primary" data-board-action="open-composer" aria-expanded="${opts?.composerOpen ? 'true' : 'false'}">+ New Note</button>
        </div>
      </div>
      ${renderFolderGitSyncHtml('board', board?.gitSync, opts?.gitSyncUi)}
      ${renderBoardAlertHtml(opts?.errorState || null, false)}
      ${composerHtml}
      ${board?.exists || allNotes.length > 0 || archivedCount > 0 ? `
      <div class="board-filter-bar">
        <div class="catalog-search-row">
          <input id="board-search-input" type="search" class="board-input search-input" data-board-action="search-input" value="${escapeHudHtml(search)}" placeholder="Filter notes by title, assignee, tag, or id\u2026" aria-label="Search board notes" />
          <select id="board-status-filter" class="board-status-select catalog-filter-select" aria-label="Filter by status" data-board-action="filter-status">
            <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All statuses</option>
            ${activeStatuses.map((st) => `<option value="${st}" ${statusFilter === st ? 'selected' : ''}>${escapeHudHtml(formatBoardStatusLabel(st))}</option>`).join('')}
          </select>
        </div>
        <div class="board-filter-meta-row">
          <div class="row-wrap-sm" role="group" aria-label="Filter by note kind">
            ${[['all', 'All'], ['bug-report', 'Bugs'], ['idea', 'Ideas'], ['task', 'Tasks'], ['note', 'Notes']].map(([k, label]) =>
              `<button type="button" class="chip-btn ${kindFilter === k ? 'chip-active' : ''}" aria-pressed="${kindFilter === k ? 'true' : 'false'}" data-board-action="filter-kind" data-kind="${k}">${label}</button>`
            ).join('')}
          </div>
          <button type="button" class="action-btn${showArchived ? ' action-btn-primary' : ''}" data-board-action="toggle-archived-view" aria-pressed="${showArchived ? 'true' : 'false'}" title="${showArchived ? 'Show active board notes' : 'Show archived board notes'}">Archived (${archivedCount})</button>
        </div>
      </div>` : ''}
    </div>`;
}

export function renderBoardItemsHtml(board, effectiveLayout, opts = {}) {
  const activeStatuses = ['idea', 'todo', 'in-progress', 'blocked', 'done'];
  const listOrder = ['in-progress', 'blocked', 'todo', 'idea', 'done'];
  const allNotes = Array.isArray(board?.notes) ? board.notes : [];
  const archivedNotes = Array.isArray(board?.archivedNotes) ? board.archivedNotes : [];
  const showArchived = Boolean(opts?.showArchived);
  if (!board?.exists && allNotes.length === 0 && archivedNotes.length === 0) {
    return `
      <div class="card board-empty-state">
        <h3 class="fw-600 fs-14 hud-heading-reset">No <code>omagy_board/</code> yet</h3>
        <div class="muted fs-12">Create git-tracked bugs, ideas, todos, or notes stored as individual conflict-free Markdown files under <code>omagy_board/</code> using <strong>+ New Note</strong> above.</div>
      </div>`;
  }
  const kindFilter = String(opts?.kindFilter || 'all');
  const statusFilter = String(opts?.statusFilter || 'all');
  const q = String(opts?.search || '').trim().toLowerCase();
  const cardOpts = {
    boardBusy: Boolean(opts?.boardBusy),
    pendingArchiveId: String(opts?.pendingArchiveId || ''),
  };
  const matchesSearchAndKind = (n) => {
    if (kindFilter !== 'all' && n.kind !== kindFilter) return false;
    if (q) {
      const hay = [n.id, n.title, n.bodyPreview, n.author, n.assignee, ...(Array.isArray(n.tags) ? n.tags : [])]
        .map((v) => String(v || '').toLowerCase())
        .join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  };
  if (showArchived) {
    const filteredArchived = archivedNotes.filter((n) => n && n.status === 'archived' && matchesSearchAndKind(n));
    const banner = `
      <div class="card board-archived-banner">
        <div class="row-between">
          <span class="fw-600 fs-13">Showing archived notes (${filteredArchived.length})</span>
          <button type="button" class="action-btn" data-board-action="toggle-archived-view">Back to Active</button>
        </div>
      </div>`;
    const body = filteredArchived.length
      ? `<div class="card"><div class="board-card-stack">${filteredArchived.map((n) => renderBoardCardHtml(n, cardOpts)).join('')}</div></div>`
      : `<div class="card"><div class="muted fs-12">${archivedNotes.length ? 'No archived notes match the current filter.' : 'No archived board notes yet.'}</div></div>`;
    return `<div class="board-list-stack">${banner}${body}</div>`;
  }
  const filtered = allNotes.filter((n) => {
    if (!n || n.status === 'archived') return false;
    if (statusFilter !== 'all' && n.status !== statusFilter) return false;
    return matchesSearchAndKind(n);
  });
  if (filtered.length === 0) {
    return '<div class="card"><div class="muted fs-12">No board notes match the current filter.</div></div>';
  }
  const detailsState = opts?.detailsState && typeof opts.detailsState === 'object' ? opts.detailsState : {};
  if (effectiveLayout === 'kanban') {
    const kanbanCardOpts = { ...cardOpts, draggable: true };
    const cols = activeStatuses.map((st) => {
      const colNotes = filtered.filter((n) => n.status === st);
      const label = formatBoardStatusLabel(st);
      return `
        <section class="board-col" data-board-col-status="${st}" aria-label="${escapeHudHtml(label)} column">
          <div class="board-col-head">
            <h3 class="board-col-title">${escapeHudHtml(label)}</h3>
            <span class="badge tabular">${colNotes.length}</span>
          </div>
          ${colNotes.length ? `<div class="board-card-stack">${colNotes.map((n) => renderBoardCardHtml(n, kanbanCardOpts)).join('')}</div>` : '<div class="muted fs-12">Drop here</div>'}
        </section>`;
    }).join('');
    return `
      <div class="board-kanban-wrap">
        <div class="board-kanban-toolbar">
          <span class="muted fs-12">Drag cards to move &middot; Scroll columns</span>
          <div class="row-wrap-sm">
            <button type="button" class="action-btn board-scroll-btn" id="board-kanban-left" data-board-action="kanban-scroll-left" aria-label="Scroll kanban columns left">&larr; Prev</button>
            <button type="button" class="action-btn board-scroll-btn" id="board-kanban-right" data-board-action="kanban-scroll-right" aria-label="Scroll kanban columns right">Next &rarr;</button>
          </div>
        </div>
        <div id="board-kanban-track" class="board-kanban-grid">${cols}</div>
      </div>`;
  }
  const groups = listOrder.map((st) => {
    const items = filtered.filter((n) => n.status === st);
    if (!items.length) return '';
    const groupKey = 'board-grp-' + st;
    const isOpen = detailsState[groupKey] !== false;
    return `
      <div class="card">
        <details class="hud-details card-details board-list-group" data-hud-key="${groupKey}" ${isOpen ? 'open' : ''}>
          <summary class="tabular">
            <span class="summary-label">${escapeHudHtml(formatBoardStatusLabel(st))}</span>
            <span class="badge tabular">${items.length}</span>
          </summary>
          <div class="board-card-stack">${items.map((n) => renderBoardCardHtml(n, cardOpts)).join('')}</div>
        </details>
      </div>`;
  }).filter(Boolean).join('');
  return `<div class="board-list-stack">${groups}</div>`;
}

export function renderHudHtml(customClientRenderer = renderHudClientScript) {
  const clientRenderer = typeof customClientRenderer === 'function' ? customClientRenderer : renderHudClientScript;
  const sharedHelpersSource = [
    escapeHudHtml.toString(),
    buildSkillCommandWithFlags.toString(),
    buildSubagentInvokeSnippet.toString(),
    renderSafeMarkdown.toString(),
    fenceUntrustedContext.toString(),
    prepareLoftSrcdoc.toString(),
    formatWorkspaceName.toString(),
    formatScopeLabel.toString(),
    formatShortTime.toString(),
    formatShortRelPath.toString(),
    getFreshRoutingHint.toString(),
    selectCurrentMode.toString(),
    resolveWorkspaceControlState.toString(),
    formatAgreementCard.toString(),
    parseWorkflowStageLabel.toString(),
    resolveWorkflowStageState.toString(),
    buildWikiMindMapGraph.toString(),
    buildWikiFocusMindMap.toString(),
    buildTaskDagWaves.toString(),
    buildBacklinksIndex.toString(),
    extractMarkdownToc.toString(),
    buildCommandPaletteItems.toString(),
    highlightMatch.toString(),
    renderHudIcon.toString(),
    renderRadialGaugeSvg.toString(),
    computeWikiVisualMetrics.toString(),
    renderModelTierMeter.toString(),
    getCategoryAccentKey.toString(),
    formatBoardStatusLabel.toString(),
    formatBoardKindBadge.toString(),
    formatBoardPriorityPill.toString(),
    renderBoardAlertHtml.toString(),
    renderBoardComposerHtml.toString(),
    renderBoardCardHtml.toString(),
    renderBoardDrawerReadHtml.toString(),
    renderBoardDrawerEditHtml.toString(),
    formatInstallTopologyLabel.toString(),
    renderPluginUpdateCardHtml.toString(),
    parseBoardTagsCsv.toString(),
    buildBoardErrorState.toString(),
    formatUpdateErrorMsg.toString(),
    renderBoardDrawerControlsHtml.toString(),
    renderDesignSystemCardHtml.toString(),
    renderForensicsNotifCardHtml.toString(),
    renderFolderGitSyncHtml.toString(),
    renderBoardHeaderHtml.toString(),
    renderBoardItemsHtml.toString(),
  ].join('\n\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Oh My Agy</title>
  <script src="/preload.js"></script>
  <style>
    /* Hallmark · genre: modern-minimal · theme: neutral-212121 · contrast: pass (40–41) · mobile: pass (34, 49, 50–56) · pre-emit critique: P5 H5 E5 S5 R5 V5 */
    :root {
      color-scheme: dark light;
      --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
      --space-1: 4px;
      --space-2: 8px;
      --space-3: 12px;
      --space-4: 16px;
      --space-5: 20px;
      --space-6: 24px;
      --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
      --ease-in: cubic-bezier(0.7, 0, 0.84, 0);
      --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
      --dur-press: 100ms;
      --dur-micro: 120ms;
      --dur-short: 220ms;
      --dur-long: 420ms;
      --hud-ease: var(--ease-out);
      --z-sticky-nav: 40;
      --z-backdrop: 90;
      --z-drawer: 100;
      --z-palette-backdrop: 110;
      --z-palette: 120;
      --radius-card: 20px;
      --radius-stage: 16px;
      --radius-inner: 12px;
      --radius-control: 10px;
      --radius-pill: 9999px;
      --hud-glass-blur: 14px;
      --hud-glass-sat: 125%;
      --hud-bg: var(--background, #212121);
      --hud-content: var(--content, #262626);
      --hud-card: var(--card, #2a2a2a);
      --hud-sidebar: var(--sidebar, #1b1b1b);
      --hud-border: var(--border, rgba(255, 255, 255, 0.10));
      --hud-fg: var(--foreground, #ececec);
      --hud-muted: var(--muted-foreground, #a1a1aa);
      --hud-primary: var(--primary, #3b82f6);
      --hud-primary-fg: var(--primary-foreground, #ffffff);
      --hud-border-strong: rgba(255, 255, 255, 0.20);
      --hud-control-border: #767676;
      --hud-scrollbar-thumb: rgba(255, 255, 255, 0.22);
      --hud-scrollbar-thumb-hover: rgba(255, 255, 255, 0.36);
      --hud-scrollbar-track: transparent;
      --hud-surface-subtle: rgba(255, 255, 255, 0.045);
      --hud-surface-hover: rgba(255, 255, 255, 0.085);
      --hud-surface-active: rgba(255, 255, 255, 0.13);
      --hud-input-bg: rgba(0, 0, 0, 0.24);
      --hud-glass-bg: rgba(42, 42, 42, 0.90);
      --hud-glass-bg-elevated: rgba(46, 46, 46, 0.92);
      --hud-glass-bg-subtle: rgba(255, 255, 255, 0.045);
      --hud-glass-border: rgba(255, 255, 255, 0.11);
      --hud-glass-specular: none;
      --hud-glass-shadow: 0 4px 16px -8px rgba(0, 0, 0, 0.44);
      --hud-glass-shadow-pill: 0 1px 3px rgba(0, 0, 0, 0.34);
      --hud-sticky-bg: rgba(33, 33, 33, 0.92);
      --hud-sticky-shadow: 0 8px 20px -10px rgba(0, 0, 0, 0.56);
      --hud-primary-tint: rgba(59, 130, 246, 0.14);
      --hud-primary-tint-strong: rgba(59, 130, 246, 0.20);
      --hud-primary-tint-hover: rgba(59, 130, 246, 0.28);
      --hud-primary-border: rgba(96, 165, 250, 0.45);
      --hud-primary-ink: #93c5fd;
      --hud-ok: #10b981;
      --hud-ok-fg: #ffffff;
      --hud-ok-tint: rgba(16, 185, 129, 0.14);
      --hud-ok-border: rgba(16, 185, 129, 0.42);
      --hud-ok-ink: #6ee7b7;
      --hud-warn: #f59e0b;
      --hud-warn-tint: rgba(245, 158, 11, 0.14);
      --hud-warn-border: rgba(245, 158, 11, 0.44);
      --hud-warn-ink: #fcd34d;
      --hud-danger: #ef4444;
      --hud-danger-tint: rgba(239, 68, 68, 0.13);
      --hud-danger-border: rgba(239, 68, 68, 0.44);
      --hud-danger-ink: #fca5a5;
      --hud-cat-orchestration: #3b82f6;
      --hud-cat-execution: #10b981;
      --hud-cat-research: #06b6d4;
      --hud-cat-review: #f59e0b;
      --hud-cat-design: #ec4899;
      --hud-cat-knowledge: #8b5cf6;
      --hud-lane-planning: #3b82f6;
      --hud-lane-review: #f59e0b;
      --hud-lane-execution: #10b981;
      --hud-lane-design: #ec4899;
      --hud-lane-discovery: #06b6d4;
      --hud-scrim: rgba(0, 0, 0, 0.58);
      --hud-shadow-sm: 0 2px 6px rgba(0, 0, 0, 0.28);
      --hud-shadow-card: var(--hud-glass-shadow);
      --hud-img-outline: oklch(100% 0 0 / 0.10);
      --hud-shadow-drawer: -14px 0 38px rgba(0, 0, 0, 0.48);
      --wiki-cat-architecture: #3b82f6; --wiki-cat-architecture-hi: #dbeafe; --wiki-cat-architecture-rim: #1e3a8a;
      --wiki-cat-pattern: #10b981; --wiki-cat-pattern-hi: #d1fae5; --wiki-cat-pattern-rim: #065f46;
      --wiki-cat-convention: #8b5cf6; --wiki-cat-convention-hi: #ede9fe; --wiki-cat-convention-rim: #4c1d95;
      --wiki-cat-reference: #06b6d4; --wiki-cat-reference-hi: #cffafe; --wiki-cat-reference-rim: #155e75;
      --wiki-cat-decision: #f59e0b; --wiki-cat-decision-hi: #fef3c7; --wiki-cat-decision-rim: #78350f;
      --wiki-cat-debugging: #ef4444; --wiki-cat-debugging-hi: #fee2e2; --wiki-cat-debugging-rim: #7f1d1d;
      --wiki-cat-environment: #14b8a6; --wiki-cat-environment-hi: #ccfbf1; --wiki-cat-environment-rim: #134e4a;
      --wiki-cat-session-log: #ec4899; --wiki-cat-session-log-hi: #fce7f3; --wiki-cat-session-log-rim: #831843;
      --wiki-cat-default: #71717a; --wiki-cat-default-hi: #f4f4f5; --wiki-cat-default-rim: #27272a;
    }
    :root[data-host="codex"] {
      --hud-bg: var(--background, #212121);
      --hud-content: var(--content, #262626);
      --hud-card: var(--card, #2a2a2a);
      --hud-sidebar: var(--sidebar, #1b1b1b);
      --hud-border: var(--border, rgba(255, 255, 255, 0.10));
      --hud-border-strong: rgba(255, 255, 255, 0.20);
      --hud-control-border: #767676;
      --hud-fg: var(--foreground, #ececec);
      --hud-muted: var(--muted-foreground, #a1a1aa);
      --hud-surface-subtle: rgba(255, 255, 255, 0.045);
      --hud-surface-hover: rgba(255, 255, 255, 0.085);
      --hud-surface-active: rgba(255, 255, 255, 0.13);
      --hud-input-bg: rgba(0, 0, 0, 0.24);
      --hud-glass-bg: rgba(42, 42, 42, 0.90);
      --hud-glass-bg-elevated: rgba(46, 46, 46, 0.92);
      --hud-glass-bg-subtle: rgba(255, 255, 255, 0.045);
      --hud-glass-border: rgba(255, 255, 255, 0.11);
      --hud-sticky-bg: rgba(33, 33, 33, 0.92);
      --hud-sticky-shadow: 0 8px 20px -10px rgba(0, 0, 0, 0.56);
      --hud-scrim: rgba(0, 0, 0, 0.58);
    }
    @media (prefers-color-scheme: light) {
      :root,
      :root[data-host="codex"] {
        --hud-bg: var(--background, #f5f5f5);
        --hud-content: var(--content, #ffffff);
        --hud-card: var(--card, #ffffff);
        --hud-sidebar: var(--sidebar, #ebebeb);
        --hud-border: var(--border, rgba(23, 23, 23, 0.11));
        --hud-fg: var(--foreground, #171717);
        --hud-muted: var(--muted-foreground, #52525b);
        --hud-primary: var(--primary, #2563eb);
        --hud-primary-fg: var(--primary-foreground, #ffffff);
        --hud-border-strong: rgba(23, 23, 23, 0.22);
      --hud-control-border: #767676;
        --hud-scrollbar-thumb: rgba(23, 23, 23, 0.24);
        --hud-scrollbar-thumb-hover: rgba(23, 23, 23, 0.40);
        --hud-scrollbar-track: transparent;
        --hud-surface-subtle: rgba(23, 23, 23, 0.04);
        --hud-surface-hover: rgba(23, 23, 23, 0.075);
        --hud-surface-active: rgba(23, 23, 23, 0.11);
        --hud-input-bg: rgba(255, 255, 255, 0.85);
        --hud-glass-bg: rgba(255, 255, 255, 0.92);
        --hud-glass-bg-elevated: rgba(255, 255, 255, 0.95);
        --hud-glass-bg-subtle: rgba(23, 23, 23, 0.035);
        --hud-glass-border: rgba(23, 23, 23, 0.10);
        --hud-glass-specular: none;
        --hud-glass-shadow: 0 4px 14px -8px rgba(0, 0, 0, 0.12);
        --hud-glass-shadow-pill: 0 1px 3px rgba(0, 0, 0, 0.10);
        --hud-sticky-bg: rgba(245, 245, 245, 0.92);
        --hud-sticky-shadow: 0 8px 18px -12px rgba(0, 0, 0, 0.14);
        --hud-primary-tint: rgba(37, 99, 235, 0.11);
        --hud-primary-tint-strong: rgba(37, 99, 235, 0.16);
        --hud-primary-tint-hover: rgba(37, 99, 235, 0.22);
        --hud-primary-border: rgba(37, 99, 235, 0.38);
        --hud-primary-ink: #1d4ed8;
        --hud-ok: #059669;
        --hud-ok-fg: #ffffff;
        --hud-ok-tint: rgba(5, 150, 105, 0.11);
        --hud-ok-border: rgba(5, 150, 105, 0.36);
        --hud-ok-ink: #047857;
        --hud-warn: #d97706;
        --hud-warn-tint: rgba(217, 119, 6, 0.11);
        --hud-warn-border: rgba(217, 119, 6, 0.38);
        --hud-warn-ink: #92400e;
        --hud-danger: #dc2626;
        --hud-danger-tint: rgba(220, 38, 38, 0.10);
        --hud-danger-border: rgba(220, 38, 38, 0.36);
        --hud-danger-ink: #b91c1c;
        --hud-scrim: rgba(0, 0, 0, 0.32);
        --hud-shadow-sm: 0 2px 6px rgba(0, 0, 0, 0.08);
        --hud-shadow-card: var(--hud-glass-shadow);
        --hud-img-outline: oklch(0% 0 0 / 0.10);
        --hud-shadow-drawer: -12px 0 32px rgba(0, 0, 0, 0.16);
      }
    }
    html.light,
    html.light[data-host="codex"] {
      color-scheme: light;
      --hud-bg: var(--background, #f5f5f5);
      --hud-content: var(--content, #ffffff);
      --hud-card: var(--card, #ffffff);
      --hud-sidebar: var(--sidebar, #ebebeb);
      --hud-border: var(--border, rgba(23, 23, 23, 0.11));
      --hud-fg: var(--foreground, #171717);
      --hud-muted: var(--muted-foreground, #52525b);
      --hud-primary: var(--primary, #2563eb);
      --hud-primary-fg: var(--primary-foreground, #ffffff);
      --hud-border-strong: rgba(23, 23, 23, 0.22);
      --hud-control-border: #767676;
      --hud-scrollbar-thumb: rgba(23, 23, 23, 0.24);
      --hud-scrollbar-thumb-hover: rgba(23, 23, 23, 0.40);
      --hud-scrollbar-track: transparent;
      --hud-surface-subtle: rgba(23, 23, 23, 0.04);
      --hud-surface-hover: rgba(23, 23, 23, 0.075);
      --hud-surface-active: rgba(23, 23, 23, 0.11);
      --hud-input-bg: rgba(255, 255, 255, 0.85);
      --hud-glass-bg: rgba(255, 255, 255, 0.92);
      --hud-glass-bg-elevated: rgba(255, 255, 255, 0.95);
      --hud-glass-bg-subtle: rgba(23, 23, 23, 0.035);
      --hud-glass-border: rgba(23, 23, 23, 0.10);
      --hud-glass-specular: none;
      --hud-glass-shadow: 0 4px 14px -8px rgba(0, 0, 0, 0.12);
      --hud-glass-shadow-pill: 0 1px 3px rgba(0, 0, 0, 0.10);
      --hud-sticky-bg: rgba(245, 245, 245, 0.92);
      --hud-sticky-shadow: 0 8px 18px -12px rgba(0, 0, 0, 0.14);
      --hud-primary-tint: rgba(37, 99, 235, 0.11);
      --hud-primary-tint-strong: rgba(37, 99, 235, 0.16);
      --hud-primary-tint-hover: rgba(37, 99, 235, 0.22);
      --hud-primary-border: rgba(37, 99, 235, 0.38);
      --hud-primary-ink: #1d4ed8;
      --hud-ok: #059669;
      --hud-ok-fg: #ffffff;
      --hud-ok-tint: rgba(5, 150, 105, 0.11);
      --hud-ok-border: rgba(5, 150, 105, 0.36);
      --hud-ok-ink: #047857;
      --hud-warn: #d97706;
      --hud-warn-tint: rgba(217, 119, 6, 0.11);
      --hud-warn-border: rgba(217, 119, 6, 0.38);
      --hud-warn-ink: #92400e;
      --hud-danger: #dc2626;
      --hud-danger-tint: rgba(220, 38, 38, 0.10);
      --hud-danger-border: rgba(220, 38, 38, 0.36);
      --hud-danger-ink: #b91c1c;
      --hud-scrim: rgba(0, 0, 0, 0.32);
      --hud-shadow-sm: 0 2px 6px rgba(0, 0, 0, 0.08);
      --hud-shadow-card: var(--hud-glass-shadow);
      --hud-img-outline: oklch(0% 0 0 / 0.10);
      --hud-shadow-drawer: -12px 0 32px rgba(0, 0, 0, 0.16);
    }
    html.dark,
    html.dark[data-host="codex"] {
      color-scheme: dark;
      --hud-bg: var(--background, #212121);
      --hud-content: var(--content, #262626);
      --hud-card: var(--card, #2a2a2a);
      --hud-sidebar: var(--sidebar, #1b1b1b);
      --hud-border: var(--border, rgba(255, 255, 255, 0.10));
      --hud-fg: var(--foreground, #ececec);
      --hud-muted: var(--muted-foreground, #a1a1aa);
      --hud-primary: var(--primary, #3b82f6);
      --hud-primary-fg: var(--primary-foreground, #ffffff);
      --hud-border-strong: rgba(255, 255, 255, 0.20);
      --hud-control-border: #767676;
      --hud-scrollbar-thumb: rgba(255, 255, 255, 0.22);
      --hud-scrollbar-thumb-hover: rgba(255, 255, 255, 0.36);
      --hud-scrollbar-track: transparent;
      --hud-surface-subtle: rgba(255, 255, 255, 0.045);
      --hud-surface-hover: rgba(255, 255, 255, 0.085);
      --hud-surface-active: rgba(255, 255, 255, 0.13);
      --hud-input-bg: rgba(0, 0, 0, 0.24);
      --hud-glass-bg: rgba(42, 42, 42, 0.90);
      --hud-glass-bg-elevated: rgba(46, 46, 46, 0.92);
      --hud-glass-bg-subtle: rgba(255, 255, 255, 0.045);
      --hud-glass-border: rgba(255, 255, 255, 0.11);
      --hud-glass-specular: none;
      --hud-glass-shadow: 0 4px 16px -8px rgba(0, 0, 0, 0.44);
      --hud-glass-shadow-pill: 0 1px 3px rgba(0, 0, 0, 0.34);
      --hud-sticky-bg: rgba(33, 33, 33, 0.92);
      --hud-sticky-shadow: 0 8px 20px -10px rgba(0, 0, 0, 0.56);
      --hud-primary-tint: rgba(59, 130, 246, 0.14);
      --hud-primary-tint-strong: rgba(59, 130, 246, 0.20);
      --hud-primary-tint-hover: rgba(59, 130, 246, 0.28);
      --hud-primary-border: rgba(96, 165, 250, 0.45);
      --hud-primary-ink: #93c5fd;
      --hud-ok: #10b981;
      --hud-ok-fg: #ffffff;
      --hud-ok-tint: rgba(16, 185, 129, 0.14);
      --hud-ok-border: rgba(16, 185, 129, 0.42);
      --hud-ok-ink: #6ee7b7;
      --hud-warn: #f59e0b;
      --hud-warn-tint: rgba(245, 158, 11, 0.14);
      --hud-warn-border: rgba(245, 158, 11, 0.44);
      --hud-warn-ink: #fcd34d;
      --hud-danger: #ef4444;
      --hud-danger-tint: rgba(239, 68, 68, 0.13);
      --hud-danger-border: rgba(239, 68, 68, 0.44);
      --hud-danger-ink: #fca5a5;
      --hud-scrim: rgba(0, 0, 0, 0.58);
      --hud-shadow-sm: 0 2px 6px rgba(0, 0, 0, 0.28);
      --hud-shadow-card: var(--hud-glass-shadow);
      --hud-img-outline: oklch(100% 0 0 / 0.10);
      --hud-shadow-drawer: -14px 0 38px rgba(0, 0, 0, 0.48);
    }
    @supports (color: color-mix(in srgb, #000, #fff)) {
      :root,
      :root[data-host="codex"],
      html.light,
      html.light[data-host="codex"],
      html.dark,
      html.dark[data-host="codex"] {
        --hud-border-strong: color-mix(in srgb, var(--hud-fg) 20%, var(--hud-border));
        --hud-control-border: color-mix(in srgb, var(--hud-fg) 42%, var(--hud-card));
        --hud-surface-subtle: color-mix(in srgb, var(--hud-fg) 4.8%, transparent);
        --hud-surface-hover: color-mix(in srgb, var(--hud-fg) 9%, transparent);
        --hud-surface-active: color-mix(in srgb, var(--hud-fg) 13.5%, transparent);
        --hud-input-bg: color-mix(in srgb, var(--hud-bg) 70%, var(--hud-card));
        --hud-glass-bg: color-mix(in srgb, var(--hud-card) 92%, transparent);
        --hud-glass-bg-elevated: color-mix(in srgb, var(--hud-card) 94%, transparent);
        --hud-glass-border: color-mix(in srgb, var(--hud-fg) 11%, var(--hud-border));
        --hud-sticky-bg: color-mix(in srgb, var(--hud-bg) 90%, transparent);
        --hud-primary-tint: color-mix(in srgb, var(--hud-primary) 14%, transparent);
        --hud-primary-tint-strong: color-mix(in srgb, var(--hud-primary) 20%, transparent);
        --hud-primary-tint-hover: color-mix(in srgb, var(--hud-primary) 28%, transparent);
        --hud-primary-border: color-mix(in srgb, var(--hud-primary) 45%, var(--hud-border));
        --hud-primary-ink: color-mix(in srgb, var(--hud-primary) 48%, var(--hud-fg));
        --hud-ok-tint: color-mix(in srgb, var(--hud-ok) 14%, transparent);
        --hud-ok-border: color-mix(in srgb, var(--hud-ok) 44%, var(--hud-border));
        --hud-ok-ink: color-mix(in srgb, var(--hud-ok) 50%, var(--hud-fg));
        --hud-warn-tint: color-mix(in srgb, var(--hud-warn) 14%, transparent);
        --hud-warn-border: color-mix(in srgb, var(--hud-warn) 44%, var(--hud-border));
        --hud-warn-ink: color-mix(in srgb, var(--hud-warn) 52%, var(--hud-fg));
        --hud-danger-tint: color-mix(in srgb, var(--hud-danger) 13%, transparent);
        --hud-danger-border: color-mix(in srgb, var(--hud-danger) 44%, var(--hud-border));
        --hud-danger-ink: color-mix(in srgb, var(--hud-danger) 52%, var(--hud-fg));
      }
      @media (prefers-color-scheme: light) {
        :root,
        :root[data-host="codex"] {
          --hud-control-border: color-mix(in srgb, var(--hud-fg) 54%, var(--hud-card));
          --hud-glass-bg: color-mix(in srgb, var(--hud-card) 94%, transparent);
          --hud-glass-bg-elevated: color-mix(in srgb, var(--hud-card) 96%, transparent);
          --hud-sticky-bg: color-mix(in srgb, var(--hud-bg) 92%, transparent);
        }
      }
      html.light,
      html.light[data-host="codex"] {
        --hud-control-border: color-mix(in srgb, var(--hud-fg) 54%, var(--hud-card));
        --hud-glass-bg: color-mix(in srgb, var(--hud-card) 94%, transparent);
        --hud-glass-bg-elevated: color-mix(in srgb, var(--hud-card) 96%, transparent);
        --hud-sticky-bg: color-mix(in srgb, var(--hud-bg) 92%, transparent);
      }
      html.dark,
      html.dark[data-host="codex"] {
        --hud-glass-bg: color-mix(in srgb, var(--hud-card) 92%, transparent);
        --hud-glass-bg-elevated: color-mix(in srgb, var(--hud-card) 94%, transparent);
        --hud-sticky-bg: color-mix(in srgb, var(--hud-bg) 90%, transparent);
      }
    }
    @media (prefers-contrast: more) {
      :root,
      :root[data-host="codex"] {
        --hud-scrollbar-thumb: #a1a1aa;
        --hud-scrollbar-thumb-hover: #d4d4d8;
      }
      @media (prefers-color-scheme: light) {
        :root,
        :root[data-host="codex"] {
          --hud-scrollbar-thumb: #525252;
          --hud-scrollbar-thumb-hover: #262626;
        }
      }
      html.light,
      html.light[data-host="codex"] {
        --hud-scrollbar-thumb: #525252;
        --hud-scrollbar-thumb-hover: #262626;
      }
      html.dark,
      html.dark[data-host="codex"] {
        --hud-scrollbar-thumb: #a1a1aa;
        --hud-scrollbar-thumb-hover: #d4d4d8;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    *::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }
    *::-webkit-scrollbar-button {
      display: none;
    }
    *::-webkit-scrollbar-track {
      background: transparent;
    }
    *::-webkit-scrollbar-thumb {
      background: transparent;
      border-radius: 999px;
    }
    html.is-scrolling::-webkit-scrollbar-thumb,
    body.is-scrolling::-webkit-scrollbar-thumb,
    .is-scrolling::-webkit-scrollbar-thumb {
      background: var(--hud-scrollbar-thumb);
    }
    *::-webkit-scrollbar-thumb:hover,
    *::-webkit-scrollbar-thumb:active {
      background: var(--hud-scrollbar-thumb-hover);
    }
    *::-webkit-scrollbar-corner {
      background: transparent;
    }
    @supports (-moz-appearance: none) {
      * {
        scrollbar-width: thin;
        scrollbar-color: transparent transparent;
      }
      html.is-scrolling,
      body.is-scrolling,
      .is-scrolling {
        scrollbar-color: var(--hud-scrollbar-thumb) var(--hud-scrollbar-track);
      }
      @media (forced-colors: active) {
        * {
          scrollbar-color: auto;
        }
      }
    }
    @media (prefers-contrast: more) {
      *::-webkit-scrollbar-thumb {
        background: var(--hud-scrollbar-thumb);
      }
      @supports (-moz-appearance: none) {
        * {
          scrollbar-color: var(--hud-scrollbar-thumb) var(--hud-scrollbar-track);
        }
      }
    }
    html {
      overflow-x: clip;
      scroll-padding-top: 66px;
    }
    body {
      position: relative;
      isolation: isolate;
      margin: 0;
      padding: var(--space-3) var(--space-4) var(--space-4);
      background: var(--hud-bg);
      color: var(--hud-fg);
      font-family: var(--font-sans);
      font-size: 13px;
      line-height: 1.48;
      overflow-x: clip;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }
    #hud-main-shell {
      container-type: inline-size;
      container-name: hud;
      min-width: 0;
      width: 100%;
    }
    .hud-icon {
      display: inline-block;
      flex-shrink: 0;
      vertical-align: -2px;
      pointer-events: none;
    }
    button,
    input,
    select,
    textarea {
      font-family: inherit;
      font-size: inherit;
      line-height: inherit;
      color: inherit;
      margin: 0;
    }
    button {
      appearance: none;
      -webkit-appearance: none;
      background: none;
    }
    button:focus-visible,
    a:focus-visible,
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible,
    summary:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    .hud-heading-reset {
      margin: 0;
    }
    .card {
      background: var(--hud-card);
      border: 1px solid var(--hud-border);
      border-radius: var(--radius-stage);
      padding: var(--space-4);
      margin-bottom: var(--space-3);
      width: 100%;
      max-width: 100%;
      min-width: 0;
      overflow: hidden;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .muted { color: var(--hud-muted); }
    .tabular { font-variant-numeric: tabular-nums; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      border-radius: var(--radius-pill);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      vertical-align: middle;
      max-width: 100%;
      flex-shrink: 0;
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-fg);
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    button.badge:hover {
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    button.badge:active:not(:disabled) {
      transform: scale(0.96);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }
    .badge-active {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
    }
    .badge-live {
      border-color: var(--hud-ok-border);
      background: var(--hud-ok-tint);
      color: var(--hud-ok-ink);
    }
    #sse-status-pill.badge-live::before {
      content: "";
      width: 6px;
      height: 6px;
      border-radius: var(--radius-pill);
      background: var(--hud-ok);
      flex-shrink: 0;
      animation: hudLiveDot 2.4s var(--ease-in-out) infinite;
    }
    .badge-warn {
      border-color: var(--hud-warn-border);
      background: var(--hud-warn-tint);
      color: var(--hud-warn-ink);
    }
    .badge-danger {
      border-color: var(--hud-danger-border);
      background: var(--hud-danger-tint);
      color: var(--hud-danger-ink);
    }
    .tab-bar {
      position: relative;
      isolation: isolate;
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
      padding: 4px;
      margin-bottom: 14px;
      border-radius: var(--radius-stage);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
      box-shadow: var(--hud-glass-specular);
    }
    #main-tab-bar,
    .tab-bar[data-sliding-tabs="ov-rev"] {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
      border-radius: var(--radius-pill);
      background: var(--hud-content);
      border-color: var(--hud-border);
      box-shadow: none;
    }
    .tab-bar[data-sliding-tabs="skill-cat"],
    .tab-bar[data-sliding-tabs="sa-lane"] {
      background: transparent;
      border: 0;
      border-radius: 0;
      box-shadow: none;
      padding: 0;
      gap: 6px;
    }
    .tab-count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.25;
      opacity: 0.75;
      padding: 0 5px;
      margin-inline-start: 2px;
      border-radius: var(--radius-pill);
      background: var(--hud-surface-subtle);
    }
    .tab-btn.active .tab-count {
      opacity: 0.95;
      background: color-mix(in srgb, currentColor 12%, transparent);
    }
    .catalog-search-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .catalog-search-row .search-input {
      flex: 1 1 180px;
      min-width: 0;
      height: 34px;
      min-height: 34px;
      line-height: 1.35;
      padding: 0 11px;
      border-color: var(--hud-control-border);
      margin: 0;
    }
    .catalog-search-row .search-input:hover {
      border-color: var(--hud-control-border);
      background: var(--hud-surface-hover);
    }
    #main-tab-bar::-webkit-scrollbar,
    .tab-bar[data-sliding-tabs="ov-rev"]::-webkit-scrollbar {
      display: none;
    }
    .tab-pill-indicator {
      position: absolute;
      top: 0;
      left: 0;
      z-index: 0;
      pointer-events: none;
      border-radius: var(--radius-inner);
      background: var(--hud-glass-bg-elevated);
      border: 1px solid var(--hud-border-strong);
      box-shadow: var(--hud-glass-shadow-pill);
      opacity: 0;
      transform-origin: 0 0;
      transform: translate3d(0, 0, 0) scale(1, 1);
      transition:
        transform var(--dur-short) var(--ease-out),
        opacity var(--dur-micro) var(--ease-out);
      will-change: transform, opacity;
    }
    #main-tab-bar > .tab-pill-indicator,
    .tab-bar[data-sliding-tabs="ov-rev"] > .tab-pill-indicator,
    .wiki-mode-switch > .tab-pill-indicator {
      border-radius: var(--radius-pill);
    }
    .card .tab-pill-indicator,
    .wiki-mode-switch .tab-pill-indicator {
      background: var(--hud-surface-active);
      box-shadow: var(--hud-glass-specular);
    }
    .has-sliding-pill > .tab-pill-indicator {
      opacity: 1;
    }
    .tab-btn {
      position: relative;
      z-index: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-height: 32px;
      padding: 6px 12px;
      border-radius: var(--radius-inner);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      white-space: nowrap;
      cursor: pointer;
      border: 1px solid transparent;
      background: transparent;
      color: var(--hud-muted);
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out);
    }
    #main-tab-bar > .tab-btn,
    .tab-bar[data-sliding-tabs="ov-rev"] > .tab-btn {
      flex: 1 1 0;
      border-radius: var(--radius-pill);
    }
    #main-tab-bar > .tab-btn:focus-visible {
      outline-offset: -2px;
    }
    .tab-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-subtle);
    }
    .tab-btn.active {
      background: var(--hud-glass-bg-elevated);
      color: var(--hud-fg);
      border-color: var(--hud-border-strong);
      font-weight: 600;
      box-shadow: var(--hud-glass-shadow-pill);
    }
    .card .tab-btn.active {
      background: var(--hud-surface-active);
      border-color: var(--hud-border-strong);
      box-shadow: none;
    }
    .has-sliding-pill > .tab-btn.active,
    .card .has-sliding-pill > .tab-btn.active,
    .has-sliding-pill > .wiki-mode-btn.active {
      background: transparent;
      border-color: transparent;
      box-shadow: none;
    }
    .view-pane.pane-enter {
      animation: hudPaneEnter 165ms var(--ease-out);
    }
    .filter-swap {
      animation: hudFilterSwap 145ms var(--ease-out);
    }
    .hud-mark {
      background: var(--hud-primary-tint-strong);
      color: inherit;
      border-radius: 4px;
      padding: 0 2px;
    }
    .chip-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-height: 28px;
      padding: 4px 11px;
      border-radius: var(--radius-pill);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex-shrink: 0;
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-muted);
      box-shadow: var(--hud-glass-specular);
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .chip-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .chip-btn.chip-active,
    .chip-btn[aria-pressed="true"] {
      color: var(--hud-primary-ink);
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint-strong);
      font-weight: 600;
    }
    .chip-btn.chip-active:hover,
    .chip-btn[aria-pressed="true"]:hover {
      background: var(--hud-primary-tint-hover);
      border-color: var(--hud-primary);
    }
    .chip-btn code,
    .badge code {
      color: inherit;
      font-size: 12px;
      line-height: inherit;
      white-space: nowrap;
      word-break: normal;
      overflow-wrap: normal;
    }
    .search-input {
      width: 100%;
      box-sizing: border-box;
      min-height: 34px;
      padding: 6px 11px;
      border-radius: var(--radius-control);
      border: 1px solid var(--hud-border);
      background: var(--hud-input-bg);
      color: var(--hud-fg);
      font-size: 12px;
      margin-bottom: 10px;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .search-input:hover {
      border-color: var(--hud-border-strong);
    }
    .bar-track {
      width: 100%;
      height: 8px;
      background: var(--hud-surface-hover);
      border-radius: var(--radius-pill);
      overflow: hidden;
    }
    .bar-fill {
      width: 100%;
      height: 100%;
      background: var(--hud-primary);
      border-radius: var(--radius-pill);
      transform-origin: left center;
      transform: scaleX(var(--bar-scale, 0));
      transition: transform var(--dur-short) var(--ease-out);
      will-change: transform;
    }
    .cmd-box {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: var(--space-2);
      margin-top: var(--space-3);
      padding-top: var(--space-3);
      border: 0;
      border-top: 1px solid var(--hud-border);
      border-radius: 0;
      background: transparent;
    }
    .cmd-input {
      width: 100%;
      box-sizing: border-box;
      min-height: 34px;
      background: var(--hud-input-bg);
      color: var(--hud-fg);
      border: 1px solid var(--hud-border);
      border-radius: var(--radius-control);
      padding: 6px 10px;
      font-family: var(--font-mono);
      font-size: 12px;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .cmd-input:hover {
      border-color: var(--hud-border-strong);
    }
    .cmd-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .action-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 32px;
      padding: 6px 13px;
      border-radius: var(--radius-pill);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      text-decoration: none;
      white-space: nowrap;
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-fg);
      box-shadow: var(--hud-glass-specular);
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .action-btn:hover {
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .action-btn:active:not(:disabled),
    .chip-btn:active:not(:disabled) {
      transform: scale(0.96);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }
    .tab-btn:active:not(:disabled),
    .wiki-mode-btn:active:not(:disabled) {
      transform: none;
    }
    .action-btn:disabled {
      opacity: 0.65;
      cursor: not-allowed;
      transform: none;
    }
    .action-btn[data-btn-state="ok"],
    .md-copy-btn[data-btn-state="ok"] {
      border-color: var(--hud-ok-border);
      background: var(--hud-ok-tint);
      color: var(--hud-ok-ink);
    }
    .action-btn[data-btn-state="err"] {
      border-color: var(--hud-danger-border);
      background: var(--hud-danger-tint);
      color: var(--hud-danger-ink);
    }
    .btn-check-svg {
      flex-shrink: 0;
      overflow: visible;
      animation: hudContentReveal 160ms var(--ease-out);
    }
    .btn-morph-label {
      display: inline-block;
      animation: hudContentReveal 160ms var(--ease-out);
    }
    .btn-check-path {
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-dasharray: 16;
      stroke-dashoffset: 16;
      animation: hudCheckDraw 180ms var(--ease-out) forwards;
    }
    .btn-spin-ring {
      width: 11px;
      height: 11px;
      border-radius: 9999px;
      border: 1.6px solid currentColor;
      border-right-color: transparent;
      flex-shrink: 0;
      animation: hudSpin 620ms linear infinite;
    }
    .refresh-icon {
      flex-shrink: 0;
    }
    #refresh-btn.is-spinning .refresh-icon {
      animation: hudSpin var(--dur-long) var(--ease-out);
    }
    .action-btn-primary {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint-strong);
      color: var(--hud-primary-ink);
      font-weight: 600;
    }
    .action-btn-primary:hover {
      background: var(--hud-primary-tint-hover);
      border-color: var(--hud-primary);
      color: var(--hud-primary-ink);
    }
    .action-btn-warn {
      border-color: var(--hud-warn-border);
      color: var(--hud-warn-ink);
      background: var(--hud-warn-tint);
      font-weight: 600;
    }
    .action-btn-warn:hover {
      border-color: var(--hud-warn);
      color: var(--hud-warn-ink);
    }
    .action-btn-danger {
      border-color: var(--hud-danger-border);
      color: var(--hud-danger-ink);
      background: var(--hud-danger-tint);
      font-weight: 600;
    }
    .action-btn-danger:hover {
      border-color: var(--hud-danger);
      color: var(--hud-danger-ink);
    }
    /* Workflow Pipeline & Animated Transition Arrows */
    .wf-pipeline {
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      gap: 3px;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      overflow-x: auto;
      overflow-y: hidden;
      overscroll-behavior-x: contain;
      -webkit-overflow-scrolling: touch;
      padding: var(--space-2) var(--space-4) var(--space-2) var(--space-3);
      margin-bottom: var(--space-3);
      border-radius: var(--radius-inner);
      background: var(--hud-sidebar);
      border: 1px solid var(--hud-border);
      white-space: nowrap;
      -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 28px), transparent 100%);
      mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 28px), transparent 100%);
    }
    .wf-pipeline:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
    }
    .wf-step {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 12px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg);
      color: var(--hud-fg);
      box-shadow: var(--hud-glass-specular);
      font-size: 12px;
      line-height: 1.35;
      flex: 0 0 auto;
      flex-shrink: 0;
      white-space: nowrap;
      word-break: normal;
      overflow-wrap: normal;
      transition: border-color 150ms var(--ease-out), background-color 150ms var(--ease-out), color 150ms var(--ease-out), box-shadow 150ms var(--ease-out);
    }
    .wf-step-num {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 4px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      background: var(--hud-surface-hover);
      color: var(--hud-muted);
      flex-shrink: 0;
    }
    .wf-step-body {
      display: inline-flex;
      align-items: baseline;
      gap: 5px;
      flex-wrap: nowrap;
      white-space: nowrap;
    }
    .wf-step-title {
      font-weight: 600;
      font-size: 12px;
      color: var(--hud-fg);
      white-space: nowrap;
    }
    .wf-step-sub {
      font-size: 12px;
      color: var(--hud-muted);
      white-space: nowrap;
    }
    .wf-step-done {
      border-color: var(--hud-ok-border);
      background: var(--hud-ok-tint);
    }
    .wf-step-done .wf-step-num {
      background: var(--hud-ok);
      color: var(--hud-ok-fg);
    }
    .wf-step-done .wf-step-title {
      color: var(--hud-ok-ink);
    }
    .wf-step-current {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint-strong);
      box-shadow: 0 0 0 1px var(--hud-primary-tint);
    }
    .wf-step-current .wf-step-num {
      background: var(--hud-primary);
      color: var(--hud-primary-fg);
      animation: wfNodePulse 1.8s var(--ease-in-out) infinite;
    }
    .wf-step-current .wf-step-title {
      color: var(--hud-primary-ink);
    }
    .wf-step-upcoming {
      opacity: 0.72;
    }
    .wf-arrow {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0 1px;
      color: var(--hud-muted);
      flex-shrink: 0;
    }
    .wf-arrow-svg {
      display: block;
      overflow: visible;
    }
    .wf-arrow-track {
      stroke: currentColor;
      stroke-opacity: 0.26;
      stroke-width: 1.5;
      stroke-linecap: round;
    }
    .wf-arrow-stream {
      stroke: var(--hud-primary);
      stroke-width: 1.75;
      stroke-dasharray: 4 5;
      stroke-linecap: round;
      opacity: 0.65;
      animation: wfStreamFlow 1.35s linear infinite;
      animation-play-state: paused;
    }
    .wf-arrow-pulse {
      fill: var(--hud-primary);
      opacity: 0;
      animation: wfPulseTravel 2.2s cubic-bezier(0.35, 0, 0.25, 1) infinite;
      animation-delay: calc(var(--wf-step-i, 0) * 320ms);
      animation-play-state: paused;
    }
    .wf-arrow-head {
      stroke: var(--hud-primary);
      stroke-opacity: 0.82;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
      transition: stroke 150ms var(--ease-out), stroke-opacity 150ms var(--ease-out);
    }
    .wf-card:hover .wf-arrow-idle .wf-arrow-stream,
    .wf-card:focus-within .wf-arrow-idle .wf-arrow-stream {
      opacity: 0.95;
      animation-play-state: running;
    }
    .wf-card:hover .wf-arrow-idle .wf-arrow-pulse,
    .wf-card:focus-within .wf-arrow-idle .wf-arrow-pulse {
      animation-play-state: running;
    }
    .wf-arrow-active {
      color: var(--hud-primary);
    }
    .wf-arrow-active .wf-arrow-stream {
      stroke: var(--hud-primary);
      stroke-width: 2;
      opacity: 1;
      animation-duration: 0.95s;
      animation-play-state: running;
    }
    .wf-arrow-active .wf-arrow-pulse {
      fill: var(--hud-primary);
      animation-duration: 1.45s;
      animation-delay: 0ms;
      animation-play-state: running;
    }
    .wf-arrow-active .wf-arrow-head {
      stroke: var(--hud-primary);
      stroke-opacity: 1;
      stroke-width: 2;
    }
    .wf-arrow-done {
      color: var(--hud-ok);
    }
    .wf-arrow-done .wf-arrow-track {
      stroke: var(--hud-ok);
      stroke-opacity: 0.85;
      stroke-width: 1.75;
    }
    .wf-arrow-done .wf-arrow-stream,
    .wf-arrow-done .wf-arrow-pulse {
      display: none;
    }
    .wf-arrow-done .wf-arrow-head {
      stroke: var(--hud-ok);
      stroke-opacity: 0.95;
    }
    .wf-arrow-upcoming .wf-arrow-stream,
    .wf-arrow-upcoming .wf-arrow-pulse {
      display: none;
    }
    .wf-arrow-upcoming .wf-arrow-head {
      stroke: currentColor;
      stroke-opacity: 0.4;
    }

    /* Hallmark · component: wiki-atlas · genre: modern-minimal · theme: neutral-212121
     * states: default, hover, focus-visible, selected, connected-out, connected-in, mutual, dimmed, empty
     * pre-emit critique: P5 H5 E5 S5 R5 V5
     */
    .wiki-cat-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      flex-shrink: 0;
      background: var(--wiki-cat-default);
    }
    .wiki-cat-dot[data-cat="architecture"] { background: var(--wiki-cat-architecture); }
    .wiki-cat-dot[data-cat="pattern"] { background: var(--wiki-cat-pattern); }
    .wiki-cat-dot[data-cat="convention"] { background: var(--wiki-cat-convention); }
    .wiki-cat-dot[data-cat="reference"] { background: var(--wiki-cat-reference); }
    .wiki-cat-dot[data-cat="decision"] { background: var(--wiki-cat-decision); }
    .wiki-cat-dot[data-cat="debugging"] { background: var(--wiki-cat-debugging); }
    .wiki-cat-dot[data-cat="environment"] { background: var(--wiki-cat-environment); }
    .wiki-cat-dot[data-cat="session-log"] { background: var(--wiki-cat-session-log); }
    .wiki-mm-wrap {
      margin-bottom: 12px;
      border-radius: var(--radius-stage);
      border: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      overflow: hidden;
    }
    .wiki-mm-wrap[hidden],
    .wiki-cat-bar[hidden],
    .wiki-mm-legend[hidden] {
      display: none !important;
    }
    .wiki-mm-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 12px;
      background: var(--hud-content);
      border-bottom: 1px solid var(--hud-border);
    }
    .wiki-mm-scope-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: var(--radius-pill);
      background: var(--hud-surface-subtle);
      border: 1px solid var(--hud-border);
    }
    .wiki-mm-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-width: 28px;
      min-height: 28px;
      height: 28px;
      padding: 3px 11px;
      border-radius: var(--radius-pill);
      border: 1px solid transparent;
      background: transparent;
      color: var(--hud-muted);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.25;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .wiki-mm-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-hover);
    }
    .wiki-mm-btn:active:not(:disabled) {
      transform: scale(0.96);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }
    .wiki-mm-btn[aria-pressed="true"] {
      color: var(--hud-fg);
      border-color: var(--hud-border-strong);
      background: var(--hud-surface-active);
      font-weight: 600;
    }
    .wiki-mm-stage {
      position: relative;
      width: 100%;
      background: var(--hud-sidebar);
    }
    .wiki-atlas-layout {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 124px;
      align-items: stretch;
      position: relative;
    }
    .wiki-atlas-rows {
      min-width: 0;
      padding: 6px 0 8px;
    }
    .wiki-atlas-group-head {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 12px 4px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--hud-muted);
    }
    .wiki-atlas-group-head:first-child {
      padding-top: 4px;
    }
    .wiki-atlas-row {
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      min-height: 34px;
      padding: 6px 10px 6px 12px;
      text-align: start;
      border: 0;
      border-radius: 0;
      background: transparent;
      color: var(--hud-fg);
      font-size: 13px;
      line-height: 1.35;
      transition: background-color var(--dur-micro) var(--ease-out), opacity var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out);
    }
    .wiki-atlas-row:hover {
      background: var(--hud-surface-hover);
    }
    .wiki-atlas-row.is-selected {
      background: var(--hud-primary-tint);
      color: var(--hud-fg);
    }
    .wiki-atlas-row.is-selected .wiki-atlas-row-title {
      font-weight: 600;
      color: var(--hud-fg);
    }
    .wiki-atlas-row.is-dim {
      opacity: 0.36;
    }
    .wiki-atlas-row:hover,
    .wiki-atlas-row:focus-visible {
      opacity: 1;
    }
    .wiki-atlas-row-main {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .wiki-atlas-row-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .wiki-atlas-row-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .wiki-atlas-dir {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      height: 20px;
      padding: 0 5px;
      border-radius: var(--radius-pill);
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      opacity: 0;
      transition: opacity var(--dur-micro) var(--ease-out);
    }
    .wiki-atlas-dir.is-out {
      opacity: 1;
      color: var(--hud-primary-ink);
      background: var(--hud-primary-tint-strong);
    }
    .wiki-atlas-dir.is-in {
      opacity: 1;
      color: var(--hud-ok-ink);
      background: var(--hud-ok-tint);
    }
    .wiki-atlas-dir.is-bi {
      opacity: 1;
      color: var(--hud-primary-ink);
      background: var(--hud-primary-tint-strong);
    }
    .wiki-atlas-deg {
      min-width: 22px;
      text-align: end;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--hud-muted);
    }
    .wiki-atlas-row.is-orphan .wiki-atlas-deg {
      opacity: 0.6;
    }
    .wiki-atlas-rail-wrap {
      position: relative;
      border-inline-start: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      overflow: hidden;
    }
    .wiki-mm-svg {
      display: block;
      width: 100%;
      height: 100%;
    }
    .wiki-mm-arc {
      fill: none;
      stroke: var(--hud-border-strong);
      stroke-width: 1;
      stroke-opacity: 0.24;
      stroke-linecap: round;
      transition: stroke-opacity var(--dur-micro) var(--ease-out), stroke-width var(--dur-micro) var(--ease-out);
    }
    .wiki-mm-arc.is-dim {
      stroke-opacity: 0.06;
    }
    .wiki-mm-arc.is-out {
      stroke: var(--hud-primary);
      stroke-width: 1.7;
      stroke-opacity: 0.92;
    }
    .wiki-mm-arc.is-in {
      stroke: var(--hud-ok);
      stroke-width: 1.65;
      stroke-opacity: 0.9;
      stroke-dasharray: 4 3;
    }
    .wiki-mm-arc.is-bi {
      stroke: var(--hud-primary);
      stroke-width: 1.95;
      stroke-opacity: 0.96;
    }
    .wiki-mm-spine-dot {
      transition: opacity var(--dur-micro) var(--ease-out), r var(--dur-micro) var(--ease-out);
    }
    .wiki-mm-spine-dot.is-dim {
      opacity: 0.26;
    }
    .wiki-mm-spine-ring {
      fill: var(--hud-sidebar);
      stroke: var(--hud-primary);
      stroke-width: 1.85;
    }
    .wiki-rel-view {
      padding: 12px;
      display: grid;
      gap: 12px;
    }
    .wiki-rel-focal {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 10px 12px;
      border-radius: var(--radius-inner);
      background: var(--hud-content);
      border: 1px solid var(--hud-primary-border);
    }
    .wiki-rel-focal-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--hud-fg);
    }
    .wiki-rel-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      align-items: start;
    }
    .wiki-rel-col {
      min-width: 0;
    }
    .wiki-rel-col-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 0 4px 6px;
      margin-bottom: 4px;
      border-bottom: 1px solid var(--hud-border);
      font-size: 12px;
      font-weight: 600;
      color: var(--hud-muted);
    }
    .wiki-rel-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .wiki-rel-item {
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      min-height: 32px;
      padding: 6px 8px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--hud-fg);
      font-size: 12px;
      text-align: start;
      transition: background-color var(--dur-micro) var(--ease-out);
    }
    .wiki-rel-item:hover {
      background: var(--hud-surface-hover);
    }
    .wiki-rel-item-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .wiki-rel-empty {
      padding: 10px 4px;
      font-size: 12px;
      color: var(--hud-muted);
    }
    .wiki-atlas-empty {
      padding: 28px 16px;
      text-align: center;
      font-size: 13px;
      color: var(--hud-muted);
    }
    .wiki-mm-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      flex-wrap: wrap;
      padding: 7px 12px;
      background: var(--hud-content);
      border-top: 1px solid var(--hud-border);
    }
    .wiki-mm-readout {
      min-width: 0;
      flex: 1 1 200px;
      font-size: 12px;
      color: var(--hud-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-variant-numeric: tabular-nums;
    }
    .wiki-mm-legend {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--hud-muted);
    }
    .wiki-mm-edge-key {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      font-size: 12px;
      color: var(--hud-muted);
    }
    .wiki-mm-edge-swatch {
      display: inline-block;
      width: 14px;
      height: 2px;
      border-radius: 2px;
    }
    .wiki-mm-edge-swatch.is-out {
      background: var(--hud-primary);
    }
    .wiki-mm-edge-swatch.is-in {
      border-top: 2px dashed var(--hud-ok);
      height: 0;
    }
    .wiki-mode-switch {
      position: relative;
      isolation: isolate;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px;
      border-radius: var(--radius-pill);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
      box-shadow: var(--hud-glass-specular);
    }
    .wiki-mode-btn {
      position: relative;
      z-index: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-height: 28px;
      padding: 4px 11px;
      border-radius: var(--radius-pill);
      border: 1px solid transparent;
      background: transparent;
      color: var(--hud-muted);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.3;
      white-space: nowrap;
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .wiki-mode-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-subtle);
    }
    .wiki-mode-btn.active {
      background: var(--hud-surface-active);
      color: var(--hud-fg);
      border-color: var(--hud-border-strong);
      font-weight: 600;
    }
    .wiki-list-wrap {
      margin-bottom: 12px;
      border-radius: var(--radius-stage);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      box-shadow: var(--hud-glass-specular);
      overflow: hidden;
      animation: hudContentReveal 165ms var(--ease-out);
    }
    .wiki-page-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 6px;
      max-height: 268px;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .wiki-page-item {
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      padding: 8px 11px;
      text-align: start;
      border: 1px solid transparent;
      border-radius: var(--radius-inner);
      background: transparent;
      color: var(--hud-fg);
      font-size: 12px;
      line-height: 1.35;
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out);
    }
    .wiki-page-item:hover {
      background: var(--hud-surface-hover);
      border-color: var(--hud-glass-border);
    }
    .wiki-page-item.active {
      background: var(--hud-primary-tint-strong);
      border-color: var(--hud-primary-border);
      color: var(--hud-primary-ink);
    }
    .wiki-page-item-main {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .wiki-page-item-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--hud-muted);
      font-size: 12px;
    }
    .wiki-page-item.active .wiki-page-item-title {
      color: var(--hud-primary-ink);
      opacity: 0.88;
    }
    .wiki-page-item-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .wiki-path-pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-muted);
      font-size: 12px;
      transition: border-color var(--dur-short) var(--ease-out), background-color var(--dur-short) var(--ease-out), color var(--dur-short) var(--ease-out);
    }
    .wiki-path-pill.wiki-path-flash {
      animation: hudPathFlash var(--dur-long) var(--ease-out);
    }

    @keyframes wfStreamFlow {
      from { stroke-dashoffset: 18; }
      to { stroke-dashoffset: 0; }
    }
    @keyframes wfPulseTravel {
      0% { transform: translateX(0); opacity: 0; }
      18% { opacity: 0.95; }
      78% { opacity: 0.95; }
      100% { transform: translateX(24px); opacity: 0; }
    }
    @keyframes wfNodePulse {
      0%, 100% { box-shadow: 0 0 0 0 var(--hud-primary-tint-strong); }
      50% { box-shadow: 0 0 0 4px transparent; }
    }
    @keyframes hudPaneEnter {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes hudFilterSwap {
      from { opacity: 0.42; transform: translateY(3px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes hudContentReveal {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes hudPathFlash {
      0% { border-color: var(--hud-primary); background: var(--hud-primary-tint-strong); color: var(--hud-primary-ink); }
      100% { border-color: transparent; background: var(--hud-surface-subtle); color: var(--hud-muted); }
    }
    @keyframes hudCheckDraw {
      from { stroke-dashoffset: 16; }
      to { stroke-dashoffset: 0; }
    }
    @keyframes hudSpin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @keyframes hudLiveDot {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.84); }
    }
    @keyframes hudSkelShimmer {
      from { transform: translateX(-100%); }
      to { transform: translateX(100%); }
    }
    @media (prefers-reduced-motion: reduce) {
      .badge,
      .tab-btn,
      .tab-pill-indicator,
      .chip-btn,
      .action-btn,
      .hud-select,
      .hud-dd-btn,
      .hud-dd-chev,
      .hud-dd-opt,
      .update-toggle-label,
      .update-toggle-label input[type="checkbox"],
      .update-toggle-label input[type="checkbox"]::after,
      .md-copy-btn,
      #main-tab-bar,
      .wiki-mm-btn,
      .wiki-atlas-row,
      .wiki-atlas-dir,
      .wiki-mm-arc,
      .wiki-mm-spine-dot,
      .wiki-rel-item,
      .wiki-mode-btn,
      .wiki-page-item,
      .wiki-path-pill,
      .wiki-toc-chip,
      .wf-step,
      .wf-arrow-head,
      .bar-fill,
      .wiki-link-pill,
      .list-row-card,
      .artifact-row,
      .drawer-backdrop,
      .artifact-drawer,
      .cmd-palette-backdrop,
      .cmd-palette,
      .cmd-palette-item,
      .launchpad-item,
      .launchpad-item-cue,
      .kpi-tile,
      .wiki-stat-tile,
      .wiki-cat-seg,
      .radial-gauge-arc,
      .model-tier-seg,
      .board-card,
      .board-input,
      .board-textarea,
      .board-select,
      .board-status-select,
      .board-view-btn,
      details.hud-details > summary::before {
        transition: none !important;
      }
      .board-kanban-grid {
        scroll-behavior: auto !important;
      }
      .artifact-drawer,
      .drawer-backdrop,
      .view-pane.pane-enter,
      .filter-swap,
      .md-reveal,
      .wiki-mm-wrap,
      .wiki-list-wrap,
      .wiki-path-pill.wiki-path-flash,
      .btn-check-path,
      .btn-spin-ring,
      #refresh-btn.is-spinning .refresh-icon,
      #sse-status-pill.badge-live::before,
      .md-skeleton::after,
      .wf-arrow-stream,
      .wf-arrow-pulse,
      .wf-step-current .wf-step-num {
        animation: none !important;
      }
      .btn-check-path {
        stroke-dashoffset: 0;
      }
      .wf-arrow-pulse,
      .md-skeleton::after {
        display: none;
      }
      .action-btn:active:not(:disabled),
      .chip-btn:active:not(:disabled),
      .tab-btn:active:not(:disabled),
      .wiki-mode-btn:active:not(:disabled),
      .wiki-mm-btn:active:not(:disabled),
      button.badge:active:not(:disabled),
      .kpi-tile:active:not(:disabled),
      .launchpad-item:active:not(:disabled),
      button.wiki-stat-tile:active:not(:disabled),
      .md-copy-btn:active:not(:disabled) {
        transform: none;
      }
    }
    .table-wrap {
      width: 100%;
      max-width: 100%;
      overflow-x: hidden;
    }
    table.hud-table {
      width: 100%;
      max-width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    table.hud-table th,
    table.hud-table td {
      text-align: left;
      padding: 6px 6px;
      vertical-align: top;
      border-bottom: 1px solid var(--hud-border);
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    table.hud-table th {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--hud-muted);
      font-weight: 600;
    }
    table.hud-table tbody tr:last-child td { border-bottom: none; }
    table.hud-table .col-id { width: 46px; white-space: nowrap; }
    table.hud-table .col-main { width: auto; }
    table.hud-table .col-status { width: 148px; text-align: right; white-space: normal; }
    table.hud-table .col-event { width: 38%; }
    .status-cell-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 5px;
      flex-wrap: wrap;
    }
    table.hud-table.ug-goals-table td {
      padding: 8px 6px;
    }
    table.hud-table.ug-goals-table .col-status {
      width: 96px;
      white-space: nowrap;
      vertical-align: middle;
    }
    table.hud-table.ug-goals-table tr.goal-row-clickable {
      cursor: pointer;
      transition: background-color var(--dur-micro) var(--ease-out);
    }
    table.hud-table.ug-goals-table tr.goal-row-clickable:hover td {
      background: var(--hud-surface-hover);
    }
    .goal-row-title-btn {
      display: inline;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--hud-fg);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .goal-row-title-btn:hover {
      color: var(--hud-primary-ink);
    }
    .goal-row-title-btn:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
      border-radius: 4px;
    }
    .ws-folder-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      vertical-align: bottom;
      padding: 4px 11px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      box-shadow: var(--hud-glass-specular);
      font-size: 13px;
      font-weight: 600;
      word-break: normal;
      overflow-wrap: normal;
    }
    .mode-spotlight,
    .mode-hero {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
      flex-wrap: wrap;
      padding: var(--space-3);
      border-radius: var(--radius-inner);
      background: var(--hud-sidebar);
      border: 1px solid var(--hud-border);
    }
    .mode-hero.mode-hero-live {
      border-color: var(--hud-primary-border);
      background: var(--hud-sidebar);
    }
    .mode-hero.mode-hero-paused {
      border-color: var(--hud-warn-border);
      background: var(--hud-sidebar);
    }
    .ledger-list {
      display: grid;
      gap: 0;
      margin-top: 4px;
    }
    .ledger-item {
      padding: 8px 4px;
      border: 0;
      border-bottom: 1px solid var(--hud-border);
      min-width: 0;
    }
    .ledger-item:last-child {
      border-bottom: 0;
      padding-bottom: 2px;
    }
    .ledger-item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ledger-item-note {
      margin-top: 4px;
      font-size: 12px;
      line-height: 1.45;
      color: var(--hud-fg);
      overflow-wrap: anywhere;
    }
    .list-row-card,
    .artifact-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 9px 10px;
      border-radius: var(--radius-inner);
      background: transparent;
      border: 0;
      border-bottom: 1px solid var(--hud-border);
      min-width: 0;
      transition: background-color var(--dur-micro) var(--ease-out);
    }
    .list-row-card:last-child,
    .artifact-row:last-child {
      border-bottom: 0;
    }
    .list-row-card:hover,
    .artifact-row:hover {
      background: var(--hud-surface-subtle);
    }
    .row-card-clickable {
      cursor: pointer;
    }
    .row-card-clickable:hover {
      background: var(--hud-surface-hover);
    }
    .card-title-btn {
      display: inline-flex;
      align-items: center;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--hud-fg);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .card-title-btn.muted {
      color: var(--hud-muted);
    }
    .row-card-clickable:hover .card-title-btn,
    .skill-card-clickable:hover .card-title-btn code,
    .card-title-btn:hover {
      color: var(--hud-primary-ink);
    }
    .card-title-btn:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
      border-radius: 4px;
    }
    .agreement-grid {
      display: grid;
      gap: 8px;
      margin-top: 10px;
    }
    .agreement-box {
      padding: var(--space-3);
      border-radius: var(--radius-inner);
      background: var(--hud-sidebar);
      border: 1px solid var(--hud-border);
      min-width: 0;
    }
    .agreement-body {
      font-size: 12px;
      line-height: 1.54;
      color: var(--hud-fg);
      text-wrap: pretty;
    }
    .health-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1px;
      margin-bottom: 10px;
      border-radius: var(--radius-inner);
      background: var(--hud-border);
      border: 1px solid var(--hud-border);
      overflow: hidden;
    }
    .health-stat {
      padding: 10px 12px;
      border-radius: 0;
      background: var(--hud-sidebar);
      border: 0;
      box-shadow: none;
      min-width: 0;
    }
    .health-stat-label {
      font-size: 12px;
      color: var(--hud-muted);
      margin-bottom: 3px;
    }
    .health-stat-val {
      font-weight: 600;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .health-stat-sub {
      font-size: 12px;
      color: var(--hud-muted);
      margin-top: 2px;
      overflow-wrap: anywhere;
    }
    .health-section-title {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--hud-muted);
      margin: 10px 0 4px 0;
    }
    .health-item {
      padding: 8px 4px;
      border: 0;
      border-bottom: 1px solid var(--hud-border);
      min-width: 0;
    }
    .health-item:last-child {
      border-bottom: 0;
      padding-bottom: 2px;
    }
    details.hud-details {
      margin-top: 8px;
      border-top: 1px solid var(--hud-border);
      padding-top: 6px;
    }
    details.hud-details.card-details {
      margin-top: 0;
      border-top: none;
      padding-top: 0;
    }
    details.hud-details > summary {
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 600;
      color: var(--hud-muted);
      user-select: none;
      padding: 2px 0;
      transition: color var(--dur-micro) var(--ease-out);
    }
    details.hud-details > summary::-webkit-details-marker {
      display: none;
    }
    details.hud-details > summary::before {
      content: "";
      width: 6px;
      height: 6px;
      border-right: 1.75px solid currentColor;
      border-bottom: 1.75px solid currentColor;
      transform: rotate(-45deg);
      flex-shrink: 0;
      transition: transform 160ms var(--ease-out);
    }
    details.hud-details[open]:not(.is-closing) > summary::before {
      transform: rotate(45deg);
    }
    details.hud-details > summary:hover {
      color: var(--hud-fg);
    }
    details.hud-details.card-details > summary {
      font-size: 13px;
      color: var(--hud-fg);
    }
    details.hud-details > summary .summary-label {
      flex: 1 1 auto;
      min-width: 0;
    }
    details.hud-details[open] > summary {
      color: var(--hud-fg);
      margin-bottom: 6px;
    }
    .snippet-preview {
      margin-top: 4px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--hud-surface-subtle);
      border: 1px dashed var(--hud-border);
      font-size: 12px;
      color: var(--hud-muted);
    }
    ul, ol, li { min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
    code {
      font-family: var(--font-mono);
      font-size: 12px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    pre {
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--font-mono);
      font-size: 12px;
      margin: 0;
    }

    /* Formatted Safe Markdown & Preview Skeletons */
    .md-reveal {
      animation: hudContentReveal 180ms var(--ease-out);
    }
    .md-skeleton {
      position: relative;
      overflow: hidden;
      display: grid;
      gap: 9px;
      padding: 6px 0;
    }
    .md-skeleton::after {
      content: "";
      position: absolute;
      inset: 0;
      background: linear-gradient(90deg, transparent 0%, var(--hud-surface-hover) 50%, transparent 100%);
      animation: hudSkelShimmer 1.35s var(--ease-in-out) infinite;
      pointer-events: none;
    }
    .md-skel-kicker,
    .md-skel-title,
    .md-skel-line,
    .md-skel-block {
      border-radius: 5px;
      background: var(--hud-surface-subtle);
    }
    .md-skel-kicker { width: 28%; height: 12px; }
    .md-skel-title { width: 62%; height: 18px; margin-bottom: 4px; }
    .md-skel-line { width: 96%; height: 12px; }
    .md-skel-line.w-84 { width: 84%; }
    .md-skel-line.w-68 { width: 68%; }
    .md-skel-block { width: 100%; height: 64px; border-radius: 8px; margin-top: 4px; }
    .drawer-markdown-body,
    .wiki-markdown-body {
      min-width: 0;
      width: 100%;
      line-height: 1.58;
    }
    .md-frontmatter {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 10px;
      margin: 0 0 12px 0;
      border-radius: 8px;
      background: var(--hud-surface-subtle);
      border: 1px solid var(--hud-border);
    }
    .md-fm-chip {
      display: inline-flex;
      align-items: baseline;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 6px;
      background: var(--hud-card);
      border: 1px solid var(--hud-border);
      font-size: 12px;
      max-width: 100%;
    }
    .md-fm-key {
      color: var(--hud-muted);
      font-family: var(--font-mono);
      font-size: 12px;
    }
    .md-fm-val {
      color: var(--hud-fg);
      font-weight: 500;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .md-h1,
    .md-h2,
    .md-h3,
    .md-h4 {
      font-style: normal;
      line-height: 1.3;
      text-wrap: balance;
    }
    .md-h1 { font-size: 16px; font-weight: 700; margin: 10px 0 8px 0; }
    .md-h2 { font-size: 15px; font-weight: 600; margin: 12px 0 6px 0; border-bottom: 1px solid var(--hud-border); padding-bottom: 4px; }
    .md-h3 { font-size: 14px; font-weight: 600; margin: 10px 0 5px 0; }
    .md-h4 { font-size: 13px; font-weight: 600; margin: 8px 0 4px 0; }
    .md-p { font-size: 13px; line-height: 1.58; max-width: 72ch; margin: 0 0 10px 0; text-wrap: pretty; }
    .md-list { margin: 0 0 10px 0; padding-inline-start: 20px; font-size: 13px; line-height: 1.55; }
    .md-list li + li { margin-top: 4px; }
    .md-list li.md-subitem { margin-inline-start: 16px; list-style-type: circle; }
    .md-quote {
      margin: 0 0 10px 0;
      padding: 8px 12px;
      border-inline-start: 3px solid var(--hud-primary);
      border-radius: var(--radius-control);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-muted);
      font-size: 12px;
      line-height: 1.5;
    }
    .md-hr { border: none; border-top: 1px solid var(--hud-border); margin: 12px 0; }
    .drawer-markdown-body .table-wrap,
    .wiki-markdown-body .table-wrap {
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      margin: 0 0 12px 0;
      border: 1px solid var(--hud-glass-border);
      border-radius: var(--radius-inner);
      background: var(--hud-glass-bg-subtle);
    }
    table.hud-table.md-table {
      table-layout: auto;
      width: 100%;
    }
    table.hud-table.md-table th,
    table.hud-table.md-table td {
      padding: 7px 10px;
      min-width: 72px;
      word-break: normal;
      overflow-wrap: break-word;
    }
    table.hud-table.md-table th:first-child,
    table.hud-table.md-table td:first-child {
      min-width: 0;
    }
    table.hud-table.md-table th {
      white-space: nowrap;
      overflow: visible;
      text-overflow: clip;
      background: var(--hud-surface-subtle);
    }
    .md-code-wrap {
      margin: 0 0 10px 0;
      border: 1px solid var(--hud-glass-border);
      border-radius: var(--radius-inner);
      background: var(--hud-input-bg);
      overflow: hidden;
    }
    .md-code-lang {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 10px 5px 12px;
      font-size: 12px;
      color: var(--hud-muted);
      border-bottom: 1px solid var(--hud-border);
      background: var(--hud-surface-subtle);
      font-family: var(--font-mono);
    }
    .md-copy-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-height: 28px;
      padding: 3px 10px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg);
      color: var(--hud-muted);
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.25;
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .md-copy-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .md-copy-btn:active:not(:disabled) {
      transform: scale(0.96);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }
    .md-pre {
      padding: 10px 12px;
      overflow-x: auto;
      white-space: pre;
      word-break: normal;
      overflow-wrap: normal;
      line-height: 1.5;
    }
    .md-pre code {
      white-space: pre;
      word-break: normal;
      overflow-wrap: normal;
    }
    .md-inline-code {
      padding: 1px 6px;
      border-radius: 6px;
      background: var(--hud-surface-subtle);
      border: 1px solid var(--hud-border);
      font-size: 12px;
    }
    .md-link {
      color: var(--hud-primary-ink);
      text-decoration: underline;
      text-underline-offset: 2px;
      text-decoration-thickness: from-font;
      text-decoration-skip-ink: auto;
    }
    .wiki-link-pill {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.35;
      white-space: nowrap;
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .wiki-link-pill:hover {
      background: var(--hud-primary-tint-hover);
      border-color: var(--hud-primary);
    }
    .wiki-link-pill:active {
      transform: scale(0.96);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }

    /* Slide-Over Artifact Drawer (Interruptible CSS transitions) */
    .drawer-backdrop {
      position: fixed;
      inset: 0;
      background: transparent;
      z-index: var(--z-backdrop);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 180ms var(--ease-out), visibility 0ms linear 180ms;
    }
    .drawer-backdrop.is-open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 200ms var(--ease-out), visibility 0ms linear 0ms;
    }
    .artifact-drawer {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(100vw, 780px);
      background: var(--hud-card);
      border-inline-start: 1px solid var(--hud-border);
      border-start-start-radius: var(--radius-card);
      border-end-start-radius: var(--radius-card);
      box-shadow: var(--hud-shadow-drawer);
      z-index: var(--z-drawer);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translate3d(100%, 0, 0);
      transition: transform 240ms var(--ease-out), opacity 180ms var(--ease-out), visibility 0ms linear 240ms;
    }
    .artifact-drawer.is-open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translate3d(0, 0, 0);
      transition: transform 240ms var(--ease-out), opacity 180ms var(--ease-out), visibility 0ms linear 0ms;
    }
    .drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
    }
    .drawer-body {
      flex: 1 1 auto;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 16px;
    }
    .vr-side-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 8px;
      margin-top: 8px;
    }
    .vr-frame {
      border: 1px solid var(--hud-border);
      border-radius: 8px;
      padding: 6px;
      background: var(--hud-input-bg);
    }
    .vr-frame img,
    .vr-stage img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: 4px;
      outline: 1px solid var(--hud-img-outline);
      outline-offset: -1px;
    }
    .vr-stage {
      position: relative;
      width: 100%;
      overflow: hidden;
      border: 1px solid var(--hud-border);
      border-radius: 8px;
      background: var(--hud-input-bg);
      margin-top: 8px;
    }
    .vr-stage .vr-top-layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .loft-iframe {
      width: 100%;
      min-height: 360px;
      height: 58vh;
      border: 1px solid var(--hud-border);
      border-radius: 8px;
      background: var(--hud-card);
    }
    .loft-error-banner {
      border: 1px solid var(--hud-danger);
      border-radius: 8px;
      background: var(--hud-card);
      padding: 8px 12px;
      margin-bottom: 8px;
      font-size: 12px;
    }

    /* Consolidated layout & typography helpers */
    .row-gap-xs { display: flex; align-items: center; gap: 4px; }
    .row-gap-sm { display: flex; align-items: center; gap: 6px; }
    .row-gap-md { display: flex; align-items: center; gap: 8px; }
    .row-wrap { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .row-wrap-sm { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .row-between-sm { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
    .row-between-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .flex-1-min0 { min-width: 0; flex: 1 1 auto; }
    .flex-1-160 { min-width: 0; flex: 1 1 160px; }
    .min0 { min-width: 0; }
    .fw-600 { font-weight: 600; }
    .fs-12 { font-size: 12px; }
    .fs-13 { font-size: 13px; }
    .fs-14 { font-size: 14px; }
    .mono-xs { font-size: 12px; font-family: var(--font-mono); }
    .wrap-anywhere { overflow-wrap: anywhere; }
    .mt-0 { margin-top: 0; }
    .mt-xxs { margin-top: 2px; }
    .mt-xs { margin-top: 4px; }
    .mt-sm { margin-top: 6px; }
    .mt-md { margin-top: 8px; }
    .mt-lg { margin-top: 10px; }
    .mb-0 { margin-bottom: 0; }
    .mb-xs { margin-bottom: 4px; }
    .mb-sm { margin-bottom: 6px; }
    .mb-md { margin-bottom: 8px; }
    .mb-lg { margin-bottom: 10px; }
    .my-md { margin: 8px 0; }
    .stack-sm { display: grid; gap: 6px; }
    .w-full { width: 100%; }
    .w-auto { width: auto; }
    .select-compact { width: auto; padding: 3px 6px; }
    .hud-top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2) var(--space-3);
      flex-wrap: wrap;
      padding: 2px 2px var(--space-2);
      margin-bottom: var(--space-1);
      border-radius: 0;
      background: transparent;
      border: 0;
      box-shadow: none;
    }
    .hud-brand-mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: var(--radius-pill);
      background: var(--hud-primary-tint-strong);
      border: 1px solid var(--hud-primary-border);
      color: var(--hud-primary-ink);
      box-shadow: var(--hud-glass-specular);
      flex-shrink: 0;
    }
    .hud-nav-sentinel {
      height: 1px;
      margin-top: -1px;
      pointer-events: none;
    }
    .hud-nav-wrap {
      position: sticky;
      top: 8px;
      z-index: var(--z-sticky-nav);
      margin-bottom: var(--space-3);
    }
    #main-tab-bar {
      position: sticky;
      top: 8px;
      z-index: var(--z-sticky-nav);
      margin-bottom: 0;
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), box-shadow var(--dur-short) var(--ease-out);
    }
    #main-tab-bar.is-stuck {
      background: var(--hud-sticky-bg);
      border-color: var(--hud-border-strong);
      box-shadow: var(--hud-sticky-shadow);
    }
    .wiki-markdown-body :is(h1, h2, h3, h4),
    #wiki-lint-card {
      scroll-margin-top: 72px;
    }
    .hud-select-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      max-width: 195px;
      min-width: 0;
    }
    .hud-select-wrap.hidden-pane {
      display: none;
    }
    .hud-select {
      appearance: none;
      -webkit-appearance: none;
      cursor: pointer;
      width: 100%;
      max-width: 195px;
      min-height: 32px;
      padding-block: 5px;
      padding-inline: 28px 26px;
      border-radius: var(--radius-pill);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      color: var(--hud-fg);
      box-shadow: var(--hud-glass-specular);
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out);
    }
    .hud-select:hover {
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .hud-select option {
      background: var(--hud-card);
      color: var(--hud-fg);
    }
    .hud-select-icon,
    .hud-select-chevron {
      position: absolute;
      pointer-events: none;
      color: var(--hud-muted);
      flex-shrink: 0;
    }
    .hud-select-icon { inset-inline-start: 10px; }
    .hud-select-chevron { inset-inline-end: 10px; }
    .hud-select-wrap.hud-dd-upgraded > .hud-select-icon,
    .hud-select-wrap.hud-dd-upgraded > .hud-select-chevron { display: none; }
    .hud-native-select {
      position: absolute;
      width: 1px;
      height: 1px;
      opacity: 0;
      pointer-events: none;
      clip: rect(0 0 0 0);
      overflow: hidden;
    }
    .hud-dd-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      max-width: 100%;
    }
    .hud-dd-wrap-block {
      display: flex;
      width: 100%;
    }
    .hud-dd-btn {
      background: var(--hud-input-bg);
      border: 1px solid var(--hud-control-border);
      color: var(--hud-fg);
      border-radius: var(--radius-control);
      min-height: 28px;
      font-family: var(--font-sans);
      font-size: 12px;
      line-height: 1.35;
      padding: 4px 8px 4px 10px;
      display: inline-flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      cursor: pointer;
      max-width: 100%;
      min-width: 0;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .hud-dd-btn-block {
      width: 100%;
      min-height: 30px;
    }
    .hud-dd-btn-ws {
      min-height: 30px;
      max-width: 220px;
      border-radius: var(--radius-pill);
      border-color: var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      font-weight: 500;
    }
    .hud-dd-btn.hud-dd-btn-filter {
      min-width: 148px;
      max-width: 220px;
      height: 34px;
      min-height: 34px;
      padding: 0 10px 0 11px;
      margin: 0;
    }
    .hud-dd-btn:hover:not(:disabled) {
      border-color: var(--hud-border-strong);
      background: var(--hud-surface-hover);
    }
    .hud-dd-btn:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 1px;
    }
    .hud-dd-btn[aria-expanded="true"] {
      border-color: var(--hud-primary-border);
    }
    .hud-dd-btn[aria-expanded="true"] .hud-dd-chev {
      transform: rotate(180deg);
    }
    .hud-dd-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .hud-dd-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1 1 auto;
      text-align: start;
    }
    .hud-dd-icon,
    .hud-dd-chev {
      flex-shrink: 0;
      color: var(--hud-muted);
      transition: transform var(--dur-micro) var(--ease-out);
    }
    .hud-dd-menu {
      position: fixed;
      z-index: 1200;
      min-width: 140px;
      max-width: min(320px, calc(100vw - 16px));
      max-height: 260px;
      overflow-y: auto;
      padding: 4px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border-strong);
      background: var(--hud-card);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.34);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .hud-dd-menu.hidden-pane {
      display: none;
    }
    .hud-dd-opt {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 9px;
      min-height: 28px;
      border: 0;
      border-radius: var(--radius-control);
      background: transparent;
      color: var(--hud-fg);
      font-family: var(--font-sans);
      font-size: 12px;
      text-align: start;
      cursor: pointer;
    }
    .hud-dd-opt:hover,
    .hud-dd-opt:focus {
      background: var(--hud-surface-hover);
      outline: none;
    }
    .hud-dd-opt[aria-selected="true"] {
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
      font-weight: 600;
    }
    .hud-dd-opt:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: -2px;
    }
    .hud-dd-check {
      flex-shrink: 0;
      display: inline-flex;
      width: 12px;
      height: 12px;
      align-items: center;
      justify-content: center;
    }
    .section-divider-top { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--hud-border); }
    .drawer-controls-bar { padding: 8px 14px; border-bottom: 1px solid var(--hud-border); display: none; }
    .hidden-pane { display: none; }
    .is-expired { opacity: 0.6; }
    .line-through { text-decoration: line-through; }
    .bar-track-thin { height: 6px; }
    .ul-compact { margin: 0; padding-inline-start: 18px; }
    .pointer { cursor: pointer; }
    .ms-xs { margin-inline-start: 4px; }
    .section-heading-row {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .section-icon-chip {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: var(--radius-pill);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
      color: var(--hud-primary-ink);
      flex-shrink: 0;
    }
    .radial-gauge {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .radial-gauge-svg {
      display: block;
      flex-shrink: 0;
    }
    .radial-gauge-track {
      fill: none;
      stroke: var(--hud-surface-hover);
      stroke-width: 5;
    }
    .radial-gauge-arc {
      fill: none;
      stroke: var(--hud-primary);
      stroke-width: 5;
      stroke-linecap: round;
      transition: stroke-dashoffset var(--dur-short) var(--ease-out);
    }
    .radial-gauge-ok .radial-gauge-arc { stroke: var(--hud-ok); }
    .radial-gauge-warn .radial-gauge-arc { stroke: var(--hud-warn); }
    .radial-gauge-danger .radial-gauge-arc { stroke: var(--hud-danger); }
    .radial-gauge-pct {
      fill: var(--hud-fg);
      font-size: 13px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      text-anchor: middle;
      dominant-baseline: central;
    }
    .radial-gauge-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex-shrink: 0;
    }
    .radial-gauge-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--hud-fg);
      line-height: 1.3;
      white-space: nowrap;
    }
    .radial-gauge-sub {
      font-size: 12px;
      color: var(--hud-muted);
      line-height: 1.3;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .gauge-header-row {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
      flex: 1 1 200px;
      min-width: 0;
    }
    .ug-objective-title {
      font-weight: 600;
      line-height: 1.4;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .wiki-health-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-3);
      flex-wrap: wrap;
      padding: var(--space-3);
      margin-bottom: var(--space-3);
      border-radius: var(--radius-inner);
      background: var(--hud-sidebar);
      border: 1px solid var(--hud-border);
    }
    .wiki-stat-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: var(--space-1);
      flex: 1 1 220px;
      min-width: 0;
    }
    .wiki-stat-tile {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px 10px;
      border-radius: 8px;
      background: transparent;
      border: 0;
      border-inline-start: 1px solid var(--hud-border);
      border-start-start-radius: 0;
      border-end-start-radius: 0;
      min-width: 0;
      text-align: start;
    }
    button.wiki-stat-tile {
      cursor: pointer;
      transition: background-color var(--dur-micro) var(--ease-out);
    }
    button.wiki-stat-tile:hover {
      background: var(--hud-surface-hover);
    }
    button.wiki-stat-tile:active:not(:disabled) {
      transform: scale(0.96);
    }
    .wiki-stat-label {
      font-size: 12px;
      color: var(--hud-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .wiki-stat-val {
      font-size: 14px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: var(--hud-fg);
    }
    .wiki-cat-bar {
      display: flex;
      align-items: stretch;
      gap: 3px;
      height: 16px;
      width: 100%;
      padding: 3px;
      margin-bottom: 10px;
      border-radius: var(--radius-pill);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
      overflow: visible;
    }
    .wiki-cat-seg {
      cursor: pointer;
      min-width: 10px;
      min-height: 8px;
      border: 0;
      padding: 0;
      border-radius: var(--radius-pill);
      background: var(--wiki-cat-default);
      opacity: 0.78;
      transition: opacity var(--dur-micro) var(--ease-out), transform var(--dur-micro) var(--ease-out);
    }
    .wiki-cat-seg:hover,
    .wiki-cat-seg.is-active {
      opacity: 1;
    }
    .wiki-cat-seg[data-cat="architecture"] { background: var(--wiki-cat-architecture); }
    .wiki-cat-seg[data-cat="pattern"] { background: var(--wiki-cat-pattern); }
    .wiki-cat-seg[data-cat="convention"] { background: var(--wiki-cat-convention); }
    .wiki-cat-seg[data-cat="reference"] { background: var(--wiki-cat-reference); }
    .wiki-cat-seg[data-cat="decision"] { background: var(--wiki-cat-decision); }
    .wiki-cat-seg[data-cat="debugging"] { background: var(--wiki-cat-debugging); }
    .wiki-cat-seg[data-cat="environment"] { background: var(--wiki-cat-environment); }
    .wiki-cat-seg[data-cat="session-log"] { background: var(--wiki-cat-session-log); }
    .model-tier-meter {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 3px 8px;
      border-radius: var(--radius-pill);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
      vertical-align: middle;
    }
    .model-tier-seg {
      width: 6px;
      height: 10px;
      border-radius: 3px;
      background: var(--hud-surface-hover);
      transition: background-color var(--dur-micro) var(--ease-out);
    }
    .model-tier-seg.is-on {
      background: var(--hud-primary);
    }
    .model-tier-meter[data-tier="flash_lite"] .model-tier-seg.is-on { background: var(--hud-ok); }
    .model-tier-meter[data-tier="flash"] .model-tier-seg.is-on { background: var(--hud-cat-research); }
    .model-tier-meter[data-tier="inherit"] .model-tier-seg.is-on { background: var(--hud-primary); }
    .model-tier-meter[data-tier="pro"] .model-tier-seg.is-on { background: var(--hud-cat-knowledge); }
    .model-tier-label {
      font-size: 12px;
      font-family: var(--font-mono);
      color: var(--hud-muted);
      margin-inline-start: 4px;
    }
    .cat-accent-card {
      border-color: var(--hud-border);
    }
    .skill-card-clickable {
      cursor: pointer;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .skill-card-clickable:hover {
      border-color: var(--hud-border-strong);
    }
    .skill-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .skill-card-desc {
      margin-bottom: 10px;
      line-height: 1.5;
    }
    .skill-flags-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .cat-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: var(--radius-pill);
      background: var(--hud-muted);
      flex-shrink: 0;
    }
    .cat-dot[data-accent-key="orchestration"] { background: var(--hud-cat-orchestration); }
    .cat-dot[data-accent-key="planning"] { background: var(--hud-lane-planning); }
    .cat-dot[data-accent-key="execution"] { background: var(--hud-lane-execution); }
    .cat-dot[data-accent-key="research"] { background: var(--hud-cat-research); }
    .cat-dot[data-accent-key="discovery"] { background: var(--hud-lane-discovery); }
    .cat-dot[data-accent-key="review"] { background: var(--hud-cat-review); }
    .cat-dot[data-accent-key="design"] { background: var(--hud-cat-design); }
    .cat-dot[data-accent-key="knowledge"] { background: var(--hud-cat-knowledge); }
    .empty-state-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .dag-waves {
      display: flex;
      gap: 8px;
      overflow-x: auto;
      padding: 4px 0 6px;
      margin-bottom: 8px;
    }
    .dag-wave-col {
      flex: 0 0 auto;
      min-width: 148px;
      max-width: 210px;
      border: 1px solid var(--hud-glass-border);
      border-radius: var(--radius-inner);
      padding: 8px 10px;
      background: var(--hud-glass-bg-subtle);
      box-shadow: var(--hud-glass-specular);
    }
    .dag-wave-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--hud-muted);
      margin-bottom: 5px;
    }
    .dag-node {
      border: 1px solid var(--hud-glass-border);
      border-radius: var(--radius-control);
      padding: 6px 8px;
      margin-bottom: 5px;
      background: var(--hud-glass-bg);
      font-size: 12px;
    }
    .dag-node:last-child { margin-bottom: 0; }
    .launchpad-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-2);
      margin-top: var(--space-3);
    }
    .launchpad-item {
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      justify-content: space-between;
      gap: 4px;
      min-height: 62px;
      padding: 10px 12px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      color: var(--hud-fg);
      text-align: start;
      min-width: 0;
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), transform 150ms var(--ease-out);
    }
    .launchpad-item:hover {
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .launchpad-item:active:not(:disabled) {
      transform: scale(0.985);
      transition-duration: var(--dur-press);
      transition-timing-function: var(--ease-in);
    }
    .launchpad-item-primary {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
    }
    .launchpad-item-primary:hover {
      background: var(--hud-primary-tint);
      border-color: var(--hud-primary);
    }
    .launchpad-item[data-btn-state] {
      flex-direction: row;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
    }
    .launchpad-item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .launchpad-item-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
      font-weight: 600;
      color: var(--hud-fg);
    }
    .launchpad-item-title > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .launchpad-item-primary .launchpad-item-title {
      color: var(--hud-primary-ink);
    }
    .launchpad-item-cue {
      color: var(--hud-muted);
      font-size: 12px;
      line-height: 1;
      flex-shrink: 0;
      transition: transform var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out);
    }
    .launchpad-item:hover .launchpad-item-cue {
      color: var(--hud-fg);
      transform: translateX(2px);
    }
    .launchpad-item-primary .launchpad-item-cue {
      color: var(--hud-primary-ink);
    }
    .launchpad-item-desc {
      font-size: 12px;
      line-height: 1.38;
      color: var(--hud-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .cmd-palette-backdrop {
      position: fixed;
      inset: 0;
      background: var(--hud-scrim);
      z-index: var(--z-palette-backdrop);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 150ms var(--ease-out), visibility 0ms linear 150ms;
    }
    .cmd-palette-backdrop.is-open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 160ms var(--ease-out), visibility 0ms linear 0ms;
    }
    .cmd-palette {
      position: fixed;
      top: min(12vh, 80px);
      left: 50%;
      width: min(calc(100vw - 24px), 620px);
      max-height: min(76vh, 520px);
      display: flex;
      flex-direction: column;
      background: var(--hud-glass-bg-elevated);
      border: 1px solid var(--hud-border-strong);
      border-radius: 22px;
      box-shadow: var(--hud-shadow-drawer);
      z-index: var(--z-palette);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translate3d(-50%, -8px, 0) scale(0.98);
      transition: transform 180ms var(--ease-out), opacity 150ms var(--ease-out), visibility 0ms linear 180ms;
      overflow: hidden;
    }
    .cmd-palette.is-open {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translate3d(-50%, 0, 0) scale(1);
      transition: transform 180ms var(--ease-out), opacity 150ms var(--ease-out), visibility 0ms linear 0ms;
    }
    .cmd-palette-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      color: var(--hud-muted);
      transition: border-color var(--dur-micro) var(--ease-out), box-shadow var(--dur-micro) var(--ease-out);
    }
    .cmd-palette-head:focus-within {
      border-bottom-color: var(--hud-primary);
      box-shadow: inset 0 -1px 0 var(--hud-primary);
    }
    .cmd-palette-input {
      flex: 1 1 auto;
      margin-bottom: 0;
      width: auto;
      border: 0;
      border-radius: 0;
      padding: 6px 4px;
      background: transparent;
      box-shadow: none;
    }
    .cmd-palette-input:hover,
    .cmd-palette-input:focus,
    .cmd-palette-input:focus-visible {
      border-color: transparent;
      outline: none;
      box-shadow: none;
    }
    .cmd-palette-list {
      overflow-y: auto;
      overscroll-behavior: contain;
      max-height: 420px;
      padding: 6px 8px 10px;
    }
    .cmd-palette-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 6px 14px;
      border-top: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
    }
    .cmd-palette-sub {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cmd-palette-item {
      width: 100%;
      text-align: start;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-radius: var(--radius-inner);
      border: 1px solid transparent;
      cursor: pointer;
      color: var(--hud-fg);
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out);
    }
    .cmd-palette-item:hover,
    .cmd-palette-item.is-selected {
      background: var(--hud-primary-tint);
      border-color: var(--hud-primary-border);
    }
    .cmd-kbd {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 6px;
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg-subtle);
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--hud-muted);
    }
    .wiki-toc-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      margin: 10px 0;
      padding: 8px 10px;
      border-radius: var(--radius-inner);
      background: var(--hud-glass-bg-subtle);
      border: 1px solid var(--hud-glass-border);
    }
    .wiki-toc-chip {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      min-height: 28px;
      padding: 3px 10px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-glass-border);
      background: var(--hud-glass-bg);
      color: var(--hud-muted);
      font-size: 12px;
      transition: color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .wiki-toc-chip:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-hover);
      border-color: var(--hud-border-strong);
    }
    .wiki-backlinks {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--hud-border);
    }
    .scope-chip {
      cursor: pointer;
    }
    .scope-chip.is-active {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
    }
    /* Shared Project Board (omagy_board/) */
    .board-header-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .board-header-controls {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .board-filter-bar {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid var(--hud-border);
    }
    .board-filter-meta-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .board-toggle-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: var(--radius-pill);
      background: var(--hud-surface-subtle);
      border: 1px solid var(--hud-border);
    }
    .board-view-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-height: 28px;
      padding: 3px 10px;
      border-radius: var(--radius-pill);
      border: 1px solid transparent;
      background: transparent;
      color: var(--hud-muted);
      font-size: 12px;
      font-weight: 500;
      transition: background-color var(--dur-micro) var(--ease-out), color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out);
    }
    .board-view-btn:hover {
      color: var(--hud-fg);
      background: var(--hud-surface-hover);
    }
    .board-view-btn[aria-pressed="true"] {
      color: var(--hud-fg);
      border-color: var(--hud-border-strong);
      background: var(--hud-surface-active);
      font-weight: 600;
    }
    .board-archived-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--hud-muted);
      cursor: pointer;
      user-select: none;
    }
    .board-alert {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 10px 12px;
      margin-bottom: 12px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border-strong);
      background: var(--hud-surface-subtle);
      font-size: 12px;
      line-height: 1.45;
    }
    .board-alert-warn {
      border-color: var(--hud-warn-border);
      background: var(--hud-warn-tint);
      color: var(--hud-warn-ink);
    }
    .board-alert-danger {
      border-color: var(--hud-danger-border);
      background: var(--hud-danger-tint);
      color: var(--hud-danger-ink);
    }
    .board-composer-panel {
      margin-top: 10px;
      padding: 12px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-primary-border);
      background: var(--hud-sidebar);
    }
    .board-form-grid {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .board-form-row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .board-form-row-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .board-form-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .board-form-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--hud-muted);
    }
    .board-input,
    .board-textarea,
    .board-select,
    .board-status-select {
      width: 100%;
      box-sizing: border-box;
      border-radius: var(--radius-control);
      border: 1px solid var(--hud-control-border);
      background: var(--hud-input-bg);
      color: var(--hud-fg);
      font-family: var(--font-sans);
      font-size: 12px;
      line-height: 1.4;
      padding: 6px 9px;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .board-input:focus,
    .board-textarea:focus,
    .board-select:focus,
    .board-status-select:focus {
      outline: 2px solid var(--hud-primary);
      outline-offset: 1px;
      border-color: var(--hud-primary-border);
    }
    .board-textarea {
      min-height: 110px;
      resize: vertical;
      font-family: var(--font-mono);
    }
    .board-status-select {
      width: auto;
      min-width: 116px;
      min-height: 28px;
      padding: 3px 8px;
      cursor: pointer;
    }
    .board-select option,
    .board-status-select option {
      background: var(--hud-card);
      color: var(--hud-fg);
    }
    .board-kanban-wrap {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .board-kanban-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .board-kanban-grid {
      display: flex;
      flex-direction: row;
      align-items: flex-start;
      gap: 10px;
      overflow-x: auto;
      scroll-snap-type: x proximity;
      scroll-behavior: smooth;
      padding-bottom: 6px;
      min-width: 0;
    }
    .board-col {
      flex: 0 0 264px;
      min-width: 248px;
      max-width: 288px;
      box-sizing: border-box;
      scroll-snap-align: start;
      padding: 10px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .board-col.is-drop-target {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
    }
    .board-card-draggable {
      cursor: grab;
    }
    .board-card-draggable.is-dragging {
      opacity: 0.45;
      cursor: grabbing;
    }
    .folder-git-sync-bar {
      margin-top: 10px;
      padding: 8px 10px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-sidebar);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    #wiki-git-sync-slot .folder-git-sync-bar {
      margin-top: 0;
      margin-bottom: 10px;
    }
    .folder-git-sync-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .folder-git-sync-confirm {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 8px;
      border-top: 1px solid var(--hud-border);
    }
    .git-sync-msg-input {
      flex: 1 1 200px;
      min-width: 0;
      height: 30px;
      padding: 0 9px;
    }
    .board-col-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--hud-border);
      font-size: 12px;
      font-weight: 600;
    }
    .board-col-title {
      margin: 0;
      font-size: 12px;
      font-weight: 600;
    }
    .board-list-stack {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .board-list-group {
      margin: 0;
    }
    .board-card-stack {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 440px));
      gap: 10px;
      align-items: start;
      margin-top: 8px;
    }
    .board-col .board-card-stack {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 0;
      min-width: 0;
      width: 100%;
    }
    .board-archived-banner {
      padding: 10px 12px;
    }
    .board-card {
      padding: 10px 12px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-content);
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow: hidden;
      transition: border-color var(--dur-micro) var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .board-card:hover {
      border-color: var(--hud-border-strong);
      background: var(--hud-card);
    }
    .board-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .board-card-title {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.35;
      color: var(--hud-fg);
      word-break: break-word;
    }
    .board-card-preview {
      font-size: 12px;
      line-height: 1.45;
      color: var(--hud-muted);
      word-break: break-word;
      overflow-wrap: anywhere;
      min-width: 0;
      max-width: 100%;
      max-height: 108px;
      overflow: hidden;
    }
    .board-card-preview * {
      pointer-events: none;
    }
    .board-card-preview > :first-child { margin-top: 0; }
    .board-card-preview > :last-child { margin-bottom: 0; }
    .board-card-preview .md-p {
      margin: 0 0 4px;
      font-size: 12px;
      line-height: 1.42;
      color: var(--hud-muted);
    }
    .board-card-preview .md-h1,
    .board-card-preview .md-h2,
    .board-card-preview .md-h3,
    .board-card-preview .md-h4 {
      margin: 2px 0 3px;
      padding: 0;
      border: 0;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.35;
      color: var(--hud-fg);
    }
    .board-card-preview .md-list {
      margin: 2px 0 4px;
      padding-inline-start: 16px;
      font-size: 12px;
      line-height: 1.4;
      color: var(--hud-muted);
    }
    .board-card-preview .md-task-list { padding-inline-start: 0; }
    .board-card-preview .md-list li { margin: 1px 0; }
    .board-card-preview .md-quote {
      margin: 2px 0 4px;
      padding: 2px 8px;
      font-size: 12px;
      line-height: 1.4;
    }
    .board-card-preview .md-pre-preview {
      margin: 3px 0;
      padding: 4px 7px;
      font-size: 12px;
      line-height: 1.35;
      max-width: 100%;
      box-sizing: border-box;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: break-word;
      max-height: 46px;
      overflow: hidden;
    }
    .board-card-preview .md-inline-code { font-size: 12px; padding: 0 4px; }
    .board-card-preview .md-hr { margin: 4px 0; }
    .board-card-preview .table-wrap { margin: 3px 0; }
    .board-card-preview .md-table { font-size: 12px; }
    .board-card-preview .md-table th,
    .board-card-preview .md-table td { padding: 2px 5px; }
    .board-card-preview strong { color: var(--hud-fg); font-weight: 600; }
    .board-card-preview .wiki-link-chip {
      display: inline-block;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
      font-family: var(--font-mono);
      font-size: 12px;
    }
    .board-card-preview .md-link-preview {
      color: var(--hud-primary-ink);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .md-task-list {
      list-style: none;
      padding-inline-start: 2px;
    }
    .md-task-item {
      display: flex;
      align-items: flex-start;
      gap: 6px;
    }
    .md-task-done > span:last-child {
      text-decoration: line-through;
      opacity: 0.72;
    }
    .md-task-box {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      flex: 0 0 14px;
      margin-top: 2px;
      border-radius: 3px;
      border: 1px solid var(--hud-control-border);
      background: var(--hud-input-bg);
      font-size: 12px;
      font-weight: 700;
      line-height: 1;
      color: transparent;
    }
    .md-task-box.is-checked {
      border-color: var(--hud-ok-border);
      background: var(--hud-ok-tint);
      color: var(--hud-ok-ink);
    }
    .board-assignee-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 168px;
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
    }
    .board-assignee-badge > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .board-card-clickable {
      cursor: pointer;
    }
    .board-card-title-btn {
      display: block;
      width: 100%;
      text-align: start;
      background: transparent;
      border: 0;
      padding: 0;
      margin: 0;
      font-family: inherit;
      cursor: pointer;
    }
    .board-card-title-btn:hover {
      color: var(--hud-primary-ink);
    }
    .board-card-title-btn:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
      border-radius: 4px;
    }
    .board-card-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      padding-top: 6px;
      border-top: 1px solid var(--hud-border);
    }
    .board-card-action-btns {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .board-kind-badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-border-strong);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      line-height: 1.35;
    }
    .board-kind-bug {
      border-color: var(--hud-danger-border);
      background: var(--hud-danger-tint);
      color: var(--hud-danger-ink);
    }
    .board-kind-idea {
      border-color: var(--hud-primary-border);
      background: var(--hud-primary-tint);
      color: var(--hud-primary-ink);
    }
    .board-kind-task {
      border-color: var(--hud-ok-border);
      background: var(--hud-ok-tint);
      color: var(--hud-ok-ink);
    }
    .board-kind-note {
      border-color: var(--hud-border-strong);
      background: var(--hud-surface-subtle);
      color: var(--hud-fg);
    }
    .board-prio-critical {
      border-color: var(--hud-danger-border);
      background: var(--hud-danger-tint);
      color: var(--hud-danger-ink);
    }
    .board-prio-high {
      border-color: var(--hud-warn-border);
      background: var(--hud-warn-tint);
      color: var(--hud-warn-ink);
    }
    .board-empty-state {
      padding: 18px 14px;
      text-align: start;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .board-drawer-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--hud-border);
    }
    .plugin-update-card {
      margin-top: var(--space-3);
    }
    .update-status-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .update-meta-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 6px;
      font-size: 12px;
    }
    .update-actions-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 10px;
    }
    .update-toggles-row {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 6px;
    }
    .update-toggle-label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 28px;
      padding: 3px 2px;
      font-size: 12px;
      color: var(--hud-muted);
      cursor: pointer;
      user-select: none;
      transition: color var(--dur-micro) var(--ease-out);
    }
    .update-toggle-label:hover {
      color: var(--hud-fg);
    }
    .update-toggle-label:has(input:disabled) {
      cursor: not-allowed;
      opacity: 0.65;
    }
    .update-toggle-label input[type="checkbox"] {
      position: relative;
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
      width: 30px;
      height: 18px;
      margin: 0;
      padding: 0;
      appearance: none;
      -webkit-appearance: none;
      border-radius: var(--radius-pill);
      border: 1px solid var(--hud-control-border);
      background: var(--hud-input-bg);
      cursor: pointer;
      transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out);
    }
    .update-toggle-label input[type="checkbox"]::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--hud-muted);
      transition: transform 160ms var(--ease-out), background-color var(--dur-micro) var(--ease-out);
    }
    .update-toggle-label:hover input[type="checkbox"]:not(:checked):not(:disabled) {
      border-color: var(--hud-border-strong);
      background: var(--hud-surface-hover);
    }
    .update-toggle-label:hover input[type="checkbox"]:not(:checked):not(:disabled)::after {
      background: var(--hud-fg);
    }
    .update-toggle-label input[type="checkbox"]:checked {
      background: var(--hud-primary);
      border-color: var(--hud-primary);
    }
    .update-toggle-label input[type="checkbox"]:checked::after {
      background: var(--hud-primary-fg);
      transform: translateX(12px);
    }
    .update-toggle-label:hover input[type="checkbox"]:checked:not(:disabled) {
      filter: brightness(1.08);
    }
    .update-toggle-label input[type="checkbox"]:focus-visible {
      outline: 2px solid var(--hud-primary);
      outline-offset: 2px;
    }
    .update-toggle-label input[type="checkbox"]:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .update-confirm-bar {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding: 4px 8px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border-strong);
      background: var(--hud-content);
      font-size: 12px;
    }
    .update-reload-banner {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-warn-border);
      background: var(--hud-warn-tint);
      color: var(--hud-warn-ink);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 12px;
    }
    .update-reload-banner p {
      margin: 0;
    }
    .update-drift-details {
      margin-top: 10px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-content);
      font-size: 12px;
    }
    .update-drift-summary {
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      cursor: pointer;
    }
    .update-drift-summary::-webkit-details-marker {
      display: none;
    }
    .update-drift-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 0 10px 9px;
      border-top: 1px solid var(--hud-border);
      padding-top: 8px;
    }
    .update-drift-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: nowrap;
    }
    .update-drift-cmd {
      overflow-x: auto;
      white-space: nowrap;
      max-width: 100%;
    }
    .update-guidance-box {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: var(--radius-inner);
      border: 1px solid var(--hud-border);
      background: var(--hud-content);
      color: var(--hud-muted);
      font-size: 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .update-guidance-box p {
      margin: 0;
    }
    /* Elevated floating overlay backdrop blur */
    @supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)) {
      #main-tab-bar.is-stuck,
      .artifact-drawer,
      .cmd-palette {
        -webkit-backdrop-filter: blur(var(--hud-glass-blur)) saturate(var(--hud-glass-sat));
        backdrop-filter: blur(var(--hud-glass-blur)) saturate(var(--hud-glass-sat));
      }
      .cmd-palette-backdrop {
        -webkit-backdrop-filter: blur(6px);
        backdrop-filter: blur(6px);
      }
    }
    /* Adaptive Mid/Narrow Auxiliary Pane Compaction */
    @container hud (max-width: 600px) {
      .wiki-stat-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @container hud (max-width: 580px) {
      .board-kanban-grid {
        gap: 8px;
      }
      .board-col {
        flex: 0 0 248px;
      }
      .board-form-row,
      .board-form-row-2 {
        grid-template-columns: 1fr;
      }
      .board-card-actions {
        gap: 5px;
      }
    }
    @container hud (max-width: 420px) {
      .hud-top-bar {
        padding: 2px 0 8px;
        gap: 8px;
      }
      .card {
        padding: var(--space-3);
        border-radius: var(--radius-inner);
      }
      #main-tab-bar {
        padding: 3px;
        gap: 2px;
      }
      #main-tab-bar > .tab-btn {
        flex: 1 1 auto;
        font-size: 12px;
        padding: 5px 5px;
        letter-spacing: -0.01em;
        gap: 0;
      }
      #main-tab-bar > .tab-btn .hud-icon {
        display: none;
      }
      #main-tab-bar > .tab-btn .tab-count {
        padding: 0 3px;
        background: transparent;
        margin-inline-start: 1px;
      }
      #cmd-palette-btn .cmd-kbd {
        display: none;
      }
      .wiki-health-strip {
        padding: 10px 12px;
        gap: 10px;
      }
      .wiki-stat-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .wiki-atlas-layout {
        grid-template-columns: minmax(0, 1fr) 74px;
      }
      .wiki-rel-grid {
        grid-template-columns: 1fr;
      }
      .wiki-mm-toolbar {
        padding: 6px 8px;
        gap: 6px;
      }
      .wiki-mm-btn {
        padding: 3px 8px;
      }
      .wiki-mm-footer {
        padding: 6px 8px;
      }
      .update-status-row,
      .update-actions-row,
      .update-drift-row {
        gap: 6px;
      }
      .update-toggle-label {
        margin-inline-start: 0;
        width: 100%;
      }
    }
    @container hud (max-width: 380px) {
      .launchpad-grid {
        grid-template-columns: 1fr;
      }
    }
    @container hud (max-width: 340px) {
      .health-grid {
        grid-template-columns: 1fr;
      }
      #main-tab-bar {
        mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 16px), transparent 100%);
        -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 16px), transparent 100%);
        padding-inline-end: 14px;
      }
    }
    @media (max-width: 450px) {
      .artifact-drawer {
        border-start-start-radius: 0;
        border-end-start-radius: 0;
      }
      .cmd-palette {
        top: 12px;
        border-radius: 18px;
      }
    }
    @media (prefers-reduced-transparency: reduce) {
      :root,
      :root[data-host="codex"],
      html.light,
      html.light[data-host="codex"],
      html.dark,
      html.dark[data-host="codex"] {
        --hud-glass-bg: var(--hud-card);
        --hud-glass-bg-elevated: var(--hud-content);
        --hud-glass-bg-subtle: var(--hud-sidebar);
        --hud-sticky-bg: var(--hud-bg);
        --hud-glass-specular: none;
      }
      #main-tab-bar,
      #main-tab-bar.is-stuck,
      .artifact-drawer,
      .cmd-palette,
      .drawer-backdrop,
      .cmd-palette-backdrop {
        -webkit-backdrop-filter: none !important;
        backdrop-filter: none !important;
      }
    }
    @media (forced-colors: active) {
      :root,
      :root[data-host="codex"],
      html.light,
      html.light[data-host="codex"],
      html.dark,
      html.dark[data-host="codex"] {
        --hud-scrollbar-thumb: CanvasText;
        --hud-scrollbar-thumb-hover: Highlight;
        --hud-scrollbar-track: Canvas;
      }
      *::-webkit-scrollbar-thumb {
        forced-color-adjust: none;
        background: CanvasText;
        border: 1px solid Canvas;
      }
      *::-webkit-scrollbar-thumb:hover {
        background: Highlight;
      }
      *::-webkit-scrollbar-track {
        forced-color-adjust: none;
        background: Canvas;
      }
      .card,
      .hud-top-bar,
      .tab-bar,
      .action-btn,
      .chip-btn,
      .badge,
      .launchpad-item,
      .wiki-stat-tile,
      .wiki-mm-wrap,
      .board-view-btn,
      .board-card,
      .board-col,
      .folder-git-sync-bar,
      .board-composer-panel,
      .board-kind-badge,
      .board-status-select,
      .board-input,
      .board-textarea,
      .board-select,
      .board-alert,
      .plugin-update-card,
      .update-reload-banner,
      .update-drift-details,
      .update-guidance-box,
      .update-confirm-bar,
      .hud-dd-btn,
      .hud-dd-menu,
      .hud-dd-opt,
      .artifact-drawer,
      .cmd-palette {
        border: 1px solid CanvasText;
        box-shadow: none;
        background: Canvas;
        color: CanvasText;
      }
      .tab-pill-indicator {
        display: none;
      }
      .has-sliding-pill > .tab-btn.active,
      .card .has-sliding-pill > .tab-btn.active,
      .tab-btn.active,
      .board-view-btn[aria-pressed="true"],
      .chip-btn.chip-active,
      .chip-btn[aria-pressed="true"],
      .hud-dd-opt[aria-selected="true"],
      .action-btn-primary {
        forced-color-adjust: none;
        background: Highlight;
        color: HighlightText;
        border: 1px solid Highlight;
      }
      .update-toggle-label input[type="checkbox"] {
        forced-color-adjust: none;
        background: Canvas;
        border: 1px solid CanvasText;
      }
      .update-toggle-label input[type="checkbox"]::after {
        background: CanvasText;
      }
      .update-toggle-label input[type="checkbox"]:checked {
        background: Highlight;
        border-color: Highlight;
      }
      .update-toggle-label input[type="checkbox"]:checked::after {
        background: HighlightText;
      }
      .update-toggle-label input[type="checkbox"]:disabled {
        border-color: GrayText;
      }
      .update-toggle-label input[type="checkbox"]:disabled::after {
        background: GrayText;
      }
      .board-col.is-drop-target {
        forced-color-adjust: none;
        border: 2px solid Highlight;
      }
      button:disabled {
        color: GrayText;
        border-color: GrayText;
      }
    }
  </style>
</head>
<body>
  <div id="hud-main-shell">
    <header class="hud-top-bar">
      <div class="row-gap-md min0">
        <span class="hud-brand-mark" aria-hidden="true">${renderHudIcon('brand', 15)}</span>
        <div class="min0">
          <div class="row-gap-sm">
            <span class="fw-600 fs-14">Oh My Agy</span>
            <span id="sse-status-pill" class="badge tabular" title="Live Server-Sent Events connection status">INIT</span>
          </div>
          <div id="status-line" class="muted mono-xs">[OMA] Loading&hellip;</div>
        </div>
      </div>
      <div id="header-actions" class="row-wrap-sm">
        <div id="workspace-select-wrap" class="hud-select-wrap hidden-pane">
          <svg class="hud-select-icon" width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M1.75 3.75A1.25 1.25 0 0 1 3 2.5h2.35l1.3 1.4H11A1.25 1.25 0 0 1 12.25 5.15v5.1A1.25 1.25 0 0 1 11 11.5H3a1.25 1.25 0 0 1-1.25-1.25v-6.5Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>
          <select id="workspace-root-select" class="hud-select" aria-label="Active workspace root" onchange="onWorkspaceRootChange(this.value)"></select>
          <svg class="hud-select-chevron" width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <button id="cmd-palette-btn" type="button" class="action-btn" onclick="openCommandPalette()" title="Command Palette (Cmd/Ctrl+K)">${renderHudIcon('search', 13)}<span>Search</span><span class="cmd-kbd">&#8984;K</span></button>
        <button id="handoff-btn" type="button" class="action-btn" onclick="runQuickCommand(this, '/hud --handoff', 'active-chat')" title="Create session handoff artifact">${renderHudIcon('handoff', 13)}<span>Handoff</span></button>
        <button id="refresh-btn" type="button" class="action-btn" title="Force snapshot refresh"><svg class="refresh-icon" width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M11.8 7a4.8 4.8 0 1 1-1.25-3.24M11.9 2.1v2.35H9.55" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Refresh</span></button>
      </div>
    </header>

    <div id="hud-nav-sentinel" class="hud-nav-sentinel" aria-hidden="true"></div>
    <nav class="hud-nav-wrap" aria-label="HUD navigation">
      <div id="main-tab-bar" class="tab-bar" data-sliding-tabs="main" role="tablist" aria-label="HUD sections">
        <span class="tab-pill-indicator" aria-hidden="true"></span>
        <button id="tab-overview" type="button" class="tab-btn active" role="tab" aria-selected="true" aria-controls="view-overview" tabindex="0" data-view="overview">${renderHudIcon('overview', 13)}<span>Overview</span></button>
        <button id="tab-board" type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-board" tabindex="-1" data-view="board">${renderHudIcon('board', 13)}<span>Board</span><span id="tab-count-board" class="tab-count tabular"></span></button>
        <button id="tab-wiki" type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-wiki" tabindex="-1" data-view="wiki">${renderHudIcon('wiki', 13)}<span>Wiki</span><span id="tab-count-wiki" class="tab-count tabular"></span></button>
        <button id="tab-workflows" type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-workflows" tabindex="-1" data-view="workflows">${renderHudIcon('workflows', 13)}<span>Workflows</span><span id="tab-count-workflows" class="tab-count tabular"></span></button>
        <button id="tab-skills" type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-skills" tabindex="-1" data-view="skills">${renderHudIcon('skills', 13)}<span>Skills</span><span id="tab-count-skills" class="tab-count tabular"></span></button>
        <button id="tab-subagents" type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-subagents" tabindex="-1" data-view="subagents">${renderHudIcon('subagents', 13)}<span>Subagents</span><span id="tab-count-subagents" class="tab-count tabular"></span></button>
      </div>
    </nav>

    <main class="hud-views">
      <div id="view-overview" class="view-pane" role="tabpanel" aria-labelledby="tab-overview"></div>
      <div id="view-board" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-board"></div>
      <div id="view-wiki" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-wiki"></div>
      <div id="view-workflows" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-workflows"></div>
      <div id="view-skills" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-skills"></div>
      <div id="view-subagents" class="view-pane hidden-pane" role="tabpanel" aria-labelledby="tab-subagents"></div>
    </main>
  </div>

  <div id="hud-live-polite" class="sr-only" aria-live="polite" aria-atomic="true"></div>
  <div id="hud-live-assertive" class="sr-only" aria-live="assertive" aria-atomic="true"></div>

  <div id="artifact-drawer-backdrop" class="drawer-backdrop" aria-hidden="true" onclick="closeArtifactDrawer()"></div>
  <aside id="artifact-drawer" class="artifact-drawer" role="dialog" aria-modal="true" aria-labelledby="artifact-drawer-title" aria-hidden="true" inert>
    <div class="drawer-header">
      <div class="flex-1-min0">
        <div id="artifact-drawer-title" class="fw-600 fs-13 wrap-anywhere">Artifact Preview</div>
        <div id="artifact-drawer-sub" class="muted mono-xs"></div>
      </div>
      <button type="button" id="artifact-drawer-close" class="action-btn" onclick="closeArtifactDrawer()" aria-label="Close drawer">${renderHudIcon('close', 13)}<span>Close (Esc)</span></button>
    </div>
    <div id="artifact-drawer-controls" class="drawer-controls-bar"></div>
    <div id="artifact-drawer-body" class="drawer-body"></div>
  </aside>

  <div id="cmd-palette-backdrop" class="cmd-palette-backdrop" aria-hidden="true" onclick="closeCommandPalette()"></div>
  <div id="cmd-palette" class="cmd-palette" role="dialog" aria-modal="true" aria-label="HUD Command Palette" aria-hidden="true" inert>
    <div class="cmd-palette-head">
      ${renderHudIcon('search', 14)}
      <input id="cmd-palette-input" type="search" class="search-input cmd-palette-input" placeholder="Jump to tab, skill, subagent, artifact, wiki, or board note&hellip;" autocomplete="off" />
      <button type="button" class="action-btn" onclick="closeCommandPalette()" aria-label="Close command palette">Esc</button>
    </div>
    <div id="cmd-palette-list" class="cmd-palette-list" role="listbox"></div>
    <div class="cmd-palette-foot">
      <label class="update-toggle-label">
        <input id="update-shortcuts-toggle-input" type="checkbox" role="switch" data-update-action="toggle-single-key-shortcuts" checked />
        <span>Single-key shortcuts (1&ndash;6, /)</span>
      </label>
      <span class="muted fs-12">Alt+1&ndash;6 always active</span>
    </div>
  </div>

  <div id="hud-dd-portal" class="hud-dd-menu hidden-pane" role="listbox" tabindex="-1" aria-hidden="true"></div>

  <script>
    ${clientRenderer(sharedHelpersSource, ALLOWED_VIEWS)}
    </script>
</body>
</html>`;
}

export const HUD_HTML = renderHudHtml();
