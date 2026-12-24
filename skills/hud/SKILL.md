---
name: hud
description: "[oh-my-agy] On-demand status board of active workflows (autopilot, ultragoal, team tasks, QA cycle) or session handoff artifacts (--handoff) before compaction. Use for $hud, 'what modes are active', or workflow status."
---

# HUD (Status Board)

In Antigravity, `oh-my-agy` provides both an **on-demand chat status board** and a **live Auxiliary Pane UI extension** (`sidecars/hud/sidecar.json`) accessible via the `sidecar://` link scheme.

## Aux Pane UI Pill (`sidecar://oh-my-agy/hud/`)

When `sidecars/hud/sidecar.json` is present and the plugin is enabled, include a single one-click pill at the end of the HUD output (following Antigravity's `ui-plugin-navigation` skill rules: one single `SIDECAR_UI_ENTRYPOINT_AUX_PANE` view in `sidecar.json` so the Extensions menu shows only `Oh My Agy`, with internal tabs inside the panel):

- `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` (served by `sidecars/hud/main.mjs` + `sidecars/hud/ui.mjs` + `sidecars/hud/client.mjs` with live `GET /api/events` SSE updates, `15 s` fallback polling, digest-diffed stateful DOM preservation, `Cmd/Ctrl+K` Command Palette `#cmd-palette` with `Single-key shortcuts (1–6, /)` toggle in its footer, universal custom dropdown portal `#hud-dd-portal` via `upgradeHudSelects` across `#workspace-root-select`, Skills/Subagents filter dropdowns, Board forms/filters/cards/drawer, and Visual Ralph compare, top-bar workspace `?activeRoot=` selector & `Handoff` button, wide Slide-Over `#artifact-drawer` with asymmetric transitions & code-block copy, GPU sliding tab pills with live item counts beside `Board`/`Wiki`/`Workflows`/`Skills`/`Subagents`, arrow-key `tablist` navigation, keyboard shortcuts `Cmd/Ctrl+K` / `/` / `1`–`6` / `Escape`, and light/dark CSS tokens across 6 tabs in order: `Overview` with workspace/scope filter chips, single `Current Workflow Mode` spotlight & contextual remediation buttons, GPU `scaleX` progress bars, Team Task DAG waves & JSON `Receipt` previews, 5-event `Recent Ledger Events`, 2-tab `Reviews`/`Research` switcher, 10-item collapsible `Plans, Specs, Handoffs & Artifacts`, quick actions, Benchmarks/Visual-Ralph/Loft/Code-Health/Stitch `DESIGN.md`/Forensics/Notifications/Doctor cards, and a footer `Plugin & Updates` card with zero-quota release checks, Release Notes drawer, fail-closed SemVer tag updater, humanized install topology labels (`Git clone`, `Local edits`, `Plugin repo open`, `Dev symlink`, `Host bundle`, `Managed install`), manual update guidance/`git fetch` box shown only when `updateAvailable === true`, and deduplicated `collectSiblingHostBundleDrift` inside a collapsed-by-default `<details class="update-drift-details">` disclosure; shared git-tracked `Board` tab backed by `omagy_board/*.md` with a unified `+ New Note` header button (`open-composer`), optional free-text `assignee` input/badge/search, rendered Markdown card previews (headings, lists, GFM task checklists, inline code, wrapped code snippets, strikethrough, and non-interactive wiki chips), height-matched search/status filter bar, full-card click-to-preview, List (`440px` max card width responsive grid) & horizontally scrollable Kanban (`#board-kanban-track` with `← Prev` / `Next →` buttons and drag-and-drop card moves across status columns) views, dedicated-repo Git Sync (`Pull` `--ff-only`, inline-confirmed `Commit & Push` / `Push` via `POST /api/folder-git-sync` with pre-commit `redactSecrets` scan whenever `omagy_board/.git` or `omagy_wiki/.git` is its own repository), inline `Archived (N)` view toggle (`toggle-archived-view` with `Restore`), `Archive` + `Autopilot` (`/autopilot` fenced prompt via `fenceUntrustedContext`) card actions, CAS `409` & secret `422` guards, and safe 2-step `Delete` confirmation (`action: 'delete'`, `confirm: true`, CAS `expectedHash`, single-file non-symlink unlink) inside the preview drawer; editorial `Wiki` Atlas `Arc Map` + 1-hop `Connections` / `List` `[[slug]]` Markdown explorer with `/api/wiki-search`, TOC jump chips, computed backlinks, `omagy_wiki/log.md` activity, and left-rule Working Agreements; `Workflows` horizontally scrollable animated step pipelines; searchable `Skills` catalog with an inline category dropdown beside search (`#skill-category-filter`), `<mark>` match highlights, `--flag` composer chips & `Preview` drawer for `SKILL.md` + `references/*.md`; and `Subagents` roster with an inline lane dropdown beside search (`#subagent-lane-filter`), `Model` tier pills `inherit`|`flash_lite`|`flash`|`pro` & `invoke_subagent` snippet preview)

## Desktop-Only HUD Surfaces (Antigravity, Claude Desktop & Codex Desktop)

The HUD workbench runs **exclusively on Desktop apps** (no CLI `statusLine`/`tmux`, IDE extensions, or MCP Apps `ui://`):

- **Antigravity Desktop**: `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` via `sidecars/hud/sidecar.json`. Defaults `host` to `'antigravity'`.
- **Claude Desktop**: Configured via `sh hooks/run.sh host-setup claude` in `<workspace>/.claude/launch.json` (`"oh-my-agy-hud"` on loopback port `48800..49799`) or auto-spawned on `SessionStart` via `sidecars/hud/main.mjs desktop-serve --host claude` on `47800..48799`. Interactive actions copy prompts cleanly (`clipboard-handoff`), and `subagent-standalone` executes `claude -p --agent <role>`.
- **Codex Desktop**: Auto-spawned idempotently on Desktop `SessionStart` via `sidecars/hud/main.mjs desktop-serve --host codex` on loopback port `47800..48799` for Codex Desktop's in-app Web Preview. `POST /api/dispatch` supports loopback RFC 6455 Codex `app-server` JSON-RPC (`OMAGY_CODEX_APP_SERVER_URL`), `codex exec` (`subagent-standalone`), and `clipboard-handoff`.
- **Desktop Gating & Security Controls**:
  - `OMAGY_DESKTOP_HUD=1` forces auto-start on `'claude'`/`'codex'` (suppressed on plain CLI, VS Code, Cursor, JetBrains, and CI); `OMAGY_DESKTOP_HUD=0` disables Desktop auto-start completely.
  - `OMAGY_HUD_IDLE_TIMEOUT_MS` configures idle shutdown (default 2 hours; postponed while `/api/events` SSE clients remain connected).
  - All HUD modes (`antigravity` and `desktop-serve`) enforce unconditional loopback `Host` header validation (`127.0.0.1`, `localhost`, `[::1]`, `403 forbidden_host`) on every `GET` and `POST`, cross-site `Origin`/`Sec-Fetch-Site` rejection on `POST`, and reject `?token=` query auth on mutating `/api/board/note` and `/api/plugin-update` routes. `desktop-serve` injects dynamic `<meta name="omagy-hud-token">` on `GET /`, stores its `0o600` registry under `runtimeDir()`, and omits `?token=` from `SessionStart` output.

## Presets
- `minimal`: one line, e.g. `[OMA] autopilot:ultragoal | ultragoal:3/7`
- `focused` (default): the minimal line plus each active mode's phase, iteration, and last-update age.
- `full`: focused plus goal/task tables and recent ledger entries.

Accept `$hud --preset=<name>`. A default can be stored in `.omagy/config.json` as `{"hud": {"preset": "focused"}}`.

## Sources (strictly read-only)
- **Read-only `oh-my-agy_state` MCP fast path**: when the `oh-my-agy_state` MCP server is available in the active host, prefer read-only `omagy_status` (plus `omagy_board_query` / `omagy_codebase_map` / `omagy_verify_evidence` as needed) before falling back to reading `.omagy/` files or `sh <plugin>/hooks/run.sh`.
- **Zero-mutation status invariant & live SSE (`/api/status` & `/api/events`)**: `$hud`, `GET /api/status`, and debounced `GET /api/events` (`150 ms` `.omagy/` + `omagy_wiki/` + `omagy_board/` watcher debounce with `computeSnapshotDigest` duplicate suppression and `statusRequiresToken` verification) are strictly observational — never write state files or create `omagy_board/` while rendering. Authenticated HUD mutations are strictly user-initiated: `POST /api/dispatch` via Antigravity's native `agentapi` CLI, `POST /api/workflow-control` for `.omagy/state/pause.json`, `POST /api/board/note` for `omagy_board/*.md` (`create`, `update`, `archive`, and safe 2-step `delete` with `confirm: true`, CAS `expectedHash` `409`, `redactSecrets` `422`, and single-file non-symlink unlink), and `POST /api/plugin-update-check` / `POST /api/plugin-update` / `POST /api/plugin-update-settings` (plus `GET /api/plugin-release-notes`) for the Overview `Plugin & Updates` card (closing SSE watchers before git mutations, freezing `getLiveHudHtml()` on `diskVersion !== bootVersion`, and never calling `process.exit`). `window.addEventListener('message', ...)` rejects null/foreign `event.source` frames and reconnects `/api/events` on `workspace-change`.
- `.omagy/state/*-state.json` and `.omagy/state/sessions/*/*-state.json`: mode, active, current_phase, iteration, updated_at (aggregate across the 5 newest session directories by default, or filter to a requested `--session=<id>`).
- `.omagy/ultragoal/goals.json` and the tail of `ledger.jsonl`: goal counts by status, current goal
- `.omagy/state/team/*/tasks.json`: task counts by status, worker assignments. Show active team boards even when no session `team-state.json` snapshot exists, and hide completed team runs whose `updated_at` is older than 20 minutes in team-only views.
- `.omagy/goals/performance/*/state.json`: baseline vs `lastValidation`
- **Code Health & Technical Debt (`analyzeDiffCodeHealth`, `scanShortcutDebt` & `codeHealth.floorGuard`)**: working-tree function reuse ratio (`used` vs `new` symbols, `reusePct`), open callers of removed symbols (`⚠ N open callers`), the repository `shortcut:` / `ceiling:` debt ledger (`total` markers and `no-trigger` rot risk count), and 5,000ms + `.git/index` & `.git/HEAD` mtime-cached `codeHealth.floorGuard` anti-tampering telemetry (`runFloorGuard`: `ok`, `exitCode`, `deletedTests`, `removedAssertions`, `untrackedBlockers`, `suppressions`, `emptyCatches`, `protectedBlocksModified`, `total`).
- **Diagnostics & Runtime Health (`validateQualityGates` & `doctor.skillEval`)**: configured `.omagy/config.json` quality gates, stale mode detection, recent `.omagy/logs/hook-errors.jsonl` fail-open entries, and mtime-memoized `doctor.skillEval` routing health (`evaluateSkillRouting`: `ok`, `rank1Pct`, `minRank1`, `collisionErrors`, `negativeSurvivalPct`) surfaced as `Skill Eval: PASS (<rank1Pct>%) | FAIL`.
- **Safe Read-Only Artifacts, Skill Docs & Wiki Search (`/api/artifact`, `/api/skill-doc`, `/api/wiki-search` + `#artifact-drawer`)**: `resolveSafeArtifactFile` serves symlink-free allowlisted files under `.omagy/{artifacts,plans,specs,evidence,ultragoal,goals}` (including JSON `Receipt` previews `.omagy/evidence/*.json` and `.omagy/plans/ralplan-review-*.json`, `.omagy/artifacts/{visual-ralph,loft,research,ideas}`, top-level `code-review-*.md` / `handoff-*.md` / `ask-*.md`, `.omagy/plans/*.md`, `.omagy/specs/**/*.md`, and Loft `(?:variant-[a-c]/)?index.html` + local `.js`/`.mjs`/`.css` assets) with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, and `redactSecrets()` applied to `.md`/`.txt`/`.json` responses. `resolveSafeSkillDoc` serves `GET /api/skill-doc` (symlink/`realpathSync`-contained `SKILL.md` + `references/*.md` playbooks from `skills/<dir>/` when clicking `Skills` cards & drawer reference chips), and `GET /api/wiki-search` runs token-gated `queryWikiPages`. `#artifact-drawer` renders JSON receipts, a 3-mode Visual Ralph comparator (`side-by-side`, `split-slider`, `onion-skin`), an opaque-origin `srcdoc` Loft `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` (never `allow-same-origin`, zero token in iframe URL, external scripts/links stripped, local assets & relative ES module imports bundled, active HUD theme variables injected), and XSS-escaped Markdown previews with SDO section headings.
- **Workbench Governance Cards (`Overview`)**: Surfacing mtime-cached Stitch `DESIGN.md` WCAG contrast audits (`validateDesignMd`), Session Transcript Forensics (`scanSessionTranscripts`, with default-collapsed `Top Failure Clusters`), and boolean-only Notification readiness (`{ slack, discord, telegram, webhook, command }`).
- `manage_subagents list` and `manage_task list`: live subagents and background tasks

## Rendering

```text
[OMA] autopilot:ultragoal (iter 1, 4m ago) | ultragoal:3/7 complete | team:qa-sweep 2/5 | tasks:1 bg
```
Then, for focused/full, a small table:

| Mode | Phase | Iter | Updated | Notes |
|---|---|---|---|---|

Flag problems:
- **stale**: active and `updated_at` older than 6h. The Stop hook ignores it; suggest `$cancel` or resuming.
- **stuck**: two recent consecutive continuation nudges without a state change. Check `/tmp/oh-my-agy/*.nudge.json`, or `$TMPDIR/oh-my-agy/` on macOS.
- **inconsistent**: e.g. autopilot at `ultragoal` with no `goals.json`.

If nothing is active, print `[OMA] No active modes` and suggest `$autopilot` or `$ultragoal`.

For a live view, the user can ask you to `schedule` a recurring refresh (e.g. every 5 minutes while a long run is active).

## Structured Session Handoff (`$hud --handoff`)

While default `$hud` status rendering is strictly observational, explicit `$hud --handoff` writes a self-contained continuation artifact before `/compact` or switching to a fresh conversation:

1. **Inspect active state & git status** (redacting any secrets via `redactSecrets` or running `sh <plugin>/hooks/run.sh handoff` when available):
   - Active state files in `.omagy/state/` and `.omagy/state/sessions/<conversationId>/`.
   - `.omagy/ultragoal/goals.json` and the tail of `.omagy/ultragoal/ledger.jsonl` if present.
   - `git status --short` and `git diff --stat` to capture modified and untracked files.
2. **Write the handoff artifact (with SHA-256 & One-Shot Takeover Marker)**:
   - Derive `<slug>` and UTC timestamp (`YYYYMMDDTHHMMSSZ`), write `.omagy/artifacts/handoff-<slug>-<UTC>.md`, and update `.omagy/artifacts/handoff-latest.md`. `sh <plugin>/hooks/run.sh handoff` embeds `<!-- omagy-handoff-sha256: <hex> -->` over the pre-takeover body; on the next `SessionStart` within the 60-minute TTL, `claimOneShotHandoff` verifies the digest, injects the handoff once, and appends a one-shot takeover stamp outside the hashed region so later sessions never re-inject a consumed handoff.
   - **Human-Boundary Scoping**: separate completed/autonomous steps cleanly from explicit human-gated boundaries (pending user confirmations, credentials, remote pushes/releases, or unresolved product forks) so the next session never crosses a human approval boundary silently.

```markdown
# Session Handoff: <title>

- **Created**: `<ISO UTC>`
- **Conversation ID**: `<conversationId>`
- **Active Mode / Phase**: `<mode> (<current_phase>) | none`
- **Branch / Commit**: `<branch> @ <short-sha>`

## 1. Objective & Current Status
<1-3 sentences stating the target outcome and what percentage/stage is complete>

## 2. Completed Work & Verification Evidence
- `<file:line>` — <change summary> (Verified by: `<command>` -> exit `<code / output>`)

## 3. Active Durable State & Artifacts
- State file(s): `.omagy/state/...`
- Plan / Spec: `.omagy/plans/...` or `.omagy/specs/...`
- Ultragoal ledger: `.omagy/ultragoal/goals.json` (`<completed>/<total>` goals complete)
- Working agreements / Wiki updates: `omagy_wiki/...`

## 4. Key Decisions & Adopted Defaults
- `[from-user]` / `[adopted-default]`: <decision + 1-line rationale>

## 5. Open Blockers, Dirty Files & Residual Risks
- Uncommitted files: `<list from git status>`
- Open blockers / next discriminating probe: `<none or exact details>`

## 6. Exact Resume Prompt (Copy-Paste into Next Session)
> Read `.omagy/artifacts/handoff-latest.md` and resume from `<exact next step or $skill command>`.
```

3. **Report**: output the clickable link to `.omagy/artifacts/handoff-<slug>-<UTC>.md`, display the **Exact Resume Prompt**, and remind the user they can now run `/compact` or open a new session safely.
