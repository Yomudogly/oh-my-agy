# Consensus Review Protocol and Canonical Plan Resolution

Reference playbook for [`skills/ralplan/SKILL.md`](../SKILL.md). Defines the 3-phase consensus reviewer lifecycle (`architect`, `critic`, and configured `qualityGates.ralplan`), audited `new_lane_reason` codes, fail-closed missing-handle behavior, and strict canonical `.omagy/plans/*.md` path resolution.

## Contents

- [1. Three-Phase Consensus Review Contract](#1-three-phase-consensus-review-contract)
- [2. Round-2+ Anti-Relitigation and No-Worsening Rules](#2-round-2-anti-relitigation-and-no-worsening-rules)
- [3. Authorized Fresh Lane Codes (`new_lane_reason`)](#3-authorized-fresh-lane-codes-new_lane_reason)
- [4. Fail-Closed Independence Rules](#4-fail-closed-independence-rules)
- [5. Strict Explicit `.omagy/plans/*.md` Resolution](#5-strict-explicit-omagyplansmd-resolution)

---

## 1. Three-Phase Consensus Review Contract

Every `$ralplan` consensus cycle partitions reviewer execution into three explicit phases so initial review stays uncontaminated, same-cycle revisions preserve reviewer continuity without leaking author bias, and fresh replacement lanes are strictly audited.

### Phase 1: Initial Review (Clean Context)
- `architect`, `critic`, and every configured `qualityGates.ralplan` gate **MUST** start on a fresh, clean subagent context via `invoke_subagent`.
- Never fork the Leader or plan-author conversation context into a reviewer lane, and never run `architect` and `critic` in the same parallel batch.
- Pass only a **Blind-Claim Review Packet**:
  - `ARTIFACT`: canonical paths to `.omagy/plans/prd-<slug>.md`, `.omagy/plans/test-spec-<slug>.md`, and `.omagy/context/<slug>-*.md`.
  - `CONTRACT`: verbatim user task statement, `.omagy/specs/deep-interview-<slug>.md` (if present), and Global Constraints.
  - Raw prior lane outputs (for `critic`, the verbatim completed `architect` report; for custom gates, the verbatim completed `architect` and `critic` reports).
  - Strip persuasive author prose, self-praise, or off-artifact rationalizations.
- Persist each lane's returned `conversationId` in `.omagy/plans/ralplan-review-<slug>.md` (and active workflow state) immediately after Phase 1 completes.

### Phase 2: Same-Cycle Revision (Rounds 2–3)
- **Trigger**: Phase 2 loopback and resume triggers immediately when **Architect**, **Critic**, or any blocking `qualityGates.ralplan` gate returns `ITERATE` or `REJECT`. When Architect returns `ITERATE` or `REJECT`, revise the plan and resume `architect` first before dispatching `critic` (do not waste a Critic round on an Architect-rejected draft).
- **Reviewer Lane Reuse**: Reuse each recorded reviewer's `conversationId` (`architect`, `critic`, custom gates) via `send_message` during Rounds 2–3.
- **Whole-Plan Planner Lane Reuse**: When an independent `planner` subagent authored the draft, reuse that `planner` lane's recorded `conversationId` via `send_message` for same-cycle revisions so architectural context stays intact. If the recorded `planner` handle is unrevivable (e.g., after a host restart), record `new_lane_reason: server_restart_unrevivable` in `.omagy/plans/ralplan-review-<slug>.md` before spawning a replacement `planner` lane.
- **Blind-Claim Forwarding**: Forward **verbatim full prior lane reports + Blind-Claim artifact paths** (`prd-<slug>.md`, `test-spec-<slug>.md`, and `RECONCILE` rulings recorded in `ralplan-review-<slug>.md`) with **zero author narrative** or persuasive framing.
- **Sequential Ordering**: Maintain sequential order on every revision round: `architect` approves before `critic` receives the updated packet, and `critic` approves before any `qualityGates.ralplan` gate runs.

### Phase 3: Authorized Fresh Lane
- Spawning a new reviewer (or replacement whole-plan `planner`) handle (`invoke_subagent`) instead of reusing the recorded `conversationId` is prohibited unless **one of the 3 audited `new_lane_reason` codes** in Section 3 applies and is recorded verbatim in `.omagy/plans/ralplan-review-<slug>.md`.

---

## 2. Round-2+ Anti-Relitigation and No-Worsening Rules

To prevent review churn and moving goalposts across revision rounds:

1. **Delta + Prior-Finding Disposition Scope**: On Round 2+, reviewers evaluate only (a) the disposition of every prior round's findings (`resolved`, `still open`, or `ruled/dismissed`) and (b) newly edited or introduced sections/deltas.
2. **No Relitigation of Previously Reviewed Ground**: A reviewer may NOT raise a new blocking objection against unchanged, previously reviewed sections **unless** the finding includes an explicit `Why not visible earlier:` sentence naming the newly revealed interaction, evidence, or dependency that made the defect invisible in prior rounds. Any new finding on previously reviewed ground lacking that sentence automatically downgrades to a non-blocking **caveat**.
3. **No-Worsening Rule**: Revisions must never degrade previously verified invariants, widen blast radius unnecessarily, or drop approved acceptance criteria without an explicit Tier 1 contract amendment or Tier 3 `Ruling:`.
4. **Open-Decision Consultation Trigger**: Whenever a revision exposes an unstated product, UX, security, or API-contract decision that repository evidence cannot settle, pause the review loop and consult the user via `ask_question` before burning another automated round.

---

## 3. Authorized Fresh Lane Codes (`new_lane_reason`)

Only these three values authorize replacing or spawning a fresh reviewer handle after Phase 1:

| `new_lane_reason` | Permitted Trigger | Required Audit Evidence in `ralplan-review-<slug>.md` |
| :--- | :--- | :--- |
| `server_restart_unrevivable` | Host/server restart invalidated the recorded reviewer `conversationId` and a `send_message` revival attempt failed. | Prior `conversationId`, failed revival timestamp/error, new `conversationId`, and full verbatim prior lane reports forwarded. |
| `repair_re_review_new_commit` | New commit(s) landed after an earlier review cycle (e.g., repair re-review against an updated commit range). | Explicit `<source-commit>..<head>` delta range, prior findings list, and new `conversationId`. |
| `fresh_eyes_round_4_plus` | Review loop entered Round 4 or 5 inside a 5-round `$ralplan` or `$ultraqa` loop and needs a clean-slate escalation. | Round number (`4` or `5`), `inherit -> pro` escalation note, clean-slate prompt (`"A prior implementer attempted this N times; you own it now"`), and verbatim prior lane reports + Blind-Claim artifact paths. |

### Scope Boundary on `fresh_eyes_round_4_plus`
- `fresh_eyes_round_4_plus` is scoped **strictly** to 5-round `$ralplan` and `$ultraqa` loops.
- Never apply Round 4–5 fresh-eyes retries to per-goal `$ultragoal` implementation loops; `$ultragoal` preserves its 3-`product_failures` per-goal circuit breaker and blocked-goal cascade.

---

## 4. Fail-Closed Independence Rules

1. **No Silent Replacement**: If a recorded reviewer handle is missing, empty, or unreachable and **none** of the 3 audited `new_lane_reason` codes holds, the workflow **MUST fail closed** as `independent review unavailable` and halt progression rather than silently spawning an unaudited replacement or downgrading the gate.
2. **No Author Self-Approval**: Never role-play `architect` or `critic` in the main authoring lane, and never reuse an `architect` conversation ID to perform `critic` or custom `qualityGates.ralplan` review.
3. **Fallback Role Preamble**: When a named role subagent (`architect` or `critic`) is not registered in the active host, invoke a fresh independent `self` (or read-only `research`) subagent with `agents/<role>.md` prepended, still subject to Phases 1–3 and the `new_lane_reason` audit rule. If no independent subagent can run at all, stop at `critic-review` with `independent review unavailable`.

---

## 5. Strict Explicit `.omagy/plans/*.md` Resolution

Whenever `$ralplan --review <path>`, `architect`, `critic`, or a downstream workflow resolves a plan path:

1. **Workspace-Relative Canonicalization**: Resolve the supplied path relative to the active workspace root, canonicalize symlinks and `..` segments, and verify its canonical parent directory is strictly `<workspace-root>/.omagy/plans`.
2. **Refuse External, Symlinked, or Missing Paths**:
   - Reject any path resolving outside `<workspace-root>/.omagy/plans` (traversal or external symlink) with an explicit path-containment error.
   - Reject any missing path with a clear not-found error listing existing `.omagy/plans/*.md` files (if any).
3. **No Silent `mtime` Fallback on Ambiguous Matches**:
   - If the caller omits an exact filename (or provides an ambiguous slug/prefix) and **zero** `.omagy/plans/*.md` files match, fail closed and ask for the exact plan path.
   - If **exactly one** `.omagy/plans/*.md` file matches, announce the resolved canonical path before proceeding.
   - If **two or more** `.omagy/plans/*.md` files match, **refuse to pick the newest file by mtime silently**. Emit a candidate diagnostic listing every matching canonical `.omagy/plans/<file>.md` path (excluding `ralplan-review-*.md` logs unless explicitly targeted) and require an explicit path selection before reviewing.
