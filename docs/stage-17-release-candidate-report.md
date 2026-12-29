# QuickCart Release 1.0 — Stage 17 Integrated QA & Release Candidate Evidence Report

**Report Status**: `BLOCKED` (Environment & Owner Governance Prerequisites Unsatisfied for Production Sign-Off)  
**Target Release**: QuickCart Release 1.0 (Stages 01–17 Verified Scope; Stage 18 Production Deployment Excluded)  
**Node.js Runtime**: `24 LTS` (`.nvmrc`: `24`, `engines`: `>=24.0.0 <25.0.0`)

---

## A. BUILD INFORMATION

| Field | Value |
| --- | --- |
| **Application Version** | `quickcart@0.1.0` (`package.json`) |
| **Git Commit SHA** | **Unavailable** — Workspace does not contain `.git` history (snapshot-based workspace). |
| **Build Timestamp (UTC)** | `2026-12-15T11:36:19Z` (`npm run build` across all 4 packages + `apps/web` + `apps/realtime`) |
| **Monorepo Build Result** | **Pass** — `@quickcart/contracts`, `@quickcart/persistence`, `@quickcart/integrations`, `@quickcart/domain`, `apps/web` (Next.js `16.5.0` Turbopack), and `apps/realtime` (`tsc`) built with `0` errors. |
| **Lint & Strict Typecheck** | **Pass** — `npm run lint` (`0` errors across all workspaces, `tests/`, `scripts/`) and `npm run typecheck` (`apps/web`, `apps/realtime`, `tsconfig.tests.json`) exit `0` with strict TS (`zero any`). |
| **Release Candidate Tag / Deployment** | **Not Tagged / Not Deployed** (Stage 18 deployment out of scope for Stage 17). |

---

## B. REQUIREMENT COVERAGE

Full row-by-row mapping is authored in **`docs/stage-17-traceability-matrix.md`** and programmatically verified via `npm run traceability:verify`:

- **PRD Acceptance Criteria (`AC-01`..`AC-12`)**: All `12/12` criteria implemented in source and covered by unit + Socket.io loopback tests (`Pass` for domain rules/contracts/transport; `Blocked` for live MongoDB replica-set E2E flows).
- **Business Rules (`BR-01`..`BR-12`) & Decision Gates (`D-01`..`D-06`)**: `12/12` business rules enforced deterministically (`tests/unit/stage17-business-rules.test.ts`). Commercial defaults `D-01`–`D-05` remain **Pending Owner Approval** per `docs/stage-00-scope-and-decisions.md` (`D04_RETENTION_POLICY_APPROVED=false`, zero assumed tax rates).
- **ASD API Contracts (`API-001`..`API-083`)**: `83/83` documented in `docs/openapi.quickcart.v1.json` (`OpenAPI 3.1.0`, `211` resolved schema `$ref`s); `82/82` active endpoints (`API-001`..`API-082`) wired across `76` `force-dynamic` Next.js route handlers (`assertSameOriginRequest` on every non-webhook mutation); `API-083` (`POST /internal/broadcast`) explicitly `disabled` (`STAGE_10_API_083_ENABLED = false`).
- **UXD v1.0 UI Routes (`46` UI IDs: `A01`–`A09`, `C01`–`C12`, `M01`–`M18`, `D01`–`D07`)**: `46/46` routes implemented across `48` Next.js App Router `page.tsx` modules; `0` instances of `SmokePlaceholderView` (`DEF-001` resolved).
- **Socket.io Contract Registry (`15` Active Events)**: `5` client commands + `10` server events verified between `docs/socketio-registry.quickcart.v1.json`, `SOCKET_EVENT_CONTRACT_REGISTRY`, `apps/realtime`, `outbox-mapper.ts`, and `SocketProvider.tsx`; deprecated `chat-send` excluded and rejected.
- **DSS v1.1 Database Schema (`23/23` Collections)**: Verified via `npm run db:verify` (`23/23` Mongoose models using `ROOT_SCHEMA_OPTIONS` `autoIndex: false`, `104` explicit manifest indexes planned via `npm run db:migrate -- --plan`). Live replica-set `IXSCAN` `explain("executionStats")` remains **Blocked** without `MONGODB_URI`.

---

## C. TEST RESULTS

| Suite / Gate | Command | Scope & Counts | Result | Artifact / Notes |
| --- | --- | --- | --- | --- |
| **Deterministic Unit & Loopback Socket Suites** | `npm run test:unit` | `28` test files, `144` tests passed (`0` failed, `0` skipped) | **Pass** | Includes new `tests/unit/stage17-{api-contracts,business-rules,security-privacy,socket-registry}.test.ts` + isolated `tests/fixtures/tqs-fixtures.ts` |
| **V8 Line / Block / Function Coverage** | `npm run test:coverage` | `70` built domain files (`packages/domain/dist/features/**/*.js`): `34.52%` line (`53.47%` block, `61.55%` function); `51` pure non-DB modules: **`89.21%` line** | **Pass** (Pure) / **Blocked** (`19` DB service modules) | `docs/stage-17-coverage-summary.json`; `19` `*service.js`/`reconciliation.js`/`retention.js` files require live replica-set execution via `test:integration` |
| **Live Replica-Set Integration Suites** | `npm run test:integration` | `16` integration test files (`health-readiness`, `stage02`..`stage16`, `stage17-rc-verification.test.ts` `RACE-01..06` / `IXSCAN`) | **Blocked** | `MONGODB_URI` replica set absent in container; `describeLiveReplicaSet` skips cleanly unless `QUICKCART_REQUIRE_LIVE_REPLICA_SET=true` |
| **Stripe Sandbox Live CLI / Webhook Tests** | Manual `stripe listen` E2E | Live Stripe Checkout Session creation + raw-body HMAC webhook replay | **Blocked** | No live `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / Stripe CLI tunnel in container |
| **Playwright Chromium Public & Guard E2E** | `npm run test:e2e` | `10` public route/viewport renders + `5` unauthenticated redirect boundary checks | **Pass** | `docs/stage-17-e2e-summary.json` (`0` overflow, `0` SmokePlaceholder, `0` real console errors, `5/5` redirects to `/login?returnTo=`) |
| **Authenticated Multi-Role Browser & Mobile Device QA** | Full C05–C12 / M01–M18 / D01–D07 journeys & physical iOS/Android check | Customer checkout -> payment -> dispatch -> live GPS -> chat -> OTP; Courier & Admin portals | **Blocked** | Requires live `MONGODB_URI` seeded accounts + physical iOS/Android devices (`Not Run` outside desktop Chromium) |

---

## D. PERFORMANCE RESULTS (`scripts/perf-probe.ts` -> `docs/stage-17-perf-summary.json`)

Measured against live local Next.js server (`http://127.0.0.1:3000`) and in-process `apps/realtime` Socket.io loopback (`30` iterations each):

| Metric | Target (NFR / DRP) | Measured Samples | Actual Measured Values | Outcome | Honest Container Context |
| --- | --- | --- | --- | --- | --- |
| **Socket.io Event Loopback (`heartbeat` ack)** | `p95 <= 500 ms` | `30` (`+3` warmup) | `min: 0.40 ms`, `p50: 0.52 ms`, `p75: 0.77 ms`, **`p95: 1.35 ms`**, `max: 2.04 ms` | **Pass** | Loopback WebSocket over ephemeral local port |
| **API Liveness (`GET /api/health/live`)** | Low-latency DB-free health | `30` (`+3` warmup) | `min: 9.01 ms`, `p50: 11.84 ms`, `p75: 14.84 ms`, `p95: 20.32 ms`, `max: 30.65 ms` (`HTTP 200`) | **Pass** | DB-independent liveness check |
| **API Readiness (`GET /api/health/ready`)** | Bounded readiness fail/pass | `10` (`+3` warmup) | `min: 2022.43 ms`, `p50: 2024.74 ms`, `p95: 2039.94 ms` (`HTTP 503 NOT_READY`) | **Blocked (DB)** | `~2s` bounded MongoDB server-selection timeout because `MONGODB_URI` is unconfigured |
| **Catalog API (`GET /api/products`)** | `p95 < 500 ms` (warm DB) | `20` (`+3` warmup) | `min: 2520.76 ms`, `p50: 2525.63 ms`, `p95: 2533.78 ms` (`HTTP 503`) | **Blocked (DB)** | Fails cleanly on `~2.5s` DB wait without `MONGODB_URI`; warm query latency cannot be claimed |
| **Cold Browser FCP (`/`, `/products`, `/login`)** | `p75 <= 2000 ms` | `30` Chromium opens | `min: 496 ms` (`/login`), `p50: 3076 ms`, **`p75: 3176 ms`**, `p95: 3284 ms`, `max: 3300 ms` | **Fail / Blocked (DB)** | `/login` (DB-free) measured `496 ms`; `/` and `/products` SSR wait ~`2.5s` on unconfigured DB timeout before rendering fallback HTML |
| **Staging Multi-User Load (`--staging-load`)** | DRP §6 / D-05 concurrency | `0` | Exit `blocked`: `QUICKCART_APPROVED_D05=true` unset | **Blocked** | Requires explicit Stage 00 `D-05` approval & staging environment |

---

## E. SECURITY AND PRIVACY (`SEC-01`..`SEC-07`, `OPS-01`..`OPS-07`)

- **Static Secret & Client Bundle Audit (`npm run security:scan`)**: **Pass** (`436` source files and `83` Next.js static client chunks scanned; `0` secret patterns, `0` leaked server imports or `autoIndex: true`).
- **Mutation & CSRF Enforcement (`npm run openapi:verify`)**: **Pass** — Every mutating API route (`POST`/`PATCH`) enforces `assertSameOriginRequest` except `API-040` (`POST /api/webhooks/stripe`), which validates raw request bytes via `Stripe-Signature`.
- **RBAC, Field Selection & PII Isolation (`tests/unit/stage17-security-privacy.test.ts`)**: **Pass** — Verified `select: false` on `User.passwordHash`, `DeliveryOtp` ciphertext/verifier fields, `AccountToken.tokenDigest`, allowlist redaction (`redactAuditSnapshot`, omitting `operationKey` and internal replay fields in `AuditEntryDto`), zero `Math.random()` in `apps/web/src` (`DEF-004` fixed), Ed25519 socket token verification, D-04 destructive retention blocks (`D04_RETENTION_POLICY_APPROVED=false`), and zero PII in `DeliveryOfferDto` (`API-052`, `new-delivery-request`).
- **Live Penetration / Dynamic Auth Matrix (`SEC-01..07` live DB)**: **Blocked** on authenticated API calls requiring `MONGODB_URI` user/session rows (unauthenticated redirects and Fail-Closed socket/domain authorization tested via unit/Socket.io suites).

---

## F. ACCESSIBILITY (`WCAG 2.2 AA` via `axe-core` + Headless Chromium)

Tested via `npm run test:e2e` (`scripts/run-e2e-qa.ts`) using `playwright-cli` (`chromium`) + `axe-core` (`tags: ['wcag2a', 'wcag2aa', 'wcag22aa']`):

- **Rendered Screens Tested (`10` viewports)**: `/` (`1440x900`, `320x640`), `/products` (`375x812`), `/cart` (`640x900`), `/login` (`1024x768`), `/register` (`375x812`), `/verify-email` (`1440x900`), `/reset-password` (`375x812`), `/staff/activate` (`1440x900`), `/forgot-password` (`375x812`).
- **Violations Detected**: **`0`** across all `10` route/viewport checks (`axeViolationCount: 0`, `hasHorizontalOverflow: false`, `consoleErrorCount: 0` excluding known disabled-HMR WebSocket chatter).
- **Visual Inspection (`docs/qa-screenshots/*.png`)**: Inspected `home-desktop.png`, `home-mobile-320.png`, `login-tablet.png`, and `verify-email-fixed.png` — clean typography, `44px` minimum tap targets, single clear primary action, bottom mobile bar on `320px`, graceful DB-unavailable fallback notices.
- **Authenticated Screens (`A06`, `A07`, `A09`, `C05`–`C12`, `M01`–`M18`, `D01`–`D07`)**: Unauthenticated redirect protection verified (`5/5` routes redirect cleanly to `/login?returnTo=...`), while interactive post-login `axe-core` checks remain **Blocked** without `MONGODB_URI`.

---

## G. RECOVERY EVIDENCE

- **Schema & Migration Readiness (`npm run db:migrate -- --plan`, `npm run db:verify`)**: **Pass** (static plan: `23` DSS collections, `104` manifest indexes, `0` models with `autoIndex: true`; live DB diff **Blocked** without `MONGODB_URI`).
- **Recovery Runbook & Additive Rollback (`npm run recovery:verify`)**: **Pass** (`additiveRollbackSafe: true`, `runbookVerified: true`, `docs/stage-16-recovery-runbook.md` updated for `DEF-005`).
- **Worker Lease Renewal & Recovery Queue**: Verified in unit tests (`worker-hardening-stage16.test.ts`, `audit-recovery-stage16.test.ts`): `withPeriodicLeaseRenewal` renews active leases, `409 LEASE_ACTIVE` prevents premature retries, `OperationJob`/`EventOutbox`/`WebhookEvent` requeues preserve `operationKey`/`providerIdempotencyKey`.
- **Backup / Restore Drill (`RPO <= 24h`, `RTO <= 4h`, `mongodump`/`mongorestore`)**: **Blocked** (`mongodump: false`, `mongorestore: false`, `liveReplicaSetConfigured: false` in container).

---

## H. DEFECT REGISTER (`TQS §39`)

| Defect ID | Severity | Summary & Location | Resolution Applied in Stage 17 | Verification & Status |
| --- | --- | --- | --- | --- |
| **DEF-001** | **High** | 5 App Router screens (`A03 /verify-email`, `A05 /reset-password`, `A08 /staff/activate`, `A07 /account/verify-phone`, `C12 /orders/[id]/chat`) still rendered `<SmokePlaceholderView>` instead of real Stage 03/13 views. | Wired `VerifyEmailView`, `ResetPasswordView`, `StaffActivateView`, `VerifyPhoneView`, and `CustomerOrderChatView` with server guards/`await searchParams`/`await params`; removed spurious `%28...%29` directories. | **Closed & Verified** (`stage17-api-contracts.test.ts`, `run-e2e-qa.ts`, `verify-email-fixed.png`) |
| **DEF-002** | **Medium** | Formatting drift against `.prettierrc.json` (`npm run format:check` exited non-zero on entry). | Normalized codebase with `npm run format`. | **Closed & Verified** (`npm run format:check` exit `0`) |
| **DEF-003** | **Low** | `SOCKET_EVENT_CONTRACT_REGISTRY` lacked explicit stage-activation & deprecation metadata for `chat-send` vs `15` active events. | Added `stage13Active`, `stage15Active`, and `deprecated?: true` metadata to `packages/contracts/src/realtime.ts`. | **Closed & Verified** (`npm run socket:verify`, `stage17-socket-registry.test.ts`) |
| **DEF-004** | **Low** | Client components/helpers used `Math.random()` as fallback ID generation (`AdminInventoryAdjustmentsView.tsx`, `AdminProductFormView.tsx`, `StaffInviteView.tsx`, `chat-helpers.ts`). | Replaced fallbacks with `crypto.getRandomValues` CSPRNG hex/UUID generation. | **Closed & Verified** (`stage17-security-privacy.test.ts` AST/source scan of `apps/web/src`) |
| **DEF-005** | **Low** | Stale ASD API IDs (`API-059`, `API-073`, `API-046/047`, `API-049`) inside `docs/stage-16-recovery-runbook.md` and `PROJECT_MEMORY.md` Stage 15 notes. | Aligned `docs/stage-16-recovery-runbook.md` and `PROJECT_MEMORY.md` to canonical OpenAPI inventory (`API-069/074..078`). | **Closed & Verified** (`docs/openapi.quickcart.v1.json` cross-check) |
| **DEF-006** | **Medium** | Missing Stage 17 QA harness scripts (`openapi:*`, `socket:verify`, `traceability:verify`, `db:verify`, `recovery:verify`, `test:coverage`, `test:e2e`, `perf:probe`) and CI Stage 17 gate integration. | Implemented scripts, TQS §02 fixtures, Stage 17 unit + live replica-set tests, and updated `.github/workflows/ci.yml`. | **Closed & Verified** (`ci.yml` + npm scripts exit `0`) |

---

## I. RELEASE DECISION & EXTERNAL SIGN-OFF BLOCKERS

**RELEASE CANDIDATE DECISION: `BLOCKED`**

All code-level Stage 17 engineering deliverables, contract parity checks (`83` APIs, `15` Socket events, `46` UI routes, `23` DSS collections), defect remediations (`DEF-001`–`DEF-006`), deterministic unit tests (`28` files / `144` tests), security bundle scans, and unauthenticated desktop/mobile Chromium + `axe-core` checks **Pass**. However, production release (`G1`–`G5`) **cannot be signed off** until the following environment and governance blockers are resolved outside this container:

1. **Live MongoDB Replica Set (`MONGODB_URI`)**: Execute `npm run db:migrate`, `npm run db:verify`, and `npm run test:integration` (including `stage17-rc-verification.test.ts` `RACE-01..06` and `IXSCAN` `explain()` verification), plus capture warm `/api/products`, `/api/health/ready`, and DB-backed storefront cold FCP metrics (`target p75 <= 2000 ms`).
2. **External Provider Sandboxes**: Configure Stripe test keys + `stripe listen` live webhook replay verification, Cloudinary upload credentials, and real email/SMS provider keys.
3. **Owner Approvals (`Stage 00 D-01..D-05`)**: Formally ratify commercial/tax rules (`D-01`, `D-02`, `taxPolicyVersion`), security/OTP policy thresholds (`D-03`), chat/log retention purge approval (`D-04`), and staging load targets (`D-05`, `QUICKCART_APPROVED_D05=true`).
4. **Operations Backup/Restore & Mobile Device QA**: Execute a real `mongodump`/`mongorestore` (`RPO <= 24h`, `RTO <= 4h`) restore drill and verify authenticated interactive flows (`C05`–`C12`, `M01`–`M18`, `D01`–`D07`) on physical iOS Safari & Android Chrome viewports.
