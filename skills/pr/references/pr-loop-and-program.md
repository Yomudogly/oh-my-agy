# PR Loop (`--loop`) and Scheduled Program Triage (`--program`)

## Contents

- [Provider Detection and Fallback Matrix](#provider-detection-and-fallback-matrix)
- [Ask-First Remote Safety Contract](#ask-first-remote-safety-contract)
- [Iterative Review Loop (`$pr --loop`)](#iterative-review-loop-pr---loop)
  - [Clean-Context Review Rounds and Decisions List](#clean-context-review-rounds-and-decisions-list)
  - [Provider Review Surface Sweep](#provider-review-surface-sweep)
  - [Incremental Non-Force-Push Fixes and Thread Resolution](#incremental-non-force-push-fixes-and-thread-resolution)
- [Multi-PR Program Triage (`$pr --program`)](#multi-pr-program-triage-pr---program)
  - [Truncation Lock and Material Delta Reporting](#truncation-lock-and-material-delta-reporting)
  - [Pairing With Native `schedule`](#pairing-with-native-schedule)

## Provider Detection and Fallback Matrix

Both `$pr --loop` and `$pr --program` are provider-agnostic and accept `--provider auto|github|bitbucket|gitlab|generic`.

When `--provider auto` is active, detect the host from `git remote get-url origin` and local CLI availability in this order:

| Provider | Remote URL Match | Primary CLI / Transport | Fallback |
| :--- | :--- | :--- | :--- |
| `github` | `github.com` or GitHub Enterprise host | `gh` CLI (`gh pr`, `gh api graphql`) | `generic` git diff + manual comment checklist |
| `bitbucket` | `bitbucket.org` or Bitbucket Data Center | Bitbucket REST API (`curl` with existing env token) or local Bitbucket CLI | `generic` git diff + manual comment checklist |
| `gitlab` | `gitlab.com` or self-hosted GitLab | `glab` CLI (`glab mr`, `glab api`) | `generic` git diff + manual comment checklist |
| `generic` | Any other remote or offline/unauthenticated host | Local `git diff`, `git log`, and structured Markdown checklist | None (always available offline) |

Never probe or scrape browser tokens, cookies, or credential stores when a CLI is unauthenticated; report the missing auth boundary and fall back to `generic` mode.

## Ask-First Remote Safety Contract

Unlike `$pr --watch` (which is strictly read-only and never pushes, reruns CI, or mutates remote state), `$pr --loop` can perform remote writes **only** after explicit upfront user confirmation.

Before performing **any** remote write, present a single upfront Ask-First confirmation summarizing the exact operations to be authorized for this run:
1. Pushing incremental commits to the feature branch (`git push` only — **never** `--force` or `--force-with-lease`).
2. Opening or updating the PR/MR description.
3. Posting a single structured review summary comment per round.
4. Resolving bot-authored or self-authored review threads after verified fixes.

If the user refuses or does not confirm remote writes, remain strictly local (draft the review report and local commits only) and honor the refusal as final.

## Iterative Review Loop (`$pr --loop`)

Run `$pr --loop` when a branch needs automated multi-round code review, fix verification, and remote thread hygiene until zero open real defects remain.

### Clean-Context Review Rounds and Decisions List

- **Bound**: Maximum `10` review-and-fix rounds per invocation. Stop early as soon as a clean round yields zero actionable defects and all required checks pass.
- **Fresh Context Per Round**: Dispatch a fresh `code-reviewer` subagent (`invoke_subagent` with `TypeName: "code-reviewer"`) on every round so prior rationalization does not bleed across rounds.
- **Explicit Settled Decisions List**: Carry forward a structured `## Settled Decisions` list into every round prompt recording items already adjudicated as `False positive` or `Intended` (with file/symbol, concise rationale, and the round/reviewer or human decision source). Reviewers must not re-raise settled items unless the touched code changed again in a way that invalidates the prior rationale.
- **Single Structured Comment**: Post at most **one** consolidated review summary comment per round (or update the existing summary comment when the provider supports it) rather than spamming individual inline comments for minor notes.

### Provider Review Surface Sweep

Before planning fixes for each round, sweep **all** active review surfaces on the target provider so no feedback is missed:

- **GitHub (`github`)**: Query GraphQL `reviewThreads` (unresolved inline threads + pagination cursors), PR `reviews` (review-level summaries and `CHANGES_REQUESTED` states), and top-level issue `comments`.
- **Bitbucket (`bitbucket`)**: Fetch inline and general PR `comments` plus open PR `tasks` via Bitbucket REST API or CLI.
- **GitLab (`gitlab`)**: Fetch MR `discussions` (resolvable threads) and non-system `notes` via `glab api`.
- **Generic (`generic`)**: Sweep the local `code-reviewer` report plus any user-supplied review checklist file under `.omagy/artifacts/`.

### Incremental Non-Force-Push Fixes and Thread Resolution

1. **Fix All Real Severities**: Address every confirmed defect (critical, major, minor, and test gaps) directly in working-tree commits on the feature branch.
2. **No Force-Pushes**: Always push incremental commits (`git push origin <branch>`) so reviewers retain exact commit-by-commit audit history. Never rewrite published PR history with `--force` or `--force-with-lease`.
3. **Re-Verify Before Resolving**: Run targeted verification tests and confirm the pushed commit SHA covers the fix before touching any thread status.
4. **Thread Resolution Policy**:
   - **Bot-authored or self-authored threads**: Reply with the fixing commit SHA and verification summary, then mark the thread resolved.
   - **Human-authored threads (fixed)**: Reply with the fixing commit SHA and verification proof; resolve only if the upfront confirmation authorized resolving addressed threads, otherwise leave for the human author to close.
   - **Human-authored threads (rejected / `False positive` / `Intended`)**: Post a concise technical reply explaining why the suggestion was declined, and **leave the thread OPEN** so the human reviewer can inspect and close or respond.

## Multi-PR Program Triage (`$pr --program`)

Use `$pr --program` to track a portfolio of open PRs/MRs across one or more repositories and surface only **material state transitions** between runs.

1. Gather the current PR/MR list from the detected provider into a JSON snapshot file under `.omagy/artifacts/pr-program-<slug>.json` containing an `items` (or `prs`) array with fields: `key`, `provider`, `state`, `draft`, `head_sha`, `checks`, `review`, `priority`.
2. Diff the snapshot against the persisted baseline using the deterministic pure-Node CLI helper:

```sh
sh <plugin>/hooks/run.sh pr-program \
  --snapshot .omagy/artifacts/pr-program-<slug>.json \
  --provider auto \
  --id <slug> \
  --limit 100 \
  --json
```

Baselines are stored atomically at `.omagy/state/pr-program/<id>/baseline.json`.

### Truncation Lock and Material Delta Reporting

- **Truncation Lock**: If `fetched >= limit` (`truncated: true`), `pr-program` exits with code `1` and **refuses to overwrite** `.omagy/state/pr-program/<id>/baseline.json`. This prevents a truncated query from falsely reporting unseen PRs as `"removed"`. Narrow the query filter or raise `--limit` before re-running.
- **Material Deltas**: Report only `added`, `removed`, or `updated` entries whose tracked fields (`state`, `draft`, `head_sha`, `checks`, `review`, `priority`) actually changed (`materialChanges > 0`). When `materialChanges === 0` and `truncated === false`, emit a concise no-op heartbeat instead of repeating unchanged rows.

### Pairing With Native `schedule`

For recurring portfolio triage (for example, weekday morning PR sweeps), pair `$pr --program` with Antigravity's native `schedule` workflow:
- Keep the scheduled prompt read-only (fetch snapshot -> run `hooks/run.sh pr-program` -> summarize only `deltas`).
- Never auto-merge, auto-push, or auto-resolve threads from an unattended scheduled run; escalate actionable deltas to a human or interactive `$pr --loop` session.
