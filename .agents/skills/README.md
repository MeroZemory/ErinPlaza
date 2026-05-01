# ErinPlaza Local ECC Skills

This directory contains a project-scoped subset of Everything Claude Code skills.
Codex auto-loads skills from `.agents/skills/` when this repository is the active
workspace.

Selected for this project:

- `accessibility`
- `api-design`
- `backend-patterns`
- `browser-qa`
- `dashboard-builder`
- `data-scraper-agent`
- `database-migrations`
- `deep-research`
- `deployment-patterns`
- `design-system`
- `documentation-lookup`
- `e2e-testing`
- `frontend-patterns`
- `git-workflow`
- `postgres-patterns`
- `product-capability`
- `product-lens`
- `regex-vs-llm-structured-text`
- `safety-guard`
- `search-first`
- `security-review`
- `tdd-workflow`
- `terminal-ops`
- `verification-loop`

Selection rationale:

- Mockup and frontend work: `frontend-patterns`, `design-system`, `browser-qa`,
  `accessibility`, `e2e-testing`, `dashboard-builder`.
- Data collection and fact-checking pipeline: `data-scraper-agent`,
  `deep-research`, `documentation-lookup`, `regex-vs-llm-structured-text`.
- Planned product architecture: `api-design`, `backend-patterns`,
  `database-migrations`, `postgres-patterns`, `security-review`.
- Operational workflow: `deployment-patterns`, `verification-loop`,
  `tdd-workflow`, `search-first`, `safety-guard`, `terminal-ops`, `git-workflow`.
- Product clarity: `product-lens`, `product-capability`.

Do not copy the full ECC catalog here by default. Add a skill only when it maps to
ErinPlaza's current product, data, UI, verification, or deployment work.
