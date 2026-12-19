---
name: ci
description: "[oh-my-agy] CI/CD pipeline lifecycle for GitHub Actions, Bitbucket Pipelines, GitLab CI, and Dockerfiles: scaffold workflows, run locally, triage logs with ci-triage, and harden with ci-audit. Use for $ci."
---

# CI/CD Pipeline Lifecycle

Author, execute locally, debug, and harden CI/CD pipelines across GitHub Actions, Bitbucket Pipelines, GitLab CI, and Dockerfiles with deterministic offline tooling. `$ci` pairs stack-aware scaffolding and local parity runs with two zero-dependency helpers exposed through `hooks/run.sh`: `ci-audit` (19 static security and reliability rules) and `ci-triage` (precedence-ordered CI log classification with secret and home-path scrubbing).

## Usage

```text
$ci --scaffold "scaffold a hardened GitHub Actions workflow for this Node/TS repo"
$ci --run "run the CI test job locally with act or matching Docker image"
$ci --debug "triage the failed CI log and fix the root cause locally"
$ci --fix "reproduce and repair the failing GitLab CI pipeline job"
$ci --audit "run ci-audit across workflows and Dockerfiles and report Critical/High issues"
$ci --harden "pin actions to 40-char SHAs, tighten permissions, and optimize CI caching"
```

## Boundaries & Ask-First Guardrails

- **Read-Only Autonomous, Mutating Remote Actions Ask First**:
  - **Autonomous (No Prompt Needed)**: local pipeline scaffolding/edits inside authorized repo scope, local execution (`act`, Docker container parity, `gitlab-ci-local`), offline static checks (`ci-audit`, `ci-triage`, `sh -n`, `actionlint`, `hadolint`, `shellcheck`), and **read-only** remote inspection (`gh run list`, `gh run view --log-failed`, `gh run watch`, or Bitbucket/GitLab read-only pipeline status/log fetches).
  - **Ask First (Explicit User Confirmation Required in Active Turn)**: NEVER execute `gh workflow run`, `gh run rerun`, `gh run cancel`, Bitbucket or GitLab remote pipeline trigger/stop API calls, or `git push` without explicit user confirmation in the active turn.
- **Cross-Skill & Role Separation**:
  - **`$pr --watch` stays strictly read-only**: `$pr` never triggers remote pipeline reruns or workflow dispatches; route active CI repair or reruns through `$ci`.
  - **`$release` owns versioned publishing**: hand off SemVer bumps, `CHANGELOG.md` sync, git tags, and package/GitHub release publication to `$release`.
  - **`sre-engineer` owns live production incidents**: hand off active production outages, customer-impact containment, and SLO burn triage to `sre-engineer`.
- **Reference Playbooks**:
  - Load [references/providers.md](references/providers.md) for provider-specific templates, pinning patterns, and local runner parity commands (ordered by priority: GitHub Actions, Bitbucket Pipelines, GitLab CI, Generic Container CI).
  - Load [references/debugging-and-hardening.md](references/debugging-and-hardening.md) for the structured log triage loop, runner-OS parity checklist, flaky-CI quarantine rules, Docker/OIDC hardening, and complementary linters.
- **Supply-Chain Hygiene**: always flag and forbid unpinned remote shell pipes (never use `curl ... | sh` or `wget ... | bash` without checksum verification) and never echo raw tokens or personal home paths in CI output.

## Mode 1: `--scaffold` (Detect Stack & Author Hardened Pipelines)

Default when the repository has no pipeline configured for the requested provider.

1. **Detect Stack & Commands**: inspect repository manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Makefile`, `Dockerfile`, lockfiles) to identify exact install, lint, typecheck, build, and test commands plus runtime versions.
2. **Select Provider by Priority** (unless explicitly specified):
   1. **GitHub Actions** (`.github/workflows/*.yml`)
   2. **Bitbucket Pipelines** (`bitbucket-pipelines.yml`)
   3. **GitLab CI** (`.gitlab-ci.yml`)
   4. **Generic Container CI** (reproducible pinned container entrypoint for CircleCI, Azure Pipelines, Jenkins, or Buildkite)
3. **Author Hardened Pipeline**: apply the baseline template from [references/providers.md](references/providers.md) with:
   - Immutable pins: 40-char commit SHAs for GitHub Actions (`uses: owner/repo@<40-hex> # vX.Y.Z`) and explicit version tags or `@sha256:` digests for container images (never `:latest`).
   - Least-privilege tokens: top-level `permissions: { contents: read }` (GitHub Actions), `persist-credentials: false` on `actions/checkout`, and job-scoped `id-token: write` only on OIDC deploy jobs.
   - Resource bounds & deduplication: `concurrency:` with `cancel-in-progress`, job `timeout-minutes` / `options.max-time` / `timeout:`, and lockfile-keyed dependency caches.
   - Safe input handling: bind untrusted event fields through step `env:` mappings rather than interpolating `${{ github.event.* }}` directly inside `run:` commands.
4. **Verify Immediately**:
   - Run `sh <plugin>/hooks/run.sh ci-audit . --json` and resolve all `critical` and `high` findings (and any unnecessary `medium`/`low` gaps on newly scaffolded files).
   - Run `sh -n` on any shell scripts invoked by the pipeline, plus `actionlint` / `hadolint` / `shellcheck` if installed locally.

## Mode 2: `--run` (Local-First Execution & Read-Only Remote Inspection)

Verify pipeline changes locally before pushing to a remote runner:

1. **Local Execution by Provider** (see [references/providers.md](references/providers.md) for exact flags):
   - **GitHub Actions**: execute the target job or event locally with `act` (e.g., `act pull_request -j <job> --container-architecture linux/amd64` with `--secret-file` kept outside git); if `act` or Docker is unavailable, run the exact step commands in a clean subshell matching the workflow's runtime version.
   - **Bitbucket Pipelines**: run the step script inside the exact pinned `image:` container via `docker run --rm -v "$PWD:/workspace" -w /workspace <pinned-image> sh -c "<script>"` matching Bitbucket memory/service constraints.
   - **GitLab CI**: run `gitlab-ci-local <job>` (or pinned `docker run` parity matching `image:` and `variables:`).
   - **Generic / Container CI**: build and run the pinned container image locally and check deterministic exit codes.
2. **Read-Only Remote Inspection** (autonomous):
   - Inspect status and logs without mutating remote state (`gh run list`, `gh run view <id>`, `gh run view <id> --log-failed`, `gh run watch <id>`).
3. **Remote Mutation Boundary**:
   - If the user wants to dispatch a workflow (`gh workflow run`), rerun failed jobs (`gh run rerun`), cancel an active run (`gh run cancel`), trigger/stop a Bitbucket/GitLab pipeline, or `git push`, present the exact command and wait for explicit confirmation before executing.

## Mode 3: `--debug` / `--fix` (Deterministic Triage, Local Repro & Repair)

Follow the structured triage loop in [references/debugging-and-hardening.md](references/debugging-and-hardening.md):

1. **Fetch Failed Log (Read-Only)**: capture the failing job log via read-only CLI (`gh run view <id> --log-failed > /tmp/ci-fail.log`, or pipe directly to stdin) or read a user-supplied log file.
2. **Classify with `ci-triage`**:
   ```sh
   sh <plugin>/hooks/run.sh ci-triage /tmp/ci-fail.log --json
   # Or pipe directly via stdin with optional provider hint:
   gh run view <id> --log-failed | sh <plugin>/hooks/run.sh ci-triage - --provider auto --json
   ```
   Inspect `provider`, `root_category` (precedence-ordered: `oom_137`, `timeout`, `auth_secret`, `dependency_install`, `lint_typecheck`, `build_compile`, `test_failure`, `infra_runner`, `unknown`), `warnings` (including `["empty_log"]` paired with `failure_sig: "unknown:empty-log"` when the fetched log is empty/0-byte/whitespace-only — distinct from a passing run), `exit_code`, `failed_jobs`, `error_annotations`, normalized `failure_sig`, and `next_action`. All output excerpts are scrubbed of secrets and personal home paths.
   - **Agent-First CLI Exit Semantics**: never conflate tool crashes with clean zero-match results (`rg`/`grep` exit `1` means "0 matches", whereas exit `2` means invocation/regex/I/O error; `ci-audit`, `ci-triage`, and `floor-guard` exit `0` clean, `1` findings/failure, `2` usage/target error). Always surface exit `2` as a hard tool error — never convert a crash into `0 findings`.
3. **Check Runner-OS & Environment Parity**: compare runner OS, filesystem case sensitivity, CRLF/LF line endings, runtime version, lockfile state, memory limits, and missing non-secret env vars against local behavior.
4. **Reproduce Locally First**: run the failing step locally (`--run`) until the same failure signature reproduces; never push speculative blind fixes.
5. **Delegate & Apply Minimal Root-Cause Fix**:
   - Route YAML workflow, Dockerfile, runner, caching, or IaC fixes to `devops-engineer`.
   - Route application, dependency, or test root-cause fixes to `debugger` or `executor`.
6. **Re-Verify Before Reporting**: re-run the local reproduction command to confirm green exit code `0`, run `sh <plugin>/hooks/run.sh ci-audit . --json` to ensure zero regressions, and stop before any `git push` or remote rerun unless explicitly confirmed.

## Mode 4: `--audit` / `--harden` (Static Audit, Supply-Chain Review & Optimization)

1. **Run Deterministic Static Audit**:
   ```sh
   sh <plugin>/hooks/run.sh ci-audit . --json
   # Target a single workflow or Dockerfile:
   sh <plugin>/hooks/run.sh ci-audit .github/workflows/ci.yml --json
   ```
   - Exit `0`: zero `critical` or `high` findings (`medium`/`low` findings are reported as advisories).
   - Exit `1`: one or more `critical` or `high` findings across the 19 rules (`gha-*`, `bb-*`, `gl-*`, `docker-*`).
   - Exit `2`: invalid flags, missing target, or escaping symlink target.
2. **Deepen Supply-Chain Review**: for lockfile updates, third-party GitHub Actions, OIDC cloud roles, or container provenance, invoke `supply-chain-auditor` (read-only) alongside `ci-audit`.
3. **Prioritized Hardening (`--harden`)**:
   - Fix all **Critical** findings first: `gha-pr-target-head-checkout`, `gha-script-injection`, `bb-hardcoded-secret`, `gl-hardcoded-secret`, `docker-curl-pipe-shell` (forbid piping `curl`/`wget` directly to `sh`/`bash`).
   - Fix all **High** findings next: `gha-unpinned-action`, `gha-broad-or-missing-permissions` (`write-all` / top-level `contents: write`), `bb-unpinned-image`, `gl-unpinned-image`, `gl-allow-failure-on-gate`, `docker-unpinned-base`.
   - Address **Medium/Low** reliability and defense-in-depth findings: `gha-missing-persist-credentials-false`, `gha-missing-timeout`, `gha-missing-concurrency`, `bb-missing-caches`, `bb-missing-max-time`, `gl-unprotected-deploy-rules`, `docker-missing-non-root-user`, `docker-add-remote-url`.
   - Optimize pipeline speed and security with lockfile-keyed caching, trimmed test matrices, job-scoped OIDC federation, and multi-stage Dockerfile layer ordering.
4. **Re-Audit & Verify**: confirm `sh <plugin>/hooks/run.sh ci-audit . --json` exits `0` with `summary.critical === 0` and `summary.high === 0` (and run complementary `actionlint`/`hadolint`/`shellcheck` when available).

## Output Contract

Report every `$ci` run with:
1. **Mode & Provider**: active mode (`--scaffold | --run | --debug | --fix | --audit | --harden`) and detected provider (`github_actions | bitbucket | gitlab | dockerfile | generic`).
2. **Tool Evidence**: exact commands executed (`ci-audit`, `ci-triage`, `act` / Docker / `gitlab-ci-local`, `sh -n`) with exit codes, `root_category` / `failure_sig` (when triaging), and finding counts by severity.
3. **Changes Applied**: concrete `file:line` edits made (or read-only findings report if `--audit` only).
4. **Pending Ask-First Actions**: any remote dispatch, rerun, cancel, or `git push` command awaiting explicit user authorization (or `None`).
