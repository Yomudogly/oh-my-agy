# How to Use `oh-my-agy`

This guide covers every workflow skill, role subagent, live HUD sidecar tab, read-only MCP tool, hook, state file, CLI utility, and practical recipe in **`oh-my-agy` (`v0.16.2`)** for Google Antigravity (and experimental adapters for Anthropic Claude Code / Claude Desktop and OpenAI Codex / Codex Desktop).

---

## Table of Contents

1. [How Invocations Work (`/` vs `$` vs Natural Language)](#1-how-invocations-work--vs--vs-natural-language)
2. [Choosing the Right Workflow Lane](#2-choosing-the-right-workflow-lane)
3. [All 25 Workflow Skills (With Flags & Examples)](#3-all-25-workflow-skills-with-flags--examples)
   - [3.1 Discovery, Analysis & Prototyping](#31-discovery-analysis--prototyping)
   - [3.2 Planning & Consensus](#32-planning--consensus)
   - [3.3 Autonomous, Parallel & Visual Execution](#33-autonomous-parallel--visual-execution)
   - [3.4 Verification, QA, Modernization, Threat Modeling, Cleanup & Release](#34-verification-qa-modernization-threat-modeling-cleanup--release)
   - [3.5 Knowledge, Continuity & Plugin Operations](#35-knowledge-continuity--plugin-operations)
4. [All 21 Role Subagents & How Delegation Works](#4-all-21-role-subagents--how-delegation-works)
5. [Durable State (`.omagy/`), Ledgers & Resuming Work](#5-durable-state-omagy-ledgers--resuming-work)
6. [Project Wiki (`omagy_wiki/`), Contributor Board (`omagy_board/`) & Subdirectory `AGENTS.md`](#6-project-wiki-omagy_wiki-contributor-board-omagy_board--subdirectory-agentsmd)
7. [Live Auxiliary Pane HUD (`sidecars/hud/`)](#7-live-auxiliary-pane-hud-sidecarshud)
8. [Lifecycle Hooks & CLI Utilities (56 Total)](#8-lifecycle-hooks--cli-utilities-56-total)
9. [End-to-End Recipes](#9-end-to-end-recipes)

---

## 1. How Invocations Work (`/` vs `$` vs Natural Language)

In Antigravity, you can trigger `oh-my-agy` workflows in three ways:

1. **Slash Command (`/skill`) — Primary in Antigravity**:
   Type `/` in the chat input to pick any `oh-my-agy` skill from the autocomplete menu, or type it directly in your prompt:
   ```text
   /autopilot Add WebAuthn passkey login with fallback recovery codes
   /ralplan --hyperplan Design our multi-region billing webhook pipeline
   /visual-ralph --design Create a Stitch DESIGN.md using the modern-saas-indigo preset
   /code-review --security
   /hud --handoff
   ```
2. **Dollar Alias (`$skill`) — Explicit Hook Routing**:
   The `PreInvocation` hook also recognizes `$<skill>` (left-to-right), while stripping relayed `[Message]` / `<SYSTEM_MESSAGE>` / `<CONTEXT_SUMMARY>` blocks, code fences, quotes, and negations:
   ```text
   $ralplan --light Refactor the token refresh middleware
   ```
3. **Natural-Language Routing**:
   Even without a slash command, `oh-my-agy` routes clear intent phrases automatically:
   - `"analyze ..."`, `"investigate ..."`, `"why does ..."` -> `/analyze`
   - `"deep research ..."` -> `/deep-research`
   - `"deep interview"`, `"interview me"`, `"don't assume"` -> `/deep-interview`
   - `"cancel"`, `"stop the workflow"` -> `/cancel`
   - `"continue"`, `"resume"`, `"keep going"` -> resumes the active `.omagy/state/*-state.json` from its `current_phase`

---

## 2. Choosing the Right Workflow Lane

Before starting a task, pick the lightest lane that matches your risk and ambiguity:

```text
Is the task small, clear, and local?
 ├── YES ──> Just ask normally (Solo mode: understand -> execute -> verify -> report)
 └── NO
      ├── Are requirements/boundaries ambiguous? ──> /deep-interview (or --ideate)
      ├── Do we need to see/feel a fork or bake off candidates? ──> /loft (or /loft --arena)
      ├── Do we need a design system (`DESIGN.md`) first? ──> /visual-ralph --design
      ├── Do we need a quick single-lane plan? ──> /ralplan --light
      ├── Is this high-stakes architecture or a migration? ──> /ralplan (--hyperplan | --migrate)
      ├── Do you want hands-off end-to-end delivery? ──> /autopilot
      ├── Do we already have an approved spec/plan?
      │    ├── Sequential multi-goal execution ──> /ultragoal
      │    └── Parallel multi-file worker execution ──> /team (or /team --arena | --amend)
      └── Is the code written and needs hardening, upgrading, CI/CD, or shipping?
           ├── CI/CD pipeline scaffold, run, triage, or audit ──> /ci (--scaffold | --run | --debug | --fix | --audit | --harden)
           ├── Phased dependency/framework upgrade ──> /modernize (--plan | --dry-run | --wave)
           ├── STRIDE & agentic/MCP threat model ──> /threat-model
           ├── Dynamic adversarial QA ──> /ultraqa
           ├── De-slop / refactor cleanup ──> /ai-slop-cleaner
           ├── Merge, security, or ship review ──> /code-review (--security | --ship | --audit)
           ├── Review-ready PR description ──> /pr (--ship | --watch)
           └── Versioned release preparation ──> /release
```

---

## 3. All 25 Workflow Skills (With Flags & Examples)

### 3.1 Discovery, Analysis & Prototyping

#### `/deep-research` — Multi-Lens Deep Research, Quick Docs Lookup & Validator-Gated Loops
Runs a 5-phase investigation across **Technical**, **Business**, **Idea / Product**, and **Implementation** lenses: terminological scoping, Boolean query matrix generation (`hooks/run.sh research-matrix`), parallel subagent harvest (`explore`, `researcher`, `architect`, `planner`, `critic`), Tier A–E source ranking with `[VERIFIED]` / `[DERIVED]` / `[ASSUMED]` claim tags + verbatim `EV-###` locators + verified-evidence grade ceilings + `maskUrl` prompt-injection event logging (`.omagy/artifacts/research/<slug>-injection-report.json`), dialectical contradiction resolution, Mermaid systemic modeling, and a deterministic 5-dimension `>= 85/100` self-audit (`hooks/run.sh audit-research`). Also supports fast official-docs lookups (`--quick`) and stateful validator-gated research loops (`--loop` with `protected_paths` tamper checks).
- **Flags**:
  - `--technical`: Architecture tradeoffs, algorithms, scaling benchmarks, failure modes, and RFCs/standards.
  - `--business`: TAM/SAM/SOM, ICP & pain points, competitive moats, unit economics, pricing, and GTM risk.
  - `--idea`: First-principles problem validation, jobs-to-be-done, contrarian insight, MVP wedge, and kill criteria.
  - `--implementation`: Codebase touchpoint map, SDK/package comparison, API version constraints, and migration/test plan.
  - `--quick`: Bounded read-only lookup combining repo usage (`explore`) with official version-aware upstream docs (`researcher` via `context7` + web search) and an **Intent-vs-Reality Diff** without creating `.omagy/state/`.
  - `--loop`: Stateful validator-gated research iteration backed by `.omagy/state/autoresearch-state.json` until an explicit validator command exits `0` or `architect` review passes.
- **Outputs**: `.omagy/artifacts/research/deep-research-<slug>-<UTC>.md`
- **Examples**:
  ```text
  /deep-research --technical "HNSW vs DiskANN vector indexing tradeoffs at 50M vectors"
  /deep-research --quick "Recommended Next.js 15 caching strategy for authenticated API routes"
  /deep-research --loop "Benchmark top 3 SQLite WAL tuning profiles until scripts/validate-report.sh passes"
  ```

#### `/analyze` — Grounded Repository, Root-Cause, Blast-Radius & Statechart Analysis
Read-only cross-file investigation using a **6-tier Evidence Strength Hierarchy** (`[T1]` Direct runtime reproduction down to `[T6]` Structural inference), an **Intent-vs-Reality Diff** table (`Match | Undocumented | Broken | Stale`), and a mandatory self-disconfirmation rebuttal pass.
- **Flags**:
  - `--deep`: Spawns up to **3 parallel `tracer` subagents** on competing hypotheses (`H1`, `H2`, `H3`) before synthesizing.
  - `--audit [path]`: Runs a read-only whole-repo (or subtree) quality & lean audit using `codebase-map` and `scan-debt`, ranking structural bloat (`Lean: -<N> lines`), duplicate helpers, and un-triggered `shortcut:` debt.
  - `--blast-radius <symbolOrPath>`: Maps direct and transitive callers, contract boundaries, and regression test surface (`references/blast-radius-and-statechart.md`, leveraging `codegraph_explore` when indexed).
  - `--statechart <moduleOrFlow>`: Extracts explicit states, guards, transitions, and unreachable/deadlock edges as a verified Mermaid `stateDiagram-v2`.
- **Examples**:
  ```text
  /analyze Why does session refresh race when two tabs wake from sleep?
  /analyze --deep Trace why webhook retries occasionally duplicate ledger rows
  /analyze --blast-radius src/auth/tokenService.ts
  /analyze --statechart src/payments/checkoutMachine.ts
  /analyze --audit src/
  ```

#### `/deep-interview` — Socratic Requirements Interview & Divergent Ideation (`--ideate`)
Runs an **Explore-First** codebase pass, computes a weighted ambiguity score across Intent, Outcome, Scope, Constraints, Success Criteria, and Context, applies the **Two-Filter + Owner-Decision Survival Gate** (never asks discoverable facts; uses Antigravity's interactive `ask_question` UI), checks **Phase 0 Capability Map DAGs** (`>= 3` capabilities) and `"Want vs. Should Want"` XY-problem probes, and builds an **Affected User Ideal State & Gap Table** with `Always / Ask First / Never` boundaries.
- **Flags**:
  - `--quick`: Threshold `<= 0.30`, max 5 rounds
  - `--standard` (default): Threshold `<= 0.20`, max 12 rounds
  - `--deep`: Threshold `<= 0.15`, max 20 rounds
  - `--ideate`: Divergent-to-convergent concept shaping (`How Might We` reframing, `5–8` variations across 7 lenses, `Painkiller vs Vitamin` + 6-Tier Differentiation, `Must/Should/Might Be True` assumption audit) saved to `.omagy/artifacts/ideas/<slug>.md` before converging into Phase 2 Socratic crystallization
  - `--frontier`: Exploratory horizon mode for open-ended/ambitious systems (widens lateral option mapping before converging; paired with bounded fast paths in `references/scoring-and-templates.md`)
  - `--autoresearch`: Interviews specifically to define a validator-gated `/deep-research --loop` contract
- **Outputs**: `.omagy/artifacts/ideas/<slug>.md` (`--ideate`), `.omagy/interviews/<slug>-<UTC>.md`, and `.omagy/specs/deep-interview-<slug>.md`
- **Examples**:
  ```text
  /deep-interview Build a tenant-isolated audit log export system
  /deep-interview --ideate Explore product wedges for developer incident replay
  /deep-interview --quick Add dark mode support to the dashboard
  ```

#### `/loft` — Shape-Before-Steel Throwaway Prototyping & `--arena` Bake-Offs
Settles a logic or UI design fork that prose cannot resolve by building a self-contained throwaway prototype under `.omagy/artifacts/loft/<slug>/` (`index.html`, plus `arena-verdict.md` under `--arena`).
- **Shapes & Flags**:
  1. **Logic Fork**: Pure zero-I/O JavaScript module (`logic.mjs`) + interactive browser harness (`index.html`).
  2. **UI Fork**: Single `index.html` rendering **3 structurally distinct variants (`A`, `B`, `C`)** behind one top switcher bar.
  3. **`--arena`**: Dispatches `N=2..3` isolated `Workspace: "share"` `executor` candidates against the same bounded spec and scores them via an independent `critic` rubric (`references/arena-bakeoff.md`).
- **Examples**:
  ```text
  /loft Compare 3 layout structures for the real-time incident timeline drawer
  /loft --arena Compare 2 parser implementations for streaming CSV chunk boundaries
  ```

#### `/ask` — Sandboxed External CLI Second Opinion & Blind-Claim Critique (`--doubt`)
Queries a locally installed `claude`, `gemini`, or `codex` CLI in non-interactive mode by piping a `0600` temp file over `stdin` (`< <tmpfile>`, zero shell interpolation of code or diffs) into read-only sandboxes (`codex exec --sandbox read-only`, `gemini --approval-mode plan`, `claude -p`) and saves the output under `.omagy/artifacts/ask-<advisor>-<slug>-<UTC>.md`.
- **Flags**:
  - `--doubt`: Assembles a **Blind-Claim Packet** (`## ARTIFACT` + `## CONTRACT` + raw test/command outputs, strictly omitting persuasive author `CLAIM` narratives) and triages findings through the 4-tier `RECONCILE` precedence into `.omagy/artifacts/ask-<advisor>-doubt-<slug>-<UTC>.md`.
- **Examples**:
  ```text
  /ask claude Review our rate-limiter state machine for edge cases
  /ask codex --doubt Verify src/auth/session.ts against .omagy/specs/deep-interview-auth.md
  ```

---

### 3.2 Planning & Consensus

#### `/ralplan` — Consensus, Hostile, Lightweight (`--light`) & Migration (`--migrate`) Planning
Unified planning skill scaling from fast single-lane feature plans to multi-agent consensus and strangler-fig migrations. Full consensus runs a sequential subagent loop (`planner` -> `architect` with steelman antithesis + Demolition/ADR checks + contract-first `references/api-design.md` -> `critic` gate, with Round-2+ / Architect loopback / Planner continuity in `references/consensus-review-protocol.md`) until `APPROVE`, writes `.omagy/plans/ralplan-<slug>.md`, `.omagy/plans/prd-<slug>.md`, and `.omagy/plans/test-spec-<slug>.md`, and binds both human (`.md`) and cryptographic SHA-256 + fake-timeline-checked (`.omagy/plans/ralplan-review-<slug>.json`) receipts via `hooks/run.sh plan-hash` (checked on subsequent turns via `plan-attestation-guard` using checkbox-normalized `prd_normalized_hash`).
- **Flags**:
  - `--light`: Explore-first single-lane plan without `architect`/`critic` tournament overhead, writing `.omagy/plans/plan-<slug>.md` (guarded by `.omagy/state/plan-state.json`).
  - `--interview`: Up to 3 Socratic clarification rounds via `ask_question` before drafting a lightweight plan.
  - `--review <planPath>`: Runs the `critic` subagent gate against an existing `.omagy/plans/*.md` file.
  - `--interactive`: Prompts you via `ask_question` before finalizing handoff to `/ultragoal` or `/team`.
  - `--deliberate`: Pre-mortem and expanded risk matrix for security-critical work.
  - `--hyperplan`: Runs a **2-round, 5-persona hostile cross-critique tournament** (`skeptic`, `validator`, `researcher`, `architect`, `creative`) where Round 2 cross-examines Round 1 (`SURVIVES | WEAKENED | KILLED`) before entering `architect -> critic`.
  - `--migrate`: Applies the phased migration & EARS (`WHEN / IF-THEN / WHILE / WHERE`) playbook (`references/migration-and-ears.md`: characterization tests -> strangler adapter -> dual-run parity -> cutover -> cleanup, with zero fake calendar promises).
  - `--advisory`: Single-pass architectural evaluation of an existing plan or diff.
- **Examples**:
  ```text
  /ralplan --light Add idempotency keys to POST /v1/payments
  /ralplan --interactive Migrate auth sessions from JWT cookies to opaque Redis-backed tokens
  /ralplan --hyperplan Re-architect the event ingestion pipeline for 10x burst throughput
  /ralplan --migrate Replace legacy Moment.js date math with Temporal/Intl adapters
  ```

---

### 3.3 Autonomous, Parallel & Visual Execution

#### `/autopilot` — End-to-End Supervised Autonomous Delivery
Chains **`/deep-interview -> /ralplan -> /ultragoal`** with durable state in `.omagy/state/autopilot-state.json`. Every stage transition, SHA-256 plan receipt, and execution artifact (`prd-*.md`, `test-spec-*.md`, `goals.json`, `ledger.jsonl`) is verified before code is written.
- **Example**:
  ```text
  /autopilot Build an API key management page with scoped permissions, rotation, and usage metrics
  ```

#### `/ultragoal` — Durable Multi-Goal Execution Ledger with Checkpoints & Notepad
Turns a brief or plan into `.omagy/ultragoal/goals.json`, verifies `.omagy/plans/ralplan-review-<slug>.json` via `hooks/run.sh plan-hash verify` when handed off from `/ralplan`, maintains compaction-resilient working notes in `.omagy/ultragoal/notepad.md` (`## Priority`, `## Working`, `## Manual`), creates stash-free shadow git checkpoints (`hooks/run.sh checkpoint create`), and records verified goal completions via `hooks/run.sh goal-done` into `.omagy/evidence/goal-<id>.json` and append-only `.omagy/ultragoal/ledger.jsonl`.
- **Key Features**:
  - **Rigor Tiering**: `"rigor": "light"` (fast inline check) or `"rigor": "heavy"` (independent `verifier` subagent pass).
  - **Test-Gated `goal-done` & Index-Preserving Shadow `checkpoint`**: Rejects no-op commands (`echo ok`), writes `.omagy/evidence/goal-<id>.json` with `dirty_hash` state binding, and snapshots working tree + `.git/index` + untracked set under `refs/omagy/checkpoints/*` without touching `HEAD` or `git stash`.
  - **Blind-Claim `AdversarialVerify` & 4-Tier `RECONCILE`**: Strips persuasive executor narratives, distinguishes `product` vs `harness` failures, reconciles findings across `(1) Contract gap -> (2) Actionable defect -> (3) Explicit Ruling -> (4) Context noise`, and halts `Doubt/Review theater` after `>= 2` clean cycles.
  - **Final Quality Gate**: Runs `architect` (`CLEAR`) + `verifier` (`PASS`) before marking the run `complete`.
- **Examples**:
  ```text
  /ultragoal Execute .omagy/plans/ralplan-api-keys.md
  /ultragoal Complete the remaining goals in .omagy/ultragoal/goals.json
  ```

#### `/team` — Coordinated Parallel Subagent Workers (`--amend` & `--arena`)
Dispatches up to 6 concurrent `executor` subagent workers across wave-scheduled DAG tasks stored under `.omagy/state/team/<team-slug>/tasks/task-<id>.json`.
- **Flags & Features**:
  - **Work-Shape Model Routing**: Gemini 4 `inherit`-first — `Splittable / Quick` lookup/doc roles -> `Model: "flash"`, `Cohesive / Deep` & `Ultrabrain` -> `Model: "inherit"` (zero hardcoded `model: pro` pins, with `ESCALATE_MODEL: pro` upward escalation when on a lighter parent model).
  - **Safe Workspace Isolation**: Uses `Workspace: "share"` so worker branch commits survive worker shutdown, requiring `.omagy/evidence/task-<id>.json` (`verdict` + `verified_head`) on every code-changing slice.
  - `--amend`: Safely adds, re-scopes, or cancels pending DAG tasks mid-flight without corrupting in-progress worker waves (`references/amend-and-arena.md`).
  - `--arena`: Runs `N=2..3` isolated `Workspace: "share"` workers on the same hard slice and selects the winner via independent `critic` scoring.
- **Examples**:
  ```text
  /team 3:executor Execute the 5 independent module migrations in .omagy/plans/ralplan-esm-migration.md
  /team --amend Split task-4 into schema migration and backfill tasks
  /team --arena 2:executor Implement the lock-free ring buffer slice
  ```

#### `/visual-ralph` — Visual Reference Loop & Google Stitch 2-Layer `DESIGN.md` (`--design`)
Operates in two modes: (1) iteratively building or restyling a UI against a visual reference using Playwright screenshots (`await document.fonts.ready` + double-`requestAnimationFrame` settle, `hover-layout-shift` `F8` checks, and DOM/cookie quarantine) and the `vision` subagent's 6-category rubric (`>= 90` overall, every category `>= 80`), or (2) authoring and validating the repository's durable Google Stitch 2-Layer `DESIGN.md` (`--design`).
- **Flags**:
  - `--design`: Launches the Google Stitch 2-Layer `DESIGN.md` workflow (`references/design-system-stitch.md`):
    - **Layer 1 (3-Level Nested YAML Frontmatter)**: `colors`, `typography`, `spacing`, `shapes` (`elevation` optional), supporting `{ value, role }` token leaves.
    - **Layer 2 (8 Canonical Stitch Prose Sections)**: `Overview`, `Colors`, `Typography`, `Layout` (with `scroll owner:`), `Elevation & Depth`, `Shapes`, `Components`, and `Do's and Don'ts`, cross-referencing `{category.subpath}` tokens and enforcing Craft Floor `A12`–`F9`.
    - **5 AA-Compliant Starter Presets**: `modern-saas-indigo`, `minimal-dark-developer`, `high-density-fintech`, `editorial-warm-luxury`, `neo-brutalist-vibrant`, plus live URL `getComputedStyle` extraction, deterministic validation via `sh <plugin>/hooks/run.sh validate-design-md DESIGN.md --json [--strict]`, and optional `StitchMCP` deployment.
- **Examples**:
  ```text
  /visual-ralph Match the pricing page to .omagy/artifacts/visual-ralph/pricing-target/reference.png
  /visual-ralph --design Author DESIGN.md starting from minimal-dark-developer and validate AA contrast
  /visual-ralph --design Extract tokens from localhost:3000 into a Stitch 2-Layer DESIGN.md
  ```

#### `/performance-goal` — Evaluator-Gated Performance Optimization Loop
Requires an upfront benchmark evaluator command and quantitative target, captures a baseline (`checkpoint-0.json`), records `protected_paths` digests to prevent evaluator tampering, and applies small, single-hypothesis reversible patches recorded in `checkpoints.jsonl` until the target is met (consulting `references/domain-playbooks.md` for Core Web Vitals Field CrUX vs Lab Lighthouse **Metric-Honesty Rule**, `EXPLAIN (ANALYZE, BUFFERS)` 3-signal triage, connection pool sizing, viewer-keyed caching, and *"Neutral is a revert"*).
- **Flags**:
  - `--audit <url-or-json>`: Produces a read-only CWV scorecard from CrUX/PSI/Lighthouse JSON or Chrome DevTools CLI (`measured` vs `not measured`) without modifying repository files.
- **Example**:
  ```text
  /performance-goal Reduce p95 bundle parse latency below 45ms using `npm run bench:parse`
  ```

---

### 3.4 Verification, QA, Modernization, Threat Modeling, Cleanup & Release

#### `/code-review` — Dual-Lane Merge, Audit, Ship & Security (`--security`) Review
Runs `code-reviewer` and `architect` in parallel across **Axis 1 (Spec Compliance)** and **Axis 2 (Code Quality & Operational Standards)** plus the **Demolition Test**, **ADR Test**, caller-grep verification, `[Pre-existing in base]` vs `[Introduced in diff]` tagging, `Confidence: HIGH | MEDIUM | LOW` calibration (`LOW` `< 80%` routed to non-blocking `Open Questions` when `0` `HIGH`/`MEDIUM` findings remain), **Concept-Count Test**, and `Lean: -<N> lines` estimates.
- **Flags**:
  - `--re-review`: Verifies prior review fixes and checks for newly introduced regressions.
  - `--audit [path]`: Read-only whole-repo (or subtree) quality & lean audit (`codebase-map` + `scan-debt`).
  - `--ship`: Production ship-readiness checklist (`references/ship-readiness.md`, `quality-gate`, and `floor-guard`).
  - `--security`: Dispatches `security-reviewer` for a dedicated `STRIDE` + `OWASP` Top 10 / LLM01–LLM10 audit paired with `hooks/run.sh lookout` destructive-command/SQL hazard scanning.
  - `--a11y [path]`: Dispatches `accessibility-auditor` in parallel to audit WCAG 2.2 AA/AAA, ARIA APG state machines, keyboard/focus traps, and `aria-live` semantics.
- **Examples**:
  ```text
  /code-review Review the current branch diff against main
  /code-review --security
  /code-review --ship
  /code-review --audit src/
  ```

#### `/ultraqa` — 9-Class Adversarial End-to-End QA
Builds a scenario matrix mapping all **9 adversarial failure classes** (Empty/Null, Boundary/Scale, Malformed/Unexpected Type, Permission/AuthZ, Retry/Idempotency, Partial Failure/Rollback, Concurrent/Race, Config/Env Drift, Regression Lock) to explicit trigger conditions, deduplicates repeated failures via `hooks/run.sh failure-sig`, enforces browser font/rAF settle + `hover-layout-shift` (`F8`) + console/network triage + untrusted DOM/cookie quarantine (`references/browser-verification-safety.md`, dispatching `accessibility-auditor` for WCAG/ARIA audits), and runs up to 5 diagnose-fix-retest cycles.
- **Flags**: `--tests`, `--build`, `--lint`, `--typecheck`, `--interactive`, `--custom "<cmd>"`
- **Example**:
  ```text
  /ultraqa --tests --interactive Stress-test the checkout webhook handler
  ```

#### `/ai-slop-cleaner` — Anti-Slop Refactor & Simplification Pass
Locks behavior with regression tests first, classifies fallbacks (`Essential | Speculative | Bug-Hiding`), executes 4 separated cleanup passes (Dead Code -> Duplication -> Naming/Error-Handling -> Test Lock with `check-test-junk`), and runs `executor`'s simplification protocol (Chesterton's Fence `git log -S`, Rule of 500, and `omagy-ignore` / `simplify-ignore` preservation).
- **Flags**:
  - `--review`: Report-only mode without editing files.
  - `--comments`: Lexical JS/TS comment audit removing narrating noise while preserving SPDX/JSDoc/`fail open:`/`shortcut:`/suppression comments (`quality-audit --comments`).
  - `--agent-docs`: Enforce-first `AGENTS.md`/`SKILL.md` pruning with blinded A/B/C ablation (`quality-audit --agent-docs`).
  - `--unslop`: Lexical Markdown prose-slop audit stripping AI clichés outside code spans (`quality-audit --unslop`).
- **Examples**:
  ```text
  /ai-slop-cleaner Clean up src/services/billing/
  /ai-slop-cleaner --review Audit src/api/ for speculative fallbacks and dead abstractions
  ```

#### `/pr` — Assemble a Review-Ready PR Body, Ship Gate (`--ship`), Watch (`--watch`), Loop (`--loop`) & Program (`--program`)
Reads `.omagy/plans/`, `.omagy/ultragoal/`, `.omagy/evidence/`, and review artifacts to generate `.omagy/artifacts/pr-body-<slug>.md` with a 1-line summary, architecture visual, Before/After verification commands, `Decision:` / `Rejected:` / `Constraint:` trailers, and ADR-tested reversibility notes (pre-checked with `hooks/run.sh co-change`).
- **Flags**:
  - `--ship`: Appends the production ship-readiness & rollout checklist (`quality-gate`, `floor-guard`, `git diff --staged --name-only` audit).
  - `--watch`: Classifies PR state (`ready | waiting | blocked | gone` via `watch-pr`), triages CI logs (`real / flaky / environmental`) without mutating workflow runs, and resolves review threads across all 3 GitHub review surfaces + GraphQL `reviewThreads`.
  - `--loop [--provider auto|github|bitbucket|gitlab|generic]`: Provider-agnostic remote PR/MR review/fix loop (`references/pr-loop-and-program.md`) with Ask-First upfront confirmation before any remote write, settled decision tracking, and incremental fix commits.
  - `--program [--provider auto|github|bitbucket|gitlab|generic] --id <slug>`: Multi-PR portfolio monitoring backed by `hooks/run.sh pr-program --snapshot <file>` with truncation locking and material-delta reporting.
- **Examples**:
  ```text
  /pr Draft the PR description for this branch
  /pr --ship
  /pr --watch
  ```

#### `/modernize` — Phased Codebase, Dependency & Runtime Modernization
Executes low-risk upgrades across packages, SDKs, frameworks, and language runtimes using behavior-lock baselines (`coverage-map`, `dep-license-diff`), sequential codemod waves, Expand-Migrate-Contract seams, and shadow `checkpoint` rollback gates (`references/modernization-safety-ladder.md`).
- **Flags**:
  - `--plan`: Analyzes dependency graph, SPDX license drift, test coverage gaps, and wave boundaries without editing production files.
  - `--dry-run`: Previews planned codemods and affected files before mutation.
  - `--wave <idOrScope>`: Runs a single bounded upgrade wave with test/rollback verification.
- **Example**:
  ```text
  /modernize --plan Upgrade Express 4 routers to Express 5 with SPDX license and coverage gating
  ```

#### `/threat-model` — Trust-Boundary STRIDE & OWASP Agentic/MCP Risk Analysis
Maps trust boundaries and data flows, enumerates `STRIDE` and OWASP Agentic/LLM risks, scores likelihood vs impact with `file:line` mitigations, and audits MCP configs (`hooks/run.sh mcp-audit`), skills (`hooks/run.sh skill-validate --strict`), and shell hazards (`hooks/run.sh lookout`) via `references/stride-and-agentic-taxonomy.md`.
- **Example**:
  ```text
  /threat-model Analyze auth boundaries, MCP server configs, and webhook ingestion paths
  ```

#### `/release` — End-to-End Versioned Release Engineering
Runs pre-release quality gates (`selftest`, `skill-validate --strict`, `docs-drift`, `dep-license-diff`, `wiki-lint`), classifies SemVer bumps, synchronizes `plugin.json` / `CHANGELOG.md` / docs / wiki, validates cross-host dry-run bundles (`host-setup --dry-run`), and prepares rollout/rollback playbooks with explicit confirmation gates before tagging or publishing (`references/rollout-and-compliance.md`).
- **Flags**:
  - `--blue-green`: Operator-gated two-color preflight (`build_commit`, `schema.pending`), explicit `Operator runs:` cutover/rollback handoff commands, and post-swap health verification (`references/blue-green-deploy.md`).
- **Example**:
  ```text
  /release Prepare v0.16.2 release notes, manifest sync, and dry-run bundle validation
  ```

#### `/ci` — CI/CD Pipeline Lifecycle (Scaffold, Run, Triage & Harden)
Authors, runs locally, debugs, and hardens CI/CD pipelines across **GitHub Actions** (`.github/workflows/*.yml`), **Bitbucket Pipelines** (`bitbucket-pipelines.yml`), **GitLab CI** (`.gitlab-ci.yml`), **Dockerfiles**, and generic container CI fallbacks (`references/providers.md`, `references/debugging-and-hardening.md`). Pairs local-first execution (`act`, pinned `docker run` parity, `gitlab-ci-local`) with deterministic offline `hooks/run.sh ci-audit` (19 rules across `gha-*`, `bb-*`, `gl-*`, `docker-*`) and `hooks/run.sh ci-triage` (9-tier precedence log classification with quoted/unquoted secret and home-path scrubbing).
- **Flags**:
  - `--scaffold`: Detect repository stack manifests and author a SHA-pinned, least-privilege pipeline verified with `ci-audit` and `sh -n`.
  - `--run`: Execute jobs locally (`act`, Docker parity, `gitlab-ci-local`) and inspect remote status/logs strictly read-only (`gh run list`, `gh run view --log-failed`, `gh run watch`).
  - `--debug` / `--fix`: Capture failing logs read-only, classify via `ci-triage`, reproduce locally first, delegate fixes (`devops-engineer` for CI/Dockerfiles, `debugger`/`executor` for app/test code), and re-verify locally.
  - `--audit` / `--harden`: Run `ci-audit` (`exit 0` clean/advisory, `exit 1` Critical/High findings, `exit 2` invalid/symlink escape), deepen supply-chain review with `supply-chain-auditor`, and apply SHA/image pinning, minimal permissions, caching, and timeouts.
- **Ask-First Boundary**: Never runs `gh workflow run`, `gh run rerun`, `gh run cancel`, Bitbucket/GitLab remote trigger/stop API calls, or `git push` without explicit user confirmation in the active turn.
- **Examples**:
  ```text
  /ci --scaffold "scaffold a hardened GitHub Actions workflow for this Node/TS repo"
  /ci --run "run the CI test job locally with act or matching Docker image"
  /ci --debug "triage the failed CI log with ci-triage and fix the root cause locally"
  /ci --audit "run ci-audit across workflows and Dockerfiles and report Critical/High issues"
  /ci --harden "pin actions to 40-char SHAs, tighten permissions, and optimize CI caching"
  ```

---

### 3.5 Knowledge, Continuity & Plugin Operations

#### `/wiki` — Persistent Repo Markdown Wiki, Working Agreements, CJK Query & Lint
Maintains durable project knowledge under `omagy_wiki/` (`index.md`, `agreements.md`, topic pages, and append-only `log.md`). Both `agreements.md` and `index.md` are automatically injected (`<= 3,500` chars) at session start and after `<CONTEXT_SUMMARY>` compaction.
- **Subcommands**: `add`, `query` (`hooks/run.sh wiki-query` with `tags*3 + title*2 + body*1` weighting and CJK bi-grams), `read`, `list`, `lint` (`hooks/run.sh wiki-lint` catching dangling `[[slug]]` links and dead `file:line` references + secret/expiry hygiene), `delete`, `ingest-session`
- **Examples**:
  ```text
  /wiki add Guardrail: never call Stripe APIs inside a DB transaction (category: agreements)
  /wiki query payment retry idempotency
  /wiki lint
  ```

#### `/board` — Git-Tracked Shared Contributor Board (`omagy_board/`)
Maintains shared bug reports, ideas, tasks, and kanban triage items as flat, immutable-filename Markdown files (`omagy_board/<YYYYMMDD>-<6hex>-<slug>.md`) so contributors and agents can add notes on parallel branches without merge conflicts. Unlike `omagy_wiki/`, `omagy_board/` never commits an `index.md` (flagged as `forbidden_index_md` by `board-lint`) and never injects board notes at `SessionStart`.
- **2-Axis Frontmatter**: `status` (`idea|todo|in-progress|blocked|done|archived`) + persistent `kind` (`note|idea|bug-report|task`), `priority` (`low|medium|high|critical`), up to `20` single-line `tags`, and `author`, with strict single-line YAML escaping (rejecting `\r`/`\n`/`\0` with `400 invalid_field`), `0o644` atomic writes, compare-and-swap `--expected-hash` (`409` on concurrent edits), pre-write `redactSecrets` blocking (`422 secret_detected`), and `<= 128 KB` / symlink-skip read bounds.
- **Subcommands**:
  - `add`: create a note using presets `--bug` (`bug-report`/`todo`), `--idea` (`idea`/`idea`), `--todo` (`task`/`todo`), or `--note` (`note`/`todo`) via `hooks/run.sh board-add`
  - `list`: list active notes (pass `--include-archived` for archived items) via `hooks/run.sh board-list`
  - `query`: prefer read-only `omagy_board_query` MCP tool when available, or fall back to `hooks/run.sh board-query` (weighted lexical + CJK/Korean Hangul bi-gram search)
  - `view`: read the matching `omagy_board/<file>.md` by ID or filename
  - `move` / `update`: update metadata or move status while preserving `kind` and filename via `hooks/run.sh board-update`
  - `archive`: transition `status` to `archived` via `hooks/run.sh board-archive`
  - `lint`: validate schemas, duplicate IDs, secrets, `<= 128 KB` limits, symlinks, `[[wiki-slug]]` refs, and forbidden `omagy_board/index.md` via `hooks/run.sh board-lint`
  - `promote`: graduate an item into `$ralplan` / `$ultragoal` (moving the note to `in-progress`) or `$wiki` (`omagy_wiki/` with `[[wiki-slug]]` cross-link)
  - `delete`: safe 2-step confirmation in both HUD (cards & drawer, `action: 'delete'`) and CLI (`hooks/run.sh board-delete <id> --confirm [--expected-hash <sha256>]`) enforcing CAS `expectedHash` and single-file non-symlink unlink
- **Examples**:
  ```text
  /board add --bug Fix narrow-pane tab overflow on 360px screens
  /board list --status todo
  /board query hangul
  /board move b-20261223-a4f91c in-progress
  /board lint
  ```

#### `/hud` — Workflow Status Board, Live Aux Pane UI (`sidecar://oh-my-agy/hud/`) & `--handoff`
Prints a compact read-only dashboard of active `.omagy/state/*-state.json` modes, `/ultragoal` goal progress, `/team` task counts, and `omagy_wiki/` agreements, and surfaces `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` to toggle the live 6-tab Auxiliary Pane UI ([Section 7](#7-live-auxiliary-pane-hud-sidecarshud)):
- **Live SSE & Multi-Workspace Workbench (`sidecars/hud/{main,ui,client}.mjs`)**: Streams `.omagy/`, `omagy_wiki/`, and `omagy_board/` changes over `GET /api/events` (`150 ms` debounce + duplicate-digest suppression + `15 s` fallback poll), preserving open `<details>`, input focus/selection, scroll positions, and `#artifact-drawer`. Includes `?activeRoot=` multi-workspace switching, inner-folder scope chips, header `Handoff`, and a `Cmd/Ctrl+K` Command Palette.
- **Slide-Over `#artifact-drawer`**: Previews symlink-safe `.omagy/{artifacts,plans,specs,evidence,ultragoal,goals}` files + JSON `Receipt` payloads (`redactSecrets()` on `.md`/`.txt`/`.json`) via a 3-mode Visual Ralph comparator (`side-by-side`, `split-slider`, `onion-skin`), an opaque-origin `srcdoc` Loft `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` (local `.js`/`.mjs`/`.css` & relative ES module bundling, HUD theme token injection, `--arena` variant switcher), and an XSS-safe Markdown reader, plus `GET /api/skill-doc` clickable **Skill card previews** for inspecting `SKILL.md` and `references/*.md` playbooks and on-demand Release Notes previews (`GET /api/plugin-release-notes`).
- **6 Tabs**: `Overview` (mode spotlight + 2×2 workflow launcher tiles + single-row quick actions, Ultragoal & Team DAG wave progress, Reviews/Research, Artifacts, 2×2 Code Health & `floor-guard`, Stitch `DESIGN.md` WCAG audit, 2×2 Session Forensics & Notification readiness, Diagnostics, and footer **`Plugin & Updates`** card with humanized install topology labels, `updateAvailable === true` manual guidance gate, and collapsed `<details class="update-drift-details">` host-bundle drift disclosure), `Board` (unified `+ New Note` header action beside `List`/`Kanban`, optional free-text `assignee` input/badge/search, rendered Markdown card previews including GFM checklists & wrapped code snippets, `< 580px` List-first / `>= 580px` Kanban+List layout with `440px` max card width List grid and `#board-kanban-track` `← Prev` / `Next →` horizontal scroll, whole-card click-to-preview, inline `Archived (N)` view toggle `toggle-archived-view`, `Archive`/`Restore` + `Autopilot` fenced prompt via `fenceUntrustedContext` on cards, CAS `409` + secret `422` editing, and 2-step `Delete` confirmation inside the preview drawer), `Wiki` (`Atlas` Arc Map + Connections / `List` switch, `/api/wiki-search`, TOC chips, computed `[[slug]]` backlinks, Working Agreements), `Workflows` (scrollable animated stage pipelines), `Skills` (height-matched search + inline `#skill-category-filter` dropdown, clickable cards opening `SKILL.md` preview, `--flag` composer chips, `<mark>` highlights), and `Subagents` (height-matched search + inline `#subagent-lane-filter` dropdown, `Model` tier selector), with live `.tab-count` badges beside nav tabs, auto-hiding 6px rounded pill scrollbars, universal `#hud-dd-portal` (`upgradeHudSelects`) dropdowns across `#workspace-root-select`, catalog filters, Board forms/filters/cards/drawer, and Visual Ralph compare, plus `Single-key shortcuts (1–6, /)` toggle in the `#cmd-palette` footer.
- **Flags**:
  - `--handoff [slug]`: Runs `hooks/run.sh handoff` to generate secret-redacted `.omagy/artifacts/handoff-<slug>-<UTC>.md` and `.omagy/artifacts/handoff-latest.md` (with active modes, ultragoal progress & `notepad.md`, dirty worktree summary, verification status, and copy-paste **Resume Prompt**) before `/compact` or switching sessions.
- **Examples**:
  ```text
  /hud
  /hud --handoff pre-compact-auth
  ```

#### `/cancel` — Exact-Scope Workflow Cancellation
Cleanly terminates active workflow modes (`autopilot`, `deep-interview`, `ralplan`, `plan`, `ultragoal`, `ultraqa`, `autoresearch`, `performance-goal`, `team`), preserves unmerged subagent worktrees/branches before stopping subagents, and marks state files `cancelled` (`"active": false`).
- **Examples**:
  ```text
  /cancel
  /cancel team
  ```

#### `/doctor` — Diagnostics, Setup, Notifications, Deep Init & Session Forensics
All-in-one operational health, setup, notification, and transcript forensics toolkit:
- **Default (`/doctor`)**: Verifies plugin placement, `agy plugin validate --strict` (`hooks 4 · mcpServers 1 · skills 25 · agents 21`), `hooks/run.sh selftest` (`125/125`), `hooks/run.sh skill-validate skills --strict` (supporting `disable-slash-command`), `hooks/run.sh skill-eval --min-rank1 95` (`25` skills, `100%` rank-1, `100%` negative survival), `hooks/run.sh floor-guard`, `docs-drift [--git-staleness]`, `wiki-lint`, `board-lint`, `update-check`, `dep-license-diff`, `mcp-audit` (scanning `mcp_config.json`), `ci-audit`, `ci-triage`, `co-change`, `guidance-inspect`, `evidence-sweep --dry-run`, `quality-audit`, `tmpdir-audit`, `sidecars/hud/run.sh selftest` (`H1`–`H35`, sandbox-aware `H25`), module byte ceilings (`omagy-hook.mjs < 170 KB`, `omagy-cli.mjs < 87.5 KB`, `sidecars/hud/main.mjs < 175 KB` with lazy `selftest.mjs`, `sidecars/hud/{ui,client}.mjs each < 256 KB`, `AGENTS.md <= 14.5 KB`, `SKILL.md <= 19 KB` strict / `< 20 KB`), 21-agent `tools:` YAML frontmatter, `plugin.json` `v0.16.2` parity, cross-host bundle drift (`host-validate`, including `.claude/settings.local.json` conflict checks, experimental), and stale/waiting `.omagy/state/` files.
- **Flags**:
  - `--setup`: Verifies user/project plugin installation, safely bootstraps project `AGENTS.md`, and updates `.gitignore` (`references/setup-and-init-deep.md`).
  - `--guidance`: Audits `AGENTS.md` / `AGENTS.override.md` shadowing, symlink safety, and managed-block integrity via `hooks/run.sh guidance-inspect`.
  - `--init-deep`: Runs `hooks/run.sh init-deep-scan` to score subdirectories by code density, git churn, and infra/migration/CI boundaries (`migrations`, `workflows`, `containers`, `infra`) and generates non-duplicative child `AGENTS.md` files where warranted.
  - `--notifications`: Configures stop/idle notifications in `.omagy/notifications.json` or `~/.gemini/config/oh-my-agy/notifications.json` (macOS local, Slack, Discord, Telegram, or HTTPS webhook with opt-in `sendNames`; `references/notifications.md`).
  - `--session [conversationId|path]`: 7-dimension JSONL transcript forensics with prompt-injection quarantine + scrubbed `--export [skeleton|evidence|full]` (`references/session-forensics.md`).
  - `--session-turns <transcript.jsonl>`: Per-turn wall time, merged tool duration, peak parallel tools, late results, and failure breakdown (`hooks/run.sh session-turns`).
  - `--session-compare <baseline.jsonl> <candidate.jsonl>`: Privacy-safe A/B transcript regression comparison (`session-compare`, subtracting `> 30m` idle gaps).
  - `--session-scan [dirOrFile] [--signature <sig>]`: Runs `hooks/run.sh session-scan` across up to 100 deduplicated transcripts to report privacy-safe step totals, compactions, orphan tool calls, and top normalized failure clusters / signature matches.
  - `--supervision`: Read-only triage of `.omagy/state/*-state.json`, `.omagy/logs/`, continuation nudges, `evidence-sweep --dry-run`, and `guidance-inspect`.
- **Examples**:
  ```text
  /doctor
  /doctor --setup
  /doctor --init-deep
  /doctor --notifications local
  /doctor --session
  /doctor --session-compare baseline.jsonl candidate.jsonl
  /doctor --session-scan ~/.gemini/antigravity/brain
  ```

#### `/skill` — Author, Scaffold (`init`), Validate (`validate`), Share, Evaluate (`>=95%`), Test & Extract Skills
Self-contained skill authoring, SDO governance, supply-chain hardening (blocking Trojan Unicode bidi, un-fenced HTML-comment injections, unpinned `curl|sh`/`npx -y @latest`, broken JS scripts, corrupt PNGs, and `> 5 MB` assets; supporting boolean `disable-slash-command: true|false` in frontmatter), team sharing (`.agents/skills.json`), routing evaluation (`100%` rank-1 across 25 skills, `100%` negative survival), pressure-testing, and extraction suite (`skills/skill/SKILL.md` + `references/testing-and-sdo.md`), enforcing 3-level progressive disclosure, degrees-of-freedom calibration, anti-clutter hygiene, and **"Write the Procedure, Not the Workaround"**.
- **Subcommands**: `list`, `info`, `search`, `init <name> [--scope project|shared|user] [--dir <path>] [--resources references,scripts,assets,resources]` (`hooks/run.sh skill-init`), `add`, `edit`, `remove`, `validate [target] [--strict]` (`hooks/run.sh skill-validate`, including `.agents/skills.json` `entries`/`inherits`), `sync` (materialize `.agents/skills.json` into `.agents/skills/`), `eval` (`hooks/run.sh skill-eval --min-rank1 95`), `test <name>` (3-pressure `RED -> GREEN -> REFACTOR` subagent testing), `scan`, `extract` (requires `>= 2` concrete validations, genericized repo-independent paths, and `skill-validate --strict` compliance).
- **Examples**:
  ```text
  /skill init api-contract-audit --scope project --resources references,scripts
  /skill validate --strict
  /skill sync
  /skill eval
  /skill test code-review
  /skill extract prisma-migration-check
  ```

---

## 4. All 21 Role Subagents & How Delegation Works

`oh-my-agy` ships 21 specialized subagents in [`agents/`](agents/), each carrying verified `subagent: true`, `mainAgent: false`, Gemini 4 `inherit`-first model routing (`model: flash` on `explore` & `doc-steward` only, zero hardcoded `model: pro` pins), `commandExecutionPolicy: sandbox` on repo-inspecting read-only roles, and a 3-tier `tools:` YAML allowlist. Skills invoke them via `invoke_subagent`, or you can request them directly in chat.

| Subagent (`TypeName`) | Role & Folded Capabilities | Default Model | `tools:` Tier |
|---|---|---|---|
| `explore` | Repo-local file, symbol, and dependency lookup (`codegraph_explore` fast path -> `read_file`) with `DEFINITIVE`/`LIKELY` certainty & Confidence-Drop notes | `flash` | Repo-inspecting read-only (`sandbox`) |
| `researcher` | Official docs (`context7` & `<origin>/llms.txt` first), version-aware citations (`UNVERIFIED:` guard), plus folded SDK/package comparison, license/CVE audit & migration playbooks | `inherit` | Pure read + web (`read_file`, `search_web`) |
| `planner` | Folded pre-planning requirements analysis (Solution-Free Restatement, `Do Nothing` option, Capability Map DAG, XY probe, `Always/Ask/Never`, `Must/Should/Might Be True`, 3-Question Predictability Check, write-set DAGs & `V[N]`/delta specs) + right-sized plans under `.omagy/plans/` | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `architect` | Architectural review, Steelman Antithesis, Demolition/ADR Tests, Transport/Storage/Shared-DB/Strangler seam checks, Expand/Contract & Idempotency checks, `CLEAR / WATCH / BLOCK` | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `critic` | Sequential plan & arena review gate (`APPROVE / ITERATE / REJECT`) with concrete alternatives | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `executor` | Bounded implementation slices (complete owning-boundary repair), folded `<team_protocol>` (`VERIFICATION_VERDICTS`, `verified_head`), folded simplification (`Chesterton's Fence`, `Rule of 500`), `ESCALATE_MODEL: pro`, and `Decision:`/`Rejected:`/`Constraint:` trailers | `inherit` (`flash` for trivial) | Implementation write |
| `debugger` | 4-Phase Iron Law root-cause isolation (`codegraph_explore` fast path), `find-polluter` bisection, LLM01 log quarantine, minimal fix | `inherit` | Implementation write |
| `tracer` | Competing-hypothesis causal tracing (`H1..Hn`, `codegraph_explore` fast path), 6-tier evidence ranking, rebuttal probes | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `test-engineer` | Integration/e2e test strategy, crash/rollback real boundaries & fake clocks, `R/F/C/D` & 2×2 mutation proof, flaky-test hardening, TDD | `inherit` | Implementation write |
| `verifier` | Independent completion verification and Blind-Claim `AdversarialVerify` (artifact-backed `INCONCLUSIVE` matrix, `product` vs `harness` triage) | `inherit` | Repo-inspecting read-only (`sandbox`, + test runs) |
| `code-reviewer` | Severity- & `Confidence: HIGH\|MEDIUM\|LOW` (`1.00`) diff review across Spec and Standards axes, clean-checkout/ref-match check, `Retracted Claims`, `Unit-Inventory`, source-bound receipts + `Lean: -<N> lines` | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `security-reviewer` | `STRIDE`, OWASP Top 10 & LLM01–LLM10, consent/DSR checks (`regulatory must` vs `best practice`), lifecycle scripts, DNS SSRF, authn/authz, and `lookout` hazard review | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `database-specialist` | Read-only `EXPLAIN (ANALYZE, BUFFERS)` query-plan, composite index selectivity, `CONCURRENTLY` lock-safe migrations, ORM N+1, and `RPO`/`RTO` restore-drill verification (`PASS \| WATCH \| BLOCK`) | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `sre-engineer` | Read-only SLO/SLI error-budget, alert signal-to-noise hygiene, customer-impact triage, deploy correlation, Ask-First containment & rollback plans (`HEALTHY \| DEGRADED \| INCIDENT_CONTAINMENT_REQUIRED`) | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `supply-chain-auditor` | Read-only SPDX `dep-license-diff`, `mcp-audit`, `skill-validate` Trojan checks, lockfile provenance & pinned CI workflow audits | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `accessibility-auditor` | Read-only WCAG 2.2 AA/AAA, WAI-ARIA APG state machines, keyboard/focus-trap, live-region semantics, and `~30-40%` automated floor vs `manual` AT triage | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `runtime-qa` | Read-only black-box CLI/process/API edge-case probing, Required-State Matrix, Dead-Control, Keyboard & ARIA sweeps, `coverage-map` gaps, zero-assertion test audits, and timeout/signal repros | `inherit` | Repo-inspecting read-only (`sandbox`) |
| `devops-engineer` | CI/CD pipelines (`ci-audit`/`ci-triage`), Docker/Terraform/Kubernetes Normal/Failure/Rollback parity, runtime alignment, dry-run `host-setup` packaging, and canary/rollback automation | `inherit` | Implementation write |
| `doc-steward` | Documentation drift (`docs-drift --git-staleness`), `wiki-lint` cross-link hygiene (`0` `isolatedPages`), Zero-Hallucination Verbatim extraction, Tier 1–3 Cliché filter, append-only changelogs, README/CLI sync, key-only `.env.example`, and release notes | `flash` | Implementation write |
| `designer` | UI/UX design decisions and polished frontend implementation grounded in Stitch 2-Layer `DESIGN.md`, Craft Floor & WCAG 2.2 AA (`SC 2.5.8`/`3.3.2`) | `inherit` | Implementation write |
| `vision` | Screenshot, mockup, PDF, and diagram analysis, including `/visual-ralph` 6-category rubric scoring, Documented-Flow Parity checks, Directional fix notes, & scaled-screenshot viewport-evidence guard | `inherit` | Pure read + web (`read_file`, `search_web`) |

### Subagent Workspace Isolation & Work Preservation
- Parallel writers (`/team`, `/loft --arena`, or parallel `executor` subagents) use `Workspace: "share"` so worker branch commits share the parent repository's git object store and survive subagent shutdown.
- Before calling `manage_subagents(Action: "kill")`, the leader preserves unmerged commits, modified/untracked files, and `.omagy/evidence/task-<id>.json`.

---

## 5. Durable State (`.omagy/`), Ledgers & Resuming Work

All runtime state lives in your workspace under `.omagy/` (add `.omagy/` to `.gitignore`).

```text
.omagy/
├── config.json                                # Optional qualityGates, HUD, wiki, deepInterview settings
├── notifications.json                         # Optional workspace notification targets (/doctor --notifications)
├── state/
│   ├── <mode>-state.json                      # Active mode state (autopilot, ralplan, plan, ultragoal, autoresearch, team, ...)
│   ├── sessions/<conversationId>/             # Conversation-scoped state isolation
│   └── team/<team-slug>/                      # Leader-owned team manifest, workers.json, tasks/task-<id>.json
├── context/<slug>-<UTC>.md                    # Pre-flight context snapshots
├── interviews/<slug>-<UTC>.md                 # Socratic interview transcripts
├── specs/deep-interview-<slug>.md             # Crystallized execution-ready specs
├── plans/                                     # plan-*.md, ralplan-*.md, prd-*.md, test-spec-*.md, ralplan-review-*.{md,json}
├── ultragoal/
│   ├── brief.md                               # Goal brief & briefs/goal-<id>.md slices
│   ├── goals.json                             # Structured goals with rigor tiers & criteria
│   ├── notepad.md                             # Compaction-resilient Priority / Working / Manual notes
│   └── ledger.jsonl                           # Append-only execution audit trail (guarded by append-only-guard)
├── goals/performance/<slug>/                  # Performance baseline, checkpoints.jsonl, summary.md
├── evidence/                                  # Verified task-<id>.json & goal-<id>.json completion receipts
└── artifacts/                                 # Reusable outputs: handoff-latest.md, pr-body-*.md, ideas/, research/, loft/, ask-*
```

### How to Resume Interrupted Work
- **In the same conversation (including after `/compact`)**: Say `continue`, `resume`, or `keep going`. When `<CONTEXT_SUMMARY>` compaction occurs, `PreInvocation` automatically re-injects `omagy_wiki/` agreements and `.omagy/ultragoal/notepad.md` (`compactionEpoch`), and the agent resumes from `current_phase`.
- **Across conversations**:
  1. Run `/hud --handoff` before closing the session.
  2. In the new session, paste the generated **Resume Prompt** from `.omagy/artifacts/handoff-latest.md`.
- **Parent-Project Anchoring & Inner-Folder `.omagy` Discovery**: `stateRoot` walks upward so working in a subfolder anchors `.omagy/` at the parent project root, while `discoverOmagyScopes` tracks any existing `<subfolder>/.omagy/` scopes in HUD `Overview`. Place an empty `.omagy-workspace` file in a parent folder to anchor multi-repo workspaces.

---

## 6. Project Wiki (`omagy_wiki/`), Contributor Board (`omagy_board/`) & Subdirectory `AGENTS.md`

Unlike `.omagy/` (transient workflow state), **`omagy_wiki/`** and **`omagy_board/`** are designed to be **committed to git**:

1. **`omagy_wiki/agreements.md` (Working-Agreement Ledger)**:
   Stores user preferences and architectural guardrails (`[v1]`–`[v10]`), injected ahead of `index.md` on `SessionStart`, `PreInvocation`, and post-compaction recovery. Protected by `PreToolUse` `agreements-guard` (`[by:human]`) and `floor-guard` (`rule-removed` / `threshold-loosened`), with automatic `expires: <ISO 8601>` filtering and secret redaction.
2. **`omagy_wiki/index.md`, `<slug>.md` & Append-Only `log.md`**:
   Searchable via `hooks/run.sh wiki-query` (weighted `tags*3 + title*2 + body*1` + CJK bi-grams) and verified via `hooks/run.sh wiki-lint` (zero broken `[[slug]]` links or dead `file:line` references). `omagy_wiki/log.md` is protected against full-file overwrites by `PreToolUse` `append-only-guard`.
3. **`omagy_board/<YYYYMMDD>-<6hex>-<slug>.md` (Shared Contributor Board)**:
   Stores bug reports, ideas, tasks, and kanban triage items as flat immutable-filename Markdown files with 2-axis `status`/`kind` YAML frontmatter, `0o644` atomic writes, CAS `expectedHash` (`409`), pre-write `redactSecrets` gate (`422`), and `lstatSync` symlink skip + `<= 128 KB` read bounds. Unlike `omagy_wiki/`, `omagy_board/` **never commits an `index.md`** (flagged as `forbidden_index_md` by `board-lint`) and incurs **zero `SessionStart` or `PreInvocation` injection overhead**, with 12 guard/exclusion/watcher mirrors keeping board writes outside `floor-guard`, `codebase-map`, `verificationFreshness`, and planning-guard restrictions.
4. **Hierarchical Subdirectory `AGENTS.md` & Child-Project `omagy_wiki/`**:
   Bootstrap candidate subdirectories via `/doctor --init-deep` (`init-deep-scan`); `PreInvocation` injects nested `AGENTS.md` and child `omagy_wiki/` files automatically when prompts reference those paths.

---

## 7. Live Auxiliary Pane HUD (`sidecars/hud/`)

The `oh-my-agy` Auxiliary Pane HUD ([`sidecars/hud/main.mjs`](sidecars/hud/main.mjs) `< 175 KB` with lazy [`sidecars/hud/selftest.mjs`](sidecars/hud/selftest.mjs), [`sidecars/hud/ui.mjs`](sidecars/hud/ui.mjs), [`sidecars/hud/client.mjs`](sidecars/hud/client.mjs), declared in [`sidecars/hud/sidecar.json`](sidecars/hud/sidecar.json) with `"restart_policy": "on-failure"`, previewed in [`assets/sidecar-hud.webp`](assets/sidecar-hud.webp)) turns Antigravity's side pane into a real-time observability workbench and authenticated prompt launcher (`agentapi`) with zero external dependencies.

### 7.1 Opening & Top-Bar Controls
- **How to open**: Click `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` in chat (returned by `/hud` and active workflow notices), or toggle **Oh My Agy** in Antigravity's Extensions Aux Pane menu.
- **Workspace Root Switcher (`?activeRoot=`)**: When multiple repositories are open in Antigravity, the header dropdown (`#workspace-root-select`, upgraded via `upgradeHudSelects` into the shared `#hud-dd-portal` menu alongside Board and Visual Ralph compare selects) switches the active primary workspace and reconnects `GET /api/events` cleanly to that root.
- **Status Pill (`LIVE` / `POLL`)**: Shows live Server-Sent Events connection status (`150 ms` `.omagy/`, `omagy_wiki/`, and `omagy_board/` watcher debounce + duplicate SHA-256 `digest` suppression + `15 s` poll fallback).
- **Top-Bar Actions**: One-click **Handoff** (`/hud --handoff` + confirmation badge), **Search / Command** (`Cmd/Ctrl+K` Command Palette, whose footer also hosts the **`Single-key shortcuts (1–6, /)`** toggle), and **Refresh**.

### 7.2 Tabs & Slide-Over `#artifact-drawer`
1. **Overview**:
   - **Scope Filter Chips & Mode Spotlight**: Filter panels by parent workspace or inner `<subfolder>/.omagy/` scope (`discoverOmagyScopes`), while live item counts (`Board`, `Wiki`, `Workflows`, `Skills`, `Subagents`) sit directly beside the top navigation tabs; inspect the active mode highlight with contextual one-click remediations (`Continue`, two-step `Cancel Mode`, `/doctor`, `/wiki lint`).
   - **Ultragoal & Team Task DAG Waves**: Track structured goal status counts and recent `ledger.jsonl` events alongside topological DAG wave completion bars (`buildTaskDagWaves`) and **`Receipt`** buttons that open `.omagy/evidence/*.json` or `.omagy/plans/ralplan-review-*.json` directly in `#artifact-drawer`.
   - **Deep Interview, Reviews & Deep Research**: Inspect interview ambiguity convergence and `specs/` docs, open Code Review / Hyperplan summaries, and inspect verified claim counts & self-audit scores.
   - **Visual Ralph & Loft Prototypes**: Launch the **3-mode image comparator** (`side-by-side`, `split-slider`, `onion-skin`, styled via `#hud-dd-portal`) or open **Loft** prototypes inside an opaque-origin `srcdoc` `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` with local ES module bundling, `omagy-loft-error` runtime error reporting banner, active HUD theme variables, and `--arena` `variant-a..c` + `arena-verdict.md` switching.
   - **Governance, Diagnostics & `Plugin & Updates` Footer Card**: View `Code Health & Technical Debt` (symbol reuse, orphaned callers, `shortcut:` ledger, cached `floor-guard` counters, `verificationFreshness`), Google Stitch `DESIGN.md` WCAG audit, `Session Forensics & Notification Readiness` (default-collapsed collapsible `Top Failure Clusters`, `slack`, `discord`, `telegram`, `webhook`, `command`), `Diagnostics & Runtime Health` (`Skill Eval` score, configured quality gates, recent hook errors), and the **`Plugin & Updates`** card (`POST /api/plugin-update-check`, `POST /api/plugin-update`, `POST /api/plugin-update-settings`, `GET /api/plugin-release-notes`) with `60 s` stale-while-revalidate async topology caching, `isMainModule`-only default-ON `autoCheckUpdates`, humanized install topology labels (`Git clone`, `Local edits`, `Plugin repo open`, `Dev symlink`, `Host bundle`, `Managed install`), manual update guidance/`git fetch` box shown only when `updateAvailable === true`, Release Notes preview in `#artifact-drawer`, 1-click `--ff-only`/detached tag updates on clean official checkouts, deduplicated sibling Claude/Codex host bundle drift (`collectSiblingHostBundleDrift`, 1 entry per host preferring primary non-cache bundle) inside a collapsed-by-default `<details class="update-drift-details">` disclosure, and a diff-derived `Reload Required` banner linking `customization://oh-my-agy`.
2. **Board**: Manage `omagy_board/` items with a unified `+ New Note` button (`open-composer`) beside the `List`/`Kanban` switcher, optional free-text `assignee` field (composer, drawer editor, card/drawer badges, and search/Command Palette indexing), rendered Markdown card previews (headings, lists, GFM task checklists, inline code, wrapped code blocks, strikethrough, and non-interactive wiki chips), height-matched search + status filter row, responsive `< 580px` List-first (`440px` max card width responsive grid on wide screens) / `>= 580px` Kanban+List layout (`#board-kanban-track` with `← Prev` / `Next →` horizontal scroll buttons at narrow widths, drag-and-drop card moves across Kanban status columns; `>= 12px` 6-tab compaction `<= 420px`), dedicated-repo Git Sync bar (`Pull` `--ff-only`, `Commit & Push` with editable commit message confirm bar & pre-commit secret scan, and `Push` when ahead — rendered on both `Board` and `Wiki` only when `omagy_board/.git` or `omagy_wiki/.git` is its own dedicated git repository), clickable cards opening the slide-over preview drawer (keeping card actions streamlined to status dropdown, `Archive`/`Restore`, and `Autopilot` `/autopilot` fenced prompt via `fenceUntrustedContext`, with safe 2-step `Delete` confirmation inside the preview drawer via `action: 'delete'`, `confirm: true`, CAS `expectedHash`, single-file non-symlink unlink), inline `Archived (N)` view toggle (`toggle-archived-view`), universal `#hud-dd-portal` form/filter/card/drawer selects, Markdown preview/editor (`renderSafeMarkdown`, guarded by `isEditingInContainer` on `INPUT`/`TEXTAREA`/`SELECT`), `expectedHash` CAS `409` conflict protection, `422 secret_detected` blocking, and Command Palette indexing.
3. **Wiki**: Switch mutually between the interactive **Wiki Atlas** (`Atlas`: category-grouped **Arc Map** with pixel-aligned right-side SVG Bézier link arcs and a 1-hop `Referenced by` / `Links to` **Connections** navigator, plus `All` / `Focus` scope filters) and the filtered **`List`** view; search across pages via server-indexed `GET /api/wiki-search`; navigate headings with fence-stripped **TOC jump chips**; jump through `[[slug]]` wikilinks and computed **Backlinks**; review **Working Agreements** (`omagy_wiki/agreements.md`), recent `omagy_wiki/log.md` entries, and `wiki-lint` issues.
4. **Workflows**: Interactive blueprints for all **8** stateful `oh-my-agy` workflow modes (`autopilot`, `deep-interview`, `ralplan`, `ultragoal`, `team`, `ultraqa`, `performance-goal`, `autoresearch`) with live active-phase highlights, horizontally scrollable single-line step pipelines, `.omagy/state/*-state.json` & artifact paths, and inline editable prompt boxes (`Run in Chat`, `Copy`).
5. **Skills**: Live-searchable catalog of all **25 skills** with an inline custom category dropdown (`#skill-category-filter`, defaulting to `All`) beside the search input, `<mark>` search highlights, mutually exclusive or toggleable **`--flag` composer chips**, inline editable command launcher (`Run in Chat`, `Copy`), and a **`Preview`** button on every card (`GET /api/skill-doc`) that opens that skill's `SKILL.md` in `#artifact-drawer`—with top drawer chip tabs to switch between `SKILL.md` and any bundled `references/*.md` playbooks.
6. **Subagents**: Live-searchable cards for all **21 role subagents** with an inline custom lane dropdown (`#subagent-lane-filter`, defaulting to `All`) beside the search input, **`Model` tier pills** (`inherit` | `flash_lite` | `flash` | `pro`), editable task prompts, `invoke_subagent(...)` preview, **`Dispatch into Active Chat`**, and **`Copy Snippet`**.

### 7.3 Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Cmd/Ctrl + K` | Toggle the **Command Palette** (`Views`, `Skills`, `Subagents`, `Artifacts`, `Wiki`, `Board`) and `Single-key shortcuts (1–6, /)` footer toggle |
| `1` – `6` | Switch between `Overview`, `Board`, `Wiki`, `Workflows`, `Skills`, and `Subagents` tabs (when single-key shortcuts are enabled and not typing in an input; `Alt+1`–`6` always active) |
| `/` | Focus search inside `Skills`, `Subagents`, `Wiki`, or `Board` (when not typing in an input) |
| `ArrowLeft` / `ArrowRight` / `Home` / `End` | Roving focus navigation across `[role="tablist"]` tabs |
| `Escape` | Close the open Command Palette or `#artifact-drawer` and restore focus |

### 7.4 Security Boundaries, Desktop-Only Preview & Sidecar Selftest
- **Desktop-Exclusive Preview (Experimental on Claude/Codex Desktop)**: In addition to Antigravity's Aux Pane (`sidecar://oh-my-agy/hud/`), `SessionStart` auto-manages `sidecars/hud/main.mjs desktop-serve` **only inside Desktop apps**: Claude Desktop via `.claude/launch.json` (`oh-my-agy-hud` on loopback `48800..49799`) or daemon `47800..48799`, and Codex Desktop Web Preview (`47800..48799`). Plain CLI, VS Code, Cursor, JetBrains, and CI never spawn the daemon (`OMAGY_DESKTOP_HUD=1|0` overrides; `OMAGY_HUD_IDLE_TIMEOUT_MS` configures idle reaper).
- **Host Isolation & Dispatch (`sidecars/hud/dispatch.mjs`)**: Interactive prompt buttons on Antigravity read `window.sidecar?.conversationId`, isolate `.routing.json` records by host and workspace, verify targets synchronously via `agentapi get-conversation-metadata` (unwrapping `metadata.rootConversationId` and falling back cleanly to `agentapi new-conversation`), and support loopback RFC 6455 Codex `app-server` JSON-RPC (`OMAGY_CODEX_APP_SERVER_URL`, rejecting non-loopback `ws://` URLs with `403`), `claude -p --agent` / `codex exec`, or `clipboard-handoff`. In Codex Desktop (`data.host === 'codex'`), the HUD switches to Codex `#212121` surface colors and Copy-only prompt buttons (with ready-to-paste `spawn_agent` prompts on `Subagents`).
- **4-Layer Localhost HTTP Hardening (Antigravity & `desktop-serve`)**:
  1. Unconditional `LOOPBACK_HOST_HEADER_RE` validation on all `GET` and `POST` requests (`403 forbidden_host` otherwise).
  2. Cross-site `Origin` / `Sec-Fetch-Site` rejection on all `POST` endpoints.
  3. `allowQueryToken: false` + strict `maxBodyBytes` caps on mutating endpoints (`/api/board/note`, `/api/plugin-update`), with constant-time `X-Sidecar-Token` / `X-Omagy-Token` comparison (`<meta name="omagy-hud-token">` on `GET /`, `0o600` registry under `runtimeDir()`, `?token=` omitted from `SessionStart`).
  4. Strict vetted workspace gate with zero cold-start self-vetting, plus per-server `createLiveHudHtmlLoader` freezing HTML hot-reload when `diskVersion !== bootVersion` and per-server SSE registries (`closeWatchersForPath` + `broadcastSnapshot`) before git update mutations.
- `GET /api/status` and `GET /api/events` perform zero disk writes (and never auto-create `omagy_board/`).
- `GET /api/artifact` (`resolveSafeArtifactFile`) and `GET /api/skill-doc` (`resolveSafeSkillDoc`) reject symlinks, traversal, and disallowed files, enforce `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`, and apply `redactSecrets()` to Markdown, plain-text, and JSON payloads.
- Run the 35-suite HUD unit & HTTP/SSE/DOM selftest anytime (`H1`–`H35`):
  ```bash
  sh ~/.gemini/config/plugins/oh-my-agy/sidecars/hud/run.sh selftest
  ```

---

## 8. Lifecycle Hooks & CLI Utilities (56 Total)

`oh-my-agy` wires its 4 hooks through [`hooks.json`](hooks.json) -> [`hooks/run.sh`](hooks/run.sh) (pure POSIX Node `>= 18` numeric nvm/mise/asdf/nodenv locator) -> [`hooks/omagy-hook.mjs`](hooks/omagy-hook.mjs) (`~161.7 KB < 170 KB`), dynamically importing [`hooks/omagy-skill.mjs`](hooks/omagy-skill.mjs) for non-lifecycle CLI dispatch + `skill-validate`/`skill-init`, [`hooks/omagy-host-setup.mjs`](hooks/omagy-host-setup.mjs) for `host-setup`/`host-validate`, [`hooks/omagy-cli.mjs`](hooks/omagy-cli.mjs) (`~85.7 KB < 87.5 KB`) for `COLD_CLI_EVENTS`, [`hooks/omagy-audit.mjs`](hooks/omagy-audit.mjs) for static, supply-chain, CI & quality audit commands (`docs-drift`, `coverage-map`, `dep-license-diff`, `mcp-audit`, `tmpdir-audit`, `ci-audit`, `ci-triage`, `co-change`, `session-turns`, `guidance-inspect`, `evidence-sweep`, `quality-audit`, `pr-program`), [`hooks/omagy-board.mjs`](hooks/omagy-board.mjs) for shared contributor board operations (`board-add`, `board-list`, `board-query`, `board-update`, `board-archive`, `board-delete`, `board-lint`), [`hooks/omagy-update.mjs`](hooks/omagy-update.mjs) for release checking & self-updating (`update-check`, `plugin-update`), and [`hooks/omagy-selftest.mjs`](hooks/omagy-selftest.mjs) for `selftest`, alongside the zero-dep strictly read-only stdio MCP server in [`mcp_config.json`](mcp_config.json) -> [`mcp/run.sh`](mcp/run.sh) -> [`mcp/server.mjs`](mcp/server.mjs):

- **`SessionStart` & `PreInvocation` (`oh-my-agy-routing`, Enabled by default)**:
  - Emits `{ systemMessage: { systemMessage, metadata? } }` steps (with `metadata.user_markdown` on user-facing notices; zero deprecated `ephemeralMessage`), strips UTF-8 BOMs (`stripUtf8Bom`), and sanitizes relayed `[Message ...]` / `<SYSTEM_MESSAGE>` / `<CONTEXT_SUMMARY>` blocks (`sanitizeRelayedText`), fenced/inline code, comments, blockquotes, URLs, quotes, negations, and help queries before `/skill` / `$skill` detection.
  - Embeds 3 zero-config session guards: `.omagy/evidence/.gitignore` auto-creation + 30-day TTL sweep (`sweepExpiredEvidence`), `plan-attestation-guard` (`checkPlanAttestationDrift` checking checkbox-normalized `prd_normalized_hash` and emitting `[PLAN CHANGED]` on un-attested PRD edits), and one-shot SHA-256 `handoff` takeover (`claimOneShotHandoff`).
  - Detects `<CONTEXT_SUMMARY>` compaction epochs (`compactionEpoch`) even when the user says `"continue"`, re-injecting `omagy_wiki/` (`<= 3,500` chars) + `.omagy/ultragoal/notepad.md` (`<= 2,000` chars), merges canonicalized lazy `transcriptPath` read paths (`extractTranscriptReadPaths`) for subdirectory `AGENTS.md` / child-wiki discovery, and enforces a deterministic `<= 6,000`-char ceiling (`routing + modes` > `compaction recovery` > `wiki` > `subdir AGENTS.md` > `codebase-map`).
- **`Stop` (`oh-my-agy-continuation`, Enabled by default)**:
  - Bails out immediately (`{ decision: "stop" }`) on context-overflow markers (`isContextOverflowStop`) or repeated/idle `continuationActive: true` turns, honors `awaiting_confirmation` holds, caps continuation nudges at 2 without a state update, and enforces user-refusal finality (`blocked`).
  - Runs **`checkVerificationFreshness`** (`<= 512 KB` transcript tail scan, isolated on `runtimeFile(conv, 'freshness')` and exempting `.omagy/**`, `omagy_wiki/**`, and `<appDataDir>/brain/**`) to nudge once when source files changed after the last passing test (`stale`) or when the last test failed (`fail`), alongside **`scanDiffBlockers`** (`runtimeFile(conv, 'drift')`).
- **`PreToolUse` (`oh-my-agy-write-guards` Enabled by default + `oh-my-agy-planning-guard` Opt-in)**:
  - **`oh-my-agy-write-guards`** (`enabled: true`, write-only matcher, `--guard-scope=write`): zero `read_file`/`view_file` hot-path overhead; lazily scans `transcriptPath` via `extractTranscriptReadPaths` and enforces `notifications-guard` (including `PLUGIN_DATA/notifications.json`), `append-only-guard` (blocking `Overwrite: true` on non-empty `.omagy/ultragoal/ledger.jsonl` and `omagy_wiki/log.md`), `agreements-guard` (`[by:human]`), `generated-file-guard` (`decision: "force_ask"` on `.pb.go`, `_pb2.py`, `.g.dart`, `.freezed.dart`, `.generated.*`, `.gen.go`, or `DO NOT EDIT` / `@generated` headers), `protected-block-guard`, and `write-existing-file-guard`.
  - **`oh-my-agy-planning-guard`** (`enabled: false` opt-in, write-only matcher, `--guard-scope=planning`): enforces planning-phase and `ralplan_gate` write boundaries cleanly (permitting writes under `omagy_board/` and `.omagy/`) without double-prompting write guards.
- **Read-Only MCP Server (`oh-my-agy_state` in `mcp_config.json`)**:
  - Exposes **7 strictly read-only, zero-shell, zero-mutation tools** over stdio JSON-RPC 2.0 (`omagy_status`, `omagy_wiki_query`, `omagy_wiki_lint`, `omagy_board_query`, `omagy_plan_hash`, `omagy_codebase_map`, `omagy_verify_evidence`) wrapping existing hook/CLI/board read-only exports with canonical workspace & symlink containment; `sh <plugin>/hooks/run.sh` remains available as the universal CLI fallback.

### Built-In Hook CLI Commands (56 Total)

```bash
# 1. Run the 125-check offline hook, runtime, MCP, asset, and static repository selftest (hooks/omagy-selftest.mjs)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh selftest

# 2. Evaluate TF-IDF skill routing accuracy, owner-negative survival, and cosine collisions across all 25 skills (>=95% default)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh skill-eval --min-rank1 95

# 3. Run 10-category anti-tampering floor guard (including secret-in-diff) across working tree + staged + untracked against HEAD or <baseRef> (exit 0|1|2)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh floor-guard . main --json

# 4. Validate semgrep and axe scanner JSON reports fail-closed (exit 0 clean, 1 blocking findings, 2 empty/invalid scan)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh quality-gate semgrep-report.json axe-report.json --json

# 5. Validate a Google Stitch 2-Layer DESIGN.md (3-level YAML tokens, 8 sections, {category.subpath} refs, WCAG 4.5:1 AA or --strict 7.0:1 AAA)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh validate-design-md DESIGN.md --json

# 6. Run a real verification command, write .omagy/evidence/goal-<id>.json, and mark the goal complete in goals.json + ledger.jsonl
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh goal-done G1 --json -- npm test

# 7. Create, list, or roll back stash-free index-preserving shadow git checkpoints under refs/omagy/checkpoints/*
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh checkpoint create pre-refactor --json

# 8. Generate a secret-redacted session handoff packet (.omagy/artifacts/handoff-<slug>-<UTC>.md & handoff-latest.md)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh handoff . pre-compact --json

# 9. Scan commands or SQL/shell/terraform/npm-publish inputs across 12 destructive hazard patterns with a 48-char negation window
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh lookout scripts/deploy.sh --json

# 10. Compute or verify SHA-256 plan + test-spec receipts (--source-spec optional) and lint fake calendar timelines (.omagy/plans/ralplan-review-<slug>.json)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh plan-hash compute .omagy/plans/prd-auth.md --spec .omagy/plans/test-spec-auth.md --source-spec .omagy/specs/deep-interview-auth.md --write-receipt APPROVE --json

# 11. Rank subdirectories needing nested AGENTS.md files by code density, git churn, and infra/migration signals (/doctor --init-deep)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh init-deep-scan . --json

# 12. Query omagy_wiki/ pages with weighted tag/title/body scoring and CJK bi-grams (/wiki query)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh wiki-query "checkpoint freshness" omagy_wiki --json

# 13. Lint omagy_wiki/ for dangling [[slug]] links, isolatedPages, archive/dead-file hygiene, and dead file:line references (/wiki lint)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh wiki-lint omagy_wiki . --json

# 14. Scan JSONL session transcripts for compactions, orphan tool calls, and top normalized failure clusters without leaking prompts
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh session-scan ~/.gemini/antigravity/brain --json

# 15. Pre-assemble a git review package (supports -C <dir>; exits 3 on 0-commit or non-ancestor range)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh review-package . main HEAD .omagy/artifacts/reviews/review-pkg.md

# 16. Extract a single goal/task brief + Codebase Reuse Map from goals.json or a fence-aware markdown plan (exits 4 on unclosed fence)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh goal-brief .omagy/ultragoal/goals.json G1 .omagy/ultragoal/briefs/goal-G1.md

# 17. Validate a /team or /ultragoal completion evidence file (rejects echo/printf/true no-op commands, checks VERIFICATION_VERDICTS)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh verify-evidence . .omagy/evidence/task-1.json alpha 1

# 18. Validate a /team task board fail-closed (errors with team_task_read_failed on corrupt/mismatched task files)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh validate-team-tasks . alpha

# 19. Validate optional .omagy/config.json qualityGates (deep-interview, ralplan, code-review)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh quality-gates .

# 20. Append a crash-resilient newline-isolated JSONL record (auto-prepends \n if missing)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh append-jsonl .omagy/ultragoal/ledger.jsonl '{"ts":"2026-11-11T00:00:00Z","goal_id":"G1","event":"start"}'

# 21. Read a JSONL file tolerantly (skips partial/corrupted lines and strips UTF-8 BOM)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh read-jsonl .omagy/ultragoal/ledger.jsonl

# 22. Generate a lens-specific Boolean query matrix for /deep-research
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh research-matrix "Distributed Consensus" technical --json

# 23. Audit a /deep-research report against the 8-section & 5-dimension (>=85) rubric (including conversion_altered_number check)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh audit-research .omagy/artifacts/research/report.md --json

# 24. Scan test files for 7 AI-slop junk-test patterns (suppress with // check-test-junk: ignore)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh check-test-junk tests/ --json

# 25. Build a shared-first codebase export map (prioritizes shared/utils/lib folders)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh codebase-map . 1800

# 26. Harvest shortcut: / ceiling: technical debt markers and upgrade conditions
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh scan-debt . --json

# 27. Classify PR / CI / review readiness with 60s zero-checks confirmation window (/pr --watch)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh watch-pr '{"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","checks":{"passed":3}}'

# 28. Normalize test failure output for repeated-failure deduplication (/ultraqa)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh failure-sig "=== 4 passed in 1.20s (0:00:01) ==="

# 29. Compare two JSONL session transcripts with 30m idle-gap subtraction and zero prompt/path leakage (/doctor --session-compare)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh session-compare baseline.jsonl candidate.jsonl --fail-on-regression

# 30. Repair [[wiki-links]] and [label](slug.md) links outside code spans on move/archive/delete (/wiki)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh wiki-repair omagy_wiki '{"moved":{"old-slug":"new-slug"},"archived":["old-arch"],"deleted":["gone"]}'

# 31. Validate a SKILL.md directory, skills/ root, .agents/skills.json, or --scope (project|shared|user|all) under SDO, supply-chain & asset checks (/skill validate)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh skill-validate ~/.gemini/config/plugins/oh-my-agy/skills --strict --json

# 32. Scaffold an SDO-compliant skill across project (.agents/skills), shared (.agents/skills.json), or user scope (/skill init)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh skill-init api-contract-audit --scope project --resources references,scripts --json

# 33. Install or update an experimental standalone (copy-by-default; optional --symlink) host-native bundle globally (~/.codex native plugin or ~/.claude) or per-project with --workspace . (re-run after `git pull` to update)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup codex
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-setup claude --workspace .

# 34. Validate the default (or --workspace / custom dir) experimental Claude Code / OpenAI Codex bundle strictly against host schemas and 3-tier T41 contracts
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate codex --strict --json
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh host-validate claude --workspace . --strict --json

# 35. Audit Markdown links, npm/pnpm scripts, Make targets, and undocumented process.env vars vs .env.example
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh docs-drift . --json

# 36. Map source-to-test coverage gaps and flag zero-assertion placeholder test files
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh coverage-map . --json

# 37. Check SPDX copyleft license compatibility in package.json (fails exit 1 on restrictive licenses)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh dep-license-diff . --json

# 38. Audit MCP server configs for hardcoded secrets, plain HTTP URLs, unpinned @latest packages & unsafe path mounts
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh mcp-audit . --json

# 39. Audit runtime tmpdir ownership, permissions (0700), sticky-bit parent directories, and symlink safety
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh tmpdir-audit --json

# 40. Audit GitHub Actions, Bitbucket Pipelines, GitLab CI, and Dockerfiles across 19 static security/reliability rules (exit 0|1|2)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh ci-audit . --json

# 41. Classify CI failure logs across 9 precedence tiers with provider auto-detect, bounded 2 MiB tail reads, and secret/home scrubbing
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh ci-triage /tmp/ci-fail.log --provider auto --json

# 42. Check .omagy/co-change.json companion-file rules and material triggers across changed files (exit 0|1|2)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh co-change . --base main --json

# 43. Inspect per-turn wall time, merged tool duration, peak parallel tools, and failures in a transcript (/doctor --session-turns)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh session-turns transcript.jsonl --sort duration --json

# 44. Inspect AGENTS.md / AGENTS.override.md shadowing, symlink safety, and managed-block integrity (/doctor --guidance)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh guidance-inspect . --json

# 45. Sweep expired .omagy/evidence/ subdirectories beyond retention days (or preview with --dry-run)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh evidence-sweep . --days 30 --dry-run --json

# 46. Run lexical comment, agent-doc, and prose-unslop quality audits (/ai-slop-cleaner --comments|--agent-docs|--unslop)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh quality-audit . --comments --agent-docs --unslop --json

# 47. Diff a normalized PR/MR portfolio snapshot across providers with truncation locking (/pr --program)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh pr-program --snapshot prs.json --provider auto --id default --json

# 48. Create a git-tracked shared contributor board note under omagy_board/ with 2-axis status/kind frontmatter and secret redaction (/board add)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-add "Fix narrow-pane tab overflow" --bug --priority high --tags hud,layout --json

# 49. List active omagy_board/ notes (excluding archived unless --include-archived) filtered by status, kind, tag, priority, or author (/board list)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-list --status todo --json

# 50. Query omagy_board/ notes with weighted lexical + CJK/Korean Hangul bi-gram ranking (/board query)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-query "tab overflow" --limit 20 --json

# 51. Update metadata or move a board note status while preserving filename and kind, with optional --expected-hash CAS 409 check (/board update)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-update b-20261223-a4f91c --status in-progress --json

# 52. Archive a board note to status: archived without deleting git history (/board archive)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-archive b-20261223-a4f91c --json

# 53. Permanently delete a board note with explicit --confirm, optional --expected-hash CAS guard, and single-file non-symlink unlink (/board delete)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-delete b-20261223-a4f91c --confirm --json

# 54. Lint omagy_board/ schemas, duplicate IDs, secrets, 128 KB bounds, symlinks, [[wiki-slug]] refs, and forbidden index.md (/board lint)
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh board-lint . --json

# 55. Check GitHub releases (zero-quota HEAD 302 + git ls-remote fallback), topology, and sibling host bundle drift
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh update-check --json

# 56. Execute a fail-closed SemVer tag --ff-only/detached plugin update with explicit --confirm and rollback protection
sh ~/.gemini/config/plugins/oh-my-agy/hooks/run.sh plugin-update --version 0.16.2 --confirm --dry-run --json
```

---

## 9. End-to-End Recipes

### Recipe 1: Greenfield Feature from Idea to Verified Code (`/autopilot`)
```text
/autopilot Build a webhook delivery subsystem with HMAC-SHA256 signatures, exponential backoff retries, dead-letter queue inspection, and integration tests
```
*What happens*: Runs `/deep-interview` -> `/ralplan` (`planner` -> `architect` -> `critic` consensus + SHA-256 `plan-hash` receipt) -> `/ultragoal` (executes goals sequentially with `checkpoint`, `goal-done`, and `verifier` + `architect` final gates).

### Recipe 2: Stitch Design System + Visual Implementation (`/visual-ralph --design` -> `/visual-ralph`)
```text
/visual-ralph --design Create DESIGN.md from the high-density-fintech preset and verify WCAG AA contrast
```
*(After `validate-design-md DESIGN.md` exits `0`)*
```text
/visual-ralph Implement the portfolio overview screen matching reference.png and DESIGN.md tokens
```

### Recipe 3: Hard Bug Investigation & Adversarial Hardening (`/analyze --deep` -> `/ultraqa`)
```text
/analyze --deep Why do concurrent checkout requests occasionally fail with a stale inventory version error?
```
*(After reviewing the 3-lane `tracer` root-cause synthesis and applying the fix)*
```text
/ultraqa --tests Verify the checkout concurrency fix against race conditions and partial rollbacks
```

### Recipe 4: Parallel Migration, Security Review & PR (`/ralplan --migrate` -> `/team` -> `/code-review --security` -> `/pr --ship`)
```text
/ralplan --migrate Migrate the 8 legacy REST controllers in src/controllers/ to typed Zod route handlers
/team 4:executor Execute .omagy/plans/prd-zod-routes.md
/code-review --security
/pr --ship
```

### Recipe 5: Save Context Before `/compact` and Record Team Guardrails (`/wiki` + `/hud --handoff`)
```text
/wiki add All public API handlers must validate request bodies with Zod before touching the database (category: agreements)
/wiki lint
/hud --handoff pre-compact
```
*(Then run `/compact` or open a new chat and paste the Resume Prompt from `.omagy/artifacts/handoff-latest.md`.)*
