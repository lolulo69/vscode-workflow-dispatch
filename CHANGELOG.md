# Changelog

## 1.0.2 — 2026-04-29

- **Docs**: replace Koddex-specific examples in the README and CHANGELOG with neutral `acme` placeholders. No functional changes.

## 1.0.1 — 2026-04-29

- **Fix**: provider keys now honor partial wildcards on every sub-segment (e.g. `acme/*#deploy.yml#environment`). Previously only exact `owner/repo` and `*/*` worked; partial-owner patterns were silently ignored. The README claimed full segment-wise wildcards — code now matches.
- Most specific match wins (highest count of literal sub-segments). Documented in README's new "How provider keys work" section.

## 1.0.0 — 2026-04-28

Initial release.

- One-click `workflow_dispatch` from the editor title bar (rocket icon).
- Multi-step wizard: workflow picker → branch override → schema-driven input prompts → optional confirmation → dispatch.
- Inputs schema discovery: parses `on.workflow_dispatch.inputs` from the workflow YAML; prompts per declared `type` (`choice`, `boolean`, `environment`, `string`, `number`).
- Branch / ref override per dispatch (`$(git-branch)` icon in the workflow picker title bar).
- Live status bar tracking: `queued → running → success/failed`. Click to open the run.
- Recent runs list (`Workflow Dispatch: Recent runs`).
- Multi-repo batch dispatch (`Workflow Dispatch: Run across all workspace repos…`) for repos that share the same workflow file and inputs schema.
- Configurable confirmation modal (`workflowDispatch.confirmInputs`).
- Custom value providers (`workflowDispatch.providers`): `githubContents` (list directory entries from another repo) and `enum` (hardcoded values), keyed by `owner/repo#workflow#input` with wildcard support.
- Per-workflow favorites + last-used inputs preserved per repo.
- Authenticates via VS Code's built-in GitHub auth — no PAT to manage.
