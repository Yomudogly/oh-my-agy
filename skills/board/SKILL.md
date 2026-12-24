---
name: board
description: "[oh-my-agy] Git-tracked contributor board under omagy_board/ for shared bug-reports, ideas, todos, and kanban triage. Use for $board add, list, query, move, archive, lint, or promote."
---

# Board

A lightweight, git-tracked contributor board for shared bug-reports, ideas, tasks, and kanban triage under `omagy_board/`. Every note is stored as an independent immutable-filename Markdown file so teammates and agents can add items on parallel branches with zero merge conflicts.

## Storage & Invariants

- **Directory**: flat `<workspace>/omagy_board/<YYYYMMDD>-<6hex>-<slug>.md` (git-tracked, atomic `0o644` writes).
- **Immutable filenames**: once created, editing `title`, `status`, `kind`, `priority`, `tags`, `author`, `assignee`, or `body` mutates the file in place without renaming it.
- **No committed index**: **never** create or commit `omagy_board/index.md` (`board-lint` flags `omagy_board/index.md` as a `forbidden_index_md` error). The board index is computed in memory at runtime.
- **Zero boot injection & zero read mutation**: `omagy_board/` is **never** auto-injected into `SessionStart` or `PreInvocation`, and read/list/query/status checks never auto-create the directory when absent.
- **Read safety bounds**: symlinks and files larger than `128 KB` are skipped safely on read and flagged by `board-lint`.
- **Guard exemptions**: writes under `omagy_board/` are permitted during active planning guards and do not invalidate `verificationFreshness`.

### 2-Axis Frontmatter Schema

Every note uses strict single-line YAML scalars (newlines `\r`/`\n` and NUL `\0` in `title`, `author`, `assignee`, or `tags` are rejected with `400 invalid_field`):

```markdown
---
id: "b-20261223-a4f91c"
title: "Fix narrow-pane tab overflow"
status: "todo"
kind: "bug-report"
priority: "high"
tags: ["hud", "layout"]
author: "@alice"
assignee: "@bob"
created: "2026-12-23T01:15:00Z"
updated: "2026-12-23T01:15:00Z"
---

Reproduction steps, context, and optional [[wiki-slug]] cross-links.
```

- **`status`** (workflow stage): `idea` | `todo` | `in-progress` | `blocked` | `done` | `archived`
- **`kind`** (classification, preserved across all status moves): `note` | `idea` | `bug-report` | `task`
- **`priority`** (default `medium`): `low` | `medium` | `high` | `critical`
- **`tags`**: up to 20 single-line tags (`1..40` chars each)
- **`author`**: optional single-line string (`<= 64` chars)
- **`assignee`**: optional free-text single-line string (`<= 64` chars)

## Operations

- **Add (`$board add`)**: create a new note using presets `--bug` (`kind: bug-report`, `status: todo`), `--idea` (`kind: idea`, `status: idea`), `--todo` (`kind: task`, `status: todo`), or `--note` (`kind: note`, `status: todo`):
  ```sh
  sh <plugin>/hooks/run.sh board-add "<title>" [--bug|--idea|--todo|--note] [--status <s>] [--kind <k>] [--priority <p>] [--tags a,b] [--author <a>] [--assignee <a>] [--body <text>] [-C <dir>] [--json]
  ```
- **List (`$board list`)**: list active notes (excludes `archived` by default unless `--include-archived` is passed) filtered by status, kind, tag, priority, author, or assignee:
  ```sh
  sh <plugin>/hooks/run.sh board-list [--status <s>] [--kind <k>] [--tag <t>] [--priority <p>] [--author <a>] [--assignee <a>] [--include-archived] [-C <dir>] [--json]
  ```
- **Query (`$board query`)**: when the `oh-my-agy_state` MCP server is available, prefer read-only `omagy_board_query` first; otherwise fall back to:
  ```sh
  sh <plugin>/hooks/run.sh board-query "<query>" [--status <s>] [--kind <k>] [--tag <t>] [--priority <p>] [--author <a>] [--assignee <a>] [--include-archived] [--limit <n>] [-C <dir>] [--json]
  ```
  Uses deterministic lexical ranking (`tags*3 + title*2 + body*1`) with hyphen splitting plus CJK and Korean Hangul bi-grams (no vector embeddings).
- **View (`$board view`)**: read the matching `omagy_board/<file>.md` directly by note ID or filename; if missing, run `board-list` or `board-query` to suggest closest IDs.
- **Update / Move (`$board update` / `$board move`)**: update metadata or move a note across kanban statuses while preserving its immutable filename and `kind`. Supply `--expected-hash <sha256>` for compare-and-swap (CAS) protection (`409 conflict` if modified concurrently):
  ```sh
  sh <plugin>/hooks/run.sh board-update <id> [--title <t>] [--status <s>] [--kind <k>] [--priority <p>] [--tags a,b] [--author <a>] [--assignee <a>] [--body <text>|--append <text>] [--expected-hash <sha256>] [-C <dir>] [--json]
  ```
- **Archive (`$board archive`)**: transition a note to `status: archived` without deleting its git history:
  ```sh
  sh <plugin>/hooks/run.sh board-archive <id> [--expected-hash <sha256>] [-C <dir>] [--json]
  ```
- **Delete (`$board delete`)**: safe 2-step confirmation in both the CLI and the HUD preview drawer (kept inside `#artifact-drawer` preview rather than card buttons), backed by `action: 'delete'` (`confirm: true`, CAS `--expected-hash` / `expectedHash`, and single-file non-symlink unlink):
  ```sh
  sh <plugin>/hooks/run.sh board-delete <id> --confirm [--expected-hash <sha256>] [-C <dir>] [--json]
  ```
- **Lint (`$board lint`)**: validate frontmatter schemas, status/kind/priority enums, duplicate IDs, secrets, `<= 128 KB` size limits, symlinks, dangling `[[wiki-slug]]` references, and forbidden `omagy_board/index.md`:
  ```sh
  sh <plugin>/hooks/run.sh board-lint [-C <dir>] [--json]
  ```
- **Promote (`$board promote`)**: graduate a triaged item to the right downstream surface:
  - **Execution**: pass the note's context and acceptance criteria into `$ralplan` (or `$ultragoal` when already scoped) and move the note to `in-progress`.
  - **Durable knowledge**: distill settled architectural decisions or debugging findings into `$wiki` (`omagy_wiki/`), cross-link the note with `[[wiki-slug]]`, and move or archive the board note.

## Secret Redaction Gate

Before any `create` or `update` touches disk, `hooks/omagy-board.mjs` scans normalized frontmatter and body through `redactSecrets`. Raw credentials, API tokens (`ghp_...`, `sk-...`, `AKIA...`), PEM private keys, and 3-part JWTs abort the write with `422 secret_detected` and zero bytes written. Safe symbolic placeholders (`process.env.GITHUB_TOKEN`, `${API_KEY}`, `[REDACTED]`) are permitted.

## HUD Navigation

When listing, querying, or triaging board items, surface `[oh-my-agy HUD](sidecar://oh-my-agy/hud/)` once so contributors can inspect and triage items interactively in the `Board` tab (2nd of the 6 tabs: `Overview`, `Board`, `Wiki`, `Workflows`, `Skills`, `Subagents`), including clickable cards opening the preview drawer (where 2-step `Delete` lives), inline `Archived (N)` toggling (`Restore`), Kanban `← Prev` / `Next →` scrolling, and `Autopilot` (`/autopilot` fenced prompt) launch.
