# CI/CD Provider Playbooks & Local Parity Reference

Companion reference for `$ci` and `devops-engineer`. Providers are ordered strictly by repository priority: **1. GitHub Actions**, **2. Bitbucket Pipelines**, **3. GitLab CI**, and **4. Generic Container and Other Providers**.

## Contents

- [1. GitHub Actions](#1-github-actions)
- [2. Bitbucket Pipelines](#2-bitbucket-pipelines)
- [3. GitLab CI](#3-gitlab-ci)
- [4. Generic Container and Other Providers](#4-generic-container-and-other-providers)

---

## 1. GitHub Actions

Primary provider (`.github/workflows/*.yml` and `.github/workflows/*.yaml`). All seven `gha-*` rules in `hooks/run.sh ci-audit` validate the patterns below.

### Hardened Workflow Baseline

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}

jobs:
  verify:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          persist-credentials: false

      - name: Setup Node.js
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: "20"
          cache: "npm"

      - name: Install and verify
        run: |
          npm ci
          npm test
```

### Mandatory GitHub Actions Hardening Rules

1. **Full 40-Char Commit SHA Pinning (`gha-unpinned-action`)**:
   - Pin every external `uses: owner/repo@<40-hex-sha> # vX.Y.Z` action to a verified 40-character commit SHA with an inline version comment for Dependabot/Renovate readability.
   - Local composite actions (`./.github/actions/...`) and digest-pinned `docker://` references are exempt from SHA-ref errors, while mutable tags (`@v4`, `@main`) fail `ci-audit` as `high`.
2. **Least-Privilege `permissions:` (`gha-broad-or-missing-permissions`)**:
   - Declare `permissions: { contents: read }` (or `permissions: {}`) at the workflow top level.
   - Never use `permissions: write-all` or top-level `contents: write`.
   - Grant elevated scopes only on the specific job that requires them (for example, `id-token: write` and `contents: read` on a cloud OIDC deploy job, or `security-events: write` on a SARIF upload job).
3. **Prevent Credential Persistence (`gha-missing-persist-credentials-false`)**:
   - Set `persist-credentials: false` in every `actions/checkout` step's `with:` block so `GITHUB_TOKEN` is not written into `.git/config` where later build scripts or third-party tools could read it.
4. **Block Untrusted `pull_request_target` Head Checkouts (`gha-pr-target-head-checkout`)**:
   - Prefer `on: pull_request` for running PR code, linters, and tests.
   - Never check out `${{ github.event.pull_request.head.sha }}`, `${{ github.event.pull_request.head.ref }}`, `${{ github.head_ref }}`, or `refs/pull/.../head` inside a `pull_request_target` workflow with privileged secrets or write tokens.
5. **Eliminate Script Injection via `env:` Binding (`gha-script-injection`)**:
   - Never interpolate untrusted event context (`github.event.issue.title`, `issue.body`, `pull_request.title`, `pull_request.body`, `comment.body`, `review.body`, `head_commit.message`, `github.head_ref`) directly in `run:` inline or multiline `run: |` blocks.
   - Pass untrusted fields through step `env:` and double-quote the shell variable:
     ```yaml
     - name: Inspect PR title safely
       env:
         PR_TITLE: ${{ github.event.pull_request.title }}
       run: printf '%s\n' "$PR_TITLE"
     ```
6. **Timeouts & Concurrency (`gha-missing-timeout`, `gha-missing-concurrency`)**:
   - Set `timeout-minutes` on every job (typically `10`–`20` for unit/lint jobs, `30`–`45` for E2E/container builds).
   - Add a `concurrency:` group on `push`/`pull_request` workflows with `cancel-in-progress: true` on PR branches (while keeping `false` on protected release/deploy branches).
7. **Job-Scoped OIDC Federation**:
   - Prefer short-lived OIDC tokens over long-lived cloud keys (`AWS_ACCESS_KEY_ID` / JSON service accounts). Scope `permissions: { id-token: write, contents: read }` to the single deploy job and restrict the cloud IAM trust policy to exact `repo`, `ref`, and `environment` claims.

### Local Execution with `act` & Read-Only `gh` Inspection

- **Local execution (`--run`)**:
  ```sh
  # Dry-run graph inspection (zero container execution)
  act -n pull_request -W .github/workflows/ci.yml

  # Run a single job locally (Apple Silicon hosts should pass linux/amd64)
  act pull_request -j verify -W .github/workflows/ci.yml --container-architecture linux/amd64

  # Pass local test secrets from a gitignored file (never commit .secrets)
  act pull_request -j verify --secret-file .secrets.local
  ```
- **Read-only remote inspection (autonomous)**:
  ```sh
  gh run list --limit 10
  gh run view <run-id>
  gh run view <run-id> --log-failed
  gh run view <run-id> --log-failed | sh <plugin>/hooks/run.sh ci-triage - --provider github --json
  gh run watch <run-id> --exit-status
  ```
  *(Distinguish an empty/0-byte log fetch as `empty_log` rather than `unknown` or a green build, and enforce Agent-First CLI exit semantics: `rg`/`grep` exit `1` = no matches vs exit `2` = error; never turn an exit `2` tool crash into `0 findings`.)*
- **Ask-First remote mutation boundary**:
  - Do NOT run `gh workflow run`, `gh run rerun`, `gh run cancel`, or `git push` without explicit user approval in the active turn.

---

## 2. Bitbucket Pipelines

Secondary provider (`bitbucket-pipelines.yml` at repository root). Validated by the four `bb-*` rules in `hooks/run.sh ci-audit`.

### Hardened Bitbucket Pipelines Baseline

```yaml
image: node:20.18.0-alpine

options:
  max-time: 15

definitions:
  caches:
    npm-ci: ~/.npm

pipelines:
  pull-requests:
    "**":
      - step:
          name: Lint, Typecheck, and Test
          caches:
            - npm-ci
          script:
            - npm ci --prefer-offline
            - npm run lint
            - npm test
  branches:
    main:
      - step:
          name: Build and Verify
          max-time: 20
          caches:
            - npm-ci
          services:
            - docker
          script:
            - npm ci --prefer-offline
            - npm run build
            - npm test
```

### Mandatory Bitbucket Pipelines Hardening Rules

1. **Pinned Container Images (`bb-unpinned-image`)**:
   - Always pin `image:` (or `image.name:` for private registry objects) to an explicit version tag or `@sha256:` digest (e.g., `node:20.18.0-alpine`, `python:3.12.7-slim`). Never omit a tag or use `:latest`.
2. **Zero Hardcoded Secrets (`bb-hardcoded-secret`)**:
   - Store credentials exclusively in Bitbucket Repository/Deployment Secured Variables and reference them as `$VAR_NAME` at runtime. Never embed literal tokens, passwords, or API keys in `script:` or YAML anchors.
3. **Dependency Caching (`bb-missing-caches`)**:
   - Whenever `script:` runs `npm`, `pnpm`, `yarn`, `pip`, `poetry`, `mvn`, `gradle`, `cargo`, or `go`, declare built-in or custom `caches:` so builds stay fast and deterministic.
4. **Execution Timeouts (`bb-missing-max-time`)**:
   - Set global `options.max-time` (or per-step `max-time:`) to prevent stalled jobs from draining workspace build minutes.
5. **Service Containers & Memory Budgets**:
   - Default Bitbucket steps have `4 GB` RAM (`1 GB` reserved for the `docker` service unless `definitions.services.docker.memory` is raised or `size: 2x` is configured). Right-size test concurrency (`--maxWorkers`, `NODE_OPTIONS=--max-old-space-size`) to avoid `Container 'docker' exceeded memory limit` (`oom_137`).

### Local Docker Runner Parity & Log Inspection

- **Local execution matching step `image:` (`--run`)**:
  ```sh
  # Reproduce a Bitbucket step inside the exact pinned container image and memory cap
  docker run --rm \
    --memory="3g" \
    -v "$PWD:/workspace" \
    -w /workspace \
    node:20.18.0-alpine \
    sh -eu -c 'npm ci --prefer-offline && npm run lint && npm test'
  ```
- **Log inspection & triage**:
  - Export the failed step log from Bitbucket Pipelines (or read-only REST API `GET /2.0/repositories/{workspace}/{repo_slug}/pipelines/{pipeline_uuid}/steps/{step_uuid}/log`) and run:
    ```sh
    sh <plugin>/hooks/run.sh ci-triage /tmp/bb-step.log --provider bitbucket --json
    ```
  - **Ask First**: never call Bitbucket `POST .../pipelines/` (trigger) or `POST .../stopPipeline` (cancel) without explicit user confirmation.

---

## 3. GitLab CI

Third-priority provider (`.gitlab-ci.yml` at repository root). Validated by the four `gl-*` rules in `hooks/run.sh ci-audit`.

### Hardened GitLab CI Baseline

```yaml
default:
  image: node:20.18.0-alpine
  interruptible: true
  timeout: 15m

workflow:
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'

stages:
  - verify
  - deploy

test_and_security:
  stage: verify
  allow_failure: false
  cache:
    key:
      files:
        - package-lock.json
    paths:
      - .npm/
    policy: pull-push
  script:
    - npm ci --cache .npm --prefer-offline
    - npm run lint
    - npm test

deploy_production:
  stage: deploy
  environment:
    name: production
  rules:
    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'
      when: manual
  script:
    - ./scripts/deploy.sh --dry-run
```

### Mandatory GitLab CI Hardening Rules

1. **Pinned Container Images (`gl-unpinned-image`)**:
   - Pin global `default.image` and every job-level `image:` (or `image.name:`) to an immutable version tag or `@sha256:` digest. Dynamic `$VAR` image references are permitted when controlled by protected CI variables.
2. **Never Bypass Quality or Security Gates (`gl-allow-failure-on-gate`)**:
   - Do NOT set `allow_failure: true` on jobs matching `test`, `security`, `audit`, `lint`, `sast`, `scan`, or `verify`. Broken security or test gates must fail the pipeline cleanly.
3. **Guard Deploy and Release Jobs (`gl-unprotected-deploy-rules`)**:
   - Every job matching `deploy`, `release`, `publish`, or `prod` must declare explicit `rules:` (or `only:`) and an `environment:` target bound to protected branches or tags so merge requests from forks cannot trigger production deployments.
4. **Zero Hardcoded Secrets (`gl-hardcoded-secret`)**:
   - Never hardcode tokens (`glpat-...`), passwords, or API keys in `variables:` or `script:`. Store secrets in masked, protected GitLab CI/CD Variables or OIDC `id_tokens:`.
5. **Cancellation, Timeouts, and Lockfile-Keyed Caches**:
   - Enable `default.interruptible: true` so superseded MR commits cancel stale pipelines automatically.
   - Set explicit `timeout:` (`15m`–`30m`) and lockfile-based cache keys (`cache: key: files: [package-lock.json]`).

### Local Execution with `gitlab-ci-local` & Log Inspection

- **Local execution (`--run`)**:
  ```sh
  # List discovered jobs without executing
  gitlab-ci-local --list

  # Run a specific job locally with Docker parity
  gitlab-ci-local test_and_security
  ```
  If `gitlab-ci-local` is not installed, fall back to running the job's `script:` inside its pinned `image:` with `docker run --rm -v "$PWD:/workspace" -w /workspace <pinned-image> sh -eu -c "..."`.
- **Read-only remote inspection & triage**:
  ```sh
  glab ci list
  glab ci trace <job-id> | sh <plugin>/hooks/run.sh ci-triage - --provider gitlab --json
  ```
- **Ask First**: never execute `glab ci run`, `glab ci retry`, `glab ci cancel`, or GitLab pipeline trigger/cancel REST calls without explicit user confirmation.

---

## 4. Generic Container and Other Providers

Fourth-priority fallback for **CircleCI** (`.circleci/config.yml`), **Azure Pipelines** (`azure-pipelines.yml`), **Jenkins** (`Jenkinsfile`), **Buildkite** (`.buildkite/pipeline.yml`), and custom self-hosted runners.

### Provider-Agnostic Hardening Contract

Keep CI orchestration thin by encapsulating build, lint, and test logic inside version-controlled, POSIX-clean scripts or multi-stage Dockerfiles so pipelines stay portable and locally reproducible:

1. **Pinned Execution Images**: specify exact image tags or `@sha256:` digests in CircleCI `docker: - image:`, Azure `container:`, Jenkins `agent { docker { image '...' } }`, and Buildkite Docker plugin configs.
2. **Explicit Timeouts & Concurrency**:
   - CircleCI: `no_output_timeout: 10m` and auto-cancel redundant workflows in project settings.
   - Azure Pipelines: `timeoutInMinutes: 15` and `cancelTimeoutInMinutes: 5`.
   - Jenkins: `options { timeout(time: 15, unit: 'MINUTES'); disableConcurrentBuilds(abortPrevious: true) }`.
   - Buildkite: `timeout_in_minutes: 15` and `cancel_on_build_failing: true`.
3. **Deterministic Local Container Parity (`--run`)**:
   ```sh
   # Run the exact CI entrypoint inside a pinned image with strict exit propagation
   docker run --rm \
     -e CI=true \
     -v "$PWD:/workspace" \
     -w /workspace \
     <pinned-image> \
     sh -eu -c './scripts/ci-verify.sh'
   ```
4. **Generic Log Triage**:
   - Pipe any non-GitHub/Bitbucket/GitLab log into `ci-triage` using `--provider generic` (or `--provider auto`, which falls back to `generic` automatically):
     ```sh
     sh <plugin>/hooks/run.sh ci-triage /tmp/build.log --provider generic --json
     ```
   - Audit any accompanying `Dockerfile` / `Dockerfile.*` files directly with `sh <plugin>/hooks/run.sh ci-audit . --json`.
5. **Ask First**: remote job triggers, rebuilds, cancellations, or pushes across CircleCI, Azure DevOps, Jenkins, or Buildkite follow the exact same Ask-First confirmation gate as primary providers.
