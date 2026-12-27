# oh-my-agy

Multi-agent workflow layer for [Google Antigravity](https://antigravity.google).

`oh-my-agy` brings structured, evidence-backed agentic engineering to Antigravity with zero external CLI dependencies:
- **Supervised Autopilot**: `/deep-interview -> /ralplan -> /ultragoal` end-to-end delivery (`/autopilot`)
- **Divergent Ideation, Consensus & Migration Planning**: 7-lens divergent concept shaping (`/deep-interview --ideate`), exploratory horizon framing (`/deep-interview --frontier`), lightweight single-lane planning (`/ralplan --light`), Planner -> Architect -> Critic consensus (`/ralplan` with contract-first `api-design.md` and Round-2+ continuity), 5-persona hostile cross-critique (`/ralplan --hyperplan`), strangler-fig & EARS migration plans (`/ralplan --migrate`), and SHA-256 + fake-timeline plan receipts (`plan-hash`, guarded by `plan-attestation-guard`)
- **Durable Goal Ledgers, Shadow Checkpoints & Receipt-Backed Verification**: repo-native `goals.json` + `ledger.jsonl` + compaction-resilient `notepad.md` execution (`/ultragoal`) with test-gated `goal-done`, stash-free index-preserving git checkpoints (`checkpoint` under `refs/omagy/checkpoints/*`), `stale-after-edit` completion freshness guards, Blind-Claim `AdversarialVerify` packets, and 4-tier `RECONCILE` rulings
- **Coordinated Subagent Teams & Arena Bake-Offs**: parallel `executor` worker waves on a leader-owned DAG task board (`/team`, including `--amend` live re-planning and `--arena` multi-candidate bake-offs) with Gemini 4 `inherit`-first work-shape model routing (`flash` for lookup/doc roles, `inherit` for deep/Ultrabrain work) and verified completion evidence
- **Google Stitch 2-Layer `DESIGN.md` & Visual QA**: unified design-system authoring and visual-diff implementation (`/visual-ralph --design`) with 3-level nested YAML tokens, 8 canonical Stitch prose sections, 5 AA-compliant starter presets, pure-Node WCAG 2.1 AA/AAA linting (`validate-design-md`), Craft Floor `A12`–`F9`, and optional `StitchMCP` synchronization
- **Adversarial QA, Dual-Lane Review, Modernization, Threat-Modeling & Ship Gates**: 9-class dynamic QA with browser settle, `hover-layout-shift` (`F8`), and DOM quarantine (`/ultraqa`), Two-Axis + Demolition/ADR code review (`/code-review`, including `--audit [path]`, `--ship`, `--security` `STRIDE` + `OWASP` + `lookout` hazard scans, and `--a11y` `accessibility-auditor`), phased dependency/framework upgrades (`/modernize`), `STRIDE` + OWASP Agentic threat modeling (`/threat-model`), end-to-end versioned & blue-green release engineering (`/release --blue-green`), and fail-closed `semgrep`/`axe` checks (`quality-gate`)
- **Codebase Reuse Map, Anti-Tampering Floor Guard, 56 Audit/CLI Helpers & HUD Telemetry**: shared-first `[oh-my-agy] Codebase map` injection (`codebase-map`), 6-Rung Reuse Ladder, `shortcut:` debt ledger (`scan-debt`), `omagy-ignore-start..end` protected blocks, 10-category `floor-guard`, static & CI audits (`docs-drift`, `coverage-map`, `dep-license-diff`, `mcp-audit`, `ci-audit`, `ci-triage`, `co-change`, `session-turns`, `guidance-inspect`, `evidence-sweep`, `quality-audit`, `pr-program`), shared board & self-updater helpers (`board-add`, `board-list`, `board-query`, `board-update`, `board-archive`, `board-delete`, `board-lint`, `update-check`, `plugin-update`), and `100%` TF-IDF skill routing checks (`skill-eval`) surfaced live in the Aux Pane HUD (`sidecar://oh-my-agy/hud/`)
- **Multi-Lens, Quick & Loop Deep Research**: 5-phase technical, business, idea, and implementation investigations (`/deep-research` with `EV-###` verbatim locators, grade ceilings, and `maskUrl` injection reporting), bounded upstream docs lookups (`/deep-research --quick`), and validator-gated research loops (`/deep-research --loop` with `protected_paths` tamper checks) with Tier A–E source ranking and a 5-dimension `>=85` self-audit
- **21 Role Subagents & 25 Workflow Skills**: spike-verified 3-tier `tools:` YAML frontmatter (`supply-chain-auditor`, `devops-engineer`, `runtime-qa`, `doc-steward`, `database-specialist`, `sre-engineer`, `accessibility-auditor` added cleanly beside the 14-agent core), git-tracked shared contributor board (`/board` under `omagy_board/` with 2-axis `status`/`kind` frontmatter, CAS `409`, and secret `422` gate), zero-quota release checker & 6-topology self-updater (`hooks/omagy-update.mjs`), CI/CD pipeline lifecycle (`/ci` with `--scaffold`, `--run`, `--debug`/`--fix`, `--audit`/`--harden`, `ci-audit`, and `ci-triage`), causal hypothesis tracing (`tracer`), blast-radius & statechart mapping (`/analyze --blast-radius|--statechart`), throwaway & arena prototyping (`/loft --arena`), `stdin`-sandboxed external second opinions (`/ask --doubt`), PR assembly & provider-agnostic loops (`/pr --ship` / `--watch` / `--loop` / `--program`), session handoff (`/hud --handoff` with one-shot SHA-256 takeover), setup/notifications/forensics (`/doctor --setup|--notifications|--init-deep|--session-scan|--session-turns|--guidance|--supervision`), and persistent markdown wiki (`/wiki` with CJK `wiki-query` & dead-ref `wiki-lint`)

All workflow state is plain JSON and Markdown under `.omagy/`, and the lifecycle hooks + strictly read-only MCP server (`oh-my-agy_state` in `mcp/server.mjs`, `7` tools) run on a dependency-free modular Node.js runtime (`hooks/omagy-hook.mjs` `<-` `{hooks/omagy-skill.mjs, hooks/omagy-cli.mjs, hooks/omagy-audit.mjs, hooks/omagy-board.mjs, hooks/omagy-update.mjs, hooks/omagy-host-setup.mjs}` `<-` `hooks/omagy-selftest.mjs`, with `omagy-hook.mjs` loading zero cold modules on lifecycle events).

## Live Auxiliary Pane HUD (`sidecars/hud/`)

`oh-my-agy` includes a modular, zero-dependency Auxiliary Pane workbench (`sidecar://oh-my-agy/hud/`) in [`sidecars/hud/`](sidecars/hud/) so you can monitor active autonomous runs, inspect artifacts, launch skills or subagents, and explore your project wiki without leaving the IDE:

![oh-my-agy Auxiliary Pane HUD](assets/sidecar-hud.webp)

- **How to Open**: Run `/hud` in chat and click `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)`, or toggle **Oh My Agy** in Antigravity's Auxiliary Pane extensions bar.
- **Real-Time Multi-Workspace Workbench**: Streams `.omagy/`, `omagy_wiki/`, and `omagy_board/` changes over debounced `GET /api/events` SSE (`150 ms` watcher debounce + `15 s` fallback poll) with stateful DOM preservation, a top-bar multi-workspace switcher (`?activeRoot=`), inner-folder scope filter chips, one-click `Handoff` (`/hud --handoff`), 4-layer localhost HTTP security (`LOOPBACK_HOST_HEADER_RE` on `GET`+`POST`, cross-site `POST` rejection, `allowQueryToken: false` on mutating endpoints, strict vetted workspace gate, and version-mismatch HTML hot-reload freeze), and a `Cmd/Ctrl+K` Command Palette indexing Views, Skills, Subagents, Artifacts, Wiki pages, and Board notes.
- **Overview Telemetry, Pause/Continue Control, Plugin & Updates Card, DAG Waves & Slide-Over `#artifact-drawer`**: Tracks the `Current Workflow Mode` spotlight with a dynamic 3-state Workspace **`Pause` / `Continue`** execution control (`POST /api/workflow-control`, durable `.omagy/state/pause.json` + hook fence) and contextual remediation buttons (`/cancel`, `/doctor`, `/wiki lint`), Ultragoal & Team Task DAG wave progress with JSON `Receipt` previews (`.omagy/evidence/*.json`, `.omagy/plans/ralplan-review-*.json`), a 3-mode Visual Ralph comparator (`side-by-side`, `split-slider`, `onion-skin`), an opaque-origin `srcdoc` Loft prototype sandbox, Code Health & `floor-guard` KPIs, Google Stitch `DESIGN.md` WCAG contrast checks, Session Transcript Forensics, Notification readiness flags, Doctor diagnostics, and the Overview footer **`Plugin & Updates`** card (zero-quota `HEAD /releases/latest` `302` + `git ls-remote` discovery, on-demand Release Notes preview, 6-topology `--ff-only`/detached self-updater with `previousSha` rollback, humanized install topology labels `Git clone` / `Local edits` / `Plugin repo open` / `Dev symlink` / `Host bundle` / `Managed install`, manual update guidance/`git fetch` box shown only when `updateAvailable === true`, collapsed-by-default `<details class="update-drift-details">` deduplicated sibling host-bundle drift disclosure, and diff-derived `Reload Required` banner linking `customization://oh-my-agy`).
- **Interactive Launchers, 6-Tab Workbench (`Overview`, `Board`, `Wiki`, `Workflows`, `Skills`, `Subagents`), Custom `#hud-dd-portal` Dropdowns & `Board` Controls**: Features neutral `#212121` / `#f5f5f5` surfaces with a floating sticky pill navigation bar (`1`–`6` shortcuts with live `.tab-count` item counts beside `Board`, `Wiki`, `Workflows`, `Skills`, and `Subagents`, plus the `Single-key shortcuts (1–6, /)` toggle in the `#cmd-palette` footer), universal custom dropdowns (`#hud-dd-portal`, `upgradeHudSelects` across `#workspace-root-select`, inline `Skills`/`Subagents` category/lane filters `#skill-category-filter` & `#subagent-lane-filter` beside search, Board forms/filters/cards/drawer, and Visual Ralph compare), unified 1.5px SVG icons, 2×2 workflow launcher tiles, radial telemetry gauges, adaptive `@container` narrow-pane compaction, the **`Board`** tab (`< 580px` List-first / `>= 580px` Kanban+List layout with `440px` max card width List grid, `#board-kanban-track` `← Prev` / `Next →` horizontal scroll, Kanban drag-and-drop card moves across status columns, rendered Markdown card previews including GFM checklists & code snippets, and optional free-text `assignee` badges/search; whole-card click-to-preview keeping status dropdown, `Archive`/`Restore`, and `Autopilot` fenced prompt via `fenceUntrustedContext` on cards; unified `+ New Note` create button (`open-composer`) beside the `List`/`Kanban` toggle and streamlined filter rows; dedicated-repo Git Sync bar with `Pull` (`--ff-only`) and inline-confirmed `Commit & Push` / `Push` via `POST /api/folder-git-sync` with pre-commit `redactSecrets` blocking whenever `omagy_board/.git` or `omagy_wiki/.git` is its own repo; inline `Archived (N)` view toggle `toggle-archived-view`; CAS `409` + secret `422` editing; and safe 2-step `Delete` confirmation inside the preview `#artifact-drawer` requiring `confirm: true` + `expectedHash` + single-file non-symlink unlink), an interactive **Wiki Atlas** (`Atlas` / `List` switch combining a category-grouped `Arc Map` with pixel-aligned SVG Bézier link arcs and a 1-hop `Referenced by` / `Links to` `Connections` navigator) alongside Wiki Health metrics, category distribution bar, server-indexed `/api/wiki-search`, TOC jump chips, computed `[[slug]]` backlinks, `omagy_wiki/log.md` activity, and Working Agreements, animated horizontally scrollable `Workflows` pipelines + phase steppers, inline-editable `agentapi` prompt launchers (`Run in Chat`, `Dispatch into Active Chat`, plus automatic clipboard handoff when no active chat is open), `--flag` composer chips + **clickable `Skills` cards** (`GET /api/skill-doc` rendering `SKILL.md` + `references/*.md` playbooks in a transparent-backdrop `#artifact-drawer`), and Subagent `Model` tier pills (`inherit` | `flash_lite` | `flash` | `pro`).

> See [HOW_TO_USE.md — Section 7](HOW_TO_USE.md#7-live-auxiliary-pane-hud-sidecarshud) for the complete tab, keyboard shortcut, and security reference.

## Requirements

- Antigravity with plugin support (skills, agents, rules, hooks).
- Node.js 18 or newer for lifecycle hooks. Without Node, the hooks fail open and skills still work via the operating rules.

## Layout

```text
oh-my-agy/
├── .gitattributes            # LF line-ending normalization across POSIX & Windows checkouts
├── .github/workflows/ci.yml  # 3-OS GitHub Actions CI matrix (ubuntu, macos, windows on Node 24)
├── plugin.json               # Antigravity manifest (v0.16.2, Antigravity v1 schema · hooks 4 · mcpServers 1)
├── assets/
│   ├── logo.png              # Transparent plugin icon (346x346)
│   └── sidecar-hud.webp      # Live Aux Pane HUD showcase screenshot (<=2 MB WebP)
├── HOW_TO_USE.md             # Complete guide to all 25 skills, 21 subagents, hooks, MCP & recipes
├── rules/AGENTS.md           # always-on operating contract (14.2 KB, <=14.5 KB target)
├── hooks.json                # 4 hooks: SessionStart + PreInvocation routing/wiki, Stop continuation, enabled write-guards, opt-in planning-guard
├── mcp_config.json           # Read-only stdio MCP server manifest (`oh-my-agy_state` · 7 zero-mutation tools)
├── mcp/
│   ├── run.sh                # Pure POSIX Node >=18 launcher for the read-only MCP server
│   └── server.mjs            # Zero-dep stdio JSON-RPC 2.0 MCP server (`omagy_status`, `omagy_wiki_query`, `omagy_wiki_lint`, `omagy_board_query`, `omagy_plan_hash`, `omagy_codebase_map`, `omagy_verify_evidence`)
├── hooks/
│   ├── run.sh                # Pure POSIX Node >=18 locator (2-pass numeric nvm/mise/asdf/nodenv), warm POSIX UDS transport, dual OMAGY_HOST/--host= routing, fail-open lifecycle hooks
│   ├── omagy-daemon.mjs      # cold-safe idle-reaped (15m) POSIX UDS hook worker (0o700/0o600, strict OS env allowlist, server-pinned paths, mtime hot-reload)
│   ├── omagy-hook.mjs        # hot-path hook runtime (~161.7 KiB <170 KB: systemMessage, split PreToolUse guards, lazy transcriptPath reads, Stop continuationActive)
│   ├── omagy-host.mjs        # polyglot Claude/Codex wire codecs, PLUGIN_ROOT/PLUGIN_DATA helpers, 4 embedded lifecycle guards, SSRF/sanitization & bundle drift
│   ├── omagy-host-setup.mjs  # lazy-loaded `host-setup` & `host-validate` generator for Claude Code & OpenAI Codex
│   ├── omagy-skill.mjs       # lazy-loaded non-lifecycle CLI dispatcher + zero-dep `skill-validate` & `skill-init` (`56` CLI subcommands)
│   ├── omagy-cli.mjs         # lazy-loaded zero-dep cold CLI (<87.5 KB; 13 COLD_CLI_EVENTS)
│   ├── omagy-audit.mjs       # lazy-loaded repo & CI audit CLIs (`docs-drift`, `coverage-map`, `dep-license-diff`, `mcp-audit`, `tmpdir-audit`, `ci-audit`, `ci-triage`, `co-change`, `session-turns`, `guidance-inspect`, `evidence-sweep`, `quality-audit`, `pr-program`)
│   ├── omagy-board.mjs       # lazy-loaded shared git-tracked contributor board (`omagy_board/`, 2-axis YAML, CAS `409`, secret `422`, CJK/Hangul `board-query`, `board-delete`, `board-lint`)
│   ├── omagy-update.mjs      # lazy-loaded zero-quota release checker & fail-closed 6-topology self-updater (`HEAD /releases/latest` `302`, `git ls-remote`, rollback, reload boundaries)
│   ├── omagy-selftest.mjs    # lazy-loaded 125-check offline selftest suite (`T1`–`T10`, `T20`–`T89`)
│   └── skill-eval-cases.json # 25-skill positive + owner-paired negative routing benchmark corpus (100% rank-1, 100% negSurvival, 0 collisions)
├── sidecars/hud/             # Modular Desktop-only HUD (`main.mjs` <175 KB + lazy `selftest.mjs` `H1`–`H35` + `catalog-meta.mjs` + `dispatch.mjs` + `ui.mjs` + `client.mjs`; 6 tabs; `on-failure` restart)
├── agents/                   # 21 role subagents (`subagent`/`mainAgent`/`tools` + Gemini 4 `inherit`-first + `commandExecutionPolicy: sandbox`)
└── skills/                   # 25 workflow skills (`5,684`-char descriptions, 100% `skill-eval`) + progressive-disclosure `references/`
```

## Install

Install via Antigravity's plugin CLI or clone directly into one of Antigravity's plugin discovery roots:

```bash
# via Antigravity CLI (recommended when `agy` is available)
agy plugin install https://github.com/Yomudogly/oh-my-agy.git

# or clone into user scope: available in every workspace
git clone https://github.com/Yomudogly/oh-my-agy.git ~/.gemini/config/plugins/oh-my-agy

# or project scope: only this repository (commit it to share with your team)
git clone https://github.com/Yomudogly/oh-my-agy.git .agents/plugins/oh-my-agy
```

Skill updates take effect on the next turn; reload Antigravity to activate newly installed hooks, the Aux Pane HUD sidecar, and the `oh-my-agy_state` MCP server. Then run `/doctor` (or `/doctor --setup` to bootstrap project `AGENTS.md` and `.gitignore`). Add `.omagy/` to your project's `.gitignore`.

On macOS, keep the real plugin directory in the discovery root. Do not make it a symlink into `~/Documents`, `~/Desktop`, or `~/Downloads`, because Antigravity's sandboxed terminal cannot read those folders.

### Update

Use the HUD Overview **`Plugin & Updates`** card (zero-quota check, on-demand Release Notes preview, 1-click update on clean official git checkouts with `previousSha` rollback, and diff-derived `Reload Required` banner) or run the CLI helpers / git pull directly:

```bash
# Check for updates without modifying files
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh update-check

# Apply a specific SemVer tag update (requires explicit --confirm)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh plugin-update --version <X.Y.Z> --confirm

# Or pull directly in a clean git checkout
git -C ~/.gemini/config/plugins/oh-my-agy pull
```

Changes to `skills/`, `agents/`, and `rules/` take effect on the next turn; reload Antigravity when `hooks/`, `sidecars/`, or `mcp/` files change. See [CHANGELOG.md](CHANGELOG.md) for release notes.

### Verify

Run the Antigravity strict schema validator and offline hook, routing, and HUD selftests at any time:

```bash
agy plugin validate --strict ~/.gemini/config/plugins/oh-my-agy                 # -> hooks 4 · mcpServers 1 · skills 25 · agents 21
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh selftest                     # -> {"selftest":"PASS","passed":125,"failed":0}
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh skill-eval --min-rank1 95    # -> SKILL-EVAL: PASS (skills=25, rank1=100%)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh skill-validate ~/.gemini/config/plugins/oh-my-agy/skills --strict
sh ~/.gemini/config/plugins/oh-my-agy/sidecars/hud/run.sh selftest              # -> {"selftest":"PASS","views":6,"skills":25,"subagents":21,"workflows":8,...}
```

### Claude Code & OpenAI Codex Compatibility (Experimental)

> [!WARNING]
> **Experimental Support**: `oh-my-agy` is built and battle-tested primarily for **Google Antigravity**. The **OpenAI Codex** and **Claude Code** adapters below are **experimental** — they pass strict schema, hook-protocol, and selftest suites, but have not yet been exhaustively field-tested and confirmed across every Codex and Claude CLI/Desktop workflow. Please report edge cases on GitHub Issues.

The canonical repository stays pure Antigravity while generating and validating host-native, **self-contained copy installs by default** (zero symlinks to Antigravity; pass `--symlink` only if contributing from a live checkout).

#### 1. Global Install — Standalone (No Antigravity Required)

**OpenAI Codex / Codex Desktop** (installs into `~/.codex`, or `$CODEX_HOME` if set):

```bash
git clone https://github.com/Yomudogly/oh-my-agy.git /tmp/oh-my-agy
sh /tmp/oh-my-agy/hooks/run.sh host-setup codex
sh /tmp/oh-my-agy/hooks/run.sh host-validate codex --strict --json
rm -rf /tmp/oh-my-agy
```

**Claude Code / Claude Desktop** (installs into `~/.claude`, or `$CLAUDE_CONFIG_DIR` if set):

```bash
git clone https://github.com/Yomudogly/oh-my-agy.git /tmp/oh-my-agy
sh /tmp/oh-my-agy/hooks/run.sh host-setup claude
sh /tmp/oh-my-agy/hooks/run.sh host-validate claude --strict --json
rm -rf /tmp/oh-my-agy
```

*(Add `--codex-home /custom/path` only if installing into a non-default Codex folder; `/tmp/oh-my-agy` is safe to delete after validation because all bundle files are copied standalone.)*

#### 2. Global Install — From an Existing Antigravity Checkout

If you already cloned `oh-my-agy` at `~/.gemini/config/plugins/oh-my-agy`:

```bash
# OpenAI Codex / Codex Desktop
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup codex
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate codex --strict --json

# Claude Code / Claude Desktop
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup claude
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate claude --strict --json
```

#### 3. First-Run Activation (Codex & Claude Code)

- **OpenAI Codex / Codex Desktop**:
  - Registers a native local Codex UI plugin (`oh-my-agy@oh-my-agy-local`) across `~/.codex/marketplaces/oh-my-agy`, `~/.codex/plugins/cache/oh-my-agy-local/oh-my-agy/<version>`, `~/.codex/plugins/oh-my-agy`, `~/.codex/agents/*.toml`, adapted `~/.codex/AGENTS.md` (zero `Antigravity`/`sidecar://` mentions), bundled read-only MCP server (`mcp/` + resolved `.mcp.json` for user-scope plugins, or `[mcp_servers.oh-my-agy_state]` for project-scope `.codex/config.toml`), and `~/.codex/config.toml` (`[agents].enabled = true` and `[features].hooks = true`, stripping deprecated `[features].multi_agent` while preserving foreign `[mcp_servers]`, `[projects]`, and `[hooks.state]`). Legacy duplicate `oh-my-agy` entries in `~/.codex/hooks.json` and `~/.codex/skills/` are automatically cleaned without touching `.system/` or custom user files.
  - Reload Codex Desktop so **Oh My Agy** appears under **Installed Plugins** (note: Codex's plugin detail UI currently lists **Skills** and **Hooks**, while custom role agents load from `~/.codex/agents/*.toml` and `[agents.<role>]` in `config.toml`), approve hooks once via `/hooks`, and run `/hud` (or `$hud`) inside Codex Desktop to launch/reuse the localhost HUD (`#212121` theme, Copy-only prompt buttons) and print a clickable `[oh-my-agy HUD](http://127.0.0.1:<port>/)` link.
- **Claude Code / Claude Desktop**:
  - Installs a standalone `~/.claude/plugins/oh-my-agy` bundle and adapted global rules at `~/.claude/rules/oh-my-agy.md`. Load the plugin in Claude Code sessions with `claude --plugin-dir ~/.claude/plugins/oh-my-agy`.

#### 4. Updating Codex & Claude Code Setups

Updating an existing installation uses the exact same `host-setup` command — it idempotently refreshes standalone copied files, updates the versioned Codex plugin cache (`~/.codex/plugins/cache/oh-my-agy-local/oh-my-agy/<version>`), refreshes adapted rules, and migrates `config.toml` flags without overwriting your MCP servers, `[projects]`, `[hooks.state]`, or custom skills:

```bash
# Option A: If you keep the clone at ~/.gemini/config/plugins/oh-my-agy
git -C ~/.gemini/config/plugins/oh-my-agy pull
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup codex
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate codex --strict --json
# (Replace `codex` with `claude` to update Claude Code)
```

```bash
# Option B: Standalone update without keeping a local clone
git clone https://github.com/Yomudogly/oh-my-agy.git /tmp/oh-my-agy
sh /tmp/oh-my-agy/hooks/run.sh host-setup codex
sh /tmp/oh-my-agy/hooks/run.sh host-validate codex --strict --json
rm -rf /tmp/oh-my-agy
```

After updating, reload Codex Desktop (or start a fresh Claude Code session). If a Desktop HUD daemon from the prior version is already running, restart it before running `/hud` again:

```bash
pkill -f "sidecars/hud/main.mjs desktop-serve" || true
```

#### 5. Single-Project Install (Optional — Run Inside a Repo)

```bash
# OpenAI Codex (writes <repo>/.codex/ + repo AGENTS.md)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup codex --workspace .
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate codex --workspace . --strict --json

# Claude Code / Claude Desktop (writes <repo>/.claude/ + .claude/launch.json HUD Preview)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup claude --workspace .
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate claude --workspace . --strict --json
```

- **Desktop-Only HUD Preview**: Auto-started loopback `desktop-serve` previews run **only on Desktop apps** (Claude Desktop `.claude/launch.json` `oh-my-agy-hud` on `48800..49799` or daemon `47800..48799`, and Codex Desktop Web Preview on `47800..48799`, plus `sidecars/hud/run.sh desktop-ensure` on demand). Plain CLI, IDE extensions, and CI never spawn the HUD daemon unless `OMAGY_DESKTOP_HUD=1` is set on a Desktop session (`OMAGY_DESKTOP_HUD=0` forces off).

Antigravity's sandboxed terminal may deny reading plugin files directly. If the selftest prints `Operation not permitted`, run it with sandbox bypass. The hooks themselves are unaffected: they write `$TMPDIR/oh-my-agy/<conversationId>.routing.json` on every user message, which is the quickest live health check.

### Uninstall

Delete the plugin directory and restart Antigravity. Workspace `.omagy/` and `omagy_wiki/` folders remain until you remove them.

## Usage

> **Full Guide**: See **[HOW_TO_USE.md](HOW_TO_USE.md)** for a complete walkthrough of all 25 skills (with flags and examples), all 21 role subagents, `.omagy/` state & crash-resilient ledgers, `omagy_wiki/` & `omagy_board/` workflows, lifecycle hooks, all 56 CLI utilities, and end-to-end recipes.

In Antigravity, trigger skills with `/<skill>` in chat (for example `/autopilot build X`, `/deep-research --technical "topic"`, `/visual-ralph --design`, `/code-review --security`, `/threat-model`, `/modernize`, `/release`, `/hud --handoff`, `/cancel`). `$<skill>` is also supported by the `PreInvocation` hook as an alias.

| Skill | Purpose |
|---|---|
| `/autopilot` | supervised `/deep-interview -> /ralplan -> /ultragoal` delivery |
| `/deep-interview` | Socratic interview with ambiguity scoring, `--ideate` 7-lens divergent concept shaping, `--frontier` exploratory framing, `--autoresearch` loop specs, and Two-Filter owner-decision gating (via `ask_question`) |
| `/ralplan` | Planner -> Architect -> Critic consensus planning (`--hyperplan` 5-persona tournament, `--light` single-lane plan, `--interview`, `--review`, `--migrate` strangler/EARS plan, contract-first `api-design.md`, and SHA-256 `plan-hash` receipt) |
| `/ultragoal` | durable `goals.json` + `ledger.jsonl` + `notepad.md` execution with `goal-done` (`dirty_hash`), stash-free git `checkpoint`, `plan-hash verify`, and Blind-Claim `AdversarialVerify` |
| `/team` | parallel `executor` subagent workers on a leader-owned DAG task board (`--amend` live task edits, `--arena` isolated bake-offs) with verified completion evidence |
| `/code-review` | independent `code-reviewer` + `architect` lanes (`Confidence: HIGH\|MEDIUM\|LOW`, `--re-review`, `--audit [path]` lean audit, `--ship` production readiness, `--security` `STRIDE` + `OWASP` + `lookout` hazard check, `--a11y` `accessibility-auditor` WCAG 2.2/ARIA APG audit) |
| `/ultraqa` | 9-class trigger-mapped adversarial e2e QA cycles with `failure-sig` deduplication, `hover-layout-shift` (`F8`), and browser settle/DOM quarantine |
| `/deep-research` | 4-lens deep research (`--technical`, `--business`, `--idea`, `--implementation`) with `EV-###` verbatim locators, grade ceilings, `maskUrl` injection reporting, `>=85` self-audit, `--quick` upstream docs lookup, and `--loop` validator-gated iteration (`protected_paths`) |
| `/analyze` | 6-tier evidence root-cause synthesis (`--deep` parallel `tracer`, `--audit [path]` lean audit, `--blast-radius` caller impact, `--statechart` Mermaid `stateDiagram-v2`) |
| `/visual-ralph` | visual-diff frontend loop (`hover-layout-shift` `F8`) + `--design` Google Stitch 2-Layer `DESIGN.md` authoring, 5 AA starter presets, `validate-design-md` WCAG linter, and `StitchMCP` sync |
| `/loft`, `/ai-slop-cleaner`, `/pr` | throwaway & `--arena` prototyping, 4-pass anti-slop cleanup (`--comments`, `--agent-docs`, `--unslop` via `quality-audit`), and PR assembly (`--ship`, `--watch`, provider-agnostic `--loop` with Ask-First remote writes, `--program` via `pr-program`, and `co-change`) |
| `/modernize`, `/threat-model`, `/release`, `/ci` | phased dependency/framework upgrade waves (`--plan`, `--dry-run`, `--wave`), trust-boundary `STRIDE` + OWASP Agentic/MCP risk modeling, versioned release readiness & operator-gated `--blue-green` rollout playbooks, and CI/CD pipeline lifecycle (`--scaffold`, `--run`, `--debug`/`--fix`, `--audit`/`--harden`) across GitHub Actions, Bitbucket Pipelines, GitLab CI, and Dockerfiles with `ci-audit`, `ci-triage`, and Ask-First remote mutations |
| `/performance-goal` | evaluator-gated benchmark optimization loops (`protected_paths`, CWV/SQL/cache domain playbooks) and read-only CWV `--audit` scorecards |
| `/ask` | read-only `stdin`-sandboxed second opinion and `--doubt` blind-claim critique from local `claude` / `gemini` / `codex` CLIs |
| `/wiki` | repo markdown wiki (`omagy_wiki/index.md`), working agreements (`omagy_wiki/agreements.md`), CJK `wiki-query`, and dead-ref `wiki-lint` |
| `/board` | git-tracked shared contributor board (`omagy_board/<YYYYMMDD>-<6hex>-<slug>.md`) supporting `add`, `list`, `query`, `view`, `move`, `archive`, `lint`, `promote`, and `delete` with 2-axis `status`/`kind` frontmatter, CAS `409`, and secret `422` gate |
| `/hud`, `/cancel`, `/doctor`, `/skill` | live SSE 6-tab Aux Pane HUD (`sidecar://oh-my-agy/hud/`, `Cmd/Ctrl+K` palette, `#artifact-drawer`, `Board` tab, Overview `Plugin & Updates` card, Skill `SKILL.md` previews, 8 stateful workflows) & `--handoff` packets, exact-scope cancellation, diagnostics & setup (`--setup`, `--notifications`, `--init-deep`, `--session`, `--session-turns`, `--session-compare`, `--session-scan`, `--guidance`, `--supervision`), and full skill authoring lifecycle (`init`, `validate`, `sync`, `eval`, `test`, `extract`, `.agents/skills.json`) |

## Architecture & Runtime Notes

- **Hooks, Warm POSIX UDS Worker, `systemMessage` Protocol, Embedded Guards & Compaction Recovery**: On POSIX hosts, `hooks/run.sh` routes lifecycle events to a default-on idle-reaped (`15 min`) single-UID UDS worker (`hooks/omagy-daemon.mjs`, `0o700`/`0o600` no-`+`-ACL verification, strict minimal base-OS env allowlist, server-pinned execution/config paths, automatic mtime hot-reload, and transparent stdin-preserving cold Node fallback on Windows, overrides, or `OMAGY_HOOK_DAEMON=0`). `SessionStart` and `PreInvocation` strip UTF-8 BOMs, sanitize `[Message ...]` / `<SYSTEM_MESSAGE>` / `<CONTEXT_SUMMARY>` relay blocks (`sanitizeRelayedText`) alongside code fences, blockquotes, URLs, quotes, negations, and help queries before `/skill` / `$skill` detection, and emit `{ systemMessage: { systemMessage, metadata? } }` steps deterministically capped at `<= 6,000` chars (with `metadata.user_markdown` on user-facing notices). `SessionStart` embeds `.omagy/evidence/.gitignore` creation + 30-day TTL `evidence-sweep`, `plan-attestation-guard` (`prd_normalized_hash` `[PLAN CHANGED]` drift warnings), and one-shot SHA-256 `handoff` takeover (`<!-- omagy-handoff-claimed: ... -->`). When `<CONTEXT_SUMMARY>` compaction is detected (`compactionEpoch`), `PreInvocation` automatically re-injects `omagy_wiki/` (`<= 3,500` chars, expiry-filtered & secret-redacted) plus `.omagy/ultragoal/notepad.md` (`<= 2,000` chars). A lazy folder-grouped shared-first `[oh-my-agy] Codebase map` (`<= 1,800` chars, opt-out via `OMAGY_MAP=0`) and nested subdirectory `AGENTS.md` / child `omagy_wiki/` files (discovered via canonicalized lazy `transcriptPath` read-tracking) are injected on demand.
- **Bounded Continuation, `continuationActive`, Context-Overflow Bail-Out & Freshness/Drift Guards**: `Stop` exits immediately on context-overflow errors (`isContextOverflowStop`) or repeat `continuationActive: true` turns without state changes, re-enters active autonomous loops at most 2 consecutive times without a state update, honors `awaiting_confirmation` holds, and enforces permission-denial / user-refusal finality (`blocked`). On completion claims, `checkVerificationFreshness` inspects the trailing `<= 512 KB` of the transcript to nudge once (`runtimeFile(conv, 'freshness')`) when code files outside `.omagy/`, `omagy_wiki/`, and `<appDataDir>/brain/` were edited after the last passing test or when the last test failed, while `scanDiffBlockers` (`runtimeFile(conv, 'drift')`) catches left-behind blockers, unexempted suppressions, bare empty `catch` blocks, protected-block tampering, and `open-caller:<symbol>` broken call sites.
- **Split Write-Only `PreToolUse` Guards**: `hooks.json` splits `PreToolUse` into **`oh-my-agy-write-guards`** (enabled by default, `--guard-scope=write`, write-only matcher — zero `read_file`/`view_file` hot-path overhead, using lazy `transcriptPath` read-tracking to enforce `notifications-guard`, `append-only-guard`, `agreements-guard`, `generated-file-guard`, `protected-block-guard`, and `write-existing-file-guard`) and **`oh-my-agy-planning-guard`** (opt-in, `--guard-scope=planning`, enforcing planning-phase & `ralplan_gate` write boundaries).
- **Read-Only MCP Server (`oh-my-agy_state`)**: `mcp_config.json` + `mcp/run.sh` + `mcp/server.mjs` expose 7 read-only, zero-shell, workspace-contained JSON-RPC 2.0 tools (`omagy_status`, `omagy_wiki_query`, `omagy_wiki_lint`, `omagy_board_query`, `omagy_plan_hash`, `omagy_codebase_map`, `omagy_verify_evidence`) audited by `mcp-audit`, while `sh <plugin>/hooks/run.sh` remains available as the cross-host CLI fallback.
- **Shared Contributor Board & Zero-Quota Self-Updater (`hooks/omagy-board.mjs`, `hooks/omagy-update.mjs`)**: `omagy_board/` stores flat immutable-filename Markdown notes with 2-axis `status`/`kind` frontmatter, zero committed `omagy_board/index.md`, zero `SessionStart` injection overhead, `0o644` atomic writes, CAS `expectedHash` (`409`), pre-write `redactSecrets` blocking (`422`), safe 2-step `delete` (`confirm: true` + CAS `expectedHash` + single-file non-symlink unlink), CJK + Korean Hangul lexical ranking, and 12 guard/exclusion/watcher mirrors across hooks, audit, host-setup, and HUD SSE. `hooks/omagy-update.mjs` checks GitHub releases via zero-quota `HEAD /releases/latest` `302` + async `git ls-remote` fallback, fetches on-demand release notes (`<= 128 KB`), detects 6 plugin topologies without macOS `/var` false positives, executes fail-closed `--ff-only`/detached tag updates with `previousSha` rollback, classifies diff-derived reload boundaries, and flags deduplicated stale sibling Claude/Codex host bundles (`collectSiblingHostBundleDrift`, 1 entry per host preferring primary non-cache bundles).
- **Live Aux Pane HUD, Slide-Over Drawer, Board Tab & 4-Layer Localhost Security**: `sidecars/hud/{main,ui,client,dispatch,catalog-meta}.mjs` (with lazy-loaded `sidecars/hud/selftest.mjs` keeping `main.mjs < 175 KB` and `"restart_policy": "on-failure"`) serve the live 6-tab `sidecar://oh-my-agy/hud/` web UI in order **`Overview`, `Board`, `Wiki`, `Workflows`, `Skills`, `Subagents`** (`1`–`6` shortcuts with live `.tab-count` badges beside nav labels and `Single-key shortcuts (1–6, /)` toggle in the `#cmd-palette` footer) with **8** stateful `WORKFLOW_BLUEPRINTS`, debounced `GET /api/events` SSE (`150 ms` watcher debounce + `15 s` poll fallback + digest-diffed DOM preservation), universal custom dropdown portal (`#hud-dd-portal`, `upgradeHudSelects` on `#workspace-root-select`, inline `#skill-category-filter` / `#subagent-lane-filter` dropdowns beside search, Board forms/filters/cards/drawer, and Visual Ralph compare), `?activeRoot=` workspace & scope filtering, `Cmd/Ctrl+K` Command Palette, a Slide-Over `#artifact-drawer`, `Overview` `Plugin & Updates` card (`POST /api/plugin-update-check`, `POST /api/plugin-update`, `POST /api/plugin-update-settings`, `GET /api/plugin-release-notes`, `60 s` stale-while-revalidate async topology cache, `isMainModule`-only default-ON `autoCheckUpdates`, humanized topology labels, `updateAvailable === true` manual guidance gate, and collapsed `<details class="update-drift-details">` host-bundle drift disclosure), full `Board` CRUD (`GET/POST /api/board/note`, whole-card click-to-preview with `Archive`/`Restore` + `Autopilot` fenced prompt via `fenceUntrustedContext` on cards, inline `Archived (N)` toggle `toggle-archived-view`, 2-step `Delete` confirmation in preview drawer, `#board-kanban-track` `← Prev` / `Next →` horizontal scroll, List view `440px` max card grid), and 4-layer localhost HTTP hardening across Antigravity and `desktop-serve` (unconditional `LOOPBACK_HOST_HEADER_RE` on `GET`+`POST`, cross-site `Origin`/`Sec-Fetch-Site` rejection on `POST`, `allowQueryToken: false` + `maxBodyBytes` on mutating endpoints, strict vetted workspace gate, and `createLiveHudHtmlLoader` freezing HTML hot-reload when `diskVersion !== bootVersion`).
- **21 Subagents & Scoped Tooling**: `agents/*.md` defines 21 specialized subagents with `subagent: true`, `mainAgent: false`, 3-tier `tools:` YAML arrays (`6` write roles, `13` repo-inspecting read-only roles with `commandExecutionPolicy: sandbox` including `accessibility-auditor`, `2` pure read/web roles), Gemini 4 `inherit`-first routing (`model: flash` on `explore`/`doc-steward` only, zero `model: pro` pins), `context7` and `codegraph_explore` fast paths, and built-in `self` / `research` fallback support.

## License

[MIT](LICENSE). See [LICENSE](LICENSE) for full copyright notices.

## Credits

`oh-my-agy` synthesizes workflows, multi-agent patterns, and guardrails inspired by and adapted from:
- **[oh-my-codex (OMX)](https://github.com/Yeachan-Heo/oh-my-codex)** by Yeachan Heo — foundational workflow chain (`deep-interview -> ralplan -> ultragoal`), durable state contracts, team evidence validation, and project wiki architecture.
- **[oh-my-claudecode (OMC)](https://github.com/Yeachan-Heo/oh-my-claudecode)** by Yeachan Heo — causal `tracer` agent, `code-simplifier` agent, `/loft` prototyping, `/pr` paper-trail assembly, Two-Axis + Demolition/ADR code review, session state isolation, and completion drift guards.
- **[oh-my-openagent / oh-my-opencode (OMO)](https://github.com/code-yeongyu/oh-my-openagent)** by Yeongyu Kim — explore-first `CLEAR`/`UNCLEAR` intent routing, Two-Filter owner-decision gating, `--hyperplan` 5-persona hostile cross-critique, `DoneClaim` / `AdversarialVerify` (`product` vs `harness` triage), `/handoff`, work-shape model routing, working-agreement ledgers, subdirectory `AGENTS.md` discovery, unread-overwrite guards, `check-test-junk` test-smell scanning, and `eval-integrity` audits.
- **[superpowers](https://github.com/obra/superpowers)** by Jesse Vincent — tactical TDD/debugging/verification gate functions (`Name the Break`, 4-layer defense-in-depth, condition-based waiting, `find-polluter` bisection, Red-Green revert verification), pre-assembled review packages & `--re-review` calibration, 4-state worker status (`COMPLETED_WITH_CONCERNS`, `NEEDS_CONTEXT`), `cost_if_wrong` review rulings, `$doctor --session` 7-dimension transcript forensics, and `$skill test` subagent pressure testing & SDO hygiene.
- **[Ponytail](https://github.com/dietrichgebert/ponytail)** (`@dietrichgebert/ponytail`) by Dietrich Gebert — shared-first codebase export map (`codebase-map` session & subagent brief injection), 6-Rung Reuse Ladder & Minimal Complete Change, Risky-Logic Test Rule, `shortcut: <ceiling>, <when to upgrade>` debt ledger (`scan-debt`), git-diff reuse & open-caller drift guard (`analyzeDiffCodeHealth`), caller-grep review rule, 4-part finding schema (`Location` + `Symptom` + `Why` + `Fix`), `Lean: -<N> lines` estimates, and `--audit` whole-repo quality & lean audit mode.
- **[addyosmani/agent-skills](https://github.com/addyosmani/agent-skills)** by Addy Osmani — calibrated anti-tampering floor guards (`floor-guard`, `omagy-ignore` protected blocks, structured suppression & empty-`catch` exemptions), TF-IDF skill routing benchmarks (`skill-eval`), fail-closed scanner gates (`quality-gate`), `--ideate` 7-lens divergent concept shaping, `--doubt` blind-claim verification & 4-tier `RECONCILE`, `--ship` production readiness & CWV Metric-Honesty playbooks, and OWASP LLM01–LLM10 / Expand-Contract specialist guardrails.
