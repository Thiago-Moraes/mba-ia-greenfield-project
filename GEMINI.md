# GEMINI.md

## Project Overview

StreamTube — a video sharing platform (YouTube-like). Users can upload, manage, and publish videos. Anonymous users can watch freely; social features (comments, subscriptions, likes) require authentication.

More info in the project overview: [docs/project-plan.md](docs/project-plan.md)

## Repository Structure

This is a monorepo with two main subprojects and shared documentation:

- `nestjs-project/` — Backend API (NestJS 11, TypeScript, Express). Contains modules for users, channels, videos, comments, etc. See `nestjs-project/GEMINI.md`.
- `next-frontend/` — Frontend application (Next.js 16, App Router, React 19, Tailwind CSS v4, BFF Route Handlers). See `next-frontend/GEMINI.md`.
- `docs/` — Project documentation, architecture diagrams, technical decisions, inventories, and planning.
- `.agents/` — Antigravity workspace customizations (skills, scoped rules, subagent specs, hooks, and MCP plugin).

## Architecture (C4 Container Diagram)

See `docs/diagrams/software-arch.mermaid` for the full diagram. Key containers:

- **Frontend** (Next.js) → calls API via REST (through same-origin BFF Route Handlers), streams from Object Storage
- **API** (Nest.js) → business rules, auth, reads/writes DB, initiates/completes S3 multipart uploads, streams/downloads via HTTP Range (`206`), publishes jobs to queue, sends emails
- **Video Worker** (Nest.js standalone app context + FFmpeg/ffprobe) → consumes jobs from BullMQ queue (`video-processing`), probes metadata and generates JPEG thumbnails from MinIO/S3 presigned URLs, updates DB and storage
- **Database** (PostgreSQL) → users, channels, videos, refresh_tokens, verification_tokens
- **Object Storage** (S3/MinIO — local Compose uses `pgsty/minio` + `pgsty/mc` bucket init) → video files (`videos/<videoId>/original.<ext>`) and thumbnails (`thumbnails/<videoId>/thumb.jpg`)
- **Message Queue** (Redis 7 + BullMQ) → video processing job queue (`video-processing`)
- **Email Service** (SMTP) → account confirmation and password recovery

## Phase 03 — Videos Module Summary

- **Modules:** `nestjs-project/src/videos/`, `nestjs-project/src/storage/`, `nestjs-project/src/worker/` (entrypoint `src/worker.ts`)
- **Status lifecycle:** `DRAFT` → `PROCESSING` → `READY` | `FAILED` (`processing_error` populated after 3 failed attempts with exponential backoff)
- **Public URL identifier:** 11-character URL-safe `public_id` (internal PK remains `uuid`)
- **Endpoints:**
  - `POST /videos/uploads` (JWT, 201) — pre-registers `DRAFT` video & starts S3 multipart upload (up to 10GB)
  - `POST /videos/:id/uploads/parts` (JWT owner, 200) — batch-signs up to 50 `UploadPart` URLs
  - `POST /videos/:id/complete` (JWT owner, 202) — completes multipart upload, verifies via `HeadObject`, transitions atomically to `PROCESSING`, enqueues idempotent BullMQ job (`process-video-${videoId}`)
  - `DELETE /videos/:id/uploads` (JWT owner, 204) — aborts multipart upload and deletes `DRAFT` row
  - `GET /videos/:publicId` (`@Public()` with optional JWT; `READY` public, non-`READY` owner-only)
  - `GET /videos/:publicId/stream` (HTTP Range `206 Partial Content` / `416 INVALID_RANGE`)
  - `GET /videos/:publicId/download` (`Content-Disposition: attachment`)
  - `GET /videos/:publicId/thumbnail` (`image/jpeg`)

## Docker Networking

This project runs entirely in Docker containers. When configuring connections between services (database, cache, queue, etc.), **always use the Docker Compose service name** as the host — never `localhost` or `127.0.0.1`.

Inside a container, `localhost` refers to the container itself, not the host machine or other containers. Services communicate through the Docker Compose network using their service names (e.g., `db`, `nestjs-api`).

- **Correct:** `DB_HOST=db` (the Compose service name)
- **Wrong:** `DB_HOST=localhost`

This applies to all environment variables, configuration files, and code that references service hosts.

## Working Principles

- **Single Responsibility:** each module, service, and function should have a clear, focused responsibility. Re-evaluate adherence at every step — when a module starts owning logic or entities that are not its own (e.g., a service creating an entity from another domain), extract it immediately into the proper module instead of deferring to a later corrective task.
- **Type Safety:** Strict TypeScript usage across all layers.
- **Testing:** Strong emphasis on pyramid testing at all levels to ensure reliability and maintainability.
- **Code Quality:** Use ESLint and Prettier for consistent code style. Code reviews should focus on readability, maintainability, and adherence to best practices.
- **Documentation:** Comprehensive docs for architecture, setup, and troubleshooting in `docs/`.

## Definition of Done (Technical)

A change is only considered complete when **all** of the following pass:

1. The relevant test suite passes (unit + integration + e2e affected by the change).
2. The full test suite passes before finishing the task.
3. TypeScript compiles cleanly: `npx tsc --noEmit` exits with code 0. Compilation errors must never be left as debt for future tasks.
4. Lint passes: `npm run lint`.

If any of these fails, the task is not done — fix the underlying issue before declaring completion.

## Git Conventions

- **Main branch:** `main` — never commit directly to it
- Branches: `feature/*`, `bugfix/*`, `hotfix/*`, `docs/*`
- **Commits:** short, descriptive messages focused on the "why" of the change
- **Workflow:** Git Flow conventions. Two long-lived branches:
  - `main` — stable, production-ready code
  - `dev` — integration branch; all feature/bugfix/hotfix branches start from `dev` and merge back into `dev`
  - When `dev` is stable, it is merged into `main`

## Testing Policy

Every change must be tested. During development, run only the tests related to the modified code. Before finishing, always run the full test suite to ensure nothing is broken.

## Scope Limits

- Work on **one feature, fix, or refactoring at a time** — do not mix scopes
- Do not include cosmetic changes (formatting, renaming) alongside functional changes
- If something out of scope comes up during work, note it as a separate task instead of acting on it
- Focus on the defined scope for each task to ensure clarity and maintainability of the codebase.
- If you identify a necessary change that is out of scope, create a new issue or task for it instead of including it in the current work.

## Agent Skill & Subagent Usage

- **Skills (`.agents/skills/`):** When working on any task (planning, implementing, debugging, refactoring, reviewing, etc.), decompose the request into its underlying subtasks and concerns, then identify which available skills match any of them and activate those skills by reading their `SKILL.md`.
- **Scoped Rules (`.agents/rules/`):** Detailed file-scoped conventions live in `.agents/rules/*.md` and are indexed in `nestjs-project/GEMINI.md` and `next-frontend/GEMINI.md`. Always read the relevant rule file(s) before editing matching files.
- **Read-Only Subagent Specs (`.agents/agents/`):** Planning skills dispatch specialized read-only readers (`plan-reader`, `phases-reader`, `decisions-reader`, `decisions-detail-reader`, `decisions-correlator`, `inventory-digest-reader`). To invoke one, launch the built-in `research` subagent via `invoke_subagent` (or register it via `define_subagent`) and instruct it to follow the specification in `.agents/agents/<name>.md` with the required input arguments.
- **MCP Servers (`.agents/plugins/streamtube-mcp/`):** Workspace MCP configuration lives in `.agents/plugins/streamtube-mcp/mcp_config.json` (see `mcp_config.json.example` for optional Figma MCP setup).

## Library Documentation Lookup

Before implementing any feature, you MUST use the **context7** MCP tool (when available) to look up the relevant library APIs and official documentation.

Always:

- Check the installed library version in the project manifest
- Retrieve the corresponding documentation using context7
- Cross-reference APIs to avoid deprecated or incompatible patterns
- Follow the official documentation over training data

Skip documentation lookup only for trivial operations such as:

- Variable declarations
- Basic control flow
- Simple CRUD using established project patterns

If a library is involved and there is uncertainty, documentation lookup is mandatory.
If the documentation returned does not match the installed version, flag the discrepancy before proceeding.
