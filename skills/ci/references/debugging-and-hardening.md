# CI/CD Debugging, Flake Quarantine & Hardening Reference

Companion reference for `$ci`, `devops-engineer`, `debugger`, and `supply-chain-auditor`. Covers deterministic log triage, runner-OS parity diagnostics, flaky-CI quarantine, Docker/OIDC/caching hardening, and complementary static linters.

## Contents

- [1. Structured CI Triage Loop](#1-structured-ci-triage-loop)
- [2. Runner-OS and Environment Parity Checklist](#2-runner-os-and-environment-parity-checklist)
- [3. Flaky-CI Quarantine and Retry Discipline](#3-flaky-ci-quarantine-and-retry-discipline)
- [4. Caching, Matrix, OIDC, and Dockerfile Hardening](#4-caching-matrix-oidc-and-dockerfile-hardening)
- [5. Complementary Local Linters](#5-complementary-local-linters)

---

## 1. Structured CI Triage Loop

Always run this six-step loop in order before editing pipeline or application code:

1. **Fetch (Read-Only)**: capture the failing job output to a temporary log file or pipe it directly to stdin (`gh run view <id> --log-failed`, Bitbucket step log export, `glab ci trace <job-id>`).
2. **Run `ci-triage`**:
   ```sh
   sh <plugin>/hooks/run.sh ci-triage /tmp/ci-fail.log --json
   # Or via stdin:
   cat /tmp/ci-fail.log | sh <plugin>/hooks/run.sh ci-triage - --provider auto --json
   ```
   `ci-triage` bounds reads to the tail `2 MiB`, scrubs quoted/unquoted tokens and personal home paths, and returns:
   - `provider`: `github | bitbucket | gitlab | generic`
   - `root_category`: single highest-precedence root cause
   - `confidence`: `high | medium | low`
   - `exit_code`: parsed non-zero exit code (preserving `137` on OOM even when trailing `npm ERR! code 1` follows)
   - `failed_jobs`, `error_annotations` (`{ file, line, message }`), normalized `failure_sig`, and `next_action`.
3. **Classify by Precedence Tier**: `ci-triage` evaluates categories in strict specificity order so cascading secondary errors do not mask resource or auth failures:

| Precedence | `root_category` | Typical CI Signatures | First Diagnostic Check |
|---|---|---|---|
| 1 | `oom_137` | `exit code 137`, `SIGKILL`, `OOMKilled`, `Reached heap limit`, `exceeded memory limit` | Cap test/build worker concurrency (`--maxWorkers`, `NODE_OPTIONS=--max-old-space-size`) or inspect memory spikes in the failing step |
| 2 | `timeout` | `operation was canceled`, `execution took longer than`, `exceeded the maximum execution time`, `build minutes limit` | Find hung I/O, unclosed handles/timers, missing `--runInBand`/`--exit` flags, or deadlocked container services |
| 3 | `auth_secret` | `401`, `403`, `Resource not accessible by integration`, `Bad credentials`, `Permission denied (publickey)` | Check job `permissions:`, fork PR secret restrictions, OIDC subject claim, or expired deploy key (never print secret values) |
| 4 | `dependency_install` | `ERESOLVE`, `npm ERR!`, `ERR_PNPM_`, `frozen-lockfile`, `ResolutionImpossible`, `cargo` version conflict | Verify lockfile sync against manifest, package-manager version pinning (`corepack` / `packageManager`), and registry reachability |
| 5 | `lint_typecheck` | `error TS####:`, `eslint`, `prettier`, `ruff`, `flake8`, `mypy`, `golangci-lint`, `clippy` | Run exact same tool version locally (`npx tsc --noEmit`, `eslint`, `ruff check`) using CI config flags |
| 6 | `build_compile` | `SyntaxError`, `Cannot find module`, `ModuleNotFoundError`, `webpack`/`vite`/`esbuild` error, Docker `failed to solve` | Check case-sensitive import paths, generated build artifacts order, and pinned compiler/base image versions |
| 7 | `test_failure` | `FAIL `, `AssertionError`, `Expected:`, `pytest`, `--- FAIL:`, `test result: FAILED`, `not ok` | Reproduce the single failing test file with identical `TZ`, `LC_ALL`, `CI=true`, and seed/order flags |
| 8 | `infra_runner` | `runner has received a shutdown signal`, `no space left on device`, `Unable to pull image`, `502`/`503` | Inspect runner disk usage (prune Docker layers/artifacts), base image registry status, or transient runner preemption |
| 9 | `unknown` | Unmatched custom tool output or empty log (`warnings: ["empty_log"]`) | Inspect the full final failing step output and verify log capture did not truncate before the first non-zero command |

4. **Reproduce Locally**: reproduce the exact `failure_sig` via `act`, matching pinned `docker run`, `gitlab-ci-local`, or clean subshell with `CI=true`.
5. **Apply Minimal Root-Cause Fix**: edit the owning boundary (`devops-engineer` for YAML/Dockerfile/runner config; `debugger`/`executor` for app or test defects). Avoid adding blind retries or weakening gates to make CI turn green.
6. **Re-Verify**: re-run the local reproduction to confirm exit `0`, then run `sh <plugin>/hooks/run.sh ci-audit . --json` to confirm zero new `critical` or `high` findings.

---

## 2. Runner-OS and Environment Parity Checklist

When a check passes locally on macOS/Windows but fails on Linux CI runners (or vice versa), inspect these six divergence axes systematically:

1. **Filesystem Case Sensitivity**:
   - macOS (default APFS) and Windows (NTFS) are case-insensitive; Linux (`ext4`/`overlayfs`) is case-sensitive.
   - Check import specifiers (`./UserCard` vs `./userCard`), fixture paths, and `git ls-files` casing (`git mv` if a rename only changed case).
2. **Line Endings (`CRLF` vs `LF`)**:
   - Shell scripts checked out with `CRLF` on Windows fail on Linux runners with `/bin/sh: ... not found` or `bad interpreter`.
   - Enforce `*.sh text eol=lf` in `.gitattributes` and verify with `file <script>` or `sh -n <script>`.
3. **Temporary Directory & File Permissions**:
   - Avoid assuming world-writable `/tmp` behavior, root UID `0` inside hardened non-root containers, or macOS `/var/folders` symlink layouts (`/tmp` -> `/private/tmp`).
   - Use OS-agnostic `os.tmpdir()` / `mktemp -d` and assert explicit executable bits (`git update-index --chmod=+x`).
4. **Runtime, Binary, and Architecture Resolution**:
   - Compare exact versions (`node -v`, `python3 --version`, `go version`, `rustc --version`) and CPU arch (`arm64` Apple Silicon vs `x86_64` CI runners for native addons and Docker `--platform`).
   - Verify `PATH` ordering and non-interactive shell startup (`~/.bashrc` / `~/.zshrc` are NOT sourced in CI containers).
5. **Locale, Timezone, and `CI=true` Behavior**:
   - Many tools treat warnings as errors under `CI=true` (e.g., React/ESLint, Jest watch mode disabled, stricter color/TTY formatting).
   - Pin `TZ=UTC` and `LC_ALL=C.UTF-8` when tests format dates, currency, or sorted strings.
6. **Clean-Checkout & Untracked Local State**:
   - Local workspaces often contain stale build outputs (`dist/`, `.next/`), gitignored `.env` files, or globally installed CLIs absent from a fresh CI checkout. Test inside a clean container or `git worktree` without local `.env` side effects.

---

## 3. Flaky-CI Quarantine and Retry Discipline

Flaky tests erode CI trust and encourage rubber-stamped reruns. Enforce strict flake governance:

1. **Distinguish Infrastructure Transients from Test Flakes**:
   - **Infrastructure transients** (`infra_runner`, registry `502`/`503`, DNS hiccup during `npm ci`/`docker pull`): bounded step-level retries (max 2 attempts with backoff) on the network fetch step are acceptable.
   - **Application or test flakes** (`test_failure`, race conditions, port collisions, wall-clock sleeps): NEVER wrap the entire test suite in a blind retry loop or set `allow_failure: true` on required test/security gates.
2. **Track Stable Failure Signatures**:
   - Record the normalized `failure_sig` emitted by `ci-triage` (which strips timestamps, UUIDs, PIDs, line/col offsets, and durations) to prove whether two failures share the same root cause.
3. **Deterministic Reproduction First**:
   - Probe flake determinism locally with stress iteration (e.g., 10–20 consecutive runs under CPU load or randomized test order `--randomize` / `-count=10`) to expose shared mutable state, unawaited promises, fixed TCP ports (`:3000`), or real-time `setTimeout` races.
4. **Bounded Quarantine Protocol** (only when an unowned flake blocks urgent merges):
   - Quarantine the single flaky test case — never skip an entire test file or disable the CI job.
   - Attach an explicit tracking issue ID, root-cause hypothesis, owner, and expiry date/milestone to restore the test to the blocking suite.
   - Keep quarantined tests executing in a dedicated non-blocking diagnostic job so flake rate remains measurable until fixed.

---

## 4. Caching, Matrix, OIDC, and Dockerfile Hardening

### Dependency Caching & Matrix Optimization

- **Lockfile-Keyed Caches**: always key caches on OS + runtime version + hash of the lockfile (`package-lock.json`, `pnpm-lock.yaml`, `poetry.lock`, `go.sum`, `Cargo.lock`). Avoid broad fallback `restore-keys` on security-sensitive build artifacts so untrusted PR caches cannot poison protected branches.
- **Matrix Discipline**:
  - Run full OS x runtime version matrices on `main` / scheduled builds; run a lean representative matrix (e.g., `ubuntu-24.04` + primary LTS runtime) on PR commits unless the change touches OS-specific or build-matrix files.
  - Set `fail-fast: true` on redundant lint/unit matrices (use `fail-fast: false` only when diagnosing cross-OS regressions).
- **Concurrency Cancellation**: cancel superseded runs on PR branches (`cancel-in-progress: true`) while preserving in-flight runs on `main` / release tags (`cancel-in-progress: false`).

### OIDC Federation (Short-Lived Cloud Credentials)

- Replace static long-lived cloud keys (`AWS_SECRET_ACCESS_KEY`, GCP JSON keys, Azure client secrets) with provider OIDC federation:
  - **GitHub Actions**: grant `permissions: { id-token: write, contents: read }` ONLY on the deploy job; restrict cloud trust policy `sub` claim to `repo:<org>/<repo>:environment:<env>` or `ref:refs/heads/main`.
  - **GitLab CI**: declare job-level `id_tokens:` with explicit `aud:` and bind IAM trust policies to `project_path`, `ref_type`, `ref_protected`, and `environment`.
  - **Bitbucket Pipelines**: enable `oidc: true` on the single deployment step and bind IAM policies to workspace/repo/deployment UUIDs.

### Multi-Stage Dockerfile Hardening (`docker-*` Rules)

All four `docker-*` rules in `hooks/run.sh ci-audit` enforce secure container builds:

```dockerfile
# Stage 1: pinned base image (never :latest or untagged)
FROM node:20.18.0-alpine AS builder
WORKDIR /app

# Copy manifests first for optimal layer caching
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: minimal runtime stage with non-root USER
FROM node:20.18.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=builder /app/dist ./dist

# Enforce non-root execution (docker-missing-non-root-user)
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
```

- **Pinned Base Images (`docker-unpinned-base`)**: every `FROM` must carry an explicit tag or `@sha256:` digest (`scratch`, earlier `AS <stage>` aliases, and `$ARG` parameters are allowed).
- **Non-Root Final Stage (`docker-missing-non-root-user`)**: always finish the final stage with a non-root `USER` (never omit `USER` or leave `USER root` / `USER 0`).
- **Forbid Remote Pipe-to-Shell (`docker-curl-pipe-shell`)**: never run unverified `curl ... | sh` or `wget ... | bash` inside `RUN` instructions; download a versioned release tarball/binary, verify its SHA-256 checksum explicitly, and then execute or install it.
- **Avoid Remote `ADD` (`docker-add-remote-url`)**: never use `ADD https://...` or `ADD http://...` (which skips checksum validation and cache invalidation control); use `COPY` for local files or checksum-verified fetches inside a single `RUN` layer that cleans up temporary archives.

---

## 5. Complementary Local Linters

Run `sh <plugin>/hooks/run.sh ci-audit . --json` as the mandatory zero-dependency baseline, then layer these optional local linters whenever installed in the environment:

| Tool | Target Surface | Command | What It Adds Beyond `ci-audit` |
|---|---|---|---|
| `sh -n` | POSIX shell scripts & hooks | `sh -n scripts/*.sh` | Zero-dep syntax validation for embedded and standalone scripts |
| `actionlint` | `.github/workflows/*.y[a]ml` | `actionlint` | Deep GitHub Actions expression type-checking, runner label validation, and `needs:` DAG checks |
| `hadolint` | `Dockerfile`, `*.Dockerfile` | `hadolint Dockerfile` | Deep Dockerfile best practices (layer cleanup, `apt-get` pinning, embedded `shellcheck` on `RUN`) |
| `shellcheck` | Shell scripts & workflow `run:` | `shellcheck scripts/*.sh` | Quoting hazards, word-splitting bugs, unreachable branches, and POSIX portability warnings |
| `yamllint` | All CI YAML files | `yamllint -s .github/workflows/ bitbucket-pipelines.yml .gitlab-ci.yml` | Duplicate key detection, indentation consistency, and truthy YAML pitfalls (`on:` vs `true`) |
