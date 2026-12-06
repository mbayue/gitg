# URL-first access with no user accounts and HMAC-isolated BYOK

Status: accepted

`gitg` is a frictionless, URL-first developer tool with **no user accounts, login sessions, workspaces, or RBAC tables**. Public `Repository` analyses are persisted and shared in PostgreSQL keyed by `owner/repo@sha`; optional per-request BYOK headers (`x-github-token`, AI provider keys) are never stored in plaintext, never logged, and private repositories (`repo.private === true`) are strictly scoped by `HMAC(token)` with a short TTL.

## Considered Options

- **No accounts + `HMAC(token)`-isolated private repos (chosen):** Preserves instant `gitg.xyz/owner/repo` usability while allowing private-repo inspection and BYOK AI usage without cross-user data leaks.
- **Full multi-tenant auth, workspaces, and encrypted credential vault:** Adds five+ auth/RBAC tables and login friction before multi-user tenancy is needed.
- **Banning private-repo tokens on hosted instances:** Simpler cache model, but degrades UX for developers inspecting their own private repos.

## Consequences

- Unauthenticated requests to a private repository always receive `404 REPO_NOT_FOUND`, even if another user recently analyzed that commit with a personal token.
- Database schemas stay focused on core repository intelligence tables (no `users`, `sessions`, `workspaces`, or `workspace_members` tables).
- AI provider requests use the official Vercel **`ai` SDK** (`@ai-sdk/google`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`) with per-request keys isolated by key hash in any cached AI artifacts.
