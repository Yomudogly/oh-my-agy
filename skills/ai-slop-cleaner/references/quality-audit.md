# Quality Audit Modes (`--comments`, `--agent-docs`, `--unslop`)

This playbook extends `$ai-slop-cleaner` with three focused audit passes backed by the pure-Node CLI helper `sh <plugin>/hooks/run.sh quality-audit`.

## Contents

- [CLI Quick Reference](#cli-quick-reference)
- [Comment Audit (`--comments`)](#comment-audit---comments)
  - [Preserved Comment Categories](#preserved-comment-categories)
  - [Removable Noise Patterns](#removable-noise-patterns)
- [Agent Documentation Audit (`--agent-docs`)](#agent-documentation-audit---agent-docs)
  - [Enforce-First Pruning](#enforce-first-pruning)
  - [Blinded A/B/C Ablation Contract](#blinded-abc-ablation-contract)
- [Prose Slop Audit (`--unslop`)](#prose-slop-audit---unslop)

## CLI Quick Reference

Run deterministic lexical pre-scans before making manual edits:

```sh
# Run all three passes on a directory or file
sh <plugin>/hooks/run.sh quality-audit <path> --json

# Run a single targeted pass
sh <plugin>/hooks/run.sh quality-audit <path> --comments --json
sh <plugin>/hooks/run.sh quality-audit <path> --agent-docs --json
sh <plugin>/hooks/run.sh quality-audit <path> --unslop --json
```

Exit codes: `0` = zero findings, `1` = findings detected (`findings[]` populated), `2` = invalid target or invocation error. Never treat exit `2` as `0 findings`.

## Comment Audit (`--comments`)

Audits JavaScript/TypeScript comments (`*.js`, `*.mjs`, `*.cjs`, `*.ts`, `*.tsx`, `*.jsx`) to remove narrating line-by-line noise while strictly preserving load-bearing annotations.

### Preserved Comment Categories

Never delete or rewrite any comment matching these protected categories:
1. **Legal & License Headers**: `SPDX-License-Identifier`, `Copyright`, license preambles.
2. **Public API Documentation**: JSDoc / TSDoc blocks (`/** ... */`) on exported symbols, parameters, return types, and deprecations.
3. **External Constraints & Non-Obvious Invariants**: Comments explaining *why* a workaround exists (browser quirk, protocol RFC, upstream bug link, concurrency ordering, Chesterton's Fence invariants, `NOTE:`, `FIXME:`, `HACK:`, `SECURITY:`, `WARNING:`, `TODO(...)`).
4. **Operational Debt & Fail-Open Markers**: `fail open:` and `shortcut: <ceiling>, <when to upgrade>` markers.
5. **Tooling & Protection Directives**: `@ts-expect-error`, `@ts-ignore`, `eslint-disable`, `biome-ignore`, and protected-block markers (`omagy-ignore-start .. omagy-ignore-end`, `simplify-ignore-start .. simplify-ignore-end`).

### Removable Noise Patterns

Flag and prune only comments that restate the immediately adjacent syntax without adding invariant, domain, or constraint value:
- Restating control flow or assignments (`// increment counter`, `// loop through items`, `// check if user exists`, `// return the result`, `// initialize state`).
- Stale commented-out code blocks whose history is already in git (after verifying no protected marker or active feature-flag reference).
- Section-divider banner noise that obscures structure instead of extracting a well-named helper.

## Agent Documentation Audit (`--agent-docs`)

Audits `AGENTS.md`, `SKILL.md`, and instruction playbooks for bloat, unverified folklore, and rules that belong in automated tooling instead of prose.

### Enforce-First Pruning

Apply this hierarchy before adding or keeping any rule in agent markdown:
1. **Promote to Deterministic Enforcement**: If a rule can be checked by a linter, typechecker, test, or hook guard, move it into code and keep at most a 1-line pointer in docs.
2. **Trim Context Bloat**: Keep `SKILL.md <= 19,000 B` (strict zero-warning threshold) and offload long reference tables to 1-level `references/*.md`. Prune motivational `<Why_This_Matters>` / `## Why This Matters` filler paragraphs in favor of direct executable constraints.
3. **Eliminate Contradictions & Stale Paths**: Verify every referenced file path, CLI flag, and subagent name exists in the repository right now.

### Blinded A/B/C Ablation Contract

When pruning or rewriting load-bearing sections of an `AGENTS.md` or `SKILL.md` file where behavioral regression risk is non-trivial, verify the edit with a blinded A/B/C ablation check on 3–5 representative tasks:
- **Variant A (Baseline)**: Original unmodified instruction file.
- **Variant B (Pruned Candidate)**: Proposed slimmer instruction file.
- **Variant C (Minimal / Rule-Removed Control)**: File with the candidate rule removed completely to test whether the model already obeys the rule without prose.
- **Blinding**: Evaluate outputs without revealing which variant produced which transcript, scoring pass/fail against concrete acceptance criteria and byte/token delta. Keep a prose rule only when `B` matches or beats `A` and meaningfully outperforms `C`.

## Prose Slop Audit (`--unslop`)

Audits Markdown documentation, PR descriptions, READMEs, and technical prose for lexical AI-writing clichés while ignoring fenced code blocks and inline code spans.

1. Run `sh <plugin>/hooks/run.sh quality-audit <path> --unslop --json` to locate high-signal cliché hits (e.g., inflated filler phrases, promotional abstractions, vacuous openers).
2. Replace flagged phrasing with concrete, verifiable engineering statements:
   - Replace vague adjectives with measured numbers, commands, or observable behaviors.
   - Cut throat-clearing preambles and symmetrical three-item filler lists that add no technical distinction.
   - Preserve domain terminology, quoted user text, and verbatim error strings intact.
3. Re-run `quality-audit --unslop --json` (and `skill-validate --strict` when touching `skills/**`) to confirm zero regressions.
