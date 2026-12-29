# QuickCart Release 1.0 — Staging Smoke, Controlled Production Launch & Stabilization Checklists (Stage 18)

Use these step-by-step checklists during Staging verification, Production launch day (`G5`), and the first 7 days after release.

---

## 1. Staging Verification Checklist (Run Before Production Promotion)

All items must be verified and checked off on **Staging** before requesting `G5` approval:

- [ ] **Environment & Startup Contracts**: `npm run env:check -- --target=all --strict-db` exits `0` against Staging config; zero secrets in logs or browser bundles.
- [ ] **Health Probes**:
  - `GET https://<staging-web>/api/health/live` -> `200 { success: true, data: { status: "ok" } }`
  - `GET https://<staging-web>/api/health/ready` -> `200 { success: true, data: { status: "ready" } }`
  - `GET https://<staging-realtime>/health/live` -> `200 ok`
  - `GET https://<staging-realtime>/health/ready` -> `200 ready`
- [ ] **Migrations & Verification**: `npm run db:migrate -- --plan`, `npm run db:migrate -- --apply` (run twice to prove idempotency), and `npm run db:verify -- --live` all exit `0` against Staging Atlas cluster (`23` collections, zero `COLLSCAN` on explain checks).
- [ ] **Admin Bootstrap & Store Setup (`M16 /admin/settings`)**: First admin created via `npm run admin:bootstrap`; Store Settings configured with valid coordinates, timezone, operating hours, radius, fees, and `INR` currency; Storefront `/` loads with store status banner and catalog.
- [ ] **Identity & Verification (`A01`–`A08`, `M14`–`M15`, `D07`)**:
  - Customer registration (`A02`), real email verification (`A03` via Resend), and real phone SMS OTP verification (`A07` via Twilio) complete end-to-end.
  - Password reset (`A04`–`A05`) invalidates prior sessions cleanly.
  - Optional Google OAuth sign-in & link/unlink tested (`A01`/`A06`).
  - Admin invites a delivery partner (`M15`); delivery partner activates (`A08`), verifies phone (`D07`), and logs into `/delivery`.
- [ ] **Media & Catalog (`M04`–`M09`, `C01`–`C03`)**: Admin creates category and product with Cloudinary image upload; public catalog displays item and quantity controls persist in `/cart`.
- [ ] **COD Order Lifecycle (`C05`–`C12`, `M02`–`M11`, `D01`–`D06`)**:
  - Customer adds items -> Checkout Quote (`API-033`) verifies serviceability & `0` tax -> Places COD order (`API-034`, stock reserved).
  - Admin confirms (`Pending -> Confirmed`, stock committed), prepares (`Confirmed -> Preparing`), marks ready (`ReadyForPickup`), and dispatches (`API-046`).
  - Courier claims offer (`API-054`), sees live socket banner connected (`Socket.io`), picks up (`API-056`), and starts trip (`API-057`, `OutForDelivery`).
  - Real-time GPS tracking updates on customer `C11 /orders/[id]/tracking` map; assignment chat (`C12` <-> `D03`) exchanges messages and read receipts in real time.
  - Customer reveals 6-digit OTP (`API-061`); courier verifies OTP + COD cash collected (`API-059`) -> `Delivered`; courier earnings reflect payout in `D06` and admin `M01` KPIs update.
- [ ] **Stripe Test Mode Order, Webhook & Cancellation Refund (`C07`–`C08`, `M12`–`M13`)**:
  - Customer places Stripe order (`4242...` test card on Stripe Checkout).
  - Stripe delivers real webhook to `https://<staging-web>/api/webhooks/stripe` -> order confirms (`Paid`), stock commits, and `/admin/payments` records settled attempt.
  - Admin or customer cancels a pre-pickup paid order -> stock returns and full refund queues/settles (`Refunded`) via `RefundSubmit` worker.
- [ ] **Recovery & Audit (`M17`–`M18`)**: `/admin/audit` shows sanitized audit entries (no plaintext OTP, passwords, or Stripe secrets); `/admin/recovery` displays retryable/diagnostic queues cleanly.
- [ ] **Real-Device Mobile & Security Check**: Verified on real iOS/Android mobile browsers (`375px`+), no horizontal overflow, secure cookies set over HTTPS, and zero console/mixed-content errors.

---

## 2. Controlled Production Smoke Checklist (Launch Day Minimal Safe Transactions)

Execute **immediately after Production deploy** with a dedicated test store/product or minimal controlled INR 100 test order (refund/cancel immediately after verifying or mark test store closed until ready for customers):

1. Verify `GET https://<prod-web>/api/health/live` -> `200`, `GET https://<prod-web>/api/health/ready` -> `200`.
2. Verify `GET https://<prod-realtime>/health/live` -> `200`, `GET https://<prod-realtime>/health/ready` -> `200`.
3. Verify `npm run db:verify -- --live` passes against `quickcart_prod` (`23` collections, replica-set primary confirmed).
4. Sign in as Production Admin (`npm run admin:bootstrap` account), inspect `/admin/settings` (`M16`), confirm `STRIPE_LIVE_MODE_APPROVED=false` (Test Mode only unless D-02 signed off), verify security cookie flags (`__Secure-authjs.session-token`, `HttpOnly`, `Secure`).
5. Load public `/` (`C01`), `/products` (`C02`), `/login` (`A01`) in clean incognito browser; confirm zero console errors, zero `localhost:4000` socket attempts, and clean HTTPS Socket.io handshake after sign-in.
6. Upload one test product via Cloudinary, confirm thumbnail renders, and verify catalog visibility.
7. Execute one controlled end-to-end verification order + cancellation/refund check (in Test Mode) and confirm webhook `200` + audit log entry + alert baseline clean (`DEAD_LETTER_BACKLOG` = 0).
8. Record launch status, time, operator, and health check results in `docs/stage-18-release-manifest.json` / operational log.

---

## 3. Final Pre-Launch Sign-Off Gate (`G5` — Launch Readiness)

Production open to real customers is **BLOCKED** until every item below is signed by Product Owner & Technical Lead:

| Gate ID | Requirement | Owner | Status |
| --- | --- | --- | --- |
| **G5-01** | Production MongoDB Atlas replica set running with automated backup snapshots (`RPO <= 24h`) | Technical Lead | Pending |
| **G5-02** | Production `apps/web` (Vercel) & `apps/realtime` (Render always-on single instance) healthy (`200 /ready`) | Technical Lead | Pending |
| **G5-03** | All Staging Smoke items verified with zero unresolved Sev-1/Sev-2 defects | QA / Technical Lead | Pending |
| **G5-04** | Staging Atlas `mongodump` / snapshot restore drill executed and documented (`RTO <= 4h`) | Technical Lead | Pending |
| **G5-05** | `D-01` Commercial defaults (INR, timezone, radius, minimums, fees, courier payout) approved in `/admin/settings` | Product Owner | Pending |
| **G5-06** | `D-02` Tax/GST & Merchant/Live Stripe compliance signed off (or explicit decision to stay COD/Sandbox only) | Product Owner / Legal | Pending |
| **G5-07** | `D-03` Auth & OTP SMS/Email verification providers active and funded (Resend/Twilio) | Product Owner | Pending |
| **G5-08** | `D-04` Privacy/legal retention & tracking policy sign-off documented (`RETENTION_CLEANUP_ENABLED` policy confirmed) | Product Owner / Legal | Pending |
| **G5-09** | Error reporting & uptime monitors active with on-call alert destinations verified | Technical Lead | Pending |

---

## 4. Post-Launch Monitoring & First-Week Stabilization Plan

### Phase A — First 24 Hours (Hypercare)
- **Check every 2 hours**:
  - External uptime monitor status for `/api/health/live`, `/api/health/ready`, and Render `/health/ready`.
  - Render CPU/memory stability & clean worker logs (`EventOutbox`, `ReservationExpiry`, `OfferExpiry`, `WebhookInbox`).
  - `/admin/recovery` (`M18`) for any `DeadLetter` items, `PaymentAttempt` mismatches, `RefundFailed` obligations, overdue `InventoryReservation`s, or `DeliveryFailed` custody holds.
  - Stripe Dashboard Webhooks -> verify `100%` 2xx delivery rate on `/api/webhooks/stripe`.
  - Auth & SMS delivery success rates in Resend and Twilio dashboards.

### Phase B — Hours 24 to 72
- Review `/admin/audit` (`M17`) daily for unusual admin actions, inventory adjustments, or repeated `OTP_COOLDOWN` lockouts.
- Check MongoDB Atlas slow-query profiler (confirm zero `COLLSCAN` alerts on production indexes).
- Review courier tracking & chat responsiveness feedback from initial deliveries.

### Phase C — Days 4 to 7 (Stabilization Close-Out)
- Conduct Day-7 stabilization review: summarize order volume, payment settlement accuracy, Socket.io disconnect/reconnect rates, and any Sev-1–Sev-3 incidents.
- Only close stabilization once 72+ continuous hours pass with zero Sev-1/Sev-2 incidents, zero unresolved payment mismatches, and verified backup health.

---

## 5. Production Incident Register Template

| Incident ID | Detected At (UTC) | Severity (`Sev-1..4`) | Component | Correlation ID | Summary & Customer Impact | Containment / Mitigation | Root Cause & Permanent Fix | Closed At (UTC) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *(Example)* `INC-001` | `YYYY-MM-DDTHH:MM:SSZ` | `Sev-2` | `apps/realtime` | `req-...` | Example template row (no live incidents recorded yet) | Restarted Render worker | N/A | `YYYY-MM-DDTHH:MM:SSZ` |
