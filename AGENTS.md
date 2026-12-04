# AGENTS.md

Windows-only RTL patch for copied Codex Desktop (`%LOCALAPPDATA%\OpenAI\CodexRtl`).

## Verification & Runtime

- **Local gate (`ci:local`):** `pwsh -NoProfile -File tools/verify.ps1` (PS1/JS + `tests/*.test.js`).
- **Runtime parity:** `Node >= 22`, `powershell.exe 5.1`, `pwsh 7+`; WinSDK (`makeappx`, `signtool`) for install.
- **CI profile:** `local` (0 Actions minutes; `.githooks/pre-push`).

## Architecture & Guardrails

- **Entrypoints:** `install.ps1`, `uninstall.ps1`, `src/codex-rtl-patch.js`, `src/*.ps1`, `tests/*.test.js`.
- **Guardrails:** Windows-only; RTL presentation only (code/terminals/editors LTR). Never touch `WindowsApps`; stop processes only under `WindowsApps`/`CodexRtl\app`. Verify UI after patch edits; never commit binaries or `*.asar`.

## Workflow Rules (GRS v2)

- **English only** for code, comments, commits, Issues, PRs, and docs.
- Lean Issue + `issue-<N>-<slug>` from `main`; pass `ci:local` 100% before push.
- PR (`Closes #<N>`, no ADRs/manual `CHANGELOG.md`); auto-merge (`--squash --delete-branch`), **EXCEPT STOP** on UI/visuals, security, deploy/prod, or `review first`.
- Never push `main` or commit secrets, `.env*`, or `*.local.md`.
- Skills (`grs-work`, `grs-onboard`, `grs-release`): local or `gh api repos/aviad-benhamo/github-repository-standard/contents/skills/<name>/SKILL.md -H "Accept: application/vnd.github.raw"`.
