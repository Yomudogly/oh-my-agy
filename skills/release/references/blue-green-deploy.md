# Operator-Gated Blue-Green Deployment (`$release --blue-green`)

This playbook defines a strict operator-gated two-color rollout workflow (`blue` and `green`). The agent performs read-only preflight verification and post-swap health validation, while the human operator executes all production traffic swaps, rollbacks, and container lifecycle mutations.

## Contents

- [Authority Boundary (Agent vs. Operator)](#authority-boundary-agent-vs-operator)
- [Read-Only Preflight Checks](#read-only-preflight-checks)
  - [Git and Build Provenance Preflight](#git-and-build-provenance-preflight)
  - [Database Schema and Compatibility Preflight](#database-schema-and-compatibility-preflight)
- [Operator Cutover Handoff (`Operator runs:`)](#operator-cutover-handoff-operator-runs)
- [Post-Swap Health Verification](#post-swap-health-verification)
- [Operator Rollback Handoff](#operator-rollback-handoff)

## Authority Boundary (Agent vs. Operator)

- **Agent MAY run (read-only)**:
  - Git status, tag/SHA provenance checks, and artifact digest checks.
  - Read-only schema migration status checks (e.g., pending migrations, expand-only backward-compatibility audit).
  - Read-only HTTP health/readiness probes against inactive and active targets (`GET /healthz`, `/readyz`, version endpoints).
  - Drafting exact copy-pasteable `Operator runs:` commands with explicit target color, image tag, and commit SHA.
- **Agent MUST NEVER execute directly**:
  - Production traffic cutover / load-balancer / reverse-proxy / DNS / ingress swaps.
  - Production rollbacks or draining/stopping active production instances.
  - Running destructive database migrations or spawning throwaway containers that reuse production service/container names (preventing name collisions, port hijacks, or accidental stop/rm of live prod containers).

## Read-Only Preflight Checks

Before emitting cutover commands, verify and report all preflight checks with fresh evidence:

### Git and Build Provenance Preflight

1. Confirm the release commit SHA (`git rev-parse HEAD`) matches the target release branch/tag and has no uncommitted drift (`git status --porcelain`).
2. Confirm CI and release verification gates passed on that exact SHA.
3. Identify the currently **active** color (`blue` or `green`) and the **inactive** target color from read-only status inspection.

### Database Schema and Compatibility Preflight

1. Inspect pending schema migrations (`schema.pending`) and verify **Expand-Migrate-Contract** compatibility:
   - Every schema change in this release MUST be backward-compatible with the currently active color so instant rollback remains safe if traffic flips back.
   - Flag destructive drops/renames (`DROP COLUMN`, `DROP TABLE`, non-nullable column without default) as a **BLOCKER** requiring a two-release split before cutover.
2. Record expected `build_commit` and `schema.pending` values for post-deploy verification.

## Operator Cutover Handoff (`Operator runs:`)

After preflight passes, print a clearly demarcated `Operator runs:` block containing the exact commands for the human operator to execute in order (never execute these commands on the operator's behalf):

```text
Operator runs:
1. Deploy candidate image (SHA <expected_commit>) to inactive color <target_color>.
2. Run expand-only schema migration (if any) and verify <target_color> internal readiness.
3. Switch router/load-balancer upstream from <active_color> -> <target_color>.
4. Confirm cutover completed, then tell the agent to run post-swap health checks.
```

Wait for explicit operator confirmation that cutover has completed before proceeding to post-swap verification.

## Post-Swap Health Verification

Once the operator confirms the swap, run read-only probes against the live endpoint and verify every assertion:

| Check | Expected Condition | Failure Action |
| :--- | :--- | :--- |
| Health / Readiness | HTTP `200` on `/healthz` and `/readyz` across consecutive probes | Trigger immediate rollback handoff |
| `build_commit` | Live health/version payload `build_commit` equals `<expected_commit>` | Stop — cutover did not land or stale routing remains |
| `schema.pending` | `schema.pending === 0` (or empty array) | Stop — migration incomplete; escalate to operator |
| Error Rate / Latency | Read-only smoke checks on critical paths return expected `2xx` with zero `5xx` spikes | Trigger immediate rollback handoff |

Keep the previous color (`<active_color>`) warm during the bake window before the operator tears down or recycles it.

## Operator Rollback Handoff

If any post-swap check fails or the operator requests rollback, do **not** execute the traffic switch yourself. Immediately output an `Operator runs:` rollback block with the exact reverse-cutover commands:

```text
Operator runs:
1. Switch router/load-balancer upstream back from <target_color> -> <previous_active_color>.
2. Verify <previous_active_color> serves live traffic and error rate normalizes.
3. Preserve <target_color> logs and failed health payload for postmortem before recycling.
```

Then verify post-rollback `build_commit` (matching the previous stable SHA) via read-only probe and record the incident summary.
