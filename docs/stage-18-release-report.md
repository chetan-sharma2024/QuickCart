# QuickCart Release 1.0 — Stage 18 Release Readiness & Stabilization Report

**Status**: **DEPLOYMENT PREPARATION COMPLETE (`BLOCKED — RELEASE REQUIREMENTS PENDING`)**  
**Staging Deployment**: **NOT DEPLOYED** (no external cloud accounts/clusters provisioned inside sandbox)  
**Production Deployment**: **NOT DEPLOYED** (blocked on Staging smoke, `G5` sign-off, live DB, and provider setup)  
**Post-Launch Stabilization**: **NOT STARTED**  
**Source Commit SHA**: Unavailable (`.git` repository directory is not present in this workspace snapshot)

---

## 1. Release Candidate & Architecture Summary

- **Application**: QuickCart Release 1.0 hyperlocal single-store grocery commerce platform.
- **Approved Production Split**:
  - `apps/web` (Next.js `16.5.0`, Node.js `24 LTS`) -> Vercel
  - `apps/realtime` (Socket.io + background workers, `node dist/index.js`, single always-on instance) -> Render
  - `MongoDB Atlas` Replica Set (`23` DSS collections, `104` explicit indexes, `autoIndex: false`)
- **Contract Baselines Verified Intact**:
  - `83` ASD REST endpoints (`API-001`–`API-083`, with `API-083` `/internal/broadcast` disabled via `STAGE_10_API_083_ENABLED = false`)
  - `15` active Socket.io events (`docs/socketio-registry.quickcart.v1.json`)
  - `48` Next.js App Router pages covering all `46` UXD screen IDs
  - `23` Mongoose models (`autoIndex: false`)

---

## 2. Stage 18 Code, Config & Workflow Hardening Completed

1. **Strict Environment Validation (`packages/contracts/src/env.ts`, `scripts/validate-env.ts`, `.env.example`)**:
   - Enforces `https://` and blocks loopback/wildcard URLs in `staging`/`production` for `APP_ORIGIN`, `NEXT_PUBLIC_SOCKET_URL`, `AUTH_URL`, `NEXT_PUBLIC_MAP_TILE_URL`, `SOCKET_ALLOWED_ORIGINS`, `ERROR_REPORTING_DSN`, and `OTEL_EXPORTER_OTLP_ENDPOINT`.
   - Enforces paired `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` in `staging`/`production`, blocks `sk_live_`/`rk_live_` outside `production`, blocks live Stripe keys in `production` unless `STRIPE_LIVE_MODE_APPROVED=true`, and verifies `OTP_ENCRYPTION_KEY !== OTP_HMAC_KEY` and valid Twilio `SMS_PROVIDER_KEY` format (`<accountSid>:<authToken>:<fromNumber>`) in deployed environments.
   - Added `--target=web|realtime|all` and `--env-file=<path>` options to `scripts/validate-env.ts`.
   - Updated `.env.example` with all Stage 01–18 variables (zero real secrets).
2. **Realtime Startup, Graceful Shutdown & Readiness (`apps/realtime/src/server.ts`, `payments-handler.ts`, `retention-handler.ts`)**:
   - `createRealtimeServer()` fails fast on missing `MONGODB_URI` in `preview`/`staging`/`production` while preserving local/test flexibility.
   - `GET /health/ready` immediately returns `503 NOT_READY` (`Cache-Control: no-store`) as soon as `shutdown()` / `SIGTERM` begins.
   - Live Stripe mode on both Web (`identity-context.ts`) and Realtime (`payments-handler.ts`) is strictly locked behind `ENVIRONMENT === 'production' && STRIPE_LIVE_MODE_APPROVED === true`.
3. **Browser Fallback Fix (`apps/web/src/components/providers/SocketProvider.tsx`)**:
   - Removed unconditional fallback to `http://localhost:4000` in non-local production browser environments when `NEXT_PUBLIC_SOCKET_URL` is absent.
4. **Protected Release & CI Workflows (`.github/workflows/ci.yml`, `.github/workflows/release.yml`)**:
   - Added production startup + health probe + Playwright E2E/WCAG verification in `ci.yml`.
   - Added manual `workflow_dispatch`-only `release.yml` requiring protected GitHub Environment approval (`staging` / `production`) and explicit `confirm_g5_signoff=true` for production—preventing accidental auto-deploys from ordinary branch pushes.
5. **Stage 18 Deployment & Shutdown Unit Tests (`tests/unit/stage18-deployment-readiness.test.ts`)**:
   - Added 6 tests verifying strict staging/production env validation, secret redaction, Stripe live guardrails, fail-fast missing-DB startup, and `SIGTERM` readiness `200 -> 503` transitions.

---

## 3. Verification Matrix (Measured Results)

| Check / Command | Scope & Result | Notes |
| --- | --- | --- |
| `npm run format:check` | **PASSED** | Clean Prettier formatting across all apps/packages/tests/scripts |
| `npm run env:check` | **PASSED** | Zero secret leakage |
| `npm run typecheck` | **PASSED** | `packages/*`, `apps/web`, `apps/realtime`, `tests/` |
| `npm run lint` | **PASSED** | `0` errors across all workspaces, `tests/`, `scripts/` |
| `npm run openapi:verify` | **PASSED** | `83` endpoints synced with `docs/openapi.quickcart.v1.json` |
| `npm run socket:verify` | **PASSED** | `15` active events synced with `docs/socketio-registry.quickcart.v1.json` |
| `npm run traceability:verify` | **PASSED** | `AC-01`–`12`, `BR-01`–`12`, `46` UI IDs, `23` collections verified |
| `npm run test:unit` | **PASSED** | `29` test files, `150` tests passed (including `stage18-deployment-readiness.test.ts`) |
| `npm run test:integration` | **PARTIAL (`1` passed, `15` skipped)** | `health-readiness.test.ts` (`2` non-DB tests) passed; `41` replica-set tests skipped because `MONGODB_URI` is unset |
| `npm run db:migrate -- --plan` | **PASSED (Plan)** | Lists `104` additive indexes; `liveDiffStatus: blocked_no_mongodb_uri` |
| `npm run db:verify` | **PASSED (Static) / BLOCKED (Live)** | `23` collections, `23` models, `104` indexes verified; live `--live` check requires `MONGODB_URI` |
| `npm run recovery:verify` | **PASSED (Static) / BLOCKED (Drill)** | Additive rollback & runbook verified; `mongodump`/`mongorestore` & live URI unavailable |
| `npm run build` | **PASSED** | `packages/*`, `apps/web` (Next.js `16.5.0`), `apps/realtime` (`dist/index.js`) |
| `npm run security:scan` | **PASSED** | `436` source files, `83` Next.js client chunks, `0` leaks |
| Compiled `apps/realtime/dist/index.js` check | **PASSED** | Prod fail-fast without `MONGODB_URI` exit `1`; local `live=200`, `ready=503`, `SIGTERM` clean exit `0` |
| Managed Web HTTP + `npm run test:e2e` | **PASSED** | `GET /api/health/live` `200`, `/api/health/ready` `503` (redacted); `10/10` public renders, `0` WCAG violations, `0` overflow, `0` console errors, `5/5` redirects |

---

## 4. Operational Documentation Suite

- `docs/stage-18-deployment-guide.md` — Beginner step-by-step cloud setup (GitHub, Atlas, Vercel, Render, Google OAuth, Stripe, Cloudinary, Resend, Twilio, Leaflet, migrations, admin bootstrap, staging -> production).
- `docs/stage-18-env-reference.md` — Complete variable matrix across all services & environments.
- `docs/stage-18-launch-checklists.md` — Staging Smoke, Controlled Production Smoke, Final `G5` Sign-Off Gate, Post-Launch 24h–72h & 1-Week Stabilization Plan, Incident Register template.
- `docs/stage-16-recovery-runbook.md` — Recovery playbooks (§§1–9), Stage 18 Production Rollback Playbooks (§10), and MongoDB Atlas Backup & 10-step Disaster Recovery Procedure (`RPO <= 24h`, `RTO <= 4h`, §11).
- `docs/stage-18-operational-handoff.md` — Hosting architecture, maintenance, monitoring/alerts (`DVG §14`), key rotation impact table, known limitations, and `D-01`–`D-06` + `ASD §30` Decision Register.
- `docs/stage-18-release-manifest.json` — Machine-readable release & gate summary.

---

## 5. Remaining Release Blockers (External to Workspace)

1. Provision external **GitHub**, **MongoDB Atlas** (Staging + Production replica sets + automated backups), **Vercel**, and **Render** accounts/services.
2. Provision and verify real sandbox/staging accounts for **Stripe** (Test Mode), **Cloudinary**, **Resend**, **Twilio**, and optional **Google OAuth** / commercial Map Tiles.
3. Run live migrations (`db:migrate -- --apply`), `db:verify -- --live`, `admin:bootstrap`, Staging integration/smoke tests, and Staging Atlas backup/restore drill (`RTO <= 4h`).
4. Execute physical mobile device browser verification (`375px`+ iOS/Android) on Staging.
5. Obtain owner sign-offs for `D-01`, `D-02` (keep `STRIPE_LIVE_MODE_APPROVED=false` unless approved), `D-03`, `D-04`, `D-05`, and Gate `G5` before enabling customer-facing Production.
