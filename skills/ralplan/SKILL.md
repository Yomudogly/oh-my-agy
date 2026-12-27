---
name: ralplan
description: "[oh-my-agy] Multi-agent consensus planning with architectural and critic review (--hyperplan 5-persona cross-critique, --deliberate) or lightweight single-lane scoping (--light, --interview, --review). Use for $ralplan or reviewing plans."
---

# Ralplan (Consensus & Lightweight Planning)

Ralplan owns both **multi-agent consensus planning** (the stage Autopilot runs between `$deep-interview` and `$ultragoal` driving Planner, Architect, and Critic review with **RALPLAN-DR structured deliberation**) and **lightweight single-lane planning** (`--light`, `--interview`, `--review`) for bounded features when full consensus review is unnecessary. Review evidence is local lifecycle evidence, not a security authority. Once the plan and sequential approvals are durable, progression to Ultragoal must stay reachable, and cancel/recovery must never be blocked.

## Usage

```text
$ralplan "task description"
$ralplan --light "task description"
$ralplan --interview "task description"
$ralplan --review ".omagy/plans/plan-<slug>.md"
$ralplan --interactive "task description"
$ralplan --deliberate "task description"
$ralplan --migrate "task description"
$ralplan --hyperplan "task description"
$ralplan --advisory "task description"
```

## Flags

- `--light`: lightweight, explore-first single-lane planning without the multi-agent Architect + Critic consensus loop. Standalone `--light` writes `.omagy/state/plan-state.json` (`{"mode":"plan","active":true,"current_phase":"interview|drafting|review"}`) so the planning write guard stays active while drafting, applies Intent Classification (`CLEAR` vs `UNCLEAR` autonomous defaults with `Adopted Defaults`), the **Two-Filter + Owner-Decision Survival Gate** (open "why" first; process steps as proposals), and the **4-Item Brief Sharpener (`sharpen`)** (`consumer`, `cheapest done-check`, `non-goals`, `outside verification check`), saves `.omagy/plans/plan-<slug>.md` (`>= 80%` claims citing `file:line`, `>= 90%` testable acceptance criteria, `Affected User Ideal State & Gap Table`, `Review Focus (Top 5 Silent Edge Cases)`, `Interfaces: Consumes / Produces`), and terminalizes `plan-state.json` on delivery (or transitions to direct execution if the user says `"just do it"` / `"skip planning"`).
- `--interview`: lightweight Socratic scoping before planning — gather repo facts first (`explore` or direct reads), then ask one surviving owner-decision fork per turn via `ask_question` (`(Recommended)` option first) before generating the plan in `.omagy/plans/`.
- `--review`: evaluate an existing plan via independent `critic` (`APPROVE` / `ITERATE` / `REJECT`; never self-approve; report unavailable lanes), enforcing strict `.omagy/plans/*.md` resolution (no silent mtime fallback; [references/consensus-review-protocol.md](references/consensus-review-protocol.md)).
- `--interactive`: pause at key decision points (draft review in step 2, final approval in step 6) using `ask_question`. Without it, the Planner -> Architect -> Critic loop runs fully automated.
- `--deliberate`: force deliberate mode. It adds a pre-mortem (3 scenarios) and an expanded test plan (unit/integration/e2e/observability). Deliberate mode also turns on automatically when the request signals high risk: auth/security, migrations, destructive changes, production incidents, compliance/PII, public API breakage.
- `--migrate`: safe legacy, database schema, API, or SDK migration planning — follow [references/migration-and-ears.md](references/migration-and-ears.md) (invoke `database-specialist` for schema/index/lock-safe DB plans). Enforces the 4-stage Strangler sequence (`(1) Characterization Tests` -> `(2) Strangler Adapter / Expand-Only Seam` -> `(3) Dual-Run / Shadow Parity & Instant Rollback Switch` -> `(4) Cutover & Legacy Decommission`), EARS (`THE` / `WHEN` / `WHILE` / `IF-THEN` / `WHERE`) acceptance criteria, and deliberate pre-mortem review.
- `--hyperplan`: run a 2-round, 5-persona hostile cross-critique tournament before the Planner drafts the PRD:
  - **Round 1 (Independent Analysis)**: when a native `run_workflow` (`parallel`) tool is available in the active host, prefer it for the 5-persona fan-out; otherwise fall back to parallel read-only `invoke_subagent` calls across 5 adversarial lenses:
    1. `skeptic` (`architect` or `research` subagent): attacks accidental complexity, speculative abstractions, and YAGNI violations.
    2. `validator` (`test-engineer` or `verifier` subagent): attacks edge-case blast radius, data loss vectors, and untestable assumptions.
    3. `researcher` (`researcher` subagent): attacks uncited API/version claims and stale training-weight assumptions.
    4. `architect` (`architect` subagent): attacks coupling, state ownership, and boundary leaks.
    5. `creative` (`planner` subagent): proposes lateral inversions that achieve 80%+ of the outcome with a fraction of the moving parts.
  - **Round 2 (Cross-Attack & Survival Distillation)**: evaluate each persona's Round 1 claims against the others, tagging every major design proposal as `SURVIVES`, `WEAKENED (with required mitigation)`, or `KILLED (with reason)` in `.omagy/plans/hyperplan-distillation-{slug}.md`. Feed only `SURVIVES` and mitigated `WEAKENED` proposals into Step 1 (`Planner`).
- `--advisory`: standalone only. It runs the same review lifecycle and returns the reviewed plan, but never authorizes execution. Terminal state records `consensus_gate.complete:false` and `execution_handoff.authorized:false` explicitly. A later explicit execution request from the user is needed before any implementation. It cannot be combined with Autopilot, Ultragoal, or Team.

## Pre-context intake

Before consensus planning:
1. Derive a task slug. Reuse the latest `.omagy/context/{slug}-*.md` if one exists.
2. Otherwise create `.omagy/context/{slug}-{YYYYMMDDTHHMMSSZ}.md` with task statement, desired outcome, known facts/evidence, constraints, unknowns, and likely touchpoints.
3. If a deep-interview spec exists (`.omagy/specs/deep-interview-{slug}.md`), treat it as the requirements source of truth and do not re-interview.
4. If ambiguity is still high, gather brownfield facts first (directly or via the `explore` subagent), then run `$deep-interview --quick`.
5. If the plan depends on official docs, version-aware guidance, or external dependency behavior, run `$deep-research --quick` (delegating to the `researcher` subagent) before finalizing.
6. Treat an approved prior `$deep-research --loop` artifact (`.omagy/specs/autoresearch-<slug>/`) as evidence. Do not make ongoing research automation a runtime component unless the user asked for it.

## State

Standalone consensus mode: write `.omagy/state/ralplan-state.json` (`mode:"ralplan"`, `active:true`, `current_phase` in `planner|user-feedback|architect-review|critic-review|revise|handoff|complete`, `iteration`, `updated_at`). Standalone lightweight mode (`--light` / `--interview` / `--review`): write `.omagy/state/plan-state.json` (`mode:"plan"`, `active:true`, `current_phase` in `interview|drafting|review`) and terminalize it when the plan or review is delivered. Inside Autopilot, store the consensus fields under `state.ralplan` in `autopilot-state.json` instead, and keep Autopilot's `current_phase:"ralplan"`.

## Consensus workflow

1. **Planner** writes an adaptive plan, right-sized to scope (do not default to exactly five steps), plus a compact **RALPLAN-DR summary**:
   - Principles (3-5)
   - Decision Drivers (top 3)
   - Viable Options (>= 2) with bounded pros/cons, or an explicit invalidation rationale when only one survives
   - Deliberate mode only: pre-mortem (3 scenarios) and an expanded test plan
   - **Global Constraints**: verbatim spec/architectural invariants carried into every task and reviewer dispatch.
   - **Review Focus (Top 5 Silent Edge Cases)**: the 5 input classes or failure modes the spec is silent on that would bite a real user, each wired to an owning task's test step.
   - **Per-Task Write-Set Dependency Matrix, `Interfaces: Consumes / Produces`, EARS Criteria & Delta Specs**: include a `| Todo | Writes (files, shared state) | Depends on (reason) | Blocks |` matrix sizing waves strictly to the request (serialize only on shared writes or producer-consumer edges), explicit signatures and EARS criteria, path+symbol `Modify:` targets (no brittle line numbers or hardcoded `feat:` commit prefixes), and `V[N]` / `SPEC-<change>.md` deltas ([references/migration-and-ears.md](references/migration-and-ears.md)). For HTTP/RPC/SDK/TypeScript interfaces, apply [references/api-design.md](references/api-design.md). Surface open product/contract decisions to the user before finalizing rather than silently guessing.
   - **Blind-Claim `AdversarialVerify` Contract**: specify in `.omagy/plans/test-spec-{slug}.md` that downstream heavy-rigor `AdversarialVerify` (`verifier`) receives only `ARTIFACT` (diff / `review-package` path / touched file paths) + `CONTRACT` (acceptance criteria / invariants) + raw command exit codes, stripping persuasive executor narrative summaries (`CLAIM` rationales).

   The main lane may author the plan for standalone runs. For complex Autopilot planning, invoke the `planner` subagent. Save `.omagy/plans/prd-{slug}.md` and `.omagy/plans/test-spec-{slug}.md`.
2. **User feedback** (`--interactive` only): present the draft plus Principles/Drivers/Options with `ask_question` (`Proceed to review` / `Request changes` / `Skip review`). Otherwise proceed automatically.
3. **Architect review**: `invoke_subagent` with `TypeName: "architect"`. Pass a **Blind-Claim Review Packet** (`ARTIFACT`: PRD/test-spec/context paths; `CONTRACT`: raw task statement + verbatim spec invariants; raw prior gate outputs — zero author narrative). Architect returns steelman antithesis, tradeoff tension, synthesis, and explicit verdict (`APPROVE` | `ITERATE` | `REJECT`). **Wait for result**: on Architect `ITERATE`/`REJECT`, loop back immediately to Planner revision and Phase 2 resume before dispatching Critic ([references/consensus-review-protocol.md](references/consensus-review-protocol.md)).
4. **Critic review**: only after Architect approves, `invoke_subagent` with `TypeName: "critic"` with the same Blind-Claim packet plus raw Architect review. Critic enforces principle-option consistency, alternatives, risk mitigation, testable criteria, and verification (rejecting weak pre-mortem/test plans in deliberate mode). Verdict: `APPROVE` | `ITERATE` | `REJECT`.
4b. **Configurable Custom Quality Gates (`qualityGates.ralplan`)**:
    - If `.omagy/config.json` has no `qualityGates.ralplan` entries, skip this step completely (strict no-op; emit no gate table).
    - When configured after Critic approval (entries normalized via `sh <plugin>/hooks/run.sh quality-gates <workspace> ralplan` or by reading `.omagy/config.json`: `"<skill>"` defaults to `mode: "blocking"`, `model: "inherit"`), reject any reserved workflow-controller skill (`ralplan`, `deep-interview`, `code-review`, `ai-slop-cleaner`, `autopilot`, `ultragoal`, `team`) to prevent self-recursion, and invoke each configured gate skill in a fresh independent subagent (`Model: gate.model`, never reusing the `architect` or `critic` conversation ID).
    - Record all gate results in `.omagy/plans/ralplan-review-{slug}.md`. `advisory` gates never block completion. When a custom `qualityGates.ralplan` gate returns `unavailable` (missing skill/executor or unusable gate runner), record a visible warning and skip it rather than deadlocking progression (core `architect` and `critic` lanes remain strictly fail-closed). Any `blocking` gate returning `iterate` or `reject` sets `ralplan_consensus_gate.complete: false` (`blocked_reason: "quality_gate_not_approved:<skill>"`) and feeds into Step 5's re-review loop.
    - **3-Phase Review Lifecycle & Round-2+ Rules**: [references/consensus-review-protocol.md](references/consensus-review-protocol.md) — Phase 1 fresh `invoke_subagent`; Phase 2 (R2–3) triggers on **Architect**, Critic, or blocking gate `ITERATE`/`REJECT`, reusing reviewer and whole-plan **Planner** lanes via `send_message` (recording `new_lane_reason` if unrevivable) under Round-2+ anti-relitigation & no-worsening rules; Phase 3 audited `new_lane_reason` only (else fail closed).
5. **Re-review loop, 4-Tier `RECONCILE` & `Doubt/Review Theater` Circuit Breaker** (max 5 iterations):
   - **4-Tier `RECONCILE` Precedence**: before revising on any non-`APPROVE` verdict, classify every Architect, Critic, `--hyperplan`, or custom quality-gate finding in strict precedence order and record the disposition in `.omagy/plans/ralplan-review-{slug}.md`:
     1. `(1) Contract gap` — spec/plan ambiguity or contradictory requirement exposed -> escalate to the user or amend the source spec/constraints rather than guessing.
     2. `(2) Actionable defect` — proven architectural flaw, unhandled failure mode, signature mismatch, or untestable criterion -> `needs-fix`; Planner revises the plan, then re-runs `Architect -> Critic -> Custom Quality Gates`.
     3. `(3) Explicit Ruling` — bounded non-defect tradeoff where alternatives carry higher cost/complexity -> record `Ruling: <decision> — <why> — <cost_if_wrong>` in `.omagy/plans/ralplan-review-{slug}.md` and the PRD instead of churning architecture across rounds.
     4. `(4) Context noise` — false positive disproved by repository `file:line` or official documentation -> dismiss with concrete `file:line` or doc citation.
   - **`Doubt/Review Theater` Circuit Breaker**: if `>= 2` consecutive consensus review or downstream verification cycles return prose critiques ("substantive findings") with `0` actionable defects passing Tier 1–2, halt automated re-spinning immediately—either approve/checkpoint via an explicit Tier 3 `Ruling:` (with `cost_if_wrong`, passing the cited `RECONCILE` rulings once if needed to satisfy a pending Critic/gate verdict) or escalate directly to the user rather than burning remaining iterations up to 5. After 5 iterations without approval, present the best version and the outstanding objections to the user.
6. **On approval**, persist **both** `.omagy/plans/ralplan-review-{slug}.md` (human/HUD review log: Architect review, Critic review, verdicts, `RECONCILE` rulings, iteration) **and** `.omagy/plans/ralplan-review-{slug}.json` via `sh <plugin>/hooks/run.sh plan-hash compute .omagy/plans/prd-{slug}.md --spec .omagy/plans/test-spec-{slug}.md [--source-spec .omagy/specs/deep-interview-{slug}.md] --write-receipt APPROVE --json` (pass `--source-spec` whenever a deep-interview spec exists so `plan_hash` binds the PRD, test spec, and source interview spec cryptographically alongside the fake-timeline lint; see [references/migration-and-ears.md](references/migration-and-ears.md)). For read-only hash verification, prefer the `oh-my-agy_state` MCP tool `omagy_plan_hash` when available in the active host, falling back to `sh <plugin>/hooks/run.sh plan-hash`. Surface `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` once so the user can inspect the `Reviews` tab in the Auxiliary Pane. Standalone interactive: ask which execution lane to use next. Inside Autopilot: the explicit `$autopilot` request authorizes the supervised transition to `$ultragoal`.
7. **Record the handoff** (in ralplan state or under Autopilot `handoff_artifacts.ralplan`):
   ```json
   {
     "planning_artifacts": [".omagy/plans/prd-<slug>.md", ".omagy/plans/test-spec-<slug>.md"],
     "ralplan_architect_review": {"verdict": "approve", "path": ".omagy/plans/ralplan-review-<slug>.md"},
     "ralplan_critic_review": {"verdict": "APPROVE", "path": ".omagy/plans/ralplan-review-<slug>.md"},
     "ralplan_receipt": ".omagy/plans/ralplan-review-<slug>.json",
     "ralplan_consensus_gate": {"complete": true},
     "ralplan_execution_handoff": {"authorized": true, "reason": "<rationale>", "authorized_at": "<ISO>", "review_cycle": 1, "source": "autopilot|user"}
   }
   ```
   `source:"autopilot"` is valid only inside an active Autopilot run whose phase is `ralplan`. Standalone runs use `source:"user"`, and only after the user picks an execution lane.
8. **Transition** to `$ultragoal` (or the chosen lane) only after the plan, the sequential approvals, and the handoff record exist. Do not implement inside Ralplan.

> **Important:** steps 3 and 4 MUST run sequentially as separate subagents. Never put Architect and Critic in the same parallel batch. Never ask the Architect to also act as Critic. Never role-play either lane in the main lane. If a role agent is unavailable, use the `self` subagent with the role's `agents/<role>.md` body as the prompt preamble. If no independent lane can run at all, report `independent review unavailable` and stop at `critic-review` rather than approving.

## Planning/execution boundary

Ralplan is a planning mode. While it is active and no execution handoff exists, implementation writes are out of scope. Ralplan may inspect the repository and write only planning artifacts under `.omagy/context/`, `.omagy/plans/`, `.omagy/specs/`, and `.omagy/state/`. (The optional `oh-my-agy-planning-guard` hook can enforce this boundary.)

Existing `prd-*.md` / `test-spec-*.md` files alone are never consensus evidence and never permission to skip Ralplan. A conversational "just do it" does not replace the review evidence. Offer `$cancel` + direct execution if the user wants to abandon planning.

## Goal-mode follow-ups

When the handoff permits execution, suggest the following, recording the chosen lane in the handoff:
- `$ultragoal`: the default durable goal-mode follow-up.
- `$team`: coordinated parallel implementation, with Ultragoal owning the ledger.
- `$deep-research --loop`: when the plan centers on a research question with an evaluator.
- `$performance-goal`: when the plan centers on measurable performance.

For team-worthy plans, include explicit staffing: lanes, role per lane (`executor`, `test-engineer`, `designer`, ...), owned files per lane, and verification responsibilities.

## Scenario examples

**Good:** the user says `continue` after the workflow already has a clear next step. Continue the current branch instead of restarting.
**Good:** the user changes only the delivery step (e.g. `make a PR`). Keep the earlier constraints and apply the update locally.
**Bad:** the user says `continue`, and the workflow restarts discovery or stops before gathering the missing review evidence.
