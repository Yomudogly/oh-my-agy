// oh-my-agy HUD Client Script Builder (zero-dependency browser UI script generator).

export function renderHudClientScript(sharedHelpersSource, allowedViews = ['overview', 'workflows', 'skills', 'subagents', 'wiki']) {
  return `
    ${sharedHelpersSource}
    const ALLOWED = ${JSON.stringify(allowedViews)};
    const MODEL_TIERS = ['inherit', 'flash_lite', 'flash', 'pro'];
    const params = new URLSearchParams(window.location.search);
    const metaTokenEl = document.querySelector('meta[name="omagy-hud-token"]');
    const token = params.get('token') || (metaTokenEl ? metaTokenEl.getAttribute('content') || '' : '');
    let activeView = ALLOWED.includes(params.get('view')) ? params.get('view') : 'overview';
    let selectedWikiSlug = params.get('slug') || '';
    let wikiCategory = 'All';
    let wikiViewMode = params.get('wikimode') === 'list' ? 'list' : 'map';
    let overviewReviewTab = '';
    let skillSearch = '';
    let skillCategory = 'All';
    let subagentSearch = '';
    let subagentLane = 'All';
    const initWsParams = [...params.getAll('workspaces'), ...params.getAll('workspace')]
      .flatMap((v) => String(v || '').split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    let workspaceUris = [...new Set(initWsParams)];
    let latestData = null;
    let lastSnapshotDigest = '';
    let activeEventSource = null;
    const dirtyViews = new Set(ALLOWED);

    async function hudFetch(url, opts = {}) {
      const sidecarBridge = !token && window.sidecar && typeof window.sidecar.fetch === 'function' ? window.sidecar : null;
      if (sidecarBridge) {
        const { signal, ...restOpts } = opts || {};
        if (!signal) return sidecarBridge.fetch(url, restOpts);
        return await Promise.race([
          sidecarBridge.fetch(url, restOpts),
          new Promise((_, reject) => {
            if (signal.aborted) { reject(new Error('Request aborted')); return; }
            signal.addEventListener('abort', () => reject(new Error('Request aborted')), { once: true });
          }),
        ]);
      }
      return fetch(url, opts);
    }

    function getHostConversationId() {
      try {
        const direct = String(window.sidecar?.conversationId || '').trim();
        if (direct) return direct;
      } catch { /* fail open: window.sidecar.conversationId unavailable */ }
      try {
        return (params.get('conversationId') || '').trim();
      } catch { /* fail open: query conversationId unavailable */
        return '';
      }
    }

    function applyWorkspaceUris(nextUris, refreshNow = true) {
      if (!Array.isArray(nextUris)) return;
      const cleaned = [...new Set(nextUris.map((u) => String(u || '').trim()).filter(Boolean))];
      if (JSON.stringify(cleaned) === JSON.stringify(workspaceUris)) return;
      workspaceUris = cleaned;
      if (refreshNow) {
        lastSnapshotDigest = '';
        connectEventStream();
        loadSnapshot(true);
      }
    }

    if (window.sidecar) {
      try {
        if (typeof window.sidecar.onWorkspaceChange === 'function') {
          window.sidecar.onWorkspaceChange((next) => {
            const list = Array.isArray(next) ? next : next?.workspaceUris;
            applyWorkspaceUris(list, true);
          });
        }
        if (typeof window.sidecar.getWorkspaceUris === 'function') {
          Promise.resolve(window.sidecar.getWorkspaceUris())
            .then((uris) => applyWorkspaceUris(uris, true))
            .catch(() => { /* fail open: ignore unavailable host workspace URI probe */ });
        }
      } catch { /* fail open: ignore sidecar bridge workspace probe failure */ }
    }

    function syncLightClassFromComputedBg() {
      try {
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
        if (!bg) return;
        let r = -1;
        let g = -1;
        let b = -1;
        const hex = /^#([0-9a-f]{3,8})$/i.exec(bg);
        if (hex) {
          const h = hex[1];
          if (h.length === 3 || h.length === 4) {
            r = parseInt(h[0] + h[0], 16);
            g = parseInt(h[1] + h[1], 16);
            b = parseInt(h[2] + h[2], 16);
          } else if (h.length >= 6) {
            r = parseInt(h.slice(0, 2), 16);
            g = parseInt(h.slice(2, 4), 16);
            b = parseInt(h.slice(4, 6), 16);
          }
        } else {
          const rgb = /^rgba?\\(\\s*([0-9]+(?:\\.[0-9]+)?)\\s*[, ]\\s*([0-9]+(?:\\.[0-9]+)?)\\s*[, ]\\s*([0-9]+(?:\\.[0-9]+)?)/i.exec(bg);
          if (rgb) {
            r = Number(rgb[1]);
            g = Number(rgb[2]);
            b = Number(rgb[3]);
          }
        }
        if (r >= 0 && g >= 0 && b >= 0) {
          const isLight = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;
          document.documentElement.classList.toggle('light', isLight);
          document.documentElement.classList.toggle('dark', !isLight);
          document.documentElement.style.colorScheme = isLight ? 'light' : 'dark';
        }
      } catch { /* fail open: ignore unsupported CSS background token */ }
    }

    if (typeof MutationObserver === 'function' && document.documentElement) {
      let syncingThemeStyle = false;
      const themeObs = new MutationObserver(() => {
        if (syncingThemeStyle) return;
        syncingThemeStyle = true;
        try { syncLightClassFromComputedBg(); } finally { syncingThemeStyle = false; }
      });
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
      syncLightClassFromComputedBg();
    }
    let pendingCancelConfirm = false;
    let cancelConfirmTimer = null;
    const editedPrompts = {};
    const selectedSkillFlags = {};
    const selectedSubagentModels = {};
    const persistedDetailsState = {};
    const slidingPillRects = {};
    let activeDrawerObjectUrls = [];
    let currentVrState = null;
    let currentLoftState = null;
    let drawerTriggerEl = null;
    let drawerReqSeq = 0;
    let drawerSkeletonTimer = null;
    let hasMountedInitialTab = false;
    let pendingWikiDocTransition = false;
    let pendingSkillFilterAnim = false;
    let pendingSubagentFilterAnim = false;
    let activeRoot = params.get('activeRoot') || '';
    let activeScopeFilter = params.get('scope') || 'all';
    let cmdPaletteOpen = false;
    let cmdPaletteQuery = '';
    let cmdPaletteSelected = 0;
    let cmdPaletteItems = [];
    let cmdPaletteTriggerEl = null;
    let wikiQueryText = '';
    let wikiSearchResults = null;
    let wikiSearchTimer = null;

    function syncUrlState() {
      try {
        const next = new URLSearchParams(window.location.search);
        next.set('view', activeView);
        if (activeRoot) next.set('activeRoot', activeRoot);
        else next.delete('activeRoot');
        if (activeScopeFilter && activeScopeFilter !== 'all') next.set('scope', activeScopeFilter);
        else next.delete('scope');
        if (activeView === 'wiki' && selectedWikiSlug) next.set('slug', selectedWikiSlug);
        else next.delete('slug');
        if (activeView === 'wiki' && wikiViewMode === 'list') next.set('wikimode', 'list');
        else next.delete('wikimode');
        window.history.replaceState(null, '', '?' + next.toString());
      } catch { /* fail open: history.replaceState unavailable in restricted webview */ }
    }

    function setSsePill(label, isLive) {
      const el = document.getElementById('sse-status-pill');
      if (!el) return;
      el.textContent = label;
      el.classList.toggle('badge-live', Boolean(isLive));
    }

    function buildStreamQuery(includeToken = false) {
      const q = new URLSearchParams();
      if (includeToken && token) q.set('token', token);
      if (workspaceUris.length) q.set('workspaces', JSON.stringify(workspaceUris));
      if (activeRoot) q.set('activeRoot', activeRoot);
      return q;
    }

    function closeEventStream() {
      if (activeEventSource) {
        try { activeEventSource.close(); } catch { /* fail open: previous EventSource already closed */ }
        activeEventSource = null;
      }
    }

    function connectEventStream() {
      closeEventStream();
      if (document.visibilityState === 'hidden') {
        setSsePill('PAUSED', false);
        return;
      }
      if (typeof window.EventSource !== 'function') {
        setSsePill('POLL', false);
        return;
      }
      try {
        const es = new EventSource('/api/events?' + buildStreamQuery(true).toString());
        activeEventSource = es;
        es.onopen = () => setSsePill('LIVE', true);
        es.addEventListener('snapshot', (ev) => {
          try {
            const snap = JSON.parse(ev.data || '{}');
            setSsePill('LIVE', true);
            applySnapshot(snap, false);
          } catch { /* fail open: ignore malformed SSE JSON payload */ }
        });
        es.onerror = () => {
          setSsePill('POLL', false);
        };
      } catch { /* fail open: EventSource blocked; 15s poll fallback remains active */
        setSsePill('POLL', false);
      }
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        closeEventStream();
        setSsePill('PAUSED', false);
      } else {
        connectEventStream();
        loadSnapshot(true);
      }
    });
    window.addEventListener('pagehide', closeEventStream);
    window.addEventListener('beforeunload', closeEventStream);

    window.addEventListener('message', (event) => {
      const loftFrame = document.getElementById('loft-sandbox-frame');
      if (loftFrame && event.source && event.source === loftFrame.contentWindow) {
        if (event.data?.type === 'omagy-loft-error') {
          handleLoftRuntimeError(event.data);
        }
        return;
      }
      if (!event.source || (event.source !== window.parent && event.source !== window.top && event.source !== window)) return;
      if (event.data?.type === 'theme-change' && event.data.payload?.cssVariables) {
        for (const [k, v] of Object.entries(event.data.payload.cssVariables)) {
          document.documentElement.style.setProperty(k, v);
        }
        const rawTheme = String(event.data.payload.theme || event.data.payload.colorScheme || '').toLowerCase();
        if (rawTheme.includes('light') || rawTheme.includes('dark')) {
          const isLight = rawTheme.includes('light') && !rawTheme.includes('dark');
          document.documentElement.classList.toggle('light', isLight);
          document.documentElement.classList.toggle('dark', !isLight);
          document.documentElement.style.colorScheme = isLight ? 'light' : 'dark';
        }
        if (currentLoftState && document.getElementById('artifact-drawer').classList.contains('is-open')) {
          renderLoftFrame();
        }
        requestMindMapDraw();
      } else if (event.data?.type === 'workspace-change' && Array.isArray(event.data.payload?.workspaceUris)) {
        applyWorkspaceUris(event.data.payload.workspaceUris, true);
      }
    });

    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }

    function syncSlidingTabPill(barEl, immediate = false) {
      if (!barEl) return;
      const activeBtn = barEl.querySelector('.tab-btn.active, .wiki-mode-btn.active');
      if (!activeBtn) return;
      const w = activeBtn.offsetWidth;
      const h = activeBtn.offsetHeight;
      if (w <= 0 || h <= 0) return;
      const x = activeBtn.offsetLeft;
      const y = activeBtn.offsetTop;
      const pillId = barEl.dataset.slidingTabs || '';
      let pill = barEl.querySelector(':scope > .tab-pill-indicator');
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'tab-pill-indicator';
        pill.setAttribute('aria-hidden', 'true');
        barEl.insertBefore(pill, barEl.firstChild);
      }
      const prevRect = pillId ? slidingPillRects[pillId] : null;
      const skipAnim = immediate || prefersReducedMotion() || !prevRect;
      pill.style.width = w + 'px';
      pill.style.height = h + 'px';
      if (skipAnim) {
        pill.style.transition = 'none';
        pill.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0) scale(1, 1)';
        barEl.classList.add('has-sliding-pill');
        void pill.offsetWidth;
        pill.style.transition = '';
      } else {
        const sx = prevRect.w > 0 ? (prevRect.w / w) : 1;
        const sy = prevRect.h > 0 ? (prevRect.h / h) : 1;
        const crossRow = Math.abs(y - prevRect.y) > 4;
        const distortRisk = crossRow || sx < 0.7 || sx > 1.4 || sy < 0.7 || sy > 1.4;
        pill.style.transition = 'none';
        if (distortRisk) {
          pill.style.opacity = '0.68';
          pill.style.transform = 'translate3d(' + prevRect.x + 'px, ' + prevRect.y + 'px, 0) scale(1, 1)';
        } else {
          pill.style.transform = 'translate3d(' + prevRect.x + 'px, ' + prevRect.y + 'px, 0) scale(' + sx.toFixed(4) + ', ' + sy.toFixed(4) + ')';
        }
        barEl.classList.add('has-sliding-pill');
        void pill.offsetWidth;
        requestAnimationFrame(() => {
          pill.style.transition = '';
          pill.style.opacity = '';
          pill.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0) scale(1, 1)';
        });
      }
      if (pillId) {
        slidingPillRects[pillId] = { x, y, w, h };
      }
    }

    function syncAllSlidingPills(immediate = false) {
      document.querySelectorAll('[data-sliding-tabs]').forEach((barEl) => {
        syncSlidingTabPill(barEl, immediate);
      });
    }

    if (typeof ResizeObserver === 'function') {
      const shellEl = document.getElementById('hud-main-shell');
      if (shellEl) {
        let shellPillRaf = 0;
        const shellRo = new ResizeObserver(() => {
          if (shellPillRaf) cancelAnimationFrame(shellPillRaf);
          shellPillRaf = requestAnimationFrame(() => {
            shellPillRaf = 0;
            syncAllSlidingPills(true);
          });
        });
        shellRo.observe(shellEl);
      }
    }

    function captureUiState() {
      document.querySelectorAll('details[data-hud-key]').forEach((d) => {
        if (d.dataset.hudKey) persistedDetailsState[d.dataset.hudKey] = d.open;
      });
      const pipelineScroll = {};
      document.querySelectorAll('.wf-pipeline[data-wf-pipeline]').forEach((el) => {
        if (el.dataset.wfPipeline && el.scrollLeft > 0) {
          pipelineScroll[el.dataset.wfPipeline] = el.scrollLeft;
        }
      });
      const active = document.activeElement;
      const focusInfo = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT')
        ? {
            id: active.id || '',
            inputKey: active.dataset?.inputKey || '',
            selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
            selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
          }
        : null;
      const wikiListEl = document.getElementById('wiki-page-list');
      const wikiListScrollTop = wikiListEl ? wikiListEl.scrollTop : 0;
      return {
        scrollX: window.scrollX || 0,
        scrollY: window.scrollY || 0,
        details: { ...persistedDetailsState },
        pipelineScroll,
        wikiListScrollTop,
        focusInfo,
      };
    }

    function restoreUiState(state) {
      if (!state) return;
      document.querySelectorAll('details[data-hud-key]').forEach((d) => {
        const k = d.dataset.hudKey;
        if (k && Object.prototype.hasOwnProperty.call(state.details, k)) {
          d.open = Boolean(state.details[k]);
        }
      });
      if (state.pipelineScroll) {
        document.querySelectorAll('.wf-pipeline[data-wf-pipeline]').forEach((el) => {
          const k = el.dataset.wfPipeline;
          if (k && Object.prototype.hasOwnProperty.call(state.pipelineScroll, k)) {
            el.scrollLeft = state.pipelineScroll[k];
          }
        });
      }
      if (state.wikiListScrollTop) {
        const wikiListEl = document.getElementById('wiki-page-list');
        if (wikiListEl) wikiListEl.scrollTop = state.wikiListScrollTop;
      }
      if (state.focusInfo) {
        let target = state.focusInfo.id ? document.getElementById(state.focusInfo.id) : null;
        if (!target && state.focusInfo.inputKey) {
          target = document.querySelector(\`[data-input-key="\${CSS.escape(state.focusInfo.inputKey)}"]\`);
        }
        if (target && typeof target.focus === 'function') {
          try {
            target.focus({ preventScroll: true });
            if (state.focusInfo.selectionStart !== null && typeof target.setSelectionRange === 'function') {
              target.setSelectionRange(state.focusInfo.selectionStart, state.focusInfo.selectionEnd ?? state.focusInfo.selectionStart);
            }
          } catch { /* fail open: selection range unsupported on non-text input */ }
        }
      }
      try { window.scrollTo(state.scrollX, state.scrollY); } catch { /* fail open: scrollTo unavailable */ }
    }

    function formatDefaultSkillPrompt(rawCmd, host) {
      const txt = String(rawCmd || '');
      if (host === 'codex' || host === 'claude') {
        return txt.replace(/^(\\s*)\\/([a-z0-9-]+)(?=$|\\s)/, (_m, sp, slug) => sp + '$' + slug);
      }
      return txt;
    }

    function getPromptValue(key, fallback) {
      return Object.prototype.hasOwnProperty.call(editedPrompts, key) ? editedPrompts[key] : fallback;
    }

    window.onPromptEdit = function(key, val) {
      if (key) editedPrompts[key] = String(val ?? '');
      if (key && key.startsWith('sa:')) {
        const agentName = key.slice(3);
        const previewEl = document.getElementById('sa-snippet-' + agentName);
        if (previewEl) {
          const tier = selectedSubagentModels[agentName] || previewEl.dataset.defaultTier || 'inherit';
          previewEl.textContent = buildSubagentInvokeSnippet(agentName, tier, val, latestData?.host || 'antigravity');
        }
      }
    };

    function restoreButtonFeedback(btn) {
      if (!btn) return;
      if (btn._hudBtnTimer) {
        clearTimeout(btn._hudBtnTimer);
        btn._hudBtnTimer = null;
      }
      if (Object.prototype.hasOwnProperty.call(btn.dataset, 'origHtml')) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
      delete btn.dataset.btnState;
      btn.style.minWidth = '';
    }

    function setButtonFeedback(btn, state, label, ms = 1400) {
      if (!btn) return;
      if (btn._hudBtnTimer) {
        clearTimeout(btn._hudBtnTimer);
        btn._hudBtnTimer = null;
      }
      if (!Object.prototype.hasOwnProperty.call(btn.dataset, 'origHtml')) {
        btn.dataset.origHtml = btn.innerHTML;
      }
      if (!btn.style.minWidth) {
        try {
          const w = Math.ceil(btn.getBoundingClientRect().width);
          if (w > 0) btn.style.minWidth = w + 'px';
        } catch { /* fail open: layout measurement unavailable */ }
      }
      btn.dataset.btnState = state;
      if (state === 'loading') {
        btn.innerHTML = '<span class="btn-spin-ring" aria-hidden="true"></span><span>' + esc(label) + '</span>';
      } else if (state === 'ok') {
        btn.innerHTML = '<svg class="btn-check-svg" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path class="btn-check-path" d="M2.2 6.3L4.8 8.9L9.8 3.3" /></svg><span class="btn-morph-label">' + esc(label) + '</span>';
        if (!btn._hudLeaveBound) {
          btn._hudLeaveBound = true;
          btn.addEventListener('mouseleave', () => {
            if (btn.dataset.btnState === 'ok') {
              if (btn._hudBtnTimer) {
                clearTimeout(btn._hudBtnTimer);
                btn._hudBtnTimer = null;
              }
              btn._hudBtnTimer = setTimeout(() => restoreButtonFeedback(btn), 240);
            }
          });
        }
      } else {
        btn.innerHTML = '<span>' + esc(label) + '</span>';
      }
      if (ms > 0) {
        btn._hudBtnTimer = setTimeout(() => restoreButtonFeedback(btn), ms);
      }
    }

    function flashButton(btn, label, ms = 1400) {
      if (!btn) return;
      const state = /error|fail/i.test(String(label || '')) ? 'err' : 'ok';
      setButtonFeedback(btn, state, label, ms);
    }

    function copyTextWithFlash(btn, text) {
      if (text && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => setButtonFeedback(btn, 'ok', 'Copied', 1400)).catch(() => { /* fail open: clipboard permission denied */ });
      }
    }

    window.copyMdCodeBlock = function(btn) {
      const wrap = btn && btn.closest ? btn.closest('.md-code-wrap') : null;
      const codeEl = wrap ? wrap.querySelector('pre code') : null;
      copyTextWithFlash(btn, codeEl ? codeEl.textContent : '');
    };

    window.copyFromInput = function(btn, inputId) {
      const el = document.getElementById(inputId);
      copyTextWithFlash(btn, el ? el.value : '');
    };

    window.copySubagentSnippet = function(btn, agentName) {
      const previewEl = document.getElementById('sa-snippet-' + agentName);
      copyTextWithFlash(btn, previewEl ? previewEl.textContent : '');
    };

    async function postDispatch(btn, body) {
      let spinnerShownAt = 0;
      let spinnerDelayTimer = null;
      if (btn) {
        btn.disabled = true;
        spinnerDelayTimer = setTimeout(() => {
          spinnerDelayTimer = null;
          spinnerShownAt = Date.now();
          setButtonFeedback(btn, 'loading', 'Sending\u2026', 0);
        }, 150);
      }
      const finishDispatchFeedback = (state, label, ms) => {
        if (spinnerDelayTimer) {
          clearTimeout(spinnerDelayTimer);
          spinnerDelayTimer = null;
        }
        const elapsed = spinnerShownAt > 0 ? (Date.now() - spinnerShownAt) : 300;
        const dwellLeft = spinnerShownAt > 0 ? Math.max(0, 300 - elapsed) : 0;
        const apply = () => {
          if (btn) btn.disabled = false;
          setButtonFeedback(btn, state, label, ms);
        };
        if (dwellLeft > 0) setTimeout(apply, dwellLeft);
        else apply();
      };
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['X-Sidecar-Token'] = token;
        const res = await hudFetch('/api/dispatch', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ...body,
            workspace: latestData?.workspace || (workspaceUris[0] || ''),
            conversationId: body.conversationId || getHostConversationId(),
          }),
        });
        const data = await res.json().catch(() => { /* fail open: non-JSON dispatch error payload */ return {}; });
        if (!res.ok || !data.ok) {
          finishDispatchFeedback('err', 'Error', 1800);
          return;
        }
        if (data.modeUsed === 'clipboard-handoff') {
          const clipTxt = data.clipboardPrompt || data.clipboardText || '';
          let copied = Boolean(data.copiedToClipboard);
          if (!copied && clipTxt && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            copied = await navigator.clipboard.writeText(clipTxt).then(() => true, () => false);
          }
          finishDispatchFeedback(copied ? 'ok' : 'err', copied ? 'Copied Prompt' : 'Copy Failed', 1800);
        } else if (data.fallback) {
          finishDispatchFeedback('ok', 'Sent', 1600);
        } else if (data.modeUsed === 'active-chat' || data.modeUsed === 'subagent-active') {
          finishDispatchFeedback('ok', 'Sent', 1500);
        } else {
          finishDispatchFeedback('ok', 'Launched', 1500);
        }
      } catch { /* fail open: dispatch network failure */
        finishDispatchFeedback('err', 'Failed', 1800);
      }
    }

    window.runQuickCommand = function(btn, prompt, mode = 'active-chat') {
      if (!prompt) return;
      postDispatch(btn, { mode, prompt });
    };

    window.toggleWorkflowPause = async function(btn, action) {
      const act = String(action || '').trim().toLowerCase();
      if (act !== 'pause' && act !== 'resume') return;
      if (btn) {
        btn.disabled = true;
        setButtonFeedback(btn, 'loading', act === 'pause' ? 'Pausing\u2026' : 'Resuming\u2026', 0);
      }
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['X-Sidecar-Token'] = token;
        const res = await hudFetch('/api/workflow-control?' + buildStreamQuery().toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: act,
            workspace: latestData?.workspace || (workspaceUris[0] || ''),
            scope: activeScopeFilter,
            conversationId: getHostConversationId(),
            dispatchResume: act === 'resume',
          }),
        });
        const data = await res.json().catch(() => { /* fail open: non-JSON workflow-control response */ return {}; });
        if (!res.ok || !data.ok) {
          if (btn) {
            btn.disabled = false;
            setButtonFeedback(btn, 'err', 'Error', 1800);
          }
          return;
        }
        if (act === 'resume' && data.modeUsed === 'clipboard-handoff') {
          const clipTxt = data.clipboardPrompt || 'continue';
          let copied = Boolean(data.copiedToClipboard);
          if (!copied && clipTxt && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            copied = await navigator.clipboard.writeText(clipTxt).then(() => true, () => false);
          }
          if (btn) {
            btn.disabled = false;
            setButtonFeedback(btn, copied ? 'ok' : 'err', copied ? 'Resumed (Copied)' : 'Resumed', 1800);
          }
        } else if (btn) {
          btn.disabled = false;
          setButtonFeedback(btn, 'ok', act === 'pause' ? 'Paused' : 'Resumed', 1400);
        }
        await loadSnapshot(true);
      } catch { /* fail open: workflow-control network failure */
        if (btn) {
          btn.disabled = false;
          setButtonFeedback(btn, 'err', 'Failed', 1800);
        }
      }
    };

    window.armCancelMode = function() {
      pendingCancelConfirm = true;
      if (cancelConfirmTimer) clearTimeout(cancelConfirmTimer);
      cancelConfirmTimer = setTimeout(() => {
        pendingCancelConfirm = false;
        if (latestData) {
          const st = captureUiState();
          renderOverview(latestData);
          restoreUiState(st);
        }
      }, 6000);
      if (latestData) {
        const st = captureUiState();
        renderOverview(latestData);
        restoreUiState(st);
      }
    };

    window.abortCancelMode = function() {
      pendingCancelConfirm = false;
      if (cancelConfirmTimer) clearTimeout(cancelConfirmTimer);
      if (latestData) {
        const st = captureUiState();
        renderOverview(latestData);
        restoreUiState(st);
      }
    };

    window.confirmCancelMode = function(btn, targetMode) {
      pendingCancelConfirm = false;
      if (cancelConfirmTimer) clearTimeout(cancelConfirmTimer);
      const cmd = targetMode ? '/cancel ' + targetMode : '/cancel';
      postDispatch(btn, { mode: 'active-chat', prompt: cmd });
      if (latestData) {
        const st = captureUiState();
        renderOverview(latestData);
        restoreUiState(st);
      }
    };

    window.runFromInput = function(btn, inputId, mode) {
      const el = document.getElementById(inputId);
      const prompt = el ? el.value.trim() : '';
      if (!prompt) return;
      postDispatch(btn, { mode, prompt });
    };

    window.invokeSubagentFromInput = function(btn, inputId, agent, fallbackModel, mode) {
      const el = document.getElementById(inputId);
      const prompt = el ? el.value.trim() : '';
      if (!prompt) return;
      const chosenTier = selectedSubagentModels[agent] || fallbackModel || 'inherit';
      postDispatch(btn, { mode, agent, model: chosenTier, prompt });
    };

    window.toggleSkillFlag = function(skillName, flag) {
      if (!latestData) return;
      const skillMeta = (latestData.catalog?.skills || []).find((s) => s.name === skillName);
      if (!skillMeta) return;
      const curSet = new Set(selectedSkillFlags[skillName] || []);
      if (curSet.has(flag)) curSet.delete(flag);
      else {
        if (!flag.startsWith('-')) {
          for (const existing of [...curSet]) {
            if (!existing.startsWith('-')) curSet.delete(existing);
          }
        }
        curSet.add(flag);
      }
      const nextFlags = [...curSet];
      selectedSkillFlags[skillName] = nextFlags;
      const inputKey = 'skill:' + skillName;
      const currentCmd = getPromptValue(inputKey, formatDefaultSkillPrompt(skillMeta.quickStart, latestData?.host));
      const updatedCmd = buildSkillCommandWithFlags(currentCmd, nextFlags, skillMeta.flags || []);
      editedPrompts[inputKey] = updatedCmd;
      renderSkillsListOnly(latestData);
    };

    window.setSubagentModel = function(agentName, tier) {
      if (!MODEL_TIERS.includes(tier)) return;
      selectedSubagentModels[agentName] = tier;
      if (latestData) renderSubagents(latestData);
    };

    function revokeDrawerUrls() {
      for (const u of activeDrawerObjectUrls) {
        try { URL.revokeObjectURL(u); } catch { /* fail open: blob URL already revoked */ }
      }
      activeDrawerObjectUrls = [];
    }

    function setMainShellInert(isInert) {
      const shell = document.getElementById('hud-main-shell');
      if (!shell) return;
      shell.inert = Boolean(isInert);
      if (isInert) shell.setAttribute('aria-hidden', 'true');
      else shell.removeAttribute('aria-hidden');
    }

    function clearDrawerSkeleton() {
      if (drawerSkeletonTimer) {
        clearTimeout(drawerSkeletonTimer);
        drawerSkeletonTimer = null;
      }
    }

    function buildDrawerSkeletonHtml() {
      return '<div class="md-skeleton" role="status" aria-label="Loading preview">'
        + '<div class="md-skel-kicker"></div>'
        + '<div class="md-skel-title"></div>'
        + '<div class="md-skel-line"></div>'
        + '<div class="md-skel-line w-84"></div>'
        + '<div class="md-skel-line w-68"></div>'
        + '<div class="md-skel-block"></div>'
        + '</div>';
    }

    function openDrawerShell(title, subtitle, controlsHtml = '') {
      drawerReqSeq += 1;
      const reqSeq = drawerReqSeq;
      clearDrawerSkeleton();
      const backdrop = document.getElementById('artifact-drawer-backdrop');
      const drawer = document.getElementById('artifact-drawer');
      if (!drawer.classList.contains('is-open')) {
        drawerTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      revokeDrawerUrls();
      currentVrState = null;
      currentLoftState = null;
      document.getElementById('artifact-drawer-title').textContent = title || 'Artifact Preview';
      document.getElementById('artifact-drawer-sub').textContent = subtitle || '';
      const ctrl = document.getElementById('artifact-drawer-controls');
      ctrl.innerHTML = controlsHtml || '';
      ctrl.style.display = controlsHtml ? 'block' : 'none';
      const bodyEl = document.getElementById('artifact-drawer-body');
      bodyEl.innerHTML = '';
      drawerSkeletonTimer = setTimeout(() => {
        drawerSkeletonTimer = null;
        if (drawerReqSeq === reqSeq && drawer.classList.contains('is-open')) {
          bodyEl.innerHTML = buildDrawerSkeletonHtml();
        }
      }, 120);
      backdrop.classList.add('is-open');
      drawer.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
      drawer.setAttribute('aria-hidden', 'false');
      setMainShellInert(true);
      try {
        const closeBtn = document.getElementById('artifact-drawer-close');
        if (closeBtn) closeBtn.focus({ preventScroll: true });
      } catch { /* fail open: focus management unsupported in webview */ }
      return reqSeq;
    }

    function resetDrawerDom() {
      revokeDrawerUrls();
      currentVrState = null;
      currentLoftState = null;
      const backdrop = document.getElementById('artifact-drawer-backdrop');
      const drawer = document.getElementById('artifact-drawer');
      backdrop.classList.remove('is-open');
      drawer.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
      drawer.setAttribute('aria-hidden', 'true');
      document.getElementById('artifact-drawer-body').innerHTML = '';
      document.getElementById('artifact-drawer-controls').innerHTML = '';
      document.getElementById('artifact-drawer-controls').style.display = 'none';
    }

    window.closeArtifactDrawer = function(immediate = false) {
      drawerReqSeq += 1;
      clearDrawerSkeleton();
      setMainShellInert(false);
      const triggerToRestore = drawerTriggerEl;
      drawerTriggerEl = null;
      if (triggerToRestore && document.contains(triggerToRestore)) {
        try { triggerToRestore.focus({ preventScroll: true }); } catch { /* fail open: focus restore unsupported */ }
      }
      resetDrawerDom();
    };

    async function fetchArtifactResponse(relPath) {
      const q = new URLSearchParams();
      const wsRoot = activeRoot || latestData?.workspace || workspaceUris[0] || '';
      if (wsRoot) q.set('workspace', wsRoot);
      if (activeRoot) q.set('activeRoot', activeRoot);
      q.set('rel', relPath);
      const headers = token ? { 'X-Sidecar-Token': token } : {};
      return hudFetch('/api/artifact?' + q.toString(), { headers });
    }

    window.openArtifactEntry = function(el) {
      if (!el || !el.dataset) return;
      const file = el.dataset.file || '';
      const label = el.dataset.label || file;
      const kind = el.dataset.kind || 'ralplan';
      if (String(file).endsWith('.json')) {
        window.openJsonReceiptDrawer(file, label, kind);
      } else {
        window.openMarkdownDrawer(file, label, kind);
      }
    };

    window.openJsonReceiptDrawer = async function(relFile, title, kindLabel) {
      if (!relFile) return;
      const reqSeq = openDrawerShell(title || relFile, (kindLabel ? '[' + kindLabel + '] ' : '') + relFile);
      try {
        const res = await fetchArtifactResponse(relFile);
        if (reqSeq !== drawerReqSeq) return;
        clearDrawerSkeleton();
        if (!res.ok) {
          document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Receipt could not be loaded (HTTP ' + esc(res.status) + ').</div>';
          return;
        }
        const raw = await res.text();
        if (reqSeq !== drawerReqSeq) return;
        let pretty = raw;
        let pillsHtml = '';
        try {
          const parsed = JSON.parse(raw);
          pretty = JSON.stringify(parsed, null, 2);
          const metaKeys = ['goalId', 'id', 'status', 'verdict', 'commandExitCode', 'combinedHash', 'headSha'];
          const badges = metaKeys
            .filter((k) => parsed && parsed[k] !== undefined && parsed[k] !== null && String(parsed[k]) !== '')
            .map((k) => \`<span class="badge">\${esc(k)}: <code>\${esc(String(parsed[k]).slice(0, 24))}</code></span>\`)
            .join('');
          if (badges) pillsHtml = \`<div class="row-wrap mb-md">\${badges}</div>\`;
        } catch { /* fail open: render raw JSON text on parse failure */ }
        document.getElementById('artifact-drawer-body').innerHTML = pillsHtml + \`<div class="md-code-wrap"><div class="md-code-lang"><span>json</span><button type="button" class="md-copy-btn" onclick="copyMdCodeBlock(this)">Copy</button></div><pre class="md-pre"><code>\${esc(pretty)}</code></pre></div>\`;
      } catch { /* fail open: JSON receipt drawer load failure */
        clearDrawerSkeleton();
        document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Failed to load JSON receipt.</div>';
      }
    };

    window.openMarkdownDrawer = async function(relFile, title, kindLabel) {
      if (!relFile) return;
      const reqSeq = openDrawerShell(title || relFile, (kindLabel ? '[' + kindLabel + '] ' : '') + relFile);
      try {
        const res = await fetchArtifactResponse(relFile);
        if (reqSeq !== drawerReqSeq) return;
        clearDrawerSkeleton();
        if (!res.ok) {
          document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Artifact could not be loaded (HTTP ' + esc(res.status) + ').</div>';
          return;
        }
        const mdText = await res.text();
        if (reqSeq !== drawerReqSeq) return;
        document.getElementById('artifact-drawer-body').innerHTML = '<div class="drawer-markdown-body md-reveal">' + renderSafeMarkdown(mdText) + '</div>';
      } catch { /* fail open: artifact markdown fetch failed */
        if (reqSeq !== drawerReqSeq) return;
        clearDrawerSkeleton();
        document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Failed to load Markdown artifact.</div>';
      }
    };

    async function fetchSkillDocResponse(skillDir, refRel) {
      const q = new URLSearchParams();
      q.set('skill', String(skillDir || '').trim());
      if (refRel) q.set('ref', String(refRel).trim());
      const headers = token ? { 'X-Sidecar-Token': token } : {};
      return hudFetch('/api/skill-doc?' + q.toString(), { headers });
    }

    window.openSkillMarkdownDrawer = async function(skillDir, refRel = '', skillName = '') {
      const cleanSkill = String(skillDir || '').trim();
      if (!cleanSkill) return;
      const cleanRef = String(refRel || '').trim();
      const activeDoc = cleanRef || 'SKILL.md';
      const skillMeta = (latestData?.catalog?.skills || []).find((s) => s.dir === cleanSkill || s.name === cleanSkill);
      const displayTitle = '/' + (skillName || skillMeta?.name || cleanSkill);
      const subtitle = '[skill] skills/' + (skillMeta?.dir || cleanSkill) + '/' + activeDoc;
      let controlsHtml = '';
      const refs = Array.isArray(skillMeta?.references) ? skillMeta.references : [];
      if (refs.length > 0) {
        const docs = [{ ref: '', label: 'SKILL.md' }, ...refs.map((r) => ({ ref: r, label: r.startsWith('references/') ? r.slice(11) : r }))];
        const chipsHtml = docs.map((d) => {
          const isActive = (d.ref || '') === cleanRef;
          return \`<button type="button" class="chip-btn \${isActive ? 'chip-active' : ''}" aria-pressed="\${isActive ? 'true' : 'false'}" data-skill="\${esc(cleanSkill)}" data-skill-name="\${esc(skillName || skillMeta?.name || cleanSkill)}" data-ref="\${esc(d.ref)}" onclick="openSkillMarkdownDrawer(this.dataset.skill, this.dataset.ref, this.dataset.skillName)">\${esc(d.label)}</button>\`;
        }).join('');
        controlsHtml = \`<div class="row-wrap-sm" role="group" aria-label="Skill documentation files">\${chipsHtml}</div>\`;
      }
      const reqSeq = openDrawerShell(displayTitle, subtitle, controlsHtml);
      try {
        const res = await fetchSkillDocResponse(cleanSkill, cleanRef);
        if (reqSeq !== drawerReqSeq) return;
        clearDrawerSkeleton();
        if (!res.ok) {
          document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Skill markdown could not be loaded (HTTP ' + esc(res.status) + ').</div>';
          return;
        }
        const mdText = await res.text();
        if (reqSeq !== drawerReqSeq) return;
        document.getElementById('artifact-drawer-body').innerHTML = '<div class="drawer-markdown-body md-reveal">' + renderSafeMarkdown(mdText) + '</div>';
      } catch { /* fail open: skill markdown fetch failed */
        if (reqSeq !== drawerReqSeq) return;
        clearDrawerSkeleton();
        document.getElementById('artifact-drawer-body').innerHTML = '<div class="muted">Failed to load skill Markdown.</div>';
      }
    };

    function renderVrBody() {
      if (!currentVrState) return;
      const { item, mode, sliderPct, urlMap, leftIdx, rightIdx } = currentVrState;
      const imgs = item.images || [];
      const leftImg = imgs[leftIdx] || imgs[0] || null;
      const rightImg = imgs[rightIdx] || imgs[1] || imgs[0] || null;
      const leftUrl = leftImg ? (urlMap[leftImg.relPath] || '') : '';
      const rightUrl = rightImg ? (urlMap[rightImg.relPath] || '') : '';

      let stageHtml = '<div class="muted">No Visual Ralph images available in this directory.</div>';
      if (leftUrl && mode === 'side-by-side') {
        stageHtml = \`
          <div class="vr-side-grid">
            <div class="vr-frame">
              <div class="muted fs-12 mb-xs">Reference: <code>\${esc(leftImg.name)}</code></div>
              <img src="\${esc(leftUrl)}" alt="\${esc(leftImg.name)}" />
            </div>
            \${rightImg ? \`
            <div class="vr-frame">
              <div class="muted fs-12 mb-xs">Candidate: <code>\${esc(rightImg.name)}</code></div>
              <img src="\${esc(rightUrl)}" alt="\${esc(rightImg.name)}" />
            </div>\` : ''}
          </div>\`;
      } else if (leftUrl && mode === 'split-slider') {
        stageHtml = \`
          <div class="mt-sm">
            <label class="muted row-between fs-12">
              <span>Split Reveal</span><span class="tabular">\${sliderPct}%</span>
            </label>
            <input type="range" min="0" max="100" value="\${sliderPct}" class="w-full" oninput="onVrSliderInput(this.value)" />
          </div>
          <div class="vr-stage">
            <img src="\${esc(rightUrl || leftUrl)}" alt="Candidate layer" />
            <img class="vr-top-layer" src="\${esc(leftUrl)}" alt="Reference split layer" style="clip-path: inset(0 \${100 - sliderPct}% 0 0);" />
          </div>\`;
      } else if (leftUrl && mode === 'onion-skin') {
        const alpha = (sliderPct / 100).toFixed(2);
        stageHtml = \`
          <div class="mt-sm">
            <label class="muted row-between fs-12">
              <span>Overlay Opacity</span><span class="tabular">\${sliderPct}%</span>
            </label>
            <input type="range" min="0" max="100" value="\${sliderPct}" class="w-full" oninput="onVrSliderInput(this.value)" />
          </div>
          <div class="vr-stage">
            <img src="\${esc(leftUrl)}" alt="Reference base" />
            <img class="vr-top-layer" src="\${esc(rightUrl || leftUrl)}" alt="Candidate onion layer" style="opacity:\${alpha};" />
          </div>\`;
      }

      const v = item.verdict;
      const verdictHtml = v ? \`
        <div class="card mt-lg">
          <div class="row-between-sm mb-sm">
            <div class="fw-600">Vision Verdict</div>
            <div class="row-gap-xs">
              <span class="badge badge-active tabular">Score: \${esc(v.score)}/100</span>
              <span class="badge">\${esc(v.verdict)}</span>
            </div>
          </div>
          \${(v.differences || []).length ? \`<div class="health-section-title">Measured Differences</div><ul class="md-list">\${v.differences.map((d) => \`<li>\${esc(d)}</li>\`).join('')}</ul>\` : ''}
          \${(v.suggestions || []).length ? \`<div class="health-section-title">Next Adjustments</div><ul class="md-list">\${v.suggestions.map((s) => \`<li>\${esc(s)}</li>\`).join('')}</ul>\` : ''}
        </div>\` : '';

      document.getElementById('artifact-drawer-body').innerHTML = stageHtml + verdictHtml;
    }

    function renderVrControls() {
      if (!currentVrState) return;
      const { mode, item, leftIdx, rightIdx } = currentVrState;
      const modes = [
        { id: 'side-by-side', label: 'Side-by-Side' },
        { id: 'split-slider', label: 'Split-Slider' },
        { id: 'onion-skin', label: 'Onion-Skin' },
      ];
      const modeBtns = modes.map((m) => \`
        <button type="button" class="chip-btn \${mode === m.id ? 'chip-active' : ''}" data-vr-mode="\${m.id}" aria-pressed="\${mode === m.id ? 'true' : 'false'}" onclick="setVrMode(this.dataset.vrMode)">\${m.label}</button>\`).join('');
      const imgs = item.images || [];
      const selectors = imgs.length >= 2 ? \`
        <div class="row-wrap-sm mt-sm">
          <span class="muted fs-12">Ref:</span>
          <select class="cmd-input select-compact" onchange="setVrPair(Number(this.value), null)">
            \${imgs.map((im, idx) => \`<option value="\${idx}" \${idx === leftIdx ? 'selected' : ''}>\${esc(im.name)}</option>\`).join('')}
          </select>
          <span class="muted fs-12">Cand:</span>
          <select class="cmd-input select-compact" onchange="setVrPair(null, Number(this.value))">
            \${imgs.map((im, idx) => \`<option value="\${idx}" \${idx === rightIdx ? 'selected' : ''}>\${esc(im.name)}</option>\`).join('')}
          </select>
        </div>\` : '';
      const ctrl = document.getElementById('artifact-drawer-controls');
      ctrl.innerHTML = \`<div class="row-wrap-sm">\${modeBtns}</div>\${selectors}\`;
      ctrl.style.display = 'block';
    }

    window.setVrMode = function(mode) {
      if (!currentVrState) return;
      currentVrState.mode = mode;
      renderVrControls();
      renderVrBody();
    };

    window.setVrPair = function(leftIdx, rightIdx) {
      if (!currentVrState) return;
      if (typeof leftIdx === 'number' && !Number.isNaN(leftIdx)) currentVrState.leftIdx = leftIdx;
      if (typeof rightIdx === 'number' && !Number.isNaN(rightIdx)) currentVrState.rightIdx = rightIdx;
      renderVrBody();
    };

    window.onVrSliderInput = function(val) {
      if (!currentVrState) return;
      currentVrState.sliderPct = Math.max(0, Math.min(100, Number(val) || 0));
      renderVrBody();
    };

    window.openVisualRalphDrawer = async function(slug, scope) {
      const vrItem = (latestData?.visualRalph || []).find((v) => v.slug === slug && (v.scope || '.') === (scope || '.'));
      if (!vrItem) return;
      const reqSeq = openDrawerShell('Visual Ralph: ' + vrItem.slug, 'visual-ralph (' + (vrItem.scope || '.') + ')');
      const urlMap = {};
      for (const img of vrItem.images || []) {
        try {
          const res = await fetchArtifactResponse(img.relPath);
          if (reqSeq !== drawerReqSeq) return;
          if (res.ok) {
            const blob = await res.blob();
            if (reqSeq !== drawerReqSeq) return;
            const objUrl = URL.createObjectURL(blob);
            activeDrawerObjectUrls.push(objUrl);
            urlMap[img.relPath] = objUrl;
          }
        } catch { /* fail open: skip unreadable visual-ralph image */ }
      }
      if (reqSeq !== drawerReqSeq) return;
      clearDrawerSkeleton();
      currentVrState = {
        item: vrItem,
        mode: 'side-by-side',
        sliderPct: 50,
        urlMap,
        leftIdx: 0,
        rightIdx: (vrItem.images || []).length > 1 ? 1 : 0,
      };
      renderVrControls();
      renderVrBody();
    };

    function collectActiveThemeCssVars() {
      const style = getComputedStyle(document.documentElement);
      const keys = ['--hud-bg', '--hud-content', '--hud-card', '--hud-sidebar', '--hud-border', '--hud-fg', '--hud-muted', '--hud-primary', '--hud-primary-tint', '--hud-primary-border', '--hud-primary-ink', '--hud-surface-subtle', '--hud-input-bg', '--background', '--foreground', '--card', '--border', '--primary'];
      const pairs = [];
      for (const k of keys) {
        const val = style.getPropertyValue(k).trim();
        if (val) pairs.push(\`\${k}: \${val};\`);
      }
      return pairs.join(' ');
    }

    function renderLoftControls() {
      if (!currentLoftState) return;
      const { item, activeEntry, viewVerdict } = currentLoftState;
      const entries = [];
      const rootSuffix = item.relPath.endsWith('/index.html') && !/\\/variant-[a-c]\\/index\\.html$/.test(item.relPath) ? 'index.html' : null;
      if (rootSuffix) entries.push({ sub: 'index.html', label: 'Root Prototype' });
      for (const v of item.variants || []) {
        entries.push({ sub: v, label: v.replace('/index.html', '') });
      }
      const entryBtns = entries.map((e) => \`
        <button type="button" class="chip-btn \${!viewVerdict && activeEntry === e.sub ? 'chip-active' : ''}" aria-pressed="\${!viewVerdict && activeEntry === e.sub ? 'true' : 'false'}" data-loft-entry="\${esc(e.sub)}" onclick="selectLoftEntry(this.dataset.loftEntry)">\${esc(e.label)}</button>\`).join('');
      const verdictBtn = item.arenaVerdictFile
        ? \`<button type="button" class="chip-btn \${viewVerdict ? 'chip-active' : ''}" aria-pressed="\${viewVerdict ? 'true' : 'false'}" onclick="showLoftArenaVerdict()">Arena Verdict</button>\`
        : '';
      const ctrl = document.getElementById('artifact-drawer-controls');
      if (entryBtns || verdictBtn) {
        ctrl.innerHTML = \`<div class="row-wrap-sm">\${entryBtns}\${verdictBtn}</div>\`;
        ctrl.style.display = 'block';
      } else {
        ctrl.style.display = 'none';
      }
    }

    function handleLoftRuntimeError(payload) {
      if (!currentLoftState) return;
      const errObj = {
        entry: String(payload?.entry || currentLoftState.activeEntry || 'index.html').slice(0, 120),
        message: String(payload?.message || 'Runtime error').slice(0, 500),
        line: Number(payload?.line) || 0,
        col: Number(payload?.col) || 0,
        stack: String(payload?.stack || '').slice(0, 900),
      };
      currentLoftState.lastError = errObj;
      renderLoftErrorBanner();
    }

    function renderLoftErrorBanner() {
      const el = document.getElementById('loft-error-banner');
      if (!el || !currentLoftState) return;
      const err = currentLoftState.lastError;
      if (!err) {
        el.style.display = 'none';
        el.innerHTML = '';
        return;
      }
      const loc = err.line > 0 ? (err.entry + ':' + err.line + (err.col > 0 ? ':' + err.col : '')) : err.entry;
      const rawErrSummary = 'Entry: ' + loc + '\\nError: ' + err.message + (err.stack ? '\\nStack:\\n' + err.stack : '');
      const fixPrompt = 'Fix the runtime error reported by the LoFT sandbox preview for '
        + fenceUntrustedContext('loft_slug', currentLoftState.item.slug || '', 120)
        + ':\\n'
        + fenceUntrustedContext('loft_error', rawErrSummary, 1000);
      el.innerHTML = \`
        <div class="row-between-sm">
          <div>
            <span class="badge badge-danger">LoFT Runtime Error</span>
            <span class="mono-xs">\${esc(loc)}</span>
          </div>
          <button type="button" class="action-btn" data-quick-prompt="\${esc(fixPrompt)}">Dispatch Fix</button>
        </div>
        <div class="mt-xs wrap-anywhere">\${esc(err.message)}</div>\`;
      el.style.display = 'block';
    }

    function renderLoftFrame() {
      if (!currentLoftState) return;
      const { item, activeEntry, htmlCache, assetMap, verdictMarkdown, viewVerdict } = currentLoftState;
      const bodyEl = document.getElementById('artifact-drawer-body');
      if (viewVerdict) {
        bodyEl.innerHTML = '<div class="drawer-markdown-body md-reveal">' + renderSafeMarkdown(verdictMarkdown || 'No arena verdict content.') + '</div>';
        return;
      }
      const rawHtml = htmlCache[activeEntry] || '';
      const prepared = prepareLoftSrcdoc(rawHtml, activeEntry, assetMap, collectActiveThemeCssVars());
      const winnerPrompt = 'Record LoFT prototype winner for '
        + fenceUntrustedContext('loft_winner', JSON.stringify({ slug: item.slug || '', variant: activeEntry || 'index.html', path: item.relPath || '' }), 400)
        + '. Summarize the selected variant in the LoFT artifact/arena note.';
      bodyEl.innerHTML = \`
        <div id="loft-error-banner" class="loft-error-banner" style="display:none;" role="alert"></div>
        <div class="muted fs-12 mb-sm row-between-sm">
          <span>Opaque-origin sandbox (<code>sandbox="allow-scripts"</code> &middot; local assets inlined &middot; external scripts stripped)</span>
          <button type="button" class="action-btn" data-quick-prompt="\${esc(winnerPrompt)}">Record Winner</button>
        </div>
        <iframe id="loft-sandbox-frame" class="loft-iframe md-reveal" sandbox="allow-scripts" referrerpolicy="no-referrer" title="\${esc(item.title || item.slug)}"></iframe>\`;
      renderLoftErrorBanner();
      const frame = document.getElementById('loft-sandbox-frame');
      if (frame) frame.srcdoc = prepared;
    }

    window.selectLoftEntry = async function(entrySub) {
      if (!currentLoftState) return;
      currentLoftState.viewVerdict = false;
      currentLoftState.lastError = null;
      currentLoftState.activeEntry = entrySub;
      if (!Object.prototype.hasOwnProperty.call(currentLoftState.htmlCache, entrySub)) {
        const fullRel = currentLoftState.baseDir + '/' + entrySub;
        try {
          const res = await fetchArtifactResponse(fullRel);
          currentLoftState.htmlCache[entrySub] = res.ok ? await res.text() : '<p>Failed to load variant HTML.</p>';
        } catch { /* fail open: variant HTML fetch error */
          currentLoftState.htmlCache[entrySub] = '<p>Failed to load variant HTML.</p>';
        }
      }
      renderLoftControls();
      renderLoftFrame();
    };

    window.showLoftArenaVerdict = async function() {
      if (!currentLoftState || !currentLoftState.item.arenaVerdictFile) return;
      currentLoftState.viewVerdict = true;
      if (!currentLoftState.verdictMarkdown) {
        try {
          const res = await fetchArtifactResponse(currentLoftState.item.arenaVerdictFile);
          currentLoftState.verdictMarkdown = res.ok ? await res.text() : 'Arena verdict unavailable.';
        } catch { /* fail open: arena verdict fetch error */
          currentLoftState.verdictMarkdown = 'Arena verdict unavailable.';
        }
      }
      renderLoftControls();
      renderLoftFrame();
    };

    window.openLoftDrawer = async function(slug, scope) {
      const loftItem = (latestData?.loft || []).find((l) => l.slug === slug && (l.scope || '.') === (scope || '.'));
      if (!loftItem) return;
      const reqSeq = openDrawerShell('Loft: ' + (loftItem.title || loftItem.slug), loftItem.relPath);
      const scopePrefix = loftItem.scope && loftItem.scope !== '.' ? loftItem.scope + '/' : '';
      const baseDir = scopePrefix + '.omagy/artifacts/loft/' + loftItem.slug;
      const initialEntry = loftItem.relPath.startsWith(baseDir + '/')
        ? loftItem.relPath.slice(baseDir.length + 1)
        : 'index.html';
      const assetMap = {};
      for (const relAsset of loftItem.localAssets || []) {
        const cleanSub = relAsset.startsWith('./') ? relAsset.slice(2) : relAsset;
        try {
          const res = await fetchArtifactResponse(baseDir + '/' + cleanSub);
          if (reqSeq !== drawerReqSeq) return;
          if (res.ok) assetMap[relAsset] = await res.text();
        } catch { /* fail open: skip unreadable local loft asset */ }
      }
      const htmlCache = {};
      try {
        const res = await fetchArtifactResponse(baseDir + '/' + initialEntry);
        if (reqSeq !== drawerReqSeq) return;
        htmlCache[initialEntry] = res.ok ? await res.text() : '<p>Unable to load Loft HTML.</p>';
      } catch { /* fail open: initial loft HTML fetch failed */
        if (reqSeq !== drawerReqSeq) return;
        htmlCache[initialEntry] = '<p>Unable to load Loft HTML.</p>';
      }
      if (reqSeq !== drawerReqSeq) return;
      clearDrawerSkeleton();
      currentLoftState = {
        item: loftItem,
        baseDir,
        activeEntry: initialEntry,
        htmlCache,
        assetMap,
        verdictMarkdown: '',
        viewVerdict: false,
      };
      renderLoftControls();
      renderLoftFrame();
    };

    const WIKI_CAT_KEYS = new Set(['architecture', 'pattern', 'convention', 'reference', 'decision', 'debugging', 'environment', 'session-log']);
    const WIKI_CAT_FALLBACK = {
      architecture: { main: '#3b82f6', hi: '#dbeafe', rim: '#1e3a8a' },
      pattern: { main: '#10b981', hi: '#d1fae5', rim: '#065f46' },
      convention: { main: '#8b5cf6', hi: '#ede9fe', rim: '#4c1d95' },
      reference: { main: '#06b6d4', hi: '#cffafe', rim: '#155e75' },
      decision: { main: '#f59e0b', hi: '#fef3c7', rim: '#78350f' },
      debugging: { main: '#ef4444', hi: '#fee2e2', rim: '#7f1d1d' },
      environment: { main: '#14b8a6', hi: '#ccfbf1', rim: '#134e4a' },
      'session-log': { main: '#ec4899', hi: '#fce7f3', rim: '#831843' },
      default: { main: '#64748b', hi: '#f1f5f9', rim: '#1e293b' },
    };
    const wikiCatTokenCache = new Map();

    function getWikiCatColor(cat) {
      const rawKey = String(cat || '').toLowerCase();
      const key = WIKI_CAT_KEYS.has(rawKey) ? rawKey : 'default';
      const fallback = WIKI_CAT_FALLBACK[key] || WIKI_CAT_FALLBACK.default;
      const cacheKey = \`\${key}:\${document.documentElement?.dataset?.theme || ''}\`;
      if (wikiCatTokenCache.has(cacheKey)) return wikiCatTokenCache.get(cacheKey);
      let resolved = fallback;
      try {
        const cs = typeof getComputedStyle === 'function' && document.documentElement
          ? getComputedStyle(document.documentElement)
          : null;
        if (cs) {
          const main = (cs.getPropertyValue(\`--wiki-cat-\${key}\`) || '').trim();
          const hi = (cs.getPropertyValue(\`--wiki-cat-\${key}-hi\`) || '').trim();
          const rim = (cs.getPropertyValue(\`--wiki-cat-\${key}-rim\`) || '').trim();
          if (main && hi && rim) resolved = { main, hi, rim };
        }
      } catch { /* fail open: computed style unavailable */ }
      wikiCatTokenCache.set(cacheKey, resolved);
      return resolved;
    }

    function prefersReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch { /* fail open: matchMedia unavailable */
        return false;
      }
    }

    const mmState = {
      entries: [],
      scope: 'all',
      graph: { nodes: [], edges: [], groups: [] },
      focusGraph: { centerSlug: '', center: null, incoming: [], outgoing: [], mutual: [], incomingCount: 0, outgoingCount: 0, mutualCount: 0 },
      nodeBySlug: new Map(),
      neighborMap: new Map(),
      outMap: new Map(),
      inMap: new Map(),
      hoverSlug: '',
      initialized: false,
      resizeObs: null,
    };

    function updateMindMapReadout() {
      const el = document.getElementById('wiki-mm-readout');
      if (!el) return;
      const focusSlug = mmState.hoverSlug || selectedWikiSlug;
      const node = focusSlug ? mmState.nodeBySlug.get(focusSlug) : null;
      if (!node) {
        el.textContent = 'Select or hover any page to trace its incoming and outgoing connections';
        return;
      }
      const prefix = mmState.hoverSlug ? 'Inspect' : 'Active';
      const outN = mmState.outMap.get(node.slug)?.size || 0;
      const inN = mmState.inMap.get(node.slug)?.size || 0;
      const connText = (outN === 0 && inN === 0)
        ? 'isolated'
        : (outN + ' out \u00b7 ' + inN + ' in');
      el.innerHTML = '<span class="muted">' + prefix + ':</span> <code>' + esc(node.slug) + '.md</code> <span class="muted">\u00b7 ' + esc(node.category) + ' \u00b7 ' + connText + '</span>';
    }

    function syncMindMapScopeButtons() {
      const allBtn = document.getElementById('wiki-mm-scope-all');
      const focusBtn = document.getElementById('wiki-mm-scope-focus');
      if (allBtn) allBtn.setAttribute('aria-pressed', mmState.scope === 'all' ? 'true' : 'false');
      if (focusBtn) focusBtn.setAttribute('aria-pressed', mmState.scope === 'focus' ? 'true' : 'false');
    }

    function applyAtlasHighlightState() {
      const stage = document.getElementById('wiki-mindmap-stage');
      if (!stage || mmState.scope !== 'all') return;
      const focusSlug = mmState.hoverSlug || selectedWikiSlug;
      const focusNeighbors = focusSlug && mmState.neighborMap.has(focusSlug) ? mmState.neighborMap.get(focusSlug) : new Set();
      const focusOut = focusSlug && mmState.outMap.has(focusSlug) ? mmState.outMap.get(focusSlug) : new Set();
      const focusIn = focusSlug && mmState.inMap.has(focusSlug) ? mmState.inMap.get(focusSlug) : new Set();

      stage.querySelectorAll('.wiki-atlas-row').forEach((row) => {
        const slug = row.dataset.wikiSlug || '';
        const node = mmState.nodeBySlug.get(slug);
        const isSel = slug === selectedWikiSlug;
        const isFocus = slug === focusSlug;
        const isNb = focusNeighbors.has(slug);
        const inFilter = node ? node.inFilter : true;
        const dim = (!inFilter && !isSel && !isFocus) || (Boolean(focusSlug) && !isFocus && !isNb);
        row.classList.toggle('is-selected', isSel);
        row.classList.toggle('is-dim', dim);
        row.setAttribute('aria-pressed', isSel ? 'true' : 'false');
        const dirEl = row.querySelector('.wiki-atlas-dir');
        if (dirEl) {
          dirEl.classList.remove('is-out', 'is-in', 'is-bi');
          if (!focusSlug || isFocus || !isNb) {
            dirEl.textContent = '';
          } else {
            const isOut = focusOut.has(slug);
            const isIn = focusIn.has(slug);
            if (isOut && isIn) {
              dirEl.classList.add('is-bi');
              dirEl.textContent = '\u21c4';
              dirEl.title = 'Mutual link with ' + focusSlug;
            } else if (isOut) {
              dirEl.classList.add('is-out');
              dirEl.textContent = '\u2192';
              dirEl.title = 'Linked from ' + focusSlug;
            } else {
              dirEl.classList.add('is-in');
              dirEl.textContent = '\u2190';
              dirEl.title = 'References ' + focusSlug;
            }
          }
        }
      });

      const svg = document.getElementById('wiki-mindmap-svg');
      if (!svg) return;
      svg.querySelectorAll('.wiki-mm-arc').forEach((arc) => {
        const src = arc.dataset.src || '';
        const dst = arc.dataset.dst || '';
        const isBi = arc.dataset.bi === '1';
        arc.classList.remove('is-out', 'is-in', 'is-bi', 'is-dim');
        if (!focusSlug) return;
        const touches = src === focusSlug || dst === focusSlug;
        if (!touches) {
          arc.classList.add('is-dim');
          return;
        }
        const other = src === focusSlug ? dst : src;
        const isOut = focusOut.has(other);
        const isIn = focusIn.has(other);
        if (isBi || (isOut && isIn)) arc.classList.add('is-bi');
        else if (isOut) arc.classList.add('is-out');
        else arc.classList.add('is-in');
      });

      svg.querySelectorAll('.wiki-mm-spine-dot').forEach((dot) => {
        const slug = dot.dataset.wikiSlug || '';
        const isFocus = slug === focusSlug;
        const isNb = focusNeighbors.has(slug);
        dot.classList.toggle('is-dim', Boolean(focusSlug) && !isFocus && !isNb);
        dot.setAttribute('r', isFocus ? '4.5' : (isNb ? '3.7' : '3'));
      });

      const ring = svg.querySelector('.wiki-mm-spine-ring');
      if (ring) {
        const focusDot = focusSlug ? svg.querySelector('.wiki-mm-spine-dot[data-wiki-slug="' + CSS.escape(focusSlug) + '"]') : null;
        if (focusDot) {
          ring.setAttribute('cx', focusDot.getAttribute('cx') || '10');
          ring.setAttribute('cy', focusDot.getAttribute('cy') || '0');
          ring.style.display = '';
        } else {
          ring.style.display = 'none';
        }
      }
    }

    function syncWikiAtlasArcs() {
      const stage = document.getElementById('wiki-mindmap-stage');
      const svg = document.getElementById('wiki-mindmap-svg');
      const rowsWrap = stage ? stage.querySelector('.wiki-atlas-rows') : null;
      const railWrap = stage ? stage.querySelector('.wiki-atlas-rail-wrap') : null;
      if (!stage || !svg || !rowsWrap || !railWrap || mmState.scope !== 'all') return;

      const totalH = Math.max(120, rowsWrap.offsetHeight || 220);
      const railW = Math.max(64, railWrap.clientWidth || 116);
      svg.setAttribute('viewBox', '0 0 ' + railW + ' ' + totalH);
      svg.setAttribute('height', String(totalH));

      const yBySlug = new Map();
      rowsWrap.querySelectorAll('.wiki-atlas-row').forEach((row) => {
        const slug = row.dataset.wikiSlug || '';
        if (slug) {
          yBySlug.set(slug, row.offsetTop + (row.offsetHeight * 0.5));
        }
      });

      const sx = 12;
      const maxSpanPx = Math.max(24, totalH - 28);
      const maxArcDepth = Math.max(24, railW - 22);
      const edges = mmState.graph.edges || [];
      const nodes = mmState.graph.nodes || [];

      const arcsHtml = edges.map((e) => {
        const y1 = yBySlug.get(e.source);
        const y2 = yBySlug.get(e.target);
        if (y1 === undefined || y2 === undefined) return '';
        const dy = Math.abs(y2 - y1);
        const norm = Math.min(1, dy / maxSpanPx);
        const depth = Math.min(maxArcDepth, 16 + Math.pow(norm, 0.72) * (maxArcDepth - 16));
        const cx = sx + depth;
        return \`<path class="wiki-mm-arc" data-src="\${esc(e.source)}" data-dst="\${esc(e.target)}" data-bi="\${e.bidirectional ? '1' : '0'}" d="M \${sx} \${y1.toFixed(1)} C \${cx.toFixed(1)} \${y1.toFixed(1)}, \${cx.toFixed(1)} \${y2.toFixed(1)}, \${sx} \${y2.toFixed(1)}"></path>\`;
      }).join('');

      const spineLine = nodes.length > 1
        ? (() => {
            const ys = [...yBySlug.values()];
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            return \`<line x1="\${sx}" y1="\${minY.toFixed(1)}" x2="\${sx}" y2="\${maxY.toFixed(1)}" stroke="var(--hud-border)" stroke-width="1"></line>\`;
          })()
        : '';

      const dotsHtml = nodes.map((n) => {
        const y = yBySlug.get(n.slug);
        if (y === undefined) return '';
        const pal = getWikiCatColor(n.category);
        return \`<circle class="wiki-mm-spine-dot" data-wiki-slug="\${esc(n.slug)}" cx="\${sx}" cy="\${y.toFixed(1)}" r="3" fill="\${esc(pal.main)}"></circle>\`;
      }).join('');

      svg.innerHTML = spineLine + arcsHtml + dotsHtml + \`<circle class="wiki-mm-spine-ring" cx="\${sx}" cy="0" r="6.2" style="display:none;"></circle>\`;
      applyAtlasHighlightState();
    }

    function renderWikiAtlasStage() {
      const stage = document.getElementById('wiki-mindmap-stage');
      if (!stage) return;
      const entries = mmState.entries || [];
      if (!entries.length) {
        stage.innerHTML = '<div class="wiki-atlas-empty">No wiki pages yet &mdash; run <code>/wiki add</code> to create your first page.</div>';
        return;
      }

      if (mmState.scope === 'focus') {
        const fg = mmState.focusGraph;
        const c = fg.center;
        if (!c) {
          stage.innerHTML = '<div class="wiki-atlas-empty">Select a wiki page to inspect its connections.</div>';
          return;
        }
        const renderColItems = (list, dirSymbol, emptyText) => {
          if (!list.length) return \`<div class="wiki-rel-empty">\${emptyText}</div>\`;
          return \`<div class="wiki-rel-list">\${list.map((it) => \`
            <button type="button" class="wiki-rel-item" data-wiki-slug="\${esc(it.slug)}" onclick="selectWikiSlug(this.dataset.wikiSlug)" title="Open \${esc(it.slug)}.md">
              <span class="wiki-atlas-row-main">
                <span class="wiki-cat-dot" data-cat="\${esc(it.category)}" aria-hidden="true"></span>
                <span class="wiki-rel-item-title">\${esc(it.title)}</span>
              </span>
              <span class="badge tabular">\${it.mutual ? '\u21c4' : dirSymbol}</span>
            </button>\`).join('')}</div>\`;
        };
        stage.innerHTML = \`
          <div class="wiki-rel-view">
            <div class="wiki-rel-focal">
              <div class="wiki-atlas-row-main">
                <span class="wiki-cat-dot" data-cat="\${esc(c.category)}" aria-hidden="true"></span>
                <span class="wiki-rel-focal-title">\${esc(c.title)}</span>
              </div>
              <span class="badge tabular">\${c.outDegree} out &middot; \${c.inDegree} in</span>
            </div>
            <div class="wiki-rel-grid">
              <div class="wiki-rel-col">
                <div class="wiki-rel-col-head"><span>Referenced by</span><span class="tabular">\${fg.incomingCount}</span></div>
                \${renderColItems(fg.incoming, '\u2190', 'No pages reference this page yet.')}
              </div>
              <div class="wiki-rel-col">
                <div class="wiki-rel-col-head"><span>Links to</span><span class="tabular">\${fg.outgoingCount}</span></div>
                \${renderColItems(fg.outgoing, '\u2192', 'Add [[slug]] links in Markdown to connect pages.')}
              </div>
            </div>
          </div>\`;
        return;
      }

      const g = mmState.graph;
      const groupsHtml = (g.groups || []).map((grp) => {
        const grpNodes = g.nodes.slice(grp.startIndex, grp.endIndex + 1);
        const rowsHtml = grpNodes.map((n) => {
          const isSel = n.slug === selectedWikiSlug;
          return \`
            <button type="button" class="wiki-atlas-row \${isSel ? 'is-selected' : ''} \${n.degree === 0 ? 'is-orphan' : ''}" data-wiki-slug="\${esc(n.slug)}" aria-pressed="\${isSel ? 'true' : 'false'}" onclick="selectWikiSlug(this.dataset.wikiSlug)" title="\${esc(n.title)} (omagy_wiki/\${esc(n.slug)}.md · \${n.outDegree} out, \${n.inDegree} in)">
              <span class="wiki-atlas-row-main">
                <span class="wiki-cat-dot" data-cat="\${esc(n.category)}" aria-hidden="true"></span>
                <span class="wiki-atlas-row-title">\${esc(n.title)}</span>
              </span>
              <span class="wiki-atlas-row-meta">
                <span class="wiki-atlas-dir" aria-hidden="true"></span>
                <span class="wiki-atlas-deg">\${n.degree === 0 ? '\u2014' : n.degree}</span>
              </span>
            </button>\`;
        }).join('');
        return \`
          <div class="wiki-atlas-group-head">
            <span class="wiki-cat-dot" data-cat="\${esc(grp.category)}" aria-hidden="true"></span>
            <span>\${esc(grp.category)}</span>
            <span class="tabular">(\${grp.count})</span>
          </div>
          \${rowsHtml}\`;
      }).join('');

      stage.innerHTML = \`
        <div class="wiki-atlas-layout">
          <div class="wiki-atlas-rows" role="group" aria-label="Wiki pages grouped by category">\${groupsHtml}</div>
          <div class="wiki-atlas-rail-wrap" aria-hidden="true">
            <svg id="wiki-mindmap-svg" class="wiki-mm-svg"></svg>
          </div>
        </div>\`;
      requestAnimationFrame(syncWikiAtlasArcs);
    }

    function syncWikiMindMapData(entries, focusSlug) {
      mmState.entries = Array.isArray(entries) ? entries : [];
      const graph = buildWikiMindMapGraph(mmState.entries, wikiCategory);
      mmState.graph = graph;
      mmState.nodeBySlug = new Map(graph.nodes.map((n) => [n.slug, n]));
      const nb = new Map();
      const outMap = new Map();
      const inMap = new Map();
      for (const n of graph.nodes) {
        nb.set(n.slug, new Set());
        outMap.set(n.slug, new Set());
        inMap.set(n.slug, new Set());
      }
      for (const item of mmState.entries) {
        const src = String(item?.slug || '').trim();
        if (!src || !mmState.nodeBySlug.has(src)) continue;
        for (const rawDst of (Array.isArray(item.links) ? item.links : [])) {
          const dst = String(rawDst || '').trim();
          if (dst && dst !== src && mmState.nodeBySlug.has(dst)) {
            outMap.get(src).add(dst);
            inMap.get(dst).add(src);
            nb.get(src).add(dst);
            nb.get(dst).add(src);
          }
        }
      }
      mmState.neighborMap = nb;
      mmState.outMap = outMap;
      mmState.inMap = inMap;
      mmState.focusGraph = buildWikiFocusMindMap(mmState.entries, focusSlug || selectedWikiSlug);
      if (mmState.hoverSlug && !mmState.nodeBySlug.has(mmState.hoverSlug)) {
        mmState.hoverSlug = '';
      }
      syncMindMapScopeButtons();
      renderWikiAtlasStage();
      updateMindMapReadout();
    }

    function focusMindMapOnSlug(slug) {
      if (!slug || !mmState.nodeBySlug.has(slug)) return;
      if (mmState.scope === 'focus') {
        mmState.focusGraph = buildWikiFocusMindMap(mmState.entries, slug);
        renderWikiAtlasStage();
      } else {
        applyAtlasHighlightState();
      }
      updateMindMapReadout();
    }

    function initWikiMindMapStage() {
      if (mmState.initialized) return;
      const stage = document.getElementById('wiki-mindmap-stage');
      if (!stage) return;
      mmState.initialized = true;

      const slugFromEvent = (target) => {
        const row = target && typeof target.closest === 'function' ? target.closest('.wiki-atlas-row, .wiki-rel-item') : null;
        return row ? (row.dataset.wikiSlug || '') : '';
      };

      stage.addEventListener('pointerover', (ev) => {
        const slug = slugFromEvent(ev.target);
        if (slug && slug !== mmState.hoverSlug) {
          mmState.hoverSlug = slug;
          applyAtlasHighlightState();
          updateMindMapReadout();
        }
      });

      stage.addEventListener('pointerleave', () => {
        if (mmState.hoverSlug) {
          mmState.hoverSlug = '';
          applyAtlasHighlightState();
          updateMindMapReadout();
        }
      });

      stage.addEventListener('focusin', (ev) => {
        const slug = slugFromEvent(ev.target);
        if (slug && slug !== mmState.hoverSlug) {
          mmState.hoverSlug = slug;
          applyAtlasHighlightState();
          updateMindMapReadout();
        }
      });

      stage.addEventListener('focusout', (ev) => {
        const nextSlug = slugFromEvent(ev.relatedTarget);
        if (mmState.hoverSlug && !nextSlug) {
          mmState.hoverSlug = '';
          applyAtlasHighlightState();
          updateMindMapReadout();
        }
      });

      if (typeof ResizeObserver === 'function') {
        mmState.resizeObs = new ResizeObserver(() => {
          if (activeView === 'wiki' && wikiViewMode === 'map' && mmState.scope === 'all') {
            syncWikiAtlasArcs();
          }
        });
        mmState.resizeObs.observe(stage);
      } else {
        window.addEventListener('resize', () => {
          if (activeView === 'wiki' && wikiViewMode === 'map' && mmState.scope === 'all') {
            syncWikiAtlasArcs();
          }
        });
      }
    }

    window.setWikiViewMode = function(mode) {
      wikiViewMode = mode === 'list' ? 'list' : 'map';
      const wrap = document.getElementById('wiki-mindmap-wrap');
      if (wrap) wrap.hidden = wikiViewMode !== 'map';
      syncUrlState();
      if (latestData) renderWikiContentOnly(latestData);
      if (wikiViewMode === 'map') {
        requestAnimationFrame(syncWikiAtlasArcs);
      }
    };

    window.setWikiMindMapScope = function(scope) {
      const next = scope === 'focus' ? 'focus' : 'all';
      if (mmState.scope === next) return;
      mmState.scope = next;
      mmState.hoverSlug = '';
      mmState.focusGraph = buildWikiFocusMindMap(mmState.entries, selectedWikiSlug);
      syncMindMapScopeButtons();
      renderWikiAtlasStage();
      updateMindMapReadout();
    };

    function initStickyNavObserver() {
      const sentinel = document.getElementById('hud-nav-sentinel');
      const stickyEl = document.getElementById('main-tab-bar');
      if (!sentinel || !stickyEl) return;
      if (typeof IntersectionObserver === 'function') {
        const obs = new IntersectionObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          stickyEl.classList.toggle('is-stuck', !entry.isIntersecting && entry.boundingClientRect.top < 8);
        }, { threshold: [0], rootMargin: '-8px 0px 0px 0px' });
        obs.observe(sentinel);
      } else {
        const onScroll = () => {
          const rect = sentinel.getBoundingClientRect();
          stickyEl.classList.toggle('is-stuck', rect.top < 8);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        onScroll();
      }
    }

    function setTab(view) {
      const prevView = activeView;
      const nextView = ALLOWED.includes(view) ? view : 'overview';
      const didSwitch = hasMountedInitialTab && nextView !== prevView;
      activeView = nextView;
      document.querySelectorAll('.tab-btn[data-view]').forEach((btn) => {
        const selected = btn.dataset.view === activeView;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-selected', selected ? 'true' : 'false');
        btn.setAttribute('tabindex', selected ? '0' : '-1');
      });
      ALLOWED.forEach((v) => {
        const el = document.getElementById('view-' + v);
        if (!el) return;
        if (v === activeView) {
          el.style.display = 'block';
          if (didSwitch && !prefersReducedMotion()) {
            el.classList.remove('pane-enter');
            void el.offsetWidth;
            el.classList.add('pane-enter');
          }
        } else {
          el.style.display = 'none';
          el.classList.remove('pane-enter');
        }
      });
      hasMountedInitialTab = true;
      if (latestData && dirtyViews.has(activeView)) {
        const st = captureUiState();
        renderView(activeView, latestData, false);
        restoreUiState(didSwitch ? { ...st, focusInfo: null } : st);
      }
      syncUrlState();
      syncSlidingTabPill(document.getElementById('main-tab-bar'), !didSwitch);
      requestAnimationFrame(() => {
        syncAllSlidingPills(true);
        if (activeView === 'wiki' && wikiViewMode === 'map') {
          syncWikiAtlasArcs();
        }
      });
    }

    document.querySelectorAll('.tab-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.view));
    });
    document.getElementById('refresh-btn').addEventListener('click', () => {
      const rBtn = document.getElementById('refresh-btn');
      if (rBtn && !prefersReducedMotion()) {
        rBtn.classList.remove('is-spinning');
        void rBtn.offsetWidth;
        rBtn.classList.add('is-spinning');
      }
      if (!activeEventSource || activeEventSource.readyState === 2) {
        connectEventStream();
      }
      loadSnapshot(true);
    });
    document.getElementById('refresh-btn').addEventListener('animationend', () => {
      const rBtn = document.getElementById('refresh-btn');
      if (rBtn) rBtn.classList.remove('is-spinning');
    });
    window.addEventListener('resize', () => syncAllSlidingPills(true));

    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const quickPromptBtn = target ? target.closest('button[data-quick-prompt]') : null;
      if (quickPromptBtn) {
        const promptText = quickPromptBtn.getAttribute('data-quick-prompt') || '';
        if (promptText) postDispatch(quickPromptBtn, { mode: 'active-chat', prompt: promptText });
        return;
      }
      const summary = target ? target.closest('details.hud-details > summary') : null;
      if (!summary) return;
      const details = summary.parentElement;
      if (!details || details.tagName !== 'DETAILS' || prefersReducedMotion() || typeof details.animate !== 'function') {
        return;
      }
      event.preventDefault();
      if (details._hudAnim) {
        try { details._hudAnim.cancel(); } catch { /* fail open: Web Animation already finished */ }
        details._hudAnim = null;
      }
      const startHeight = details.offsetHeight;
      if (details.open && !details.classList.contains('is-closing')) {
        details.classList.add('is-closing');
        const cs = getComputedStyle(details);
        const collapsedH = Math.ceil(
          summary.offsetHeight
          + (parseFloat(cs.paddingTop) || 0)
          + (parseFloat(cs.paddingBottom) || 0)
          + (parseFloat(cs.borderTopWidth) || 0)
          + (parseFloat(cs.borderBottomWidth) || 0),
        );
        details.style.overflow = 'hidden';
        const anim = details.animate(
          [
            { height: startHeight + 'px', opacity: 1 },
            { height: collapsedH + 'px', opacity: 0.92 },
          ],
          { duration: 150, easing: 'cubic-bezier(0.7, 0, 0.84, 0)' },
        );
        details._hudAnim = anim;
        anim.onfinish = () => {
          details._hudAnim = null;
          details.open = false;
          details.classList.remove('is-closing');
          details.style.height = '';
          details.style.overflow = '';
          if (details.dataset.hudKey) persistedDetailsState[details.dataset.hudKey] = false;
        };
        anim.oncancel = () => {
          details.classList.remove('is-closing');
          details.style.height = '';
          details.style.overflow = '';
        };
      } else {
        details.classList.remove('is-closing');
        details.style.height = startHeight + 'px';
        details.style.overflow = 'hidden';
        details.open = true;
        details.style.height = 'auto';
        const endHeight = details.offsetHeight;
        details.style.height = startHeight + 'px';
        const anim = details.animate(
          [
            { height: startHeight + 'px' },
            { height: endHeight + 'px' },
          ],
          { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
        details._hudAnim = anim;
        anim.onfinish = () => {
          details._hudAnim = null;
          details.style.height = '';
          details.style.overflow = '';
          if (details.dataset.hudKey) persistedDetailsState[details.dataset.hudKey] = true;
        };
        anim.oncancel = () => {
          details.style.height = '';
          details.style.overflow = '';
        };
      }
    });

    function renderCommandPaletteList() {
      const listEl = document.getElementById('cmd-palette-list');
      if (!listEl) return;
      const allItems = buildCommandPaletteItems(latestData || {});
      const q = cmdPaletteQuery.trim().toLowerCase();
      cmdPaletteItems = q
        ? allItems.filter((it) =>
            String(it.title || '').toLowerCase().includes(q)
            || String(it.subtitle || '').toLowerCase().includes(q)
            || String(it.category || '').toLowerCase().includes(q)
          )
        : allItems;
      if (!cmdPaletteItems.length) {
        cmdPaletteSelected = 0;
        listEl.innerHTML = '<div class="muted p-md fs-12">No matching commands, skills, subagents, artifacts, or wiki pages.</div>';
        return;
      }
      if (cmdPaletteSelected >= cmdPaletteItems.length) cmdPaletteSelected = cmdPaletteItems.length - 1;
      if (cmdPaletteSelected < 0) cmdPaletteSelected = 0;
      listEl.innerHTML = cmdPaletteItems.slice(0, 40).map((it, idx) => {
        const catKey = String(it.category || '').toLowerCase();
        const viewTarget = it.action && it.action.type === 'view' ? String(it.action.target || '').toLowerCase() : '';
        const catIcon = viewTarget && ['overview', 'workflows', 'skills', 'subagents', 'wiki'].includes(viewTarget)
          ? viewTarget
          : (catKey === 'skills' || catKey === 'skill' ? 'skills'
            : (catKey === 'subagents' || catKey === 'subagent' ? 'subagents'
              : (catKey === 'wiki' ? 'wiki'
                : (catKey === 'artifacts' || catKey === 'artifact' ? 'book' : 'overview'))));
        return \`
        <button type="button" role="option" aria-selected="\${idx === cmdPaletteSelected ? 'true' : 'false'}" class="cmd-palette-item \${idx === cmdPaletteSelected ? 'is-selected' : ''}" data-pal-idx="\${idx}" onclick="executeCommandPaletteIdx(this.dataset.palIdx)">
          <span class="row-gap-md flex-1-min0">
            <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon(catIcon, 13)}</span>
            <span class="flex-1-min0">
              <span class="fw-600 fs-12">\${highlightMatch(it.title, cmdPaletteQuery)}</span>
              <span class="muted fs-12 cmd-palette-sub">\${highlightMatch(it.subtitle, cmdPaletteQuery)}</span>
            </span>
          </span>
          <span class="badge">\${esc(it.category)}</span>
        </button>\`;
      }).join('');
    }

    window.executeCommandPaletteIdx = function(rawIdx) {
      const idx = Number(rawIdx);
      const item = cmdPaletteItems[idx];
      if (!item || !item.action) return;
      window.closeCommandPalette();
      const act = item.action;
      if (act.type === 'view') {
        setTab(act.target);
      } else if (act.type === 'skill') {
        skillSearch = String(act.target || '');
        skillCategory = 'All';
        dirtyViews.add('skills');
        setTab('skills');
      } else if (act.type === 'subagent') {
        subagentSearch = String(act.target || '');
        subagentLane = 'All';
        dirtyViews.add('subagents');
        setTab('subagents');
      } else if (act.type === 'artifact') {
        if (String(act.target || '').endsWith('.json')) {
          window.openJsonReceiptDrawer(act.target, act.title || act.target, act.kind || 'receipt');
        } else {
          window.openMarkdownDrawer(act.target, act.title || act.target, act.kind || 'artifact');
        }
      } else if (act.type === 'wiki') {
        window.navigateToWikiSlug(act.target);
      }
    };

    window.openCommandPalette = function() {
      if (document.getElementById('artifact-drawer')?.classList.contains('is-open')) {
        window.closeArtifactDrawer();
      }
      cmdPaletteTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      cmdPaletteOpen = true;
      cmdPaletteQuery = '';
      cmdPaletteSelected = 0;
      const backdrop = document.getElementById('cmd-palette-backdrop');
      const palette = document.getElementById('cmd-palette');
      const input = document.getElementById('cmd-palette-input');
      if (backdrop) {
        backdrop.classList.add('is-open');
        backdrop.setAttribute('aria-hidden', 'false');
      }
      if (palette) {
        palette.classList.add('is-open');
        palette.setAttribute('aria-hidden', 'false');
      }
      setMainShellInert(true);
      if (input) {
        input.value = '';
        renderCommandPaletteList();
        try { input.focus({ preventScroll: true }); } catch { /* fail open: focus unsupported */ }
      } else {
        renderCommandPaletteList();
      }
    };

    window.closeCommandPalette = function() {
      if (!cmdPaletteOpen) return;
      cmdPaletteOpen = false;
      const backdrop = document.getElementById('cmd-palette-backdrop');
      const palette = document.getElementById('cmd-palette');
      if (backdrop) {
        backdrop.classList.remove('is-open');
        backdrop.setAttribute('aria-hidden', 'true');
      }
      if (palette) {
        palette.classList.remove('is-open');
        palette.setAttribute('aria-hidden', 'true');
      }
      setMainShellInert(false);
      if (cmdPaletteTriggerEl && document.contains(cmdPaletteTriggerEl)) {
        try { cmdPaletteTriggerEl.focus({ preventScroll: true }); } catch { /* fail open: focus restore unsupported */ }
      }
      cmdPaletteTriggerEl = null;
    };

    window.toggleCommandPalette = function() {
      if (cmdPaletteOpen) window.closeCommandPalette();
      else window.openCommandPalette();
    };

    const cmdInputEl = document.getElementById('cmd-palette-input');
    if (cmdInputEl) {
      cmdInputEl.addEventListener('input', () => {
        cmdPaletteQuery = String(cmdInputEl.value || '');
        cmdPaletteSelected = 0;
        renderCommandPaletteList();
      });
    }

    document.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && String(event.key || '').toLowerCase() === 'k') {
        event.preventDefault();
        window.toggleCommandPalette();
        return;
      }
      if (cmdPaletteOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          window.closeCommandPalette();
          return;
        }
        const shownCount = Math.min(40, cmdPaletteItems.length);
        if (event.key === 'ArrowDown' && shownCount > 0) {
          event.preventDefault();
          cmdPaletteSelected = (cmdPaletteSelected + 1) % shownCount;
          renderCommandPaletteList();
          return;
        }
        if (event.key === 'ArrowUp' && shownCount > 0) {
          event.preventDefault();
          cmdPaletteSelected = (cmdPaletteSelected - 1 + shownCount) % shownCount;
          renderCommandPaletteList();
          return;
        }
        if (event.key === 'Enter' && shownCount > 0) {
          event.preventDefault();
          window.executeCommandPaletteIdx(cmdPaletteSelected);
          return;
        }
        return;
      }
      if (event.key === 'Escape') {
        const drawer = document.getElementById('artifact-drawer');
        if (drawer && drawer.classList.contains('is-open')) {
          event.preventDefault();
          window.closeArtifactDrawer();
          return;
        }
        if (pendingCancelConfirm) {
          window.abortCancelMode();
        }
        return;
      }
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.getAttribute('role') === 'tab') {
        const tablist = active.closest('[role="tablist"]');
        if (tablist && (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End')) {
          const tabs = [...tablist.querySelectorAll('[role="tab"]')];
          const curIdx = tabs.indexOf(active);
          if (curIdx !== -1 && tabs.length > 1) {
            event.preventDefault();
            let nextIdx = curIdx;
            if (event.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length;
            else if (event.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
            else if (event.key === 'Home') nextIdx = 0;
            else if (event.key === 'End') nextIdx = tabs.length - 1;
            const nextTab = tabs[nextIdx];
            if (nextTab) {
              nextTab.click();
              nextTab.focus();
            }
            return;
          }
        }
      }
      const inEditable = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
      if (inEditable || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '/') {
        event.preventDefault();
        if (activeView !== 'skills' && activeView !== 'subagents') {
          setTab('skills');
        }
        const searchId = activeView === 'subagents' ? 'subagent-search-input' : 'skill-search-input';
        const input = document.getElementById(searchId);
        if (input) input.focus();
      } else if (/^[1-5]$/.test(event.key)) {
        const target = ALLOWED[Number(event.key) - 1];
        if (target) setTab(target);
      }
    });

    initStickyNavObserver();
    setTab(activeView);

    function applySnapshot(data, forceRender = false) {
      if (!data || typeof data !== 'object') return;
      latestData = data;
      if (document.documentElement) {
        if (data.host && data.host !== 'antigravity') document.documentElement.dataset.host = String(data.host);
        else delete document.documentElement.dataset.host;
      }
      const freshRt = (!data.statusLine || data.statusLine === '[OMA] No active modes') ? getFreshRoutingHint(data) : null;
      document.getElementById('status-line').textContent = freshRt
        ? ('[OMA] Routed $' + freshRt.skills.join(', $') + ' (planning)')
        : (data.statusLine || '[OMA] No active modes');
      if (!forceRender && data.digest && data.digest === lastSnapshotDigest) {
        if (dirtyViews.has(activeView)) {
          const uiState = captureUiState();
          renderView(activeView, data, true);
          restoreUiState(uiState);
        }
        return;
      }
      lastSnapshotDigest = data.digest || '';
      const uiState = captureUiState();
      render(data);
      restoreUiState(uiState);
    }

    async function loadSnapshot(forceRender = false) {
      if (!forceRender && document.visibilityState === 'hidden') return;
      if (!forceRender && activeEventSource && activeEventSource.readyState === 1) return;
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
      try {
        const res = await hudFetch('/api/status?' + buildStreamQuery().toString(), {
          headers: token ? { 'X-Sidecar-Token': token } : {},
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) setSsePill('AUTH ERR', false);
          else setSsePill('ERR ' + res.status, false);
          return;
        }
        const snap = await res.json();
        if (activeEventSource && activeEventSource.readyState === 1) setSsePill('LIVE', true);
        else setSsePill('POLL', false);
        applySnapshot(snap, forceRender);
      } catch { /* fail open: transient status fetch failure or timeout */
        setSsePill('OFFLINE', false);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    window.navigateToWikiSlug = function(slug) {
      if (!slug) return;
      const drawerEl = document.getElementById('artifact-drawer');
      if (drawerEl && drawerEl.classList.contains('is-open')) {
        window.closeArtifactDrawer();
      }
      const nextSlug = String(slug);
      if (nextSlug !== selectedWikiSlug) pendingWikiDocTransition = true;
      selectedWikiSlug = nextSlug;
      wikiCategory = 'All';
      dirtyViews.add('wiki');
      setTab('wiki');
      if (latestData) {
        focusMindMapOnSlug(selectedWikiSlug);
      }
    };

    window.selectWikiSlug = function(slug) {
      const nextSlug = String(slug || '');
      if (nextSlug && nextSlug !== selectedWikiSlug) {
        pendingWikiDocTransition = true;
      }
      selectedWikiSlug = nextSlug;
      if (latestData && wikiCategory !== 'All') {
        const entry = (latestData.wiki?.entries || []).find((e) => e.slug === selectedWikiSlug);
        if (entry && entry.category && entry.category !== wikiCategory) {
          wikiCategory = 'All';
        }
      }
      syncUrlState();
      if (latestData) renderWikiContentOnly(latestData);
      focusMindMapOnSlug(selectedWikiSlug);
    };

    window.setWikiCategory = function(cat) {
      wikiCategory = String(cat || 'All');
      if (latestData) {
        const entries = latestData.wiki?.entries || [];
        const inCat = entries.filter((e) => wikiCategory === 'All' || e.category === wikiCategory);
        let switchedSlug = false;
        if (inCat.length && !inCat.some((e) => e.slug === selectedWikiSlug)) {
          selectedWikiSlug = inCat[0].slug;
          switchedSlug = true;
          pendingWikiDocTransition = true;
          syncUrlState();
        }
        renderWikiContentOnly(latestData);
        if (switchedSlug) focusMindMapOnSlug(selectedWikiSlug);
      }
    };

    window.setOverviewReviewTab = function(tab) {
      overviewReviewTab = tab === 'research' ? 'research' : 'reviews';
      if (latestData) {
        const st = captureUiState();
        renderOverview(latestData);
        restoreUiState(st);
      }
    };

    window.setSkillCategory = function(cat) {
      if (skillCategory !== cat) pendingSkillFilterAnim = true;
      skillCategory = cat;
      if (latestData) renderSkills(latestData);
    };

    window.onSkillSearchInput = function(val) {
      skillSearch = String(val || '');
      if (latestData) renderSkillsListOnly(latestData);
    };

    window.setSubagentLane = function(lane) {
      if (subagentLane !== lane) pendingSubagentFilterAnim = true;
      subagentLane = lane;
      if (latestData) renderSubagents(latestData);
    };

    window.onSubagentSearchInput = function(val) {
      subagentSearch = String(val || '');
      if (latestData) renderSubagentsListOnly(latestData);
    };

    window.onWorkspaceRootChange = function(nextRoot) {
      activeRoot = String(nextRoot || '').trim();
      activeScopeFilter = 'all';
      lastSnapshotDigest = '';
      syncUrlState();
      connectEventStream();
      loadSnapshot(true);
    };

    window.setScopeFilter = function(scopeVal) {
      activeScopeFilter = String(scopeVal || 'all');
      syncUrlState();
      if (latestData) renderOverview(latestData);
    };

    window.scrollToWikiHeading = function(rawIdx) {
      const idx = Number(rawIdx);
      if (!Number.isFinite(idx) || idx < 0) return;
      const headings = document.querySelectorAll('#wiki-doc-pane .md-h1, #wiki-doc-pane .md-h2, #wiki-doc-pane .md-h3');
      const target = headings[idx];
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }
    };

    function renderWikiSearchResults() {
      const el = document.getElementById('wiki-search-results');
      if (!el) return;
      const q = wikiQueryText.trim();
      if (!q) {
        el.innerHTML = '';
        return;
      }
      const list = Array.isArray(wikiSearchResults) ? wikiSearchResults : [];
      if (!list.length) {
        el.innerHTML = '<div class="muted fs-12 mb-sm">No wiki matches for query.</div>';
        return;
      }
      el.innerHTML = \`
        <div class="stack-sm mb-md">
          \${list.slice(0, 8).map((r) => \`
            <button type="button" class="wiki-page-item" data-wiki-slug="\${esc(r.slug)}" onclick="navigateToWikiSlug(this.dataset.wikiSlug)">
              <span class="flex-1-min0">
                <span class="fw-600 fs-12">\${highlightMatch(r.title || r.slug, q)}</span>
                \${r.snippet ? \`<span class="muted fs-12" style="display:block;">\${highlightMatch(r.snippet, q)}</span>\` : ''}
              </span>
              <span class="badge tabular">score \${esc(r.score)}</span>
            </button>\`).join('')}
        </div>\`;
    }

    window.onWikiQueryInput = function(val) {
      wikiQueryText = String(val || '');
      if (wikiSearchTimer) clearTimeout(wikiSearchTimer);
      const q = wikiQueryText.trim();
      if (!q) {
        wikiSearchResults = null;
        renderWikiSearchResults();
        return;
      }
      wikiSearchTimer = setTimeout(async () => {
        wikiSearchTimer = null;
        try {
          const sp = buildStreamQuery();
          sp.set('q', q);
          const res = await hudFetch('/api/wiki-search?' + sp.toString(), {
            headers: token ? { 'X-Sidecar-Token': token } : {},
          });
          if (!res.ok) return;
          const payload = await res.json();
          if (wikiQueryText.trim() === q) {
            wikiSearchResults = Array.isArray(payload.results) ? payload.results : [];
            renderWikiSearchResults();
          }
        } catch { /* fail open: ignore transient wiki search failure */ }
      }, 180);
    };

    function syncWorkspaceSwitcher(data) {
      const sel = document.getElementById('workspace-root-select');
      if (!sel) return;
      const wrap = document.getElementById('workspace-select-wrap') || sel;
      const roots = Array.isArray(data?.workspaces) ? data.workspaces : [];
      if (roots.length <= 1) {
        wrap.classList.add('hidden-pane');
        return;
      }
      const curRoot = activeRoot || data.activeRoot || data.workspace || roots[0];
      sel.innerHTML = roots.map((r) => {
        const label = formatWorkspaceName(r);
        return \`<option value="\${esc(r)}" \${r === curRoot ? 'selected' : ''}>\${esc(label)}</option>\`;
      }).join('');
      sel.title = curRoot;
      wrap.classList.remove('hidden-pane');
    }

    function renderHyperplanReviewRow(h) {
      return \`
        <div class="list-row-card">
          <div class="flex-1-min0">
            <div class="row-wrap mb-xs">
              <span class="badge badge-active">Hyperplan</span>
              <span class="badge tabular">SURVIVES: \${h.survives}</span>
              <span class="badge tabular">WEAKENED: \${h.weakened}</span>
              <span class="badge tabular">KILLED: \${h.killed}</span>
            </div>
            <div class="muted fs-12" title="\${esc(h.file)}"><code>\${esc(formatShortRelPath(h.file))}</code>\${h.updatedAt ? \` &middot; <span class="tabular">\${esc(formatShortTime(h.updatedAt))}</span>\` : ''}</div>
          </div>
          <button type="button" class="action-btn" data-file="\${esc(h.file)}" onclick="openMarkdownDrawer(this.dataset.file, 'Hyperplan Distillation', 'hyperplan')">Open Distillation</button>
        </div>\`;
    }

    function renderCodeReviewRow(c) {
      const recUpper = String(c.recommendation || '').trim().toUpperCase();
      const recCls = recUpper === 'APPROVE' || recUpper === 'PASS'
        ? 'badge badge-live'
        : (recUpper === 'REQUEST CHANGES' || recUpper === 'BLOCK'
          ? 'badge badge-danger'
          : (recUpper === 'COMMENT' || recUpper === 'WATCH' ? 'badge badge-warn' : 'badge'));
      return \`
        <div class="list-row-card">
          <div class="flex-1-min0">
            <div class="row-wrap mb-xs">
              <span class="\${recCls}">\${esc(c.recommendation)}</span>
              <span class="badge">Architect: \${esc(c.architectStatus)}</span>
              <span class="muted tabular fs-12">\${c.filesReviewed} file(s) &middot; \${c.totalIssues} issue(s)</span>
            </div>
            <div class="muted fs-12" title="\${esc(c.file)}"><code>\${esc(formatShortRelPath(c.file))}</code>\${c.updatedAt ? \` &middot; <span class="tabular">\${esc(formatShortTime(c.updatedAt))}</span>\` : ''}</div>
          </div>
          <button type="button" class="action-btn" data-file="\${esc(c.file)}" onclick="openMarkdownDrawer(this.dataset.file, 'Code Review Report', 'review')">Preview</button>
        </div>\`;
    }

    function renderOverview(data) {
      const scopes = Array.isArray(data.trackedScopes) && data.trackedScopes.length
        ? data.trackedScopes
        : [{ scope: '.', path: data.workspace }];
      if (activeScopeFilter !== 'all' && (scopes.length <= 1 || !scopes.some((sc) => sc.scope === activeScopeFilter))) {
        activeScopeFilter = 'all';
      }
      const matchesScope = (item) => !activeScopeFilter || activeScopeFilter === 'all' || ((item && item.scope) || '.') === activeScopeFilter;
      const allModes = Array.isArray(data.modes) ? data.modes : [];
      const filteredModes = allModes.filter(matchesScope);
      const { current: curMode, lastCompleted } = selectCurrentMode(filteredModes);
      const activeModeObj = curMode && !curMode.stale ? curMode : null;
      const controlState = resolveWorkspaceControlState(data, activeScopeFilter);

      let currentModeBodyHtml = '';
      if (curMode) {
        const statePill = curMode.paused
          ? '<span class="badge badge-warn">PAUSED</span>'
          : (curMode.awaitingConfirmation
              ? '<span class="badge badge-live">WAITING CONFIRMATION</span>'
              : (curMode.stale ? '<span class="badge">stale (&gt;6h)</span>' : '<span class="badge badge-live">active</span>'));
        const staleFixBtn = curMode.stale
          ? \`<button type="button" class="action-btn" onclick="runQuickCommand(this, '/cancel', 'active-chat')" title="Cancel stale mode in active chat">\${renderHudIcon('cancel', 13)}<span>Cancel Stale Mode</span></button>\`
          : '';
        const heroTone = curMode.paused ? 'mode-hero-paused' : (!curMode.stale ? 'mode-hero-live' : '');
        const heroIcon = curMode.paused ? 'pause' : (curMode.stale ? 'warn' : 'pulse');
        currentModeBodyHtml = \`
          <div class="mode-spotlight mode-hero \${heroTone}">
            <div class="row-wrap-sm min0">
              <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon(heroIcon, 13)}</span>
              <code class="fw-600 fs-13">\${esc(curMode.mode)}</code>
              <span class="badge \${curMode.paused ? 'badge-warn' : (!curMode.stale ? 'badge-active' : '')}">\${esc(curMode.phase)}</span>
              \${statePill}
              \${curMode.iteration != null ? \`<span class="muted tabular fs-12">#\${esc(curMode.iteration)}</span>\` : ''}
            </div>
            <div class="row-wrap-sm">
              \${staleFixBtn}
              <span class="badge" title="\${esc(curMode.scope && curMode.scope !== '.' ? curMode.scope : data.workspace)}">\${esc(formatScopeLabel(curMode.scope || '.'))}</span>
            </div>
          </div>\`;
      } else if (controlState === 'paused') {
        const pInfo = activeScopeFilter !== 'all'
          ? (data.pauseStatesByScope?.[activeScopeFilter] || data.pauseState)
          : data.pauseState;
        const pAt = pInfo?.pausedAt ? formatShortTime(pInfo.pausedAt) : '';
        currentModeBodyHtml = \`
          <div class="mode-spotlight mode-hero mode-hero-paused">
            <div class="row-wrap-sm min0">
              <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('pause', 13)}</span>
              <code class="fw-600 fs-13">workspace</code>
              <span class="badge badge-warn">PAUSED</span>
              <span class="muted fs-12">Execution paused via HUD — click Continue to resume\${pAt ? ' (' + esc(pAt) + ')' : ''}</span>
            </div>
          </div>\`;
      } else {
        const freshRouting = getFreshRoutingHint(data);
        currentModeBodyHtml = \`
          <div class="mode-spotlight mode-hero \${freshRouting ? 'mode-hero-live' : ''}">
            \${freshRouting ? \`
            <div class="row-wrap-sm min0">
              <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('spark', 13)}</span>
              <code class="fw-600 fs-13">\${esc(freshRouting.skills.map((s) => '$' + s).join(' '))}</code>
              <span class="badge badge-active">Planning / awaiting state write</span>
              <span class="muted fs-12">Hook routed; state writes after plan approval</span>
            </div>
            \` : \`
            <div class="row-wrap-sm min0">
              <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('overview', 13)}</span>
              <code class="fw-600 fs-13">solo</code>
              <span class="badge">default lane</span>
              <span class="muted fs-12">No active workflow mode</span>
            </div>
            \`}
            \${lastCompleted ? \`<span class="muted tabular fs-12" title="Most recent completed mode">Last: <code>\${esc(lastCompleted.mode)}</code> (\${esc(lastCompleted.phase)})</span>\` : ''}
          </div>
          <div class="launchpad-grid">
            <button type="button" class="launchpad-item launchpad-item-primary" onclick="runQuickCommand(this, '/autopilot', 'active-chat')" title="Launch end-to-end interview, plan, and goals">
              <div class="launchpad-item-head">
                <span class="launchpad-item-title">\${renderHudIcon('spark', 13)}<span>$autopilot</span></span>
                <span class="launchpad-item-cue" aria-hidden="true">&rarr;</span>
              </div>
              <div class="launchpad-item-desc">End-to-end interview, plan &amp; goals</div>
            </button>
            <button type="button" class="launchpad-item" onclick="runQuickCommand(this, '/deep-interview', 'active-chat')" title="Start Socratic interview to clarify vague scope">
              <div class="launchpad-item-head">
                <span class="launchpad-item-title">\${renderHudIcon('search', 13)}<span>$deep-interview</span></span>
                <span class="launchpad-item-cue" aria-hidden="true">&rarr;</span>
              </div>
              <div class="launchpad-item-desc">Clarify vague scope before planning</div>
            </button>
            <button type="button" class="launchpad-item" onclick="runQuickCommand(this, '/ralplan --light', 'active-chat')" title="Create a fast structured implementation plan">
              <div class="launchpad-item-head">
                <span class="launchpad-item-title">\${renderHudIcon('layers', 13)}<span>$ralplan --light</span></span>
                <span class="launchpad-item-cue" aria-hidden="true">&rarr;</span>
              </div>
              <div class="launchpad-item-desc">Fast structured implementation plan</div>
            </button>
            <button type="button" class="launchpad-item" onclick="runQuickCommand(this, '/analyze', 'active-chat')" title="Run a read-only repository investigation">
              <div class="launchpad-item-head">
                <span class="launchpad-item-title">\${renderHudIcon('activity', 13)}<span>$analyze</span></span>
                <span class="launchpad-item-cue" aria-hidden="true">&rarr;</span>
              </div>
              <div class="launchpad-item-desc">Read-only repository investigation</div>
            </button>
          </div>\`;
      }

      const cancelControlHtml = pendingCancelConfirm
        ? \`<button type="button" class="action-btn action-btn-danger" data-cancel-mode="\${esc(activeModeObj ? activeModeObj.mode : '')}" onclick="confirmCancelMode(this, this.dataset.cancelMode)">\${renderHudIcon('cancel', 13)}<span>Confirm /cancel\${activeModeObj ? ' ' + esc(activeModeObj.mode) : ''}</span></button>
           <button type="button" class="action-btn" onclick="abortCancelMode()">Abort</button>\`
        : \`<button type="button" class="action-btn" onclick="armCancelMode()">\${renderHudIcon('cancel', 13)}<span>Cancel Mode</span></button>\`;

      const primaryControlHtml = controlState === 'running'
        ? \`<button type="button" class="action-btn action-btn-warn" onclick="toggleWorkflowPause(this, 'pause')" title="Safely pause ongoing workflow or skill execution">\${renderHudIcon('pause', 13)}<span>Pause</span></button>\`
        : (controlState === 'paused'
            ? \`<button type="button" class="action-btn action-btn-primary" onclick="toggleWorkflowPause(this, 'resume')" title="Resume paused workflow or skill execution">\${renderHudIcon('play', 13)}<span>Continue</span></button>\`
            : \`<button type="button" class="action-btn action-btn-primary" onclick="runQuickCommand(this, 'continue', 'active-chat')">\${renderHudIcon('play', 13)}<span>Continue</span></button>\`);

      const quickActionsHtml = \`
        <div class="cmd-actions section-divider-top">
          \${primaryControlHtml}
          \${cancelControlHtml}
          <button type="button" class="action-btn" onclick="runQuickCommand(this, '/hud --handoff', 'active-chat')" title="Create session handoff artifact">\${renderHudIcon('handoff', 13)}<span>Handoff</span></button>
          <button type="button" class="action-btn" onclick="runQuickCommand(this, '/doctor', 'active-chat')" title="Run /doctor diagnostics in active chat">\${renderHudIcon('doctor', 13)}<span>Doctor</span></button>
        </div>\`;

      const qgRows = (data.qualityGates || []).map((g) => \`<li><code>\${esc(g.stage)}</code> &rarr; <code>\${esc(g.skill)}</code> (\${esc(g.mode)}, \${esc(g.model)})</li>\`).join('');

      let ugHtml = '';
      if (data.ultragoal && matchesScope(data.ultragoal)) {
        const ug = data.ultragoal;
        const ugScope = ug.scope && ug.scope !== '.' ? \` <span class="badge badge-active" title="\${esc(ug.scope)}">\${esc(formatScopeLabel(ug.scope))}</span>\` : '';
        const pct = ug.counts.total > 0 ? Math.round((ug.counts.complete / ug.counts.total) * 100) : 0;
        const goalRows = (ug.goals || []).map((g) => \`
          <tr>
            <td class="col-id"><code>\${esc(g.id)}</code></td>
            <td class="col-main">
              <div>\${esc(g.title)}</div>
              <div class="muted tabular fs-12 mt-xxs">Rigor: <code>\${esc(g.rigor)}</code> &middot; Retries: \${g.productFailures}/3</div>
            </td>
            <td class="col-status">
              <div class="status-cell-actions">
                <span class="badge \${g.status === 'in_progress' ? 'badge-active' : (g.status === 'complete' || g.status === 'completed' ? 'badge-live' : '')}">\${esc(g.status)}</span>
                \${g.evidencePath ? \`<button type="button" class="badge pointer" data-file="\${esc(g.evidencePath)}" data-gid="\${esc(g.id)}" onclick="openJsonReceiptDrawer(this.dataset.file, 'Evidence: ' + this.dataset.gid, 'evidence')" title="Preview goal verification receipt">Receipt</button>\` : ''}
              </div>
            </td>
          </tr>\`).join('');
        const ledgerList = (Array.isArray(ug.recentLedger) ? ug.recentLedger : []).slice(0, 5);
        const ledgerRows = ledgerList.map((entry) => {
          const ts = entry.at || entry.ts || '';
          const gid = entry.goal_id || entry.goal || 'ALL';
          const act = entry.event || entry.action || entry.status || 'event';
          const note = entry.note || entry.summary || entry.verdict || entry.evidence || '';
          const actCls = /complete|pass|done/i.test(act) ? 'badge badge-live' : 'badge badge-active';
          return \`
            <div class="ledger-item">
              <div class="ledger-item-head">
                <div class="row-wrap-sm min0">
                  <code>\${esc(gid)}</code>
                  <span class="\${actCls}">\${esc(act)}</span>
                </div>
                \${ts ? \`<span class="muted tabular fs-12" title="\${esc(ts)}">\${esc(formatShortTime(ts))}</span>\` : ''}
              </div>
              \${note ? \`<div class="ledger-item-note">\${esc(note)}</div>\` : ''}
            </div>\`;
        }).join('');
        const ledgerHtml = ledgerList.length ? \`
          <details class="hud-details" data-hud-key="ug-ledger">
            <summary class="tabular"><span class="summary-label">Recent Ledger Events (\${ledgerList.length})</span></summary>
            <div class="ledger-list">\${ledgerRows}</div>
          </details>\` : '';
        const ugDocsHtml = (ug.briefPath || ug.notepadPath) ? \`
          <div class="row-wrap mt-sm mb-sm">
            \${ug.briefPath ? \`<button type="button" class="action-btn" data-file="\${esc(ug.briefPath)}" onclick="openMarkdownDrawer(this.dataset.file, 'Ultragoal Brief', 'ultragoal')">Open Brief</button>\` : ''}
            \${ug.notepadPath ? \`<button type="button" class="action-btn" data-file="\${esc(ug.notepadPath)}" onclick="openMarkdownDrawer(this.dataset.file, 'Ultragoal Notepad', 'ultragoal')">Open Notepad</button>\` : ''}
          </div>\` : '';
        ugHtml = \`
          <div class="card">
            <div class="gauge-header-row mb-md">
              \${renderRadialGaugeSvg(pct, 'Goals', ug.counts.complete + '/' + ug.counts.total, pct >= 100 ? 'ok' : 'primary', 64)}
              <div class="flex-1-160 min0">
                <div class="ug-objective-title" title="Ultragoal: \${esc(ug.objective || 'Active Plan')}">Ultragoal: \${esc(ug.objective || 'Active Plan')}\${ugScope}</div>
                \${ugDocsHtml}
              </div>
            </div>
            <div class="table-wrap"><table class="hud-table"><thead><tr><th class="col-id">ID</th><th class="col-main">Goal</th><th class="col-status">Status</th></tr></thead><tbody>\${goalRows}</tbody></table></div>
            \${ledgerHtml}
          </div>\`;
      }

      let ivHtml = '';
      if (data.interview && matchesScope(data.interview)) {
        const iv = data.interview;
        const ivScope = iv.scope && iv.scope !== '.' ? \` <span class="badge badge-active" title="\${esc(iv.scope)}">\${esc(formatScopeLabel(iv.scope))}</span>\` : '';
        const ambPct = Math.round((iv.currentAmbiguity || 0) * 100);
        const threshPct = Math.round((iv.threshold || 0.2) * 100);
        const dimEntries = Object.entries(iv.dimensions || {});
        const dimsHtml = dimEntries.length ? \`
          <div class="stack-sm mt-md">
            \${dimEntries.map(([dimKey, rawVal]) => {
              const num = Number(rawVal);
              const pctVal = Number.isFinite(num) ? (num <= 1 ? Math.round(num * 100) : Math.round(num)) : 0;
              return \`
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;"><span class="muted">\${esc(dimKey)}</span><span class="tabular">\${pctVal}%</span></div>
                  <div class="bar-track bar-track-thin"><div class="bar-fill" style="--bar-scale:\${(Math.max(0, Math.min(100, pctVal)) / 100).toFixed(4)};"></div></div>
                </div>\`;
            }).join('')}
          </div>\` : '';
        const roundsList = Array.isArray(iv.rounds) ? iv.rounds : [];
        const roundsHtml = roundsList.length ? \`
          <details class="hud-details" data-hud-key="iv-rounds">
            <summary class="tabular"><span class="summary-label">Interview Rounds (\${roundsList.length})</span></summary>
            \${roundsList.map((r) => \`
              <div class="health-item">
                <div style="display:flex;justify-content:space-between;gap:4px;flex-wrap:wrap;font-size:12px;">
                  <strong>Round \${esc(r.round)}: \${esc(r.target)}</strong>
                  <span class="badge tabular">\${esc(r.label)}\${r.ambiguity !== null ? ' &middot; ' + Math.round(r.ambiguity * 100) + '%' : ''}</span>
                </div>
                \${r.question ? \`<div class="muted fs-12 mt-xxs">Q: \${esc(r.question)}</div>\` : ''}
                \${r.answer ? \`<div class="fs-12 mt-xxs">A: \${esc(r.answer)}</div>\` : ''}
              </div>\`).join('')}
          </details>\` : '';
        const specBtn = iv.specFile
          ? \`<button type="button" class="action-btn action-btn-primary" data-file="\${esc(iv.specFile)}" onclick="openMarkdownDrawer(this.dataset.file, 'Deep Interview Spec', 'spec')">Open Spec</button>\`
          : '';
        ivHtml = \`
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <div class="gauge-header-row">
                \${renderRadialGaugeSvg(100 - ambPct, 'Clarity', 'Amb ' + ambPct + '%', ambPct <= threshPct ? 'ok' : 'primary', 64)}
                <div class="flex-1-160 min0">
                  <div class="fw-600 wrap-anywhere">Deep Interview: <code>\${esc(iv.slug || 'session')}</code>\${ivScope}</div>
                  <div class="muted tabular fs-12 mt-xxs">Profile: <code>\${esc(iv.profile)}</code> &middot; Ambiguity: \${ambPct}% (&le; \${threshPct}%)</div>
                </div>
              </div>
              \${specBtn}
            </div>
            <div class="row-wrap-sm mt-md">
              <span class="badge \${iv.readinessGates?.nonGoals ? 'badge-live' : ''}">Non-goals: \${iv.readinessGates?.nonGoals ? 'PASS' : 'PENDING'}</span>
              <span class="badge \${iv.readinessGates?.decisionBoundaries ? 'badge-live' : ''}">Decision Boundaries: \${iv.readinessGates?.decisionBoundaries ? 'PASS' : 'PENDING'}</span>
              <span class="badge \${iv.readinessGates?.pressurePass ? 'badge-live' : ''}">Pressure Pass: \${iv.readinessGates?.pressurePass ? 'PASS' : 'PENDING'}</span>
              <span class="badge \${iv.readinessGates?.closureAudit ? 'badge-live' : ''}">Closure Audit: \${iv.readinessGates?.closureAudit ? 'PASS' : 'PENDING'}</span>
            </div>
            \${dimsHtml}
            \${roundsHtml}
          </div>\`;
      }

      let teamHtml = '';
      const filteredTeams = Array.isArray(data.teams) ? data.teams.filter(matchesScope) : [];
      if (filteredTeams.length) {
        teamHtml = filteredTeams.map((t) => {
          const tScope = t.scope && t.scope !== '.' ? \` <span class="badge badge-active" title="\${esc(t.scope)}">\${esc(formatScopeLabel(t.scope))}</span>\` : '';
          const waves = buildTaskDagWaves(t.tasks || []);
          const wavesHtml = waves.length ? \`
            <div class="dag-waves" aria-label="Task execution waves">
              \${waves.map((wave, wIdx) => \`
                <div class="dag-wave-col">
                  <div class="dag-wave-title tabular">\${wave[0]?._cycle ? 'Cycle Overflow' : 'Wave ' + (wIdx + 1)} (\${wave.length})</div>
                  \${wave.map((task) => \`
                    <div class="dag-node">
                      <div class="row-between-sm">
                        <code>\${esc(task.id)}</code>
                        <span class="badge \${task.status === 'in_progress' ? 'badge-active' : (task.status === 'completed' || task.status === 'complete' ? 'badge-live' : '')}">\${esc(task.status)}</span>
                      </div>
                      <div class="muted fs-12 mt-xxs wrap-anywhere">\${esc(task.title)}</div>
                      \${task.evidencePath ? \`<button type="button" class="badge mt-xs" data-file="\${esc(task.evidencePath)}" data-tid="\${esc(task.id)}" onclick="openJsonReceiptDrawer(this.dataset.file, 'Task Evidence: ' + this.dataset.tid, 'evidence')">Evidence JSON</button>\` : ''}
                    </div>\`).join('')}
                </div>\`).join('')}
            </div>\` : '';
          const rows = (t.tasks || []).map((task) => \`
            <tr>
              <td class="col-id"><code>\${esc(task.id)}</code></td>
              <td class="col-main">
                <div>\${esc(task.title)}</div>
                <div class="muted fs-12 mt-xxs">Role: <code>\${esc(task.role)}</code> &middot; Evidence: \${task.requiresCodeChange ? (task.hasEvidence ? 'verified' : 'pending') : 'n/a'}</div>
              </td>
              <td class="col-status">
                <div class="status-cell-actions">
                  <span class="badge \${task.status === 'in_progress' ? 'badge-active' : ''}">\${esc(task.status)}</span>
                  \${task.evidencePath ? \`<button type="button" class="badge pointer" data-file="\${esc(task.evidencePath)}" data-tid="\${esc(task.id)}" onclick="openJsonReceiptDrawer(this.dataset.file, 'Task Evidence: ' + this.dataset.tid, 'evidence')" title="Preview task verification receipt">Receipt</button>\` : ''}
                </div>
              </td>
            </tr>\`).join('');
          return \`
            <div class="card">
              <div class="section-heading-row fw-600 mb-xs min0 wrap-anywhere"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('subagents', 13)}</span><span>Team Board: <code>\${esc(t.team)}</code>\${tScope}</span></div>
              <div class="muted mb-sm min0 wrap-anywhere">\${esc(t.objective)}</div>
              \${wavesHtml}
              <div class="table-wrap"><table class="hud-table"><thead><tr><th class="col-id">ID</th><th class="col-main">Task</th><th class="col-status">Status</th></tr></thead><tbody>\${rows}</tbody></table></div>
            </div>\`;
        }).join('');
      }

      const sortNewest = (arr) => [...arr].sort((a, b) => {
        const diff = (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
        return diff !== 0 ? diff : String(b.file || '').localeCompare(String(a.file || ''));
      });

      const rpRaw = data.reviews?.ralplan;
      const rp = rpRaw && matchesScope(rpRaw) ? rpRaw : null;
      const hpList = (data.reviews?.hyperplan || []).filter(matchesScope);
      const crList = (data.reviews?.codeReviews || []).filter(matchesScope);
      const resList = sortNewest((data.research || []).filter(matchesScope));
      const combinedReviews = sortNewest([
        ...hpList.map((h) => ({ ...h, _revKind: 'hyperplan' })),
        ...crList.map((c) => ({ ...c, _revKind: 'codeReview' })),
      ]);
      const recentReviews = combinedReviews.slice(0, 5);
      const recentResearches = resList.slice(0, 5);

      const art = data.artifacts || { plans: [], specs: [], handoffs: [], ideas: [], asks: [] };
      const artGroups = sortNewest([
        ...(art.plans || []).filter(matchesScope).map((x) => ({ ...x, kind: 'plan' })),
        ...(art.specs || []).filter(matchesScope).map((x) => ({ ...x, kind: 'spec' })),
        ...(art.handoffs || []).filter(matchesScope).map((x) => ({ ...x, kind: 'handoff' })),
        ...(art.ideas || []).filter(matchesScope).map((x) => ({ ...x, kind: 'idea' })),
        ...(art.asks || []).filter(matchesScope).map((x) => ({ ...x, kind: 'ask' })),
      ]);
      const recentArtifacts = artGroups.slice(0, 10);

      const rpReviewFiles = rp
        ? (Array.isArray(rp.reviewArtifacts)
            ? rp.reviewArtifacts
            : (Array.isArray(rp.planningArtifacts)
                ? rp.planningArtifacts.filter((p) => /(?:^|[/])(?:ralplan-(?:review|receipt)-|hyperplan-distillation-)[^/]+$/i.test(String(p || '')))
                : []))
        : [];
      const rpArtsHtml = rpReviewFiles.length
        ? rpReviewFiles.map((filePath) => {
            const shortRel = formatShortRelPath(filePath);
            const fileBase = String(filePath || '').split('/').pop() || shortRel;
            const btnText = /\.json$/i.test(fileBase) ? 'Receipt' : 'Consensus Review';
            return \`<button type="button" class="badge pointer" data-file="\${esc(filePath)}" data-label="\${esc(fileBase)}" data-kind="ralplan" title="\${esc(shortRel)}" onclick="openArtifactEntry(this)">\${esc(btnText)}</button>\`;
          }).join('')
        : '';
      const rpLine = rp ? \`
        <div class="health-item mt-0 mb-sm row-wrap-sm">
          <span class="badge badge-active tabular">Ralplan Iter \${esc(rp.iteration)}</span>
          <span class="badge">Architect: \${esc(rp.architectVerdict)}</span>
          <span class="badge">Critic: \${esc(rp.criticVerdict)}</span>
          <span class="badge \${rp.consensusComplete ? 'badge-live' : ''}">Consensus: \${rp.consensusComplete ? 'COMPLETE' : 'PENDING'}</span>
          \${rpArtsHtml}
        </div>\` : '';

      let revResHtml = '';
      if (combinedReviews.length || resList.length) {
        const activeRevTab = overviewReviewTab || ((recentReviews.length === 0 && recentResearches.length > 0) ? 'research' : 'reviews');
        const reviewRowsHtml = recentReviews.map((item) => item._revKind === 'hyperplan' ? renderHyperplanReviewRow(item) : renderCodeReviewRow(item)).join('');
        const researchRowsHtml = recentResearches.map((r) => \`
          <div class="list-row-card">
            <div class="flex-1-min0">
              <div class="row-wrap mb-xs">
                <span class="badge badge-active tabular">\${r.compositeScore !== null ? 'Score ' + r.compositeScore + '/100' : 'Research'}</span>
                \${r.evalIntegrityVerdict ? \`<span class="badge \${r.evalIntegrityVerdict === 'PASS' ? 'badge-live' : ''}">Eval: \${esc(r.evalIntegrityVerdict)}</span>\` : ''}
                <span class="badge">\${esc(r.lens)}</span>
              </div>
              <div class="fw-600 wrap-anywhere">\${esc(r.title)}</div>
              <div class="muted tabular fs-12 mt-xxs">Claims &middot; V:\${r.claims.verified} &middot; D:\${r.claims.derived} &middot; A:\${r.claims.assumed}</div>
            </div>
            <button type="button" class="action-btn" data-file="\${esc(r.file)}" data-title="\${esc(r.title)}" onclick="openMarkdownDrawer(this.dataset.file, this.dataset.title, 'research')">Open Report</button>
          </div>\`).join('');

        const reviewsPaneHtml = reviewRowsHtml
          || '<div class="muted fs-12">No recent reviews recorded yet.</div>';
        const researchPaneHtml = researchRowsHtml
          || '<div class="muted fs-12">No deep research reports recorded yet.</div>';

        revResHtml = \`
          <div class="card">
            <div class="row-between mb-md">
              <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('shield', 13)}</span><span>Recent Reviews &amp; Deep Research</span></div>
              <div class="tab-bar mb-0" data-sliding-tabs="ov-rev" role="tablist" aria-label="Reviews and research tabs">
                <button type="button" class="tab-btn \${activeRevTab === 'reviews' ? 'active' : ''}" role="tab" aria-selected="\${activeRevTab === 'reviews' ? 'true' : 'false'}" tabindex="\${activeRevTab === 'reviews' ? '0' : '-1'}" onclick="setOverviewReviewTab('reviews')">Reviews <span class="tabular muted">(\${recentReviews.length})</span></button>
                <button type="button" class="tab-btn \${activeRevTab === 'research' ? 'active' : ''}" role="tab" aria-selected="\${activeRevTab === 'research' ? 'true' : 'false'}" tabindex="\${activeRevTab === 'research' ? '0' : '-1'}" onclick="setOverviewReviewTab('research')">Research <span class="tabular muted">(\${recentResearches.length})</span></button>
              </div>
            </div>
            \${activeRevTab === 'research' ? researchPaneHtml : reviewsPaneHtml}
          </div>\`;
      }

      const artifactsCardHtml = (recentArtifacts.length || rp) ? \`
        <div class="card">
          <details class="hud-details card-details" data-hud-key="ov-artifacts">
            <summary class="tabular">
              <span class="summary-label">Plans, Specs, Handoffs &amp; Artifacts</span>
              <span class="badge tabular">\${recentArtifacts.length}\${artGroups.length > 10 ? ' / ' + artGroups.length : ''}</span>
            </summary>
            <div class="mt-md">
              \${rpLine}
              \${recentArtifacts.map((item) => \`
                <div class="artifact-row">
                  <div class="flex-1-min0">
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:3px;">
                      <span class="badge">\${esc(item.kind)}</span>
                      <strong style="overflow-wrap:anywhere;">\${esc(item.title)}</strong>
                    </div>
                    <div class="muted fs-12" title="\${esc(item.file)}"><code>\${esc(formatShortRelPath(item.file))}</code>\${item.updatedAt ? \` &middot; <span class="tabular">\${esc(formatShortTime(item.updatedAt))}</span>\` : ''}</div>
                  </div>
                  <button type="button" class="action-btn" data-file="\${esc(item.file)}" data-title="\${esc(item.title)}" data-kind="\${esc(item.kind)}" onclick="openMarkdownDrawer(this.dataset.file, this.dataset.title, this.dataset.kind)">Open</button>
                </div>\`).join('')}
            </div>
          </details>
        </div>\` : '';

      const perfList = (data.benchmarks?.performanceGoals || []).filter(matchesScope);
      const autoList = (data.benchmarks?.autoresearch || []).filter(matchesScope);
      let benchHtml = '';
      if (perfList.length || autoList.length) {
        const perfRows = perfList.map((p) => {
          const cps = Array.isArray(p.checkpoints) ? p.checkpoints : [];
          const fmtVal = (v) => (v && typeof v === 'object') ? JSON.stringify(v) : String(v ?? '');
          const deltaBadge = (p.baseline !== null && p.baseline !== undefined) || (p.lastValidation !== null && p.lastValidation !== undefined)
            ? \`<span class="badge tabular">\${esc(fmtVal(p.baseline ?? 'n/a'))} &rarr; \${esc(fmtVal(p.lastValidation ?? 'pending'))}</span>\`
            : '';
          const cpDetails = cps.length ? \`
            <details class="hud-details" data-hud-key="perf-\${esc(p.slug)}">
              <summary class="tabular">Checkpoints (\${cps.length})</summary>
              \${cps.map((cp) => \`
                <div class="health-item fs-12">
                  <div class="row-between-sm">
                    <span class="badge">\${esc(cp.status)}</span>
                    <span class="muted tabular">\${esc(cp.at)}</span>
                  </div>
                  \${cp.patch ? \`<div class="mt-xxs">Patch: <code>\${esc(cp.patch)}</code></div>\` : ''}
                  \${cp.evidence ? \`<div class="muted mt-xxs">Evidence: \${esc(cp.evidence)}</div>\` : ''}
                </div>\`).join('')}
            </details>\` : '';
          return \`
            <div class="health-item">
              <div class="row-between-sm">
                <div class="flex-1-min0"><span class="badge \${p.status === 'active' ? 'badge-active' : ''}">Perf: \${esc(p.slug)}</span>\${p.evalIntegrityVerdict ? \` <span class="badge">Eval: \${esc(p.evalIntegrityVerdict)}</span>\` : ''} \${deltaBadge} <span class="muted tabular">\${esc(p.objective)} (Checkpoints: \${cps.length})</span></div>
                \${p.summaryPath ? \`<button type="button" class="action-btn" data-file="\${esc(p.summaryPath)}" data-slug="\${esc(p.slug)}" onclick="openMarkdownDrawer(this.dataset.file, 'Perf Summary: ' + this.dataset.slug, 'performance')">Open Summary</button>\` : ''}
              </div>
              \${cpDetails}
            </div>\`;
        }).join('');
        const autoRows = autoList.map((a) => \`
          <div class="health-item row-between-sm">
            <div><span class="badge \${a.passed ? 'badge-active' : ''}">Autoresearch: \${esc(a.slug)}</span> <span class="badge">\${esc(a.status)}</span>\${a.evalIntegrityVerdict ? \` <span class="badge">Eval: \${esc(a.evalIntegrityVerdict)}</span>\` : ''} <span class="muted tabular">(V:\${a.claims?.verified || 0} D:\${a.claims?.derived || 0} A:\${a.claims?.assumed || 0})</span></div>
            \${a.reportFile ? \`<button type="button" class="action-btn" data-file="\${esc(a.reportFile)}" data-slug="\${esc(a.slug)}" onclick="openMarkdownDrawer(this.dataset.file, 'Autoresearch: ' + this.dataset.slug, 'autoresearch')">Open Report</button>\` : ''}
          </div>\`).join('');
        benchHtml = \`
          <div class="card">
            <div class="fw-600 mb-sm">Benchmarks &amp; Autoresearch</div>
            \${perfRows}
            \${autoRows}
          </div>\`;
      }

      const vrList = (data.visualRalph || []).filter(matchesScope);
      const loftList = (data.loft || []).filter(matchesScope);
      let vrLoftHtml = '';
      if (vrList.length || loftList.length) {
        const vrRows = vrList.map((v) => \`
          <div class="health-item row-between-sm">
            <div><span class="badge badge-active">Visual Ralph: \${esc(v.slug)}</span>\${v.verdict ? \` <span class="badge tabular">\${esc(v.verdict.verdict)} (\${esc(v.verdict.score)})</span>\` : ''} <span class="muted tabular">(\${(v.images || []).length} image(s))</span></div>
            <button type="button" class="action-btn action-btn-primary" data-slug="\${esc(v.slug)}" data-scope="\${esc(v.scope || '.')}" onclick="openVisualRalphDrawer(this.dataset.slug, this.dataset.scope)">Compare</button>
          </div>\`).join('');
        const loftRows = loftList.map((l) => \`
          <div class="health-item row-between-sm">
            <div>
              <span class="badge">Loft (\${esc(l.kind)})</span>
              <strong>\${esc(l.title)}</strong>
              \${(l.variants || []).length ? \`<span class="badge tabular">\${l.variants.length} variant(s)</span>\` : ''}
              <div class="muted fs-12"><code>\${esc(l.relPath)}</code></div>
            </div>
            <button type="button" class="action-btn action-btn-primary" data-slug="\${esc(l.slug)}" data-scope="\${esc(l.scope || '.')}" onclick="openLoftDrawer(this.dataset.slug, this.dataset.scope)">Open Sandbox</button>
          </div>\`).join('');
        vrLoftHtml = \`
          <div class="card">
            <div class="fw-600 mb-sm">Visual Ralph &amp; Loft Prototypes</div>
            \${vrRows}
            \${loftRows}
          </div>\`;
      }

      const ch = data.codeHealth || { reused: [], created: [], reusedCount: 0, newCount: 0, reusePct: null, openCallers: [], debtTotal: 0, noTriggerCount: 0, debtItems: [], verificationFreshness: 'none', lastVerifyCmd: '', lastEditedTarget: '' };
      const vfStatus = String(ch.verificationFreshness || 'none');
      const vfBadgeCls = vfStatus === 'pass' ? 'badge badge-live' : (vfStatus === 'fail' ? 'badge badge-danger' : 'badge');
      const vfDetail = vfStatus === 'stale' && ch.lastEditedTarget
        ? \`Edited after pass: \${ch.lastEditedTarget}\`
        : (ch.lastVerifyCmd ? \`Last verify: \${ch.lastVerifyCmd}\` : 'No verification run in transcript tail');
      const reusedSyms = Array.isArray(ch.reused) ? ch.reused : [];
      const createdSyms = Array.isArray(ch.created) ? ch.created : [];
      const hasDiffActivity = ch.reusedCount > 0 || ch.newCount > 0;
      const reuseVal = !hasDiffActivity
        ? 'Clean working tree'
        : (ch.reusePct !== null ? \`\${ch.reusePct}% reused\` : \`\${ch.reusedCount} reused &middot; \${ch.newCount} new\`);
      const reuseSub = !hasDiffActivity
        ? 'No uncommitted symbol changes'
        : \`\${ch.reusedCount} existing &middot; \${ch.newCount} new in git diff\`;
      const openCallersCount = (ch.openCallers || []).length;
      const openCallersVal = openCallersCount ? \`&#9888; \${openCallersCount} broken\` : '0 broken callers';
      const openCallersSub = openCallersCount ? 'Calls to removed functions' : 'No calls to deleted functions';
      const debtVal = \`\${ch.debtTotal} tracked\`;
      const debtSub = ch.debtTotal === 0
        ? 'No shortcut: comments'
        : (ch.noTriggerCount ? \`\${ch.noTriggerCount} missing upgrade condition\` : 'All have upgrade conditions');
      const fg = ch.floorGuard || { ok: true, exitCode: 0, deletedTests: 0, removedAssertions: 0, untrackedBlockers: 0, suppressions: 0, emptyCatches: 0, protectedBlocksModified: 0, total: 0 };
      const fgParts = [];
      if (fg.deletedTests) fgParts.push(\`\${fg.deletedTests} deleted test\${fg.deletedTests === 1 ? '' : 's'}\`);
      if (fg.removedAssertions) fgParts.push(\`\${fg.removedAssertions} removed assertion\${fg.removedAssertions === 1 ? '' : 's'}\`);
      if (fg.suppressions) fgParts.push(\`\${fg.suppressions} suppression\${fg.suppressions === 1 ? '' : 's'}\`);
      if (fg.emptyCatches) fgParts.push(\`\${fg.emptyCatches} empty catch\${fg.emptyCatches === 1 ? '' : 'es'}\`);
      if (fg.protectedBlocksModified) fgParts.push(\`\${fg.protectedBlocksModified} protected block\${fg.protectedBlocksModified === 1 ? '' : 's'}\`);
      if (fg.untrackedBlockers) fgParts.push(\`\${fg.untrackedBlockers} untracked\`);
      const floorGuardVal = fg.total > 0
        ? \`&#9888; \${fg.total} floor issue(s)\`
        : 'Clean';
      let floorGuardSub = '0 test deletions, suppressions, or empty catches';
      if (fg.total > 0) {
        floorGuardSub = fgParts.length ? fgParts.join(' &middot; ') : 'Anti-tampering floor violation in git diff';
      } else if (fg.exitCode === 2) {
        floorGuardSub = 'No git HEAD baseline';
      }

      const fmtSymList = (arr) => {
        const shown = arr.slice(0, 6).map((s) => \`<code>\${esc(s)}</code>\`).join(', ');
        return arr.length > 6 ? \`\${shown} <span class="muted">(+\${arr.length - 6} more)</span>\` : shown;
      };
      const diffBreakdownHtml = hasDiffActivity ? \`
        <div class="health-item fs-12 mb-sm">
          \${reusedSyms.length ? \`<div><span class="muted">Reused in diff:</span> \${fmtSymList(reusedSyms)}</div>\` : ''}
          \${createdSyms.length ? \`<div class="\${reusedSyms.length ? 'mt-xxs' : ''}"><span class="muted">New in diff:</span> \${fmtSymList(createdSyms)}</div>\` : ''}
        </div>\` : '';

      const openCallersHtml = openCallersCount ? \`
        <div class="health-section-title">Orphaned Call Sites (Removed in Diff, Still Called)</div>
        \${(ch.openCallers || []).map((oc) => \`
          <div class="health-item">
            <div class="row-between">
              <code>\${esc(oc.symbol)}()</code>
              <span class="badge badge-active">\${esc(oc.file)}:\${esc(oc.line)}</span>
            </div>
            \${oc.snippet ? \`<div class="muted fs-12 mt-xs"><code>\${esc(oc.snippet)}</code></div>\` : ''}
          </div>\`).join('')}\` : '';

      const debtItemsHtml = (ch.debtItems || []).length ? \`
        <div class="health-section-title">Documented Shortcuts (<code>shortcut:</code> &amp; <code>ceiling:</code> comments)</div>
        \${(ch.debtItems || []).map((it) => \`
          <div class="health-item">
            <div class="row-between mb-xs">
              <code>\${esc(it.file)}:\${esc(it.line)}</code>
              <div class="row-wrap-sm">
                <span class="badge">\${esc(it.marker || 'shortcut')}</span>
                \${it.noTrigger ? '<span class="badge">missing upgrade condition</span>' : ''}
              </div>
            </div>
            <div class="fs-12"><span class="muted">Known limit:</span> \${esc(it.ceiling)}</div>
            <div class="fs-12 mt-xxs"><span class="muted">Upgrade when:</span> \${it.upgrade ? esc(it.upgrade) : '<span class="muted">Not specified (add comma + upgrade condition)</span>'}</div>
          </div>\`).join('')}\` : '<div class="muted fs-12 mt-xs">No <code>shortcut:</code> or <code>ceiling:</code> comments recorded in workspace.</div>';

      const codeHealthHtml = \`
        <div class="card">
          <div class="mb-sm">
            <div class="row-between">
              <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('activity', 13)}</span><span>Code Health &amp; Technical Debt</span></div>
              <div class="row-wrap-sm">
                \${fg.total > 0 ? \`<button type="button" class="action-btn" onclick="runQuickCommand(this, '/doctor', 'active-chat')" title="Inspect and resolve floor-guard findings">Fix with /doctor</button>\` : ''}
                <span class="\${vfBadgeCls}" title="\${esc(vfDetail)}">Verification: \${esc(vfStatus.toUpperCase())}</span>
              </div>
            </div>
            <div class="muted fs-12 mt-xxs">Uncommitted git diff symbol reuse, orphaned call sites, floor-guard anti-tampering, verification freshness, and documented code shortcuts</div>
          </div>
          <div class="health-grid">
            <div class="health-stat">
              <div class="health-stat-label">Diff Function Reuse</div>
              <div class="health-stat-val">\${reuseVal}</div>
              <div class="health-stat-sub">\${reuseSub}</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Orphaned Call Sites</div>
              <div class="health-stat-val">\${openCallersVal}</div>
              <div class="health-stat-sub">\${openCallersSub}</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Documented Shortcuts</div>
              <div class="health-stat-val">\${debtVal}</div>
              <div class="health-stat-sub">\${debtSub}</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Floor Guard</div>
              <div class="health-stat-val">\${floorGuardVal}</div>
              <div class="health-stat-sub">\${floorGuardSub}</div>
            </div>
          </div>
          \${diffBreakdownHtml}
          \${openCallersHtml}
          \${debtItemsHtml}
        </div>\`;

      const ds = data.designSystem;
      let designSystemHtml = '';
      if (ds && ds.exists) {
        const dsChecks = Array.isArray(ds.contrastChecks) ? ds.contrastChecks : [];
        const dsErrors = Array.isArray(ds.errors) ? ds.errors : [];
        const dsWarnings = Array.isArray(ds.warnings) ? ds.warnings : [];
        const dsBadgeCls = ds.ok ? 'badge badge-live' : 'badge badge-danger';
        designSystemHtml = \`
          <div class="card">
            <div class="mb-sm">
              <div class="row-between">
                <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('layers', 13)}</span><span>Design System Governance (<code>\${esc(ds.file || 'DESIGN.md')}</code>)</span></div>
                <span class="\${dsBadgeCls}">\${ds.ok ? 'PASS' : 'FAIL'}</span>
              </div>
              <div class="muted fs-12 mt-xxs tabular">\${(ds.sectionsFound || []).length}/8 sections &middot; \${Number(ds.tokenCount || 0)} token(s) &middot; \${(ds.categoriesFound || []).length} categories</div>
            </div>
            \${(ds.categoriesFound || []).length ? \`<div class="row-wrap-sm mb-sm">\${ds.categoriesFound.map((cat) => \`<span class="badge">\${esc(cat)}</span>\`).join('')}</div>\` : ''}
            \${dsChecks.length ? \`
              <div class="health-section-title">WCAG Contrast Checks</div>
              \${dsChecks.map((cc) => \`
                <div class="health-item fs-12">
                  <div class="row-between-top">
                    <span><code>\${esc(cc.pair)}</code> <span class="muted">(\${esc(cc.fg)} / \${esc(cc.bg)})</span></span>
                    <span class="badge \${cc.pass ? 'badge-live' : 'badge-danger'} tabular">\${Number(cc.ratio || 0).toFixed(2)}:1 (min \${Number(cc.minRequired || 4.5)}:1) \${cc.pass ? 'PASS' : 'FAIL'}</span>
                  </div>
                </div>\`).join('')}\` : '<div class="muted fs-12">No automatic foreground/background contrast pairs detected.</div>'}
            \${dsErrors.length ? \`<ul class="ul-compact mt-sm">\${dsErrors.map((e) => \`<li>\${esc(e)}</li>\`).join('')}</ul>\` : ''}
            \${dsWarnings.length ? \`<div class="muted fs-12 mt-xs">\${dsWarnings.map((w) => esc(w)).join(' &middot; ')}</div>\` : ''}
          </div>\`;
      }

      const fx = data.forensics || {};
      const notif = data.notifications || {};
      const notifChannels = [
        ['slack', 'Slack'],
        ['discord', 'Discord'],
        ['telegram', 'Telegram'],
        ['webhook', 'Webhook'],
        ['command', 'Command'],
      ];
      const fxClusters = Array.isArray(fx.topFailureClusters) ? fx.topFailureClusters : [];
      const fxClustersOpen = Boolean(persistedDetailsState['ov-failure-clusters']);
      const forensicsNotifHtml = \`
        <div class="card">
          <div class="mb-sm">
            <div class="row-between">
              <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('pulse', 13)}</span><span>Session Forensics &amp; Notification Channels</span></div>
              <span class="badge \${fx.available ? 'badge-active' : ''}">\${fx.available ? 'TRANSCRIPT SCANNED' : 'NO TRANSCRIPT'}</span>
            </div>
            <div class="muted fs-12 mt-xxs">Transcript compaction/failure health and boolean channel readiness (no secrets surfaced)</div>
          </div>
          <div class="health-grid mb-sm">
            <div class="health-stat">
              <div class="health-stat-label">Steps Scanned</div>
              <div class="health-stat-val tabular">\${Number(fx.totalSteps || 0)}</div>
              <div class="health-stat-sub tabular">\${Number(fx.filesScanned || 0)} file(s)</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Compactions</div>
              <div class="health-stat-val tabular">\${Number(fx.compactions || 0)}</div>
              <div class="health-stat-sub">context resets</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Orphan Tool Calls</div>
              <div class="health-stat-val tabular">\${Number(fx.orphanToolCalls || 0)}</div>
              <div class="health-stat-sub">unmatched calls</div>
            </div>
            <div class="health-stat">
              <div class="health-stat-label">Failed Tool Calls</div>
              <div class="health-stat-val tabular">\${Number(fx.failedToolCalls || 0)}</div>
              <div class="health-stat-sub">error responses</div>
            </div>
          </div>
          \${fxClusters.length ? \`
            <details class="hud-details" data-hud-key="ov-failure-clusters" \${fxClustersOpen ? 'open' : ''}>
              <summary class="tabular">
                <span class="summary-label">Top Failure Clusters</span>
                <span class="badge tabular">\${fxClusters.length}</span>
              </summary>
              <div class="mt-xs">
                \${fxClusters.map((c) => \`
                  <div class="health-item fs-12">
                    <div class="row-wrap-sm"><code>\${esc(c.tool)}</code><span class="badge tabular">\${Number(c.count || 0)}x</span></div>
                    <div class="muted mt-xxs">\${esc(c.signature)}</div>
                  </div>\`).join('')}
              </div>
            </details>\` : ''}
          <div class="row-wrap-sm mt-sm">
            <span class="muted fs-12">Notifications:</span>
            \${notifChannels.map(([key, label]) => \`<span class="badge \${notif[key] ? 'badge-live' : ''}">\${label}: \${notif[key] ? 'ON' : 'OFF'}</span>\`).join('')}
          </div>
        </div>\`;

      const doc = data.doctor || {};
      const se = doc.skillEval;
      const seLabel = se && se.ok ? \`PASS (\${esc(se.rank1Pct)}%)\` : 'FAIL';
      const needsDoctorFix = Boolean((doc.staleModes || []).length || !doc.qualityGatesOk || (se && !se.ok));
      const errRows = (doc.hookErrors || []).map((e) => \`
        <tr>
          <td class="col-event">
            <div><code>\${esc(e.event)}</code></div>
            <div class="muted fs-12">\${esc(e.at)}</div>
          </td>
          <td class="col-main muted">\${esc(e.error)}</td>
        </tr>\`).join('');
      const doctorHtml = \`
        <div class="card">
          <div class="row-between mb-sm">
            <div class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('doctor', 13)}</span><span>Diagnostics &amp; Runtime Health</span></div>
            <div class="row-wrap-sm">
              \${needsDoctorFix ? \`<button type="button" class="action-btn" onclick="runQuickCommand(this, '/doctor', 'active-chat')" title="Run full diagnostics in active chat">Run /doctor</button>\` : ''}
              <span class="badge \${se ? (se.ok ? 'badge-live' : 'badge-danger') : ''}">Skill Eval: \${seLabel}</span>
              <span class="badge \${doc.qualityGatesOk ? 'badge-live' : 'badge-danger'}">Quality Gates: \${doc.qualityGatesOk ? 'OK' : 'INVALID'}</span>
              <span class="badge">Stale Modes: \${(doc.staleModes || []).length ? esc(doc.staleModes.join(', ')) : 'none'}</span>
            </div>
          </div>
          \${(doc.qualityGateErrors || []).length ? \`<ul class="ul-compact mb-sm">\${doc.qualityGateErrors.map((e) => \`<li>\${esc(e)}</li>\`).join('')}</ul>\` : ''}
          \${qgRows ? \`<div class="mb-md"><div class="muted fs-12 mb-xs">Configured Quality Gates:</div><ul class="ul-compact">\${qgRows}</ul></div>\` : ''}
          <div class="mb-md">
            <span class="muted">Latest PreInvocation Routing:</span>
            \${doc.latestRouting ? \` Conversation <code>\${esc(doc.latestRouting.conversationId)}</code> &middot; Skills: <code>\${esc((doc.latestRouting.skills || []).join(', ') || 'none')}</code>\` : ' <span class="muted">No .routing.json found yet.</span>'}
          </div>
          <div>
            <div class="muted mb-xs">Recent Hook Errors (.omagy/logs/hook-errors.jsonl):</div>
            \${errRows ? \`<div class="table-wrap"><table class="hud-table"><thead><tr><th class="col-event">Event</th><th class="col-main">Error</th></tr></thead><tbody>\${errRows}</tbody></table></div>\` : '<div class="muted">Zero hook errors recorded.</div>'}
          </div>
        </div>\`;

      const counts = {
        skills: data.catalog?.skills?.length || 0,
        subagents: data.catalog?.subagents?.length || 0,
        workflows: data.catalog?.workflows?.length || 0,
        wiki: data.wiki?.entries?.length || 0,
      };

      const trackedScopesHtml = scopes.length > 1
        ? \`
          <div style="display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;" role="group" aria-label="Scope filter">
            <span class="muted fs-12">Scopes:</span>
            <button type="button" class="badge scope-chip \${activeScopeFilter === 'all' ? 'is-active' : ''}" data-scope="all" onclick="setScopeFilter(this.dataset.scope)">All</button>
            \${scopes.map((sc) => \`<button type="button" class="badge scope-chip \${activeScopeFilter === sc.scope ? 'is-active' : ''}" data-scope="\${esc(sc.scope)}" onclick="setScopeFilter(this.dataset.scope)" title="\${esc(sc.scope && sc.scope !== '.' ? sc.scope : data.workspace)}">\${esc(formatScopeLabel(sc.scope))}</button>\`).join('')}
          </div>\`
        : \`
          <div style="display:inline-flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <span class="muted fs-12">Scope:</span>
            \${scopes.map((sc) => \`<span class="badge \${sc.scope && sc.scope !== '.' ? 'badge-active' : ''}" title="\${esc(sc.scope && sc.scope !== '.' ? sc.scope : data.workspace)}">\${esc(formatScopeLabel(sc.scope))}</span>\`).join('')}
          </div>\`;

      document.getElementById('view-overview').innerHTML = \`
        <div class="card">
          <div class="row-between-top">
            <div style="min-width:0;flex:1 1 180px;">
              <div class="section-heading-row fw-600 mb-xs"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('folder', 13)}</span><span>Workspace</span></div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;min-width:0;">
                <code class="ws-folder-pill" title="\${esc(data.workspace)}">\${esc(formatWorkspaceName(data.workspace))}</code>
                \${trackedScopesHtml}
              </div>
            </div>
          </div>
          <div class="kpi-strip" role="group" aria-label="Workspace inventory shortcuts">
            <button type="button" class="kpi-tile" onclick="setTab('workflows')">
              <span class="kpi-tile-head">\${renderHudIcon('workflows', 13)}<span>Workflows</span></span>
              <span class="kpi-tile-val">\${counts.workflows}</span>
            </button>
            <button type="button" class="kpi-tile" onclick="setTab('skills')">
              <span class="kpi-tile-head">\${renderHudIcon('skills', 13)}<span>Skills</span></span>
              <span class="kpi-tile-val">\${counts.skills}</span>
            </button>
            <button type="button" class="kpi-tile" onclick="setTab('subagents')">
              <span class="kpi-tile-head">\${renderHudIcon('subagents', 13)}<span>Subagents</span></span>
              <span class="kpi-tile-val">\${counts.subagents}</span>
            </button>
            <button type="button" class="kpi-tile" onclick="setTab('wiki')">
              <span class="kpi-tile-head">\${renderHudIcon('wiki', 13)}<span>Wiki Pages</span></span>
              <span class="kpi-tile-val">\${counts.wiki}</span>
            </button>
          </div>
          \${quickActionsHtml}
        </div>
        <div class="card">
          <div class="section-heading-row fw-600 mb-md"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('pulse', 13)}</span><span>Current Workflow Mode</span></div>
          \${currentModeBodyHtml}
        </div>
        \${ugHtml}
        \${ivHtml}
        \${teamHtml}
        \${revResHtml}
        \${artifactsCardHtml}
        \${benchHtml}
        \${vrLoftHtml}
        \${codeHealthHtml}
        \${designSystemHtml}
        \${forensicsNotifHtml}
        \${doctorHtml}
      \`;
      syncSlidingTabPill(document.querySelector('[data-sliding-tabs="ov-rev"]'));
    }

    function renderWorkflows(data) {
      const list = data.catalog?.workflows || [];
      document.getElementById('view-workflows').innerHTML = list.map((wf) => {
        const stages = wf.stages || [];
        const stageInfo = resolveWorkflowStageState(stages, wf.currentPhase || '', Boolean(wf.active));
        const stagesHtml = stages.map((s, idx) => {
          const parsed = parseWorkflowStageLabel(s);
          const st = stageInfo.states[idx] || 'idle';
          const numLabel = st === 'done' ? renderHudIcon('check', 12) : String(idx + 1);
          const stepEl = \`
            <div class="wf-step wf-step-\${st}" role="listitem">
              <span class="wf-step-num">\${numLabel}</span>
              <span class="wf-step-body">
                <span class="wf-step-title">\${esc(parsed.title)}</span>
                \${parsed.sub ? \`<span class="wf-step-sub">(\${esc(parsed.sub)})</span>\` : ''}
              </span>
            </div>\`;
          if (idx >= stages.length - 1) return stepEl;
          const arrowSt = stageInfo.arrowStates[idx] || 'idle';
          const arrowEl = \`
            <span class="wf-arrow wf-arrow-\${arrowSt}" aria-hidden="true" style="--wf-step-i:\${idx};">
              <svg class="wf-arrow-svg" width="38" height="18" viewBox="0 0 38 18" fill="none">
                <line class="wf-arrow-track" x1="2" y1="9" x2="30" y2="9" />
                <line class="wf-arrow-stream" x1="2" y1="9" x2="30" y2="9" />
                <circle class="wf-arrow-pulse" cx="4" cy="9" r="2.2" />
                <path class="wf-arrow-head" d="M26 4.75L31.25 9L26 13.25" />
              </svg>
            </span>\`;
          return stepEl + arrowEl;
        }).join('');
        const inputKey = 'wf:' + wf.id;
        const inputId = 'input-wf-' + wf.id;
        const isCodex = data.host === 'codex';
        const val = getPromptValue(inputKey, formatDefaultSkillPrompt(wf.quickStart, data.host));
        const wfActionsHtml = isCodex
          ? \`<button type="button" class="action-btn action-btn-primary" data-input-id="\${esc(inputId)}" onclick="copyFromInput(this, this.dataset.inputId)" title="Copy workflow prompt for Codex">\${renderHudIcon('copy', 13)}<span>Copy</span></button>\`
          : \`<button type="button" class="action-btn action-btn-primary" data-input-id="\${esc(inputId)}" onclick="runFromInput(this, this.dataset.inputId, 'active-chat')" title="Send into the active chat conversation (or copy prompt to clipboard if none is active)">\${renderHudIcon('play', 13)}<span>Run in Chat</span></button>
                <button type="button" class="action-btn" data-input-id="\${esc(inputId)}" onclick="copyFromInput(this, this.dataset.inputId)" title="Copy command to clipboard">\${renderHudIcon('copy', 13)}<span>Copy</span></button>\`;
        return \`
          <div class="card wf-card">
            <div class="row-between mb-md">
              <div class="section-heading-row"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon(wf.active ? 'pulse' : 'workflows', 13)}</span><span class="fw-600">\${esc(wf.title)}</span></div>
              \${wf.active ? \`<span class="badge badge-active">ACTIVE (\${esc(wf.currentPhase)})</span>\` : \`<span class="badge">\${esc(wf.modeKey)}</span>\`}
            </div>
            <div class="wf-pipeline" data-wf-pipeline="\${esc(wf.id)}" tabindex="0" role="list" aria-label="Workflow steps for \${esc(wf.title)}">\${stagesHtml}</div>
            <div class="mb-sm"><strong>When to use:</strong> <span class="muted">\${esc(wf.whenToUse)}</span></div>
            <div class="muted fs-12"><strong>State / Artifacts:</strong> <code>\${esc(wf.artifacts)}</code></div>
            <div class="cmd-box">
              <input type="text" class="cmd-input" id="\${esc(inputId)}" data-input-key="\${esc(inputKey)}" value="\${esc(val)}" oninput="onPromptEdit(this.dataset.inputKey, this.value)" />
              <div class="cmd-actions">
                \${wfActionsHtml}
              </div>
            </div>
          </div>\`;
      }).join('');
    }

    function renderSkillsListOnly(data) {
      const allSkills = data.catalog?.skills || [];
      const q = skillSearch.trim().toLowerCase();
      const filtered = allSkills.filter((s) => {
        if (skillCategory !== 'All' && s.category !== skillCategory) return false;
        if (!q) return true;
        return s.name.toLowerCase().includes(q)
          || s.category.toLowerCase().includes(q)
          || s.howToUse.toLowerCase().includes(q)
          || s.quickStart.toLowerCase().includes(q)
          || (s.flags || []).some((f) => f.toLowerCase().includes(q));
      });
      const countEl = document.getElementById('skills-match-count');
      if (countEl) {
        const isFiltered = Boolean(q) || skillCategory !== 'All';
        countEl.textContent = isFiltered
          ? (filtered.length + ' / ' + allSkills.length)
          : (allSkills.length + ' skills');
      }
      const container = document.getElementById('skills-cards-container');
      const animateSwap = pendingSkillFilterAnim && !prefersReducedMotion();
      pendingSkillFilterAnim = false;
      if (!container) return;
      if (animateSwap) {
        container.classList.remove('filter-swap');
        void container.offsetWidth;
        container.classList.add('filter-swap');
      }
      if (!filtered.length) {
        container.innerHTML = '<div class="card empty-state-card muted"><span>No skills match the current filter.</span><button type="button" class="action-btn" onclick="resetSkillFilters()">Clear Filters</button></div>';
        return;
      }
      container.innerHTML = filtered.map((s) => {
        const activeFlags = new Set(selectedSkillFlags[s.name] || []);
        const flagsHtml = (s.flags || []).map((f) => {
          const pressed = activeFlags.has(f);
          return \`<button type="button" class="chip-btn \${pressed ? 'chip-active' : ''}" aria-pressed="\${pressed ? 'true' : 'false'}" data-skill="\${esc(s.name)}" data-flag="\${esc(f)}" onclick="toggleSkillFlag(this.dataset.skill, this.dataset.flag)" title="Toggle flag on command"><code>\${highlightMatch(f, skillSearch)}</code></button>\`;
        }).join(' ');
        const inputKey = 'skill:' + s.name;
        const inputId = 'input-skill-' + s.name;
        const isCodex = data.host === 'codex';
        const accentKey = getCategoryAccentKey(s.category);
        const val = getPromptValue(inputKey, formatDefaultSkillPrompt(s.quickStart, data.host));
        const skillActionsHtml = isCodex
          ? \`<button type="button" class="action-btn action-btn-primary" data-input-id="\${esc(inputId)}" onclick="copyFromInput(this, this.dataset.inputId)" title="Copy skill prompt for Codex">\${renderHudIcon('copy', 13)}<span>Copy</span></button>
                <button type="button" class="action-btn" data-skill="\${esc(s.dir || s.name)}" data-skill-name="\${esc(s.name)}" onclick="openSkillMarkdownDrawer(this.dataset.skill, '', this.dataset.skillName)" title="Preview \${esc(s.file || ('skills/' + s.name + '/SKILL.md'))}">\${renderHudIcon('preview', 13)}<span>Preview</span></button>\`
          : \`<button type="button" class="action-btn action-btn-primary" data-input-id="\${esc(inputId)}" onclick="runFromInput(this, this.dataset.inputId, 'active-chat')" title="Send into the active chat conversation (or copy prompt to clipboard if none is active)">\${renderHudIcon('play', 13)}<span>Run in Chat</span></button>
                <button type="button" class="action-btn" data-input-id="\${esc(inputId)}" onclick="copyFromInput(this, this.dataset.inputId)" title="Copy command to clipboard">\${renderHudIcon('copy', 13)}<span>Copy</span></button>
                <button type="button" class="action-btn" data-skill="\${esc(s.dir || s.name)}" data-skill-name="\${esc(s.name)}" onclick="openSkillMarkdownDrawer(this.dataset.skill, '', this.dataset.skillName)" title="Preview \${esc(s.file || ('skills/' + s.name + '/SKILL.md'))}">\${renderHudIcon('preview', 13)}<span>Preview</span></button>\`;
        return \`
          <div class="card cat-accent-card" data-accent-key="\${esc(accentKey)}">
            <div class="row-between mb-xs">
              <div class="row-gap-xs min0">
                <code class="fw-600 fs-13">/\${highlightMatch(s.name, skillSearch)}</code>
                <span class="muted fs-12 ms-xs">($\${highlightMatch(s.name, skillSearch)})</span>
              </div>
              <span class="badge"><span class="cat-dot" data-accent-key="\${esc(accentKey)}" aria-hidden="true"></span>\${highlightMatch(s.category, skillSearch)}</span>
            </div>
            \${flagsHtml ? \`<div class="row-wrap mb-md" role="group" aria-label="Skill flags for \${esc(s.name)}">\${flagsHtml}</div>\` : ''}
            <div class="mb-xs">\${highlightMatch(s.howToUse, skillSearch)}</div>
            <div class="cmd-box">
              <input type="text" class="cmd-input" id="\${esc(inputId)}" data-input-key="\${esc(inputKey)}" value="\${esc(val)}" oninput="onPromptEdit(this.dataset.inputKey, this.value)" />
              <div class="cmd-actions">
                \${skillActionsHtml}
              </div>
            </div>
          </div>\`;
      }).join('');
    }

    function renderSkills(data) {
      const allSkills = data.catalog?.skills || [];
      const categories = ['All', ...new Set(allSkills.map((s) => s.category))];
      const catBtns = categories.map((c) => \`
        <button type="button" class="tab-btn \${skillCategory === c ? 'active' : ''}" role="tab" aria-selected="\${skillCategory === c ? 'true' : 'false'}" tabindex="\${skillCategory === c ? '0' : '-1'}" data-skill-cat="\${esc(c)}" onclick="setSkillCategory(this.dataset.skillCat)">\${esc(c)}</button>\`).join('');
      document.getElementById('view-skills').innerHTML = \`
        <div class="card">
          <div class="row-between mb-md">
            <span class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('skills', 13)}</span><span>Skills Catalog</span></span>
            <span id="skills-match-count" class="badge tabular" aria-live="polite">\${allSkills.length} skills</span>
          </div>
          <input type="text" id="skill-search-input" class="search-input" placeholder="Press / to search skills by name, flag, or use case (e.g. deep-research, skill, hud)&hellip;" value="\${esc(skillSearch)}" oninput="onSkillSearchInput(this.value)" />
          <div class="tab-bar mb-0" data-sliding-tabs="skill-cat" role="tablist" aria-label="Skill categories">\${catBtns}</div>
        </div>
        <div id="skills-cards-container"></div>
      \`;
      renderSkillsListOnly(data);
      syncSlidingTabPill(document.querySelector('[data-sliding-tabs="skill-cat"]'));
    }

    function renderSubagentsListOnly(data) {
      const allSubagents = data.catalog?.subagents || [];
      const q = subagentSearch.trim().toLowerCase();
      const filtered = allSubagents.filter((a) => {
        if (subagentLane !== 'All' && a.lane !== subagentLane) return false;
        if (!q) return true;
        return a.name.toLowerCase().includes(q)
          || a.lane.toLowerCase().includes(q)
          || a.whenToUse.toLowerCase().includes(q);
      });
      const countEl = document.getElementById('subagents-match-count');
      if (countEl) {
        const isFiltered = Boolean(q) || subagentLane !== 'All';
        countEl.textContent = isFiltered
          ? (filtered.length + ' / ' + allSubagents.length)
          : (allSubagents.length + ' specialists');
      }
      const container = document.getElementById('subagents-cards-container');
      const animateSwap = pendingSubagentFilterAnim && !prefersReducedMotion();
      pendingSubagentFilterAnim = false;
      if (!container) return;
      if (animateSwap) {
        container.classList.remove('filter-swap');
        void container.offsetWidth;
        container.classList.add('filter-swap');
      }
      if (!filtered.length) {
        container.innerHTML = '<div class="card empty-state-card muted"><span>No subagents match the current filter.</span><button type="button" class="action-btn" onclick="resetSubagentFilters()">Clear Filters</button></div>';
        return;
      }
      const isCodex = data.host === 'codex';
      container.innerHTML = filtered.map((a) => {
        const inputKey = 'sa:' + a.name;
        const inputId = 'input-sa-' + a.name;
        const val = getPromptValue(inputKey, a.defaultPrompt || '');
        const defaultTier = a.cliModel || 'inherit';
        const activeTier = selectedSubagentModels[a.name] || defaultTier;
        const accentKey = getCategoryAccentKey(a.lane);
        const modelPills = isCodex ? '' : MODEL_TIERS.map((tier) => \`
          <button type="button" class="chip-btn \${activeTier === tier ? 'chip-active' : ''}" aria-pressed="\${activeTier === tier ? 'true' : 'false'}" data-agent="\${esc(a.name)}" data-tier="\${tier}" onclick="setSubagentModel(this.dataset.agent, this.dataset.tier)"><code>\${tier}</code></button>\`).join('');
        const snippet = buildSubagentInvokeSnippet(a.name, activeTier, val, data.host || 'antigravity');
        const subagentActionsHtml = isCodex
          ? \`<button type="button" class="action-btn action-btn-primary" data-agent="\${esc(a.name)}" onclick="copySubagentSnippet(this, this.dataset.agent)" title="Copy Codex subagent invocation prompt">\${renderHudIcon('copy', 13)}<span>Copy</span></button>\`
          : \`<button type="button" class="action-btn action-btn-primary" data-input-id="\${esc(inputId)}" data-agent="\${esc(a.name)}" data-model="\${esc(activeTier)}" onclick="invokeSubagentFromInput(this, this.dataset.inputId, this.dataset.agent, this.dataset.model, 'subagent-active')" title="Send into the active chat so the leader agent calls invoke_subagent">\${renderHudIcon('play', 13)}<span>Dispatch into Active Chat</span></button>
              <button type="button" class="action-btn" data-agent="\${esc(a.name)}" onclick="copySubagentSnippet(this, this.dataset.agent)" title="Copy invoke_subagent call snippet">\${renderHudIcon('copy', 13)}<span>Copy Snippet</span></button>\`;
        return \`
        <div class="card cat-accent-card" data-accent-key="\${esc(accentKey)}">
          <div class="row-between mb-xs">
            <code class="fw-600 fs-13">\${highlightMatch(a.name, subagentSearch)}</code>
            <div class="row-wrap">
              <span class="badge"><span class="cat-dot" data-accent-key="\${esc(accentKey)}" aria-hidden="true"></span>\${highlightMatch(a.lane, subagentSearch)}</span>
              \${isCodex ? '' : renderModelTierMeter(activeTier)}
            </div>
          </div>
          <div class="mb-sm">\${highlightMatch(a.whenToUse, subagentSearch)}</div>
          \${isCodex ? '' : \`<div class="row-wrap mb-sm" role="group" aria-label="Model tier for \${esc(a.name)}">
            <span class="muted fs-12">Model:</span>\${modelPills}
          </div>\`}
          <div class="cmd-box">
            <input type="text" class="cmd-input" id="\${esc(inputId)}" data-input-key="\${esc(inputKey)}" value="\${esc(val)}" oninput="onPromptEdit(this.dataset.inputKey, this.value)" placeholder="Task for \${esc(a.name)}&hellip;" />
            <div class="snippet-preview"><code id="sa-snippet-\${esc(a.name)}" data-default-tier="\${esc(defaultTier)}">\${esc(snippet)}</code></div>
            <div class="cmd-actions">
              \${subagentActionsHtml}
            </div>
          </div>
        </div>\`;
      }).join('');
    }

    function renderSubagents(data) {
      const allSubagents = data.catalog?.subagents || [];
      const lanes = ['All', ...new Set(allSubagents.map((a) => a.lane))];
      const laneBtns = lanes.map((l) => \`
        <button type="button" class="tab-btn \${subagentLane === l ? 'active' : ''}" role="tab" aria-selected="\${subagentLane === l ? 'true' : 'false'}" tabindex="\${subagentLane === l ? '0' : '-1'}" data-sa-lane="\${esc(l)}" onclick="setSubagentLane(this.dataset.saLane)">\${esc(l)}</button>\`).join('');
      const subagentSubtitle = data.host === 'codex'
        ? 'Configured via <code>~/.codex/config.toml</code> (<code>[agents.&lt;role&gt;]</code>). Edit the task below and click Copy to paste a <code>spawn_agent</code> prompt into Codex chat.'
        : 'Work-shape model routing: <code>flash_lite</code> / <code>flash</code> for quick mechanical lookups, <code>inherit</code> for cohesive implementation, and <code>pro</code> for architecture, critique, causal tracing, and security review.';
      document.getElementById('view-subagents').innerHTML = \`
        <div class="card">
          <div class="row-between mb-xs">
            <span class="section-heading-row fw-600"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('subagents', 13)}</span><span>Role Subagents</span></span>
            <span id="subagents-match-count" class="badge tabular" aria-live="polite">\${allSubagents.length} specialists</span>
          </div>
          <div class="muted mb-md">\${subagentSubtitle}</div>
          <input type="text" id="subagent-search-input" class="search-input" placeholder="Press / to search subagents by role, lane, or capability&hellip;" value="\${esc(subagentSearch)}" oninput="onSubagentSearchInput(this.value)" />
          <div class="tab-bar mb-0" data-sliding-tabs="sa-lane" role="tablist" aria-label="Subagent lanes">\${laneBtns}</div>
        </div>
        <div id="subagents-cards-container"></div>
      \`;
      renderSubagentsListOnly(data);
      syncSlidingTabPill(document.querySelector('[data-sliding-tabs="sa-lane"]'));
    }

    function renderWikiContentOnly(data) {
      const animateWikiDoc = pendingWikiDocTransition && !prefersReducedMotion();
      pendingWikiDocTransition = false;
      const entries = data.wiki?.entries || [];
      const lint = data.wiki?.lint || {};
      const metrics = computeWikiVisualMetrics(entries, lint);
      const healthStripEl = document.getElementById('wiki-health-strip');
      if (healthStripEl) {
        const healthTone = metrics.healthScore >= 100 ? 'ok' : (metrics.healthScore >= 70 ? 'warn' : 'danger');
        const healthSub = metrics.lintIssueCount === 0
          ? 'All checks pass'
          : (metrics.lintIssueCount + ' lint issue' + (metrics.lintIssueCount === 1 ? '' : 's'));
        const issuesTile = metrics.lintIssueCount > 0
          ? \`<button type="button" class="wiki-stat-tile" onclick="document.getElementById('wiki-lint-card')?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'nearest'})" title="Jump to Wiki Lint issues"><span class="wiki-stat-label">Lint Issues</span><span class="wiki-stat-val" style="color:var(--hud-warn-ink);">\${metrics.lintIssueCount}</span></button>\`
          : \`<div class="wiki-stat-tile"><span class="wiki-stat-label">Lint Issues</span><span class="wiki-stat-val" style="color:var(--hud-ok-ink);">0</span></div>\`;
        healthStripEl.innerHTML = \`
          \${renderRadialGaugeSvg(metrics.healthScore, 'Wiki Health', healthSub, healthTone, 64)}
          <div class="wiki-stat-grid">
            <div class="wiki-stat-tile"><span class="wiki-stat-label">Pages</span><span class="wiki-stat-val">\${metrics.totalPages}</span></div>
            <div class="wiki-stat-tile"><span class="wiki-stat-label">Links</span><span class="wiki-stat-val">\${metrics.totalEdges}</span></div>
            <div class="wiki-stat-tile"><span class="wiki-stat-label">Avg Degree</span><span class="wiki-stat-val">\${metrics.avgDegree.toFixed(1)}</span></div>
            \${issuesTile}
          </div>
        \`;
      }
      const catDistEl = document.getElementById('wiki-cat-bar');
      if (catDistEl) {
        if (metrics.categories.length > 0) {
          catDistEl.hidden = false;
          catDistEl.innerHTML = metrics.categories.map((c) => {
            const isSel = wikiCategory === c.category;
            return \`<button type="button" class="wiki-cat-seg \${isSel ? 'is-active' : ''}" style="flex:\${c.count} 1 0;" data-cat="\${esc(c.category)}" data-wiki-cat="\${esc(c.category)}" onclick="setWikiCategory(this.dataset.wikiCat)" title="\${esc(c.category)}: \${c.count} page\${c.count === 1 ? '' : 's'} (\${c.pct}%)" aria-label="Filter wiki by \${esc(c.category)} (\${c.count} pages)"></button>\`;
          }).join('');
        } else {
          catDistEl.hidden = true;
          catDistEl.innerHTML = '';
        }
      }
      const legendEl = document.getElementById('wiki-mm-legend');
      if (legendEl) {
        if (metrics.totalEdges > 0) {
          legendEl.hidden = false;
          legendEl.innerHTML = '<span class="wiki-mm-edge-key"><span class="wiki-mm-edge-swatch is-out" aria-hidden="true"></span><span>Out</span></span><span class="wiki-mm-edge-key"><span class="wiki-mm-edge-swatch is-in" aria-hidden="true"></span><span>In</span></span>';
        } else {
          legendEl.hidden = true;
          legendEl.innerHTML = '';
        }
      }
      const categories = ['All', ...new Set(entries.map((e) => e.category).filter(Boolean))];
      const catCounts = {};
      for (const e of entries) {
        if (e.category) catCounts[e.category] = (catCounts[e.category] || 0) + 1;
      }
      const catBtns = categories.map((c) => {
        const count = c === 'All' ? entries.length : (catCounts[c] || 0);
        const dot = c === 'All'
          ? ''
          : \`<span class="wiki-cat-dot" data-cat="\${esc(c)}" aria-hidden="true"></span>\`;
        return \`
          <button type="button" class="chip-btn \${wikiCategory === c ? 'chip-active' : ''}" aria-pressed="\${wikiCategory === c ? 'true' : 'false'}" data-wiki-cat="\${esc(c)}" onclick="setWikiCategory(this.dataset.wikiCat)">\${dot}\${esc(c)} <span class="tabular muted">(\${count})</span></button>\`;
      }).join('');
      const catBarEl = document.getElementById('wiki-category-bar');
      if (catBarEl) {
        catBarEl.innerHTML = catBtns;
        catBarEl.style.display = catBtns ? 'flex' : 'none';
      }
      const filteredEntries = entries.filter((e) => wikiCategory === 'All' || e.category === wikiCategory);
      const activeEntry = filteredEntries.find((e) => e.slug === selectedWikiSlug)
        || (wikiCategory === 'All' ? entries.find((e) => e.slug === selectedWikiSlug) : null)
        || filteredEntries[0]
        || null;
      if (!selectedWikiSlug && activeEntry) {
        selectedWikiSlug = activeEntry.slug;
      }
      const wrapEl = document.getElementById('wiki-mindmap-wrap');
      if (wrapEl) {
        wrapEl.hidden = wikiViewMode !== 'map';
      }
      syncWikiMindMapData(entries, activeEntry ? activeEntry.slug : '');
      const edgeCount = mmState.graph.edges.length;
      const headerEl = document.getElementById('wiki-explorer-header');
      if (headerEl) {
        headerEl.innerHTML = \`
          <div class="section-heading-row">
            <span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('wiki', 13)}</span>
            <span class="fw-600">Wiki Explorer</span>
            <span class="muted tabular" style="font-weight:400;font-size:12px;">(\${filteredEntries.length} page\${filteredEntries.length === 1 ? '' : 's'} &middot; \${edgeCount} link\${edgeCount === 1 ? '' : 's'})</span>
          </div>
          <div class="row-gap-md">
            <div class="wiki-mode-switch" data-sliding-tabs="wiki-mode" role="tablist" aria-label="Wiki Explorer display mode">
              <button type="button" role="tab" class="wiki-mode-btn \${wikiViewMode === 'map' ? 'active' : ''}" aria-selected="\${wikiViewMode === 'map' ? 'true' : 'false'}" tabindex="\${wikiViewMode === 'map' ? '0' : '-1'}" data-wiki-mode="map" onclick="setWikiViewMode(this.dataset.wikiMode)">\${renderHudIcon('map', 13)}<span>Atlas</span></button>
              <button type="button" role="tab" class="wiki-mode-btn \${wikiViewMode === 'list' ? 'active' : ''}" aria-selected="\${wikiViewMode === 'list' ? 'true' : 'false'}" tabindex="\${wikiViewMode === 'list' ? '0' : '-1'}" data-wiki-mode="list" onclick="setWikiViewMode(this.dataset.wikiMode)">\${renderHudIcon('list', 13)}<span>List</span></button>
            </div>
            \${activeEntry ? \`<code class="wiki-path-pill \${animateWikiDoc ? 'wiki-path-flash' : ''}">omagy_wiki/\${esc(activeEntry.slug)}.md</code>\` : ''}
          </div>
        \`;
        syncSlidingTabPill(headerEl.querySelector('[data-sliding-tabs="wiki-mode"]'));
      }
      const resultsEl = document.getElementById('wiki-explorer-results');
      if (!resultsEl) return;
      let listSelectorHtml = '';
      if (wikiViewMode === 'list') {
        if (filteredEntries.length) {
          const listRows = filteredEntries.map((e) => {
            const isSel = Boolean(activeEntry && activeEntry.slug === e.slug);
            const dot = e.category
              ? \`<span class="wiki-cat-dot" data-cat="\${esc(e.category)}" aria-hidden="true"></span>\`
              : '';
            const deg = mmState.nodeBySlug.get(e.slug)?.degree || 0;
            return \`
              <button type="button" role="option" aria-selected="\${isSel ? 'true' : 'false'}" class="wiki-page-item \${isSel ? 'active' : ''}" data-wiki-slug="\${esc(e.slug)}" onclick="selectWikiSlug(this.dataset.wikiSlug)">
                <span class="wiki-page-item-main">
                  \${dot}
                  <code class="fw-600">\${esc(e.slug)}.md</code>
                  \${e.title && e.title !== e.slug ? \`<span class="wiki-page-item-title">\${esc(e.title)}</span>\` : ''}
                </span>
                <span class="wiki-page-item-meta">
                  <span class="badge tabular">\${renderHudIcon('link', 12)}\${deg}</span>
                  \${e.category ? \`<span class="badge">\${esc(e.category)}</span>\` : ''}
                </span>
              </button>\`;
          }).join('');
          listSelectorHtml = \`<div id="wiki-list-wrap" class="wiki-list-wrap"><div id="wiki-page-list" class="wiki-page-list" role="listbox" aria-label="Wiki pages">\${listRows}</div></div>\`;
        } else {
          listSelectorHtml = '<div class="empty-state-card muted mb-md"><span>No wiki pages match this category.</span><button type="button" class="action-btn" data-wiki-cat="All" onclick="setWikiCategory(this.dataset.wikiCat)">Show All Pages</button></div>';
        }
      }
      const backlinksMap = buildBacklinksIndex(entries);
      const activeBacklinks = activeEntry ? (backlinksMap[activeEntry.slug] || []) : [];
      const activeToc = activeEntry ? extractMarkdownToc(activeEntry.body || '') : [];
      const tocBarHtml = activeToc.length > 1 ? \`
        <div class="wiki-toc-bar" role="navigation" aria-label="Document headings">
          \${activeToc.map((h) => \`<button type="button" class="wiki-toc-chip" data-toc-idx="\${h.index}" onclick="scrollToWikiHeading(this.dataset.tocIdx)">\${esc(h.level > 1 ? ('  '.repeat(h.level - 1) + h.text) : h.text)}</button>\`).join('')}
        </div>\` : '';
      const backlinksHtml = activeBacklinks.length ? \`
        <div class="wiki-backlinks">
          <div class="row-gap-xs muted fs-12 mb-xs">\${renderHudIcon('link', 12)}<span>Referenced by (\${activeBacklinks.length}):</span></div>
          <div class="row-wrap">\${activeBacklinks.map((src) => \`<button type="button" class="wiki-link-pill" data-wiki-slug="\${esc(src)}" onclick="navigateToWikiSlug(this.dataset.wikiSlug)">[[\${esc(src)}]]</button>\`).join('')}</div>
        </div>\` : '';
      resultsEl.innerHTML = \`
        \${listSelectorHtml}
        \${activeEntry ? \`
          <div id="wiki-doc-pane" class="\${animateWikiDoc ? 'md-reveal' : ''}" style="border-top:1px solid var(--hud-border);padding-top:12px;">
            <div class="row-between-sm">
              <div class="section-heading-row"><span class="wiki-cat-dot" data-cat="\${esc(activeEntry.category || 'default')}" aria-hidden="true"></span><span style="font-weight:600;font-size:14px;">\${esc(activeEntry.title)}</span></div>
              <span class="badge">\${esc(activeEntry.category)}</span>
            </div>
            \${activeEntry.tags?.length ? \`<div class="row-wrap mt-xs mb-xs">\${activeEntry.tags.map((t) => \`<span class="badge"><code>#\${esc(t)}</code></span>\`).join('')}</div>\` : ''}
            \${tocBarHtml}
            <div class="wiki-markdown-body mt-md">\${renderSafeMarkdown(activeEntry.body || '')}</div>
            \${backlinksHtml}
          </div>\` : ''}
      \`;
    }

    function renderWiki(data) {
      const agList = data.wiki?.agreements || [];
      const agBoxes = agList.map((a, idx) => formatAgreementCard(a, idx)).join('');
      const lint = data.wiki?.lint || {};
      const lintIssues = [
        ...(lint.missingFrontmatter || []).map((s) => \`Missing frontmatter: <code>\${esc(s)}</code>\`),
        ...(lint.unknownCategories || []).map((s) => \`Unknown category: <code>\${esc(s)}</code>\`),
        ...(lint.danglingLinks || []).map((s) => \`Dangling link: <code>\${esc(s)}</code>\`),
        ...(lint.orphanPages || []).map((s) => \`Orphan page: <code>\${esc(s)}</code>\`),
        ...(lint.expiredPages || []).map((s) => \`Expired page: <code>\${esc(s)}</code>\`),
      ];
      const viewEl = document.getElementById('view-wiki');
      if (!document.getElementById('wiki-shell-mounted')) {
        viewEl.innerHTML = \`
          <div id="wiki-shell-mounted">
            <div class="card" id="wiki-agreements-card"></div>
            <div class="card" id="wiki-explorer-card">
              <div id="wiki-explorer-header" class="row-between mb-md"></div>
              <div id="wiki-health-strip" class="wiki-health-strip"></div>
              <div id="wiki-cat-bar" class="wiki-cat-bar" role="group" aria-label="Wiki category distribution" hidden></div>
              <input type="search" id="wiki-query-box" class="search-input" placeholder="Full-text search across omagy_wiki/*.md&hellip;" value="\${esc(wikiQueryText)}" oninput="onWikiQueryInput(this.value)" />
              <div id="wiki-search-results"></div>
              <div id="wiki-category-bar" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;" role="group" aria-label="Wiki categories"></div>
              <div id="wiki-mindmap-wrap" class="wiki-mm-wrap">
                <div class="wiki-mm-toolbar">
                  <div class="wiki-mm-scope-group" role="group" aria-label="Wiki atlas view">
                    <button type="button" id="wiki-mm-scope-all" class="wiki-mm-btn" aria-pressed="true" onclick="setWikiMindMapScope('all')" title="View all pages with live connection arc spine">\${renderHudIcon('map', 13)}<span>Arc Map</span></button>
                    <button type="button" id="wiki-mm-scope-focus" class="wiki-mm-btn" aria-pressed="false" onclick="setWikiMindMapScope('focus')" title="Inspect incoming and outgoing connections for the active page">\${renderHudIcon('focus', 13)}<span>Connections</span></button>
                  </div>
                  <div id="wiki-mm-legend" class="wiki-mm-legend" hidden></div>
                </div>
                <div id="wiki-mindmap-stage" class="wiki-mm-stage"></div>
                <div class="wiki-mm-footer">
                  <div id="wiki-mm-readout" class="wiki-mm-readout" aria-live="polite">Select or hover any page to trace its incoming and outgoing connections</div>
                </div>
              </div>
              <div id="wiki-explorer-results"></div>
            </div>
            <div class="card" id="wiki-log-card"></div>
            <div class="card" id="wiki-lint-card"></div>
          </div>
        \`;
        initWikiMindMapStage();
      }
      const agOpen = Boolean(persistedDetailsState['wiki-agreements']);
      const agCard = document.getElementById('wiki-agreements-card');
      if (agCard) {
        agCard.innerHTML = \`
          <details class="hud-details card-details" data-hud-key="wiki-agreements" \${agOpen ? 'open' : ''}>
            <summary class="tabular">
              <span class="section-heading-row summary-label"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('shield', 13)}</span><span>Working Agreements</span></span>
              <span class="badge tabular">\${agList.length}</span>
            </summary>
            <div class="muted fs-12 mt-xs">Persistent repository guardrails from <code>omagy_wiki/agreements.md</code></div>
            \${agBoxes ? \`<div class="agreement-grid">\${agBoxes}</div>\` : '<div class="muted mt-sm">No working agreements recorded yet.</div>'}
          </details>
        \`;
      }
      const logList = Array.isArray(data.wikiLog) ? data.wikiLog : [];
      const logCard = document.getElementById('wiki-log-card');
      if (logCard) {
        if (!logList.length) {
          logCard.classList.add('hidden-pane');
        } else {
          logCard.classList.remove('hidden-pane');
          const logOpen = Boolean(persistedDetailsState['wiki-log']);
          logCard.innerHTML = \`
            <details class="hud-details card-details" data-hud-key="wiki-log" \${logOpen ? 'open' : ''}>
              <summary class="tabular">
                <span class="section-heading-row summary-label"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon('activity', 13)}</span><span>Recent Wiki Activity</span></span>
                <span class="badge tabular">\${logList.length}</span>
              </summary>
              <div class="mt-sm">
                \${logList.map((entry) => \`
                  <div class="health-item fs-12">
                    <div class="row-wrap-sm">
                      \${entry.date ? \`<span class="badge tabular">\${esc(entry.date)}</span>\` : ''}
                      \${entry.slug ? \`<button type="button" class="wiki-link-pill" data-wiki-slug="\${esc(entry.slug)}" onclick="navigateToWikiSlug(this.dataset.wikiSlug)">[[\${esc(entry.slug)}]]</button>\` : ''}
                    </div>
                    <div class="muted mt-xxs">\${esc(entry.summary)}</div>
                  </div>\`).join('')}
              </div>
            </details>\`;
        }
      }
      const lintCard = document.getElementById('wiki-lint-card');
      if (lintCard) {
        lintCard.innerHTML = \`
          <div class="row-between-top mb-sm">
            <div class="section-heading-row"><span class="section-icon-chip" aria-hidden="true">\${renderHudIcon(lintIssues.length ? 'warn' : 'check', 13)}</span><span class="fw-600">Read-Only Wiki Lint</span></div>
            \${lintIssues.length ? \`<button type="button" class="action-btn" onclick="runQuickCommand(this, '/wiki lint', 'active-chat')" title="Run wiki lint repair in active chat">\${renderHudIcon('doctor', 13)}<span>Run /wiki lint</span></button>\` : '<span class="badge badge-live">Healthy</span>'}
          </div>
          \${lintIssues.length ? \`<ul class="ul-compact">\${lintIssues.map((i) => \`<li>\${i}</li>\`).join('')}</ul>\` : '<div class="muted">All wiki pages pass frontmatter, link, and index checks.</div>'}
        \`;
      }
      renderWikiContentOnly(data);
    }

    function isEditingInContainer(containerId) {
      const container = document.getElementById(containerId);
      const active = document.activeElement;
      return Boolean(container && active && container.contains(active) && active.tagName === 'INPUT');
    }

    window.resetSkillFilters = function() {
      skillSearch = '';
      const el = document.getElementById('skill-search-input');
      if (el) el.value = '';
      window.setSkillCategory('All');
    };

    window.resetSubagentFilters = function() {
      subagentSearch = '';
      const el = document.getElementById('subagent-search-input');
      if (el) el.value = '';
      window.setSubagentLane('All');
    };

    function renderView(viewName, data, allowEditDefer = false) {
      if (!data) return false;
      if (viewName === 'overview') {
        renderOverview(data);
        dirtyViews.delete('overview');
        return true;
      }
      if (viewName === 'workflows') {
        if (allowEditDefer && isEditingInContainer('view-workflows')) return false;
        renderWorkflows(data);
        dirtyViews.delete('workflows');
        return true;
      }
      if (viewName === 'skills') {
        if (allowEditDefer && isEditingInContainer('view-skills')) return false;
        renderSkills(data);
        dirtyViews.delete('skills');
        return true;
      }
      if (viewName === 'subagents') {
        if (allowEditDefer && isEditingInContainer('view-subagents')) return false;
        renderSubagents(data);
        dirtyViews.delete('subagents');
        return true;
      }
      if (viewName === 'wiki') {
        if (allowEditDefer && isEditingInContainer('view-wiki')) return false;
        renderWiki(data);
        dirtyViews.delete('wiki');
        return true;
      }
      return false;
    }

    function render(data) {
      syncWorkspaceSwitcher(data);
      ALLOWED.forEach((v) => dirtyViews.add(v));
      renderView(activeView, data, true);
      requestAnimationFrame(() => syncAllSlidingPills(true));
    }

    initStickyNavObserver();
    setTab(activeView);
    connectEventStream();
    loadSnapshot(true);
    setInterval(loadSnapshot, 15000);
  `;
}
