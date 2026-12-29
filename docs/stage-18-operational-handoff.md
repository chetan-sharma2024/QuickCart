# QuickCart Release 1.0 — Operational Handoff, Maintenance, Key Rotation & Decision Register (Stage 18)

This document transfers ownership of **QuickCart Release 1.0** from initial development to ongoing operations.

---

## 1. System Architecture & Hosting Responsibilities

| Component | Repository Path | Hosted Service | Runtime & Scaling Constraint | Responsibilities |
| --- | --- | --- | --- | --- |
| **Web & API** | `apps/web` | Vercel | Next.js `16.5.0`, Node.js `24 LTS` (`.nvmrc`), serverless/Node routes (`runtime = 'nodejs'`) | All UI pages (`48` Next routes / `46` UXD IDs), `83` REST APIs (`API-001`–`API-082`; `API-083` disabled), Auth.js v5 session cookies, Stripe checkout & webhook ingress |
| **Realtime & Workers** | `apps/realtime` | Render | Persistent single Node.js `24 LTS` process (`node dist/index.js`); **do not scale >1 instance** | Socket.io broker (`/socket.io`, `15` active events), GPS tracking stream, chat relay, and durable leased workers (`EventOutbox`, `ReservationExpiry`, `OfferExpiry`, `WebhookInbox`, `OperationJob`) |
| **Database** | `packages/persistence` | MongoDB Atlas | Replica Set (`M10+` recommended for prod) with Cloud Backup (`RPO <= 24h`) | `23` Mongoose collections (`autoIndex: false`), multi-document ACID transactions (`withTransaction`), explicit migrations |
| **External Providers** | `packages/integrations` | Stripe, Cloudinary, Resend, Twilio, Google OAuth, Map Tiles | HTTPS APIs called server-side (except client map tiles) | Payments/refunds (`stripe@23.2.0`), image uploads/cleanup, transactional email/SMS OTP, optional Google Sign-In, Leaflet raster tiles |

---

## 2. Deployment & Build Configurations

- **Node.js Pin**: `.nvmrc` = `24`; `package.json` `engines.node = ">=24.0.0 <25.0.0"`.
- **Clean Install Command**: `npm ci`
- **Web Build (Vercel)**: `npm run build:packages && npm run build --workspace=apps/web` (Output: `apps/web/.next`)
- **Realtime Build & Start (Render)**:
  - Build: `npm ci && npm run build:packages && npm run build --workspace=apps/realtime`
  - Start: `npm run start --workspace=apps/realtime`
  - Health Check Path: `/health/ready`
- **Release Gate Workflow**: `.github/workflows/release.yml` requires explicit `workflow_dispatch` + GitHub `production` environment manual approval and `confirm_g5_signoff=true`. Ordinary branch pushes never auto-deploy production.

---

## 3. Normal Maintenance & Migration Procedure

1. Never enable Mongoose `autoIndex: true` or run `db:seed:dev` in staging/production (`seed.ts` blocks non-local/non-test environments).
2. For any schema/index update, always run in order:
   - `npm run env:check -- --target=all --strict-db`
   - `npm run db:migrate -- --plan`
   - `npm run db:migrate -- --apply`
   - `npm run db:verify -- --live`
3. Deploy `apps/realtime` (Render) first, wait for `GET /health/ready` = `200`, then deploy `apps/web` (Vercel) so client reconnects never hit an outdated Socket.io protocol.

---

## 4. Monitoring & DVG §14 Alert Reference

- **External Uptime Monitors (Recommended)**:
  - Poll `GET https://<web-domain>/api/health/live` every `60s`
  - Poll `GET https://<web-domain>/api/health/ready` every `60s`
  - Poll `GET https://<realtime-domain>/health/ready` every `60s`
- **Structured Observability & Optional Telemetry**:
  - Web (`apps/web`) and Realtime (`apps/realtime`) emit secret-redacted JSON logs tagged with `correlationId` (`X-Correlation-Id`).
  - Optional `ERROR_REPORTING_DSN` and `OTEL_EXPORTER_OTLP_ENDPOINT` env variables are validated (HTTPS required in staging/production) when an operator connects Sentry / an OpenTelemetry collector.
- **DVG §14 Built-in Alert Conditions (`evaluateOperationalAlerts`)**:
  - `READINESS_DEGRADED` (`dbReadinessFailuresTotal > 0`)
  - `HIGH_5XX_RATE` (`>= 5%` over `>= 20` requests)
  - `DEAD_LETTER_BACKLOG` (any `DeadLetter` job/outbox/webhook)
  - `STUCK_PROCESSING_LEASE` (expired `Processing` lease)
  - `UNMATCHED_PAYMENT_DETECTED` (paid attempt mismatch)
  - `FAILED_REFUND_DETECTED` (`RefundFailed` state)
  - `FAILED_DELIVERY_CUSTODY_UNRESOLVED` (`DeliveryFailed` holding custody)

---

## 5. Secret Rotation Guide & Operational Impact

| Secret Key | Rotation Strategy | Zero-Downtime? | Operational Impact During Rotation |
| --- | --- | --- | --- |
| `OTP_ENCRYPTION_KEY` & `OTP_HMAC_KEY` | Move current key + ID into `OTP_PREVIOUS_*` slots, deploy new key + new ID (`enc-v2`/`hmac-v2`) to **both** Web and Realtime, wait >= 2 hours after all active `OutForDelivery` trips finish, then clear `OTP_PREVIOUS_*`. | **Yes (Dual-Key)** | Active in-flight delivery OTPs continue decrypting/verifying smoothly using stored `encryptionKeyId`/`verifierKeyId`. |
| `AUTH_SECRET` | Generate new `>=32`-char hex key -> update Vercel `AUTH_SECRET` -> redeploy `apps/web`. | Active sessions invalidated | Signed-in users receive `401` and must sign in again; active cart in `localStorage` is preserved. |
| `SOCKET_TOKEN_SIGNING_KEY` / `SOCKET_TOKEN_VERIFY_KEY` | Generate new Ed25519 pair (or shared secret) -> update Web & Realtime during brief maintenance window. | Brief reconnect | In-flight socket handshakes fail cleanly for seconds until both services restart; clients auto-fetch fresh socket tokens via `API-012`. |
| `ACCOUNT_TOKEN_HMAC_KEY` | Update simultaneously on Web and Realtime. | Minimal | Previously emailed unconsumed verification/password-reset/invite links become invalid; users request fresh links via `API-003` / `forgot-password` / `API-016`. |
| `ACCOUNT_MESSAGE_ENCRYPTION_KEY` | Drain pending `AccountMessage` jobs first (`DeadLetter`/`Retry`/`Pending` = 0 in `/admin/recovery`), then update simultaneously on Web and Realtime. | Drain first | Any queued `AccountMessage` encrypted with old key will fail decryption until resent/retried. |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Use Stripe Key Rolling window (keep overlapping old/new webhook secrets briefly if supported by Stripe), update Vercel & Render, then expire old key. | **Yes (with Stripe overlap)** | Zero lost webhooks because `WebhookEvent` retries dead-letter/failed deliveries idempotently. |
| `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Create secondary key in Cloudinary -> deploy to Vercel & Render -> verify upload/cleanup -> delete old key in Cloudinary. | **Yes** | None when overlapping secondary key is used first. |
| `EMAIL_PROVIDER_KEY` / `SMS_PROVIDER_KEY` | Create new Resend key / Twilio auth token -> deploy to Web & Realtime -> revoke old credential. | **Yes** | Brief window handled by `OperationJob` retries. |
| `MONGODB_URI` | Create new Atlas DB user -> update Web & Realtime env + redeploy -> verify `/health/ready` -> delete old Atlas DB user. | **Yes** | None if new user exists before old user is dropped. |

---

## 6. Escalation & Recovery Quick Links

- **Recovery Workbench**: `/admin/recovery` (`M18`) — inspect/retry failed `OperationJob`, `EventOutbox`, `WebhookEvent`, and jump to `M12` payments, `M13` refunds, `M03` orders, `M11` failed custody.
- **Audit Log Explorer**: `/admin/audit` (`M17`) — filter by correlation/entity/action/actor/date.
- **Full Failure & DR Playbooks**: `docs/stage-16-recovery-runbook.md` (Sections 1–11).

---

## 7. Known Release 1.0 Scope Boundaries & Operational Limits

1. `apps/realtime` hosts in-memory Socket.io room state (`user:*`, `assignment:*`, `tracking:*`, `role:delivery_partners`) and worker intervals; do **not** run multiple horizontal `apps/realtime` replicas in Release 1.0 without an external Redis/Socket.io adapter (out of Release 1.0 scope).
2. Client cart lives strictly in Redux + namespaced `localStorage` (`C04`); no server-side persistent cart exists across devices before order placement.
3. Courier earnings (`API-069`, `API-078`) are accounting ledgers only; bank settlements are handled outside the application.
4. `API-083` (`POST /internal/broadcast`) remains intentionally disabled (`STAGE_10_API_083_ENABLED = false`).
5. No live commercial tax rates are hard-coded (`taxMinor = 0`); owner approval of tax policy (`D-02`) is required before enabling `STRIPE_LIVE_MODE_APPROVED=true`.

---

## 8. Stage 00 (`D-01`–`D-06`) & ASD §30 Decision Register

| Decision ID | Scope / Topic | Owner | Status | Current Enforcement in Codebase |
| --- | --- | --- | --- | --- |
| **D-01 / BR-01–03, BR-09** | Currency (`INR`), timezone (`Asia/Kolkata`), 5 km radius, Rs 100 min, Rs 30 fee, free >= Rs 500, Rs 40 courier payout | Product Owner | **Pending Owner Sign-Off** (runtime editable in `M16`) | Configurable via `StoreSettings` (`M16 /admin/settings`); currency locks automatically on first order |
| **D-02 / BR-04–05, BR-11** | Live Stripe merchant eligibility, GST/tax rate policy, 30-min reservation/COD windows | Product Owner / Legal | **Pending Approval (Live Payments Blocked)** | `taxMinor = 0`; `STRIPE_LIVE_MODE_APPROVED=false` enforces Stripe Test Mode (`livemode === false`) across Web & Realtime |
| **D-03 / BR-08** | Email (Resend) & SMS (Twilio) credentials, OTP TTL/attempts/lockouts, bcrypt/session lifetimes | Product Owner | **Configured in Code / Provider Funding Pending** | Fail-closed dual-key AES-256-GCM + HMAC OTP service; Resend/Twilio keys configured per deployment env |
| **D-04 / BR-07, BR-12** | Audit, financial, chat, and GPS privacy/retention policy (`90`-day chat cutoff, TTL sweeps) | Product Owner / Legal | **Pending Owner Sign-Off** | `RETENTION_CLEANUP_ENABLED=false`, `D04_RETENTION_POLICY_APPROVED=false`, TTL indexes disabled; protected collections throw `RETENTION_POLICY_UNAPPROVED` |
| **D-05 / BR-06, BR-10** | Cart line/qty caps (`50`/`99`), 5-min offer expiry, hosting architecture, `RPO <= 24h` / `RTO <= 4h` backups | Product Owner / Tech Lead | **Hosting Selected / Atlas Backup Drill Pending** | Limits enforced in contracts/domain; deployment runbooks & DR drill documented; live Atlas restore awaits Staging cluster |
| **D-06** | Future features (multi-store, saved addresses, coupons, ratings, AI, native apps, payouts) | Product Owner | **Deferred / Out of R1.0 Scope** | Intentionally excluded (`N/A` in Release 1.0) |
| **ASD §30 (1–4)** | Generic idempotency replay schema (`operationKey` + `requestHash` inside `AuditLog`/`Order`/`PaymentAttempt`), exact constants, raster media upload, zero `/v1` prefix, `API-006`/`API-040` envelope exceptions | Architecture / Tech Lead | **Resolved in Implementation** | Implemented across Stages 02–17 without adding a 24th MongoDB collection (`23/23` DSS collections intact) |
