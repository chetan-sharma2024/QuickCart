# QuickCart Release 1.0 — Stage 17 Requirement Traceability Matrix (RTM)

**Document Version**: Stage 17 RC Verification (`2026-12-15`, synced in Stage 19 audit `2026-12-16` for canonical UXD v1.0 mapping `F-001`)  
**Authoritative Inputs**: `PRD v1.1`, `TAD v1.1`, `DSS v1.1`, `ASD v1.0`, `UXD v1.0`, `DRP v1.0`, `TQS v1.0`, `DVG v1.0`, `docs/stage-00-scope-and-decisions.md`  
**Artifact Companion Contracts**: `docs/openapi.quickcart.v1.json` (`OpenAPI 3.1.0`, `83` endpoints `API-001`..`API-083`), `docs/socketio-registry.quickcart.v1.json` (`15` active Socket.io events)

---

## 1. Execution Status Legend

| Status | Meaning in This Environment |
| --- | --- |
| **Pass** | Verified automatically after final Stage 17 code edits via deterministic unit tests (`28` files / `144` tests), Socket.io loopback tests, OpenAPI/Socket parity checks, ESLint/TypeScript/build/security scans, static DB checks, or headless Chromium + `axe-core` E2E probes. |
| **Blocked** | Requires external runtime infrastructure unavailable inside the sandbox container (`MONGODB_URI` replica set, `stripe listen` test mode credentials, Cloudinary sandbox keys, `mongodump`/`mongorestore`, physical mobile devices, or `D-01`..`D-05` staging load approval). |
| **Not Run** | Deferred post-MongoDB/staging drill or out-of-scope (`API-083` disabled by architecture decision). |

---

## 2. PRD Acceptance Criteria (`AC-01`..`AC-12`) & Decision Gates (`D-01`..`D-06`)

| ID | Requirement / Acceptance Criterion | Domain & API / Socket / UI Scope | TQS Test IDs | Stage 17 Verification Status | Evidence / Blocker |
| --- | --- | --- | --- | --- | --- |
| **AC-01** | Public catalog browse & local Redux/`localStorage` cart (`taxMinor = 0`, unit-only whole quantities) | `API-019..022`, `C01..C04`, `cart-slice` | `TC-001..005`, `TC-020..022` | **Pass** (Logic & Unauth UI) / **Blocked** (Live DB Catalog) | `cart-stage06.test.ts` + `run-e2e-qa.ts` pass; live catalog query blocked without `MONGODB_URI` |
| **AC-02** | Customer sign-up, email verification, password reset, phone OTP, Google linking, RBAC & staff invite activation | `API-001..011`, `API-013..017`, `A01..A08`, `M14..M15` | `TC-006..019`, `SEC-01..02` | **Pass** (Logic & Unauth UI) / **Blocked** (Live DB Auth) | `identity-stage03.test.ts` + `stage17-api-contracts.test.ts` (`DEF-001` fixed); DB auth flow blocked without `MONGODB_URI` |
| **AC-03** | Admin store configuration (`StoreSettings`), Haversine serviceability radius, schedule & stock reservation checkout quote | `API-022`, `API-079..080`, `API-033`, `M16`/`A06`/`C05` | `TC-023..032`, `BR-01..04` | **Pass** (Pure Rules) / **Blocked** (Live DB Checkout) | `store-settings-stage04.test.ts` + `stage17-business-rules.test.ts` pass; DB tx tests blocked without `MONGODB_URI` |
| **AC-04** | Authoritative checkout order placement (`Pending -> Confirmed`), sorted atomic stock reservation, COD & Stripe Checkout | `API-033..039`, `C05..C10`, `orders`, `inventoryreservations`, `paymentattempts` | `TC-033..039`, `RACE-01..02` | **Pass** (Domain & Stripe Adapter) / **Blocked** (Live Replica Set & Stripe Webhook CLI) | `checkout-stage07.test.ts`, `payments-stage08.test.ts`; live `RACE-01`/`02` in `stage17-rc-verification.test.ts` blocked without `MONGODB_URI` |
| **AC-05** | Idempotent Stripe webhooks (`API-040`), duplicate/late full refunds, admin payment reconciliation & refund retry | `API-040`, `API-070..073`, `M12`, `M13`, `refunds`, `webhookevents` | `TC-040`, `TC-070..073`, `RACE-06` | **Pass** (Unit Adapter & Contracts) / **Blocked** (Live Replica Set & Stripe Sandbox) | `payments-stage08.test.ts` + OpenAPI `API-040` schema parity pass; live DB + `stripe listen` blocked |
| **AC-06** | Admin order fulfillment (`confirm`, `prepare`, `ready`), customer/admin cancellation (`Custody` guards, stock return/release) | `API-037`, `API-041..045`, `API-048`, `M02..M03`, `C09..C10` | `TC-041..048`, `RACE-04..05` | **Pass** (Domain & Transitions) / **Blocked** (Live DB Tx) | `order-operations-stage09.test.ts` + `stage17-business-rules.test.ts` pass; DB tx blocked |
| **AC-07** | Real-time courier dispatch offers (non-PII `DeliveryOfferDto`), atomic single-winner claim, pre-pickup revoke & expiry worker | `API-046..047`, `API-050..055`, `new-delivery-request`, `assignment-taken`, `assignment-revoked` | `TC-046..055`, `RACE-03`, `DSP-01..04` | **Pass** (Domain & Socket Loopback) / **Blocked** (Live DB Tx) | `dispatch-stage11.test.ts` + `stage17-socket-registry.test.ts` pass; DB tx blocked |
| **AC-08** | Courier pickup, trip start, GPS validation/throttling (`streamEpoch`, `accuracyMeters`), stale sweep, failure custody & resolution | `API-049`, `API-056..058`, `API-060`, `driver-location-update`, `courier-location-updated`, `tracking-stale` | `TC-049`, `TC-056..058`, `TC-060`, `SOCK-05..07`, `DSP-05..06` | **Pass** (Domain & Socket Loopback) / **Blocked** (Live DB & Multi-Browser GPS) | `stage12-tracking-custody.test.ts` + `realtime-socket-stage12.test.ts` pass |
| **AC-09** | Session-scoped Socket.io auth (`API-012`), origin enforcement, room isolation, idle eviction & reconnect snapshot convergence | `API-012`, `API-083` (disabled), `heartbeat`, `join-order-room`, `subscribe-tracking`, `access-revoked` | `SOCK-01..04`, `SOCK-08`, `SEC-04` | **Pass** (Real Loopback Socket Transport) / **Blocked** (Live DB Session Sweeps) | `realtime-stage10.test.ts` + `realtime-socket-stage10.test.ts` pass |
| **AC-10** | Assignment-scoped persistent real-time chat, append-only messages, rate limits, immediate courier eviction & customer history | `API-063..065`, `send-chat-message`, `receive-chat-message`, `chat-read-updated`, `C12`, `D03` | `TC-063..065`, `SEC-05..06` | **Pass** (Unit & Socket Loopback) / **Blocked** (Live DB Chat Persistence) | `chat-stage13.test.ts` + `realtime-socket-stage13.test.ts` + `C12` unauth redirect verified |
| **AC-11** | Customer-only 6-digit AES-GCM+HMAC Delivery OTP (`API-061..062`), courier verification (`API-059`), COD exact match & atomic settlement | `API-059`, `API-061..062`, `C11`, `D04`, `deliveryotps` | `TC-059`, `TC-061..062`, `OTP-01..06`, `SEC-03` | **Pass** (Crypto, Policy & Unit Flows) / **Blocked** (Live DB Atomic Settlement) | `stage14-otp-delivery.test.ts` + `stage17-business-rules.test.ts` + `stage17-security-privacy.test.ts` pass |
| **AC-12** | Deduplicated persistent in-app notifications (`API-066..068`), timezone reports (`API-069`, `077`, `078`), audit/recovery & worker hardening (`API-074..076`) | `API-066..069`, `API-074..078`, `A09`, `M01`, `M17..M18`, `D06` | `TC-066..076`, `OPS-01..07` | **Pass** (Unit & Socket Loopback) / **Blocked** (Live DB Aggregations & Backup/Restore) | `notifications-stage15.test.ts`, `reporting-stage15.test.ts`, `audit-recovery-stage16.test.ts`, `worker-hardening-stage16.test.ts` pass |

### Deferred Commercial & Governance Decisions (`D-01`..`D-06`) & Business Rules (`BR-01`..`BR-12`)

| Rule / Decision | Description | Enforcement Module | Status |
| --- | --- | --- | --- |
| **BR-01 / D-01** | Currency & timezone baseline (`INR`, `Asia/Kolkata`, DST-safe calendar bounds) | `store-settings/rules.ts`, `reporting/date-range.ts` | **Pass** (Configurable; D-01 owner approval pending) |
| **BR-02 / D-01** | Haversine delivery radius (proposed `5000m`), fee, free threshold, min subtotal, flat payout snapshot | `store-settings/rules.ts`, `checkout/rules.ts` | **Pass** (`stage17-business-rules.test.ts`) |
| **BR-03 / D-01** | IST store weekly business schedule evaluation (`isStoreOpenNow`) | `store-settings/rules.ts` | **Pass** (`stage17-business-rules.test.ts`) |
| **BR-04 / D-02** | Read-only HMAC checkout quote, zero assumed tax (`taxMinor = 0`), merchant/payment method gating | `checkout/rules.ts`, `checkout/service.ts` | **Pass** (`stage17-business-rules.test.ts`) |
| **BR-05 / D-02** | Reservation expiry (`30m` baseline) & atomic full-refund obligations (`Cancellation` / `ExcessPayment` / `LatePayment` / `FailedDelivery`) | `checkout/service.ts`, `payments/service.ts` | **Pass** (Unit); **Blocked** (Live DB) |
| **BR-06 / D-05** | Bounded cart line/unit caps (`50` lines, `99` units), bounded open offer expiry (`5m` baseline) | `packages/contracts/src/cart.ts`, `offer-expiry-handler.ts` | **Pass** (`cart-stage06.test.ts`, `dispatch-stage11.test.ts`) |
| **BR-07 / D-04** | Foreground GPS validation (`accuracyMeters`, `streamEpoch`, age, rate limit, stale sweep `30s`) | `dispatch/tracking-rules.ts` | **Pass** (`stage12-tracking-custody.test.ts`, `stage17-socket-registry.test.ts`) |
| **BR-08 / D-03** | OTP policy (`6` digits, `5` attempts/code, `15` lifetime, `3` regens, cooldowns, bcrypt cost, token TTL) | `dispatch/otp-rules.ts`, `dispatch/otp-crypto.ts` | **Pass** (`stage14-otp-delivery.test.ts`, `stage17-business-rules.test.ts`) |
| **BR-09 / D-01** | Courier eligibility (`Active`, phone-verified, `isAvailable`, `activeOrderId === null`, fresh heartbeat) | `dispatch/rules.ts` | **Pass** (`dispatch-stage11.test.ts`, `stage17-business-rules.test.ts`) |
| **BR-10 / D-05** | Cancellation guards & hosting/RPO/RTO operational capacity targets | `orders/rules.ts`, `verify-recovery-readiness.ts` | **Pass** (Rules) / **Blocked** (D-05 staging load & Atlas backup drill) |
| **BR-11 / D-02** | Exact-match COD settlement & failed-delivery custody (`Retry` replacement stock vs `Cancel` disposition) | `dispatch/otp-rules.ts`, `dispatch/rules.ts` | **Pass** (`stage17-business-rules.test.ts`) |
| **BR-12 / D-04** | Chat `90`-day retention cutoff, non-destructive purge gate (`D04_RETENTION_POLICY_APPROVED`), redacted audit/logs | `chat/rules.ts`, `audit-recovery/retention.ts`, `redaction.ts` | **Pass** (`stage17-security-privacy.test.ts`) |

---

## 3. Authoritative API Contract Inventory (`API-001`..`API-083`)

Every contract below is generated into `docs/openapi.quickcart.v1.json` (`OpenAPI 3.1.0`) and bidirectional parity is enforced by `npm run openapi:verify` and `tests/unit/stage17-api-contracts.test.ts`.

| API ID | Method & Path | Stage | Auth Scope | Route Handler File | Contract / Unit Check | Live DB Flow |
| --- | --- | --- | --- | --- | --- | --- |
| `API-001` | `POST /api/auth/register` | 3 | `public` | `apps/web/src/app/api/auth/register/route.ts` | **Pass** | **Blocked** |
| `API-002` | `POST /api/auth/verify-email` | 3 | `public` | `apps/web/src/app/api/auth/verify-email/route.ts` | **Pass** | **Blocked** |
| `API-003` | `POST /api/auth/resend-verification` | 3 | `public` | `apps/web/src/app/api/auth/resend-verification/route.ts` | **Pass** | **Blocked** |
| `API-004` | `POST /api/auth/forgot-password` | 3 | `public` | `apps/web/src/app/api/auth/forgot-password/route.ts` | **Pass** | **Blocked** |
| `API-005` | `POST /api/auth/reset-password` | 3 | `public` | `apps/web/src/app/api/auth/reset-password/route.ts` | **Pass** | **Blocked** |
| `API-006` | `GET /api/auth/{nextauth}` & `POST` | 3 | `public` | `apps/web/src/app/api/auth/[...nextauth]/route.ts` | **Pass** | **Blocked** |
| `API-007` | `GET /api/users/me` | 3 | `authenticated` | `apps/web/src/app/api/users/me/route.ts` | **Pass** | **Blocked** |
| `API-008` | `PATCH /api/users/me` | 3 | `authenticated` | `apps/web/src/app/api/users/me/route.ts` | **Pass** | **Blocked** |
| `API-009` | `POST /api/users/me/phone-code` | 3 | `authenticated` | `apps/web/src/app/api/users/me/phone-code/route.ts` | **Pass** | **Blocked** |
| `API-010` | `POST /api/users/me/verify-phone` | 3 | `authenticated` | `apps/web/src/app/api/users/me/verify-phone/route.ts` | **Pass** | **Blocked** |
| `API-011` | `POST /api/auth/staff/activate` | 3 | `public` | `apps/web/src/app/api/auth/staff/activate/route.ts` | **Pass** | **Blocked** |
| `API-012` | `POST /api/auth/socket-token` | 10 | `authenticated` | `apps/web/src/app/api/auth/socket-token/route.ts` | **Pass** | **Blocked** |
| `API-013` | `GET /api/admin/users` | 3 | `role:admin` | `apps/web/src/app/api/admin/users/route.ts` | **Pass** | **Blocked** |
| `API-014` | `GET /api/admin/users/{id}` | 3 | `role:admin` | `apps/web/src/app/api/admin/users/[id]/route.ts` | **Pass** | **Blocked** |
| `API-015` | `POST /api/admin/staff/invite` | 3 | `role:admin` | `apps/web/src/app/api/admin/staff/invite/route.ts` | **Pass** | **Blocked** |
| `API-016` | `POST /api/admin/staff/{id}/resend-invite` | 3 | `role:admin` | `apps/web/src/app/api/admin/staff/[id]/resend-invite/route.ts` | **Pass** | **Blocked** |
| `API-017` | `PATCH /api/admin/users/{id}/status` | 3 | `role:admin` | `apps/web/src/app/api/admin/users/[id]/status/route.ts` | **Pass** | **Blocked** |
| `API-018` | `POST /api/media/upload` | 5 | `authenticated` | `apps/web/src/app/api/media/upload/route.ts` | **Pass** | **Blocked** |
| `API-019` | `GET /api/categories` | 5 | `public` | `apps/web/src/app/api/categories/route.ts` | **Pass** | **Blocked** |
| `API-020` | `GET /api/products` | 5 | `public` | `apps/web/src/app/api/products/route.ts` | **Pass** (`503` probed without DB) | **Blocked** |
| `API-021` | `GET /api/products/{id}` | 5 | `public` | `apps/web/src/app/api/products/[id]/route.ts` | **Pass** | **Blocked** |
| `API-022` | `GET /api/settings/store` | 6 | `public` | `apps/web/src/app/api/settings/store/route.ts` | **Pass** | **Blocked** |
| `API-023` | `GET /api/admin/categories` | 5 | `role:admin` | `apps/web/src/app/api/admin/categories/route.ts` | **Pass** | **Blocked** |
| `API-024` | `POST /api/admin/categories` | 5 | `role:admin` | `apps/web/src/app/api/admin/categories/route.ts` | **Pass** | **Blocked** |
| `API-025` | `PATCH /api/admin/categories/{id}` | 5 | `role:admin` | `apps/web/src/app/api/admin/categories/[id]/route.ts` | **Pass** | **Blocked** |
| `API-026` | `GET /api/admin/products` | 5 | `role:admin` | `apps/web/src/app/api/admin/products/route.ts` | **Pass** | **Blocked** |
| `API-027` | `GET /api/admin/products/{id}` | 5 | `role:admin` | `apps/web/src/app/api/admin/products/[id]/route.ts` | **Pass** | **Blocked** |
| `API-028` | `POST /api/admin/products` | 5 | `role:admin` | `apps/web/src/app/api/admin/products/route.ts` | **Pass** | **Blocked** |
| `API-029` | `PATCH /api/admin/products/{id}` | 5 | `role:admin` | `apps/web/src/app/api/admin/products/[id]/route.ts` | **Pass** | **Blocked** |
| `API-030` | `GET /api/admin/inventory` | 5 | `role:admin` | `apps/web/src/app/api/admin/inventory/route.ts` | **Pass** | **Blocked** |
| `API-031` | `POST /api/admin/inventory/adjustments` | 5 | `role:admin` | `apps/web/src/app/api/admin/inventory/adjustments/route.ts` | **Pass** | **Blocked** |
| `API-032` | `GET /api/admin/inventory/history` | 5 | `role:admin` | `apps/web/src/app/api/admin/inventory/history/route.ts` | **Pass** | **Blocked** |
| `API-033` | `POST /api/checkout/quote` | 7 | `role:customer` | `apps/web/src/app/api/checkout/quote/route.ts` | **Pass** | **Blocked** |
| `API-034` | `POST /api/orders` | 7 | `role:customer` | `apps/web/src/app/api/orders/route.ts` | **Pass** | **Blocked** |
| `API-035` | `GET /api/orders` | 7 | `role:customer` | `apps/web/src/app/api/orders/route.ts` | **Pass** | **Blocked** |
| `API-036` | `GET /api/orders/{id}` | 7 | `role:customer` | `apps/web/src/app/api/orders/[id]/route.ts` | **Pass** | **Blocked** |
| `API-037` | `POST /api/orders/{id}/cancel` | 9 | `role:customer` | `apps/web/src/app/api/orders/[id]/cancel/route.ts` | **Pass** | **Blocked** |
| `API-038` | `GET /api/orders/{id}/payment` | 8 | `role:customer` | `apps/web/src/app/api/orders/[id]/payment/route.ts` | **Pass** | **Blocked** |
| `API-039` | `POST /api/orders/{id}/retry-payment` | 8 | `role:customer` | `apps/web/src/app/api/orders/[id]/retry-payment/route.ts` | **Pass** | **Blocked** |
| `API-040` | `POST /api/webhooks/stripe` | 8 | `stripe_signature` | `apps/web/src/app/api/webhooks/stripe/route.ts` | **Pass** | **Blocked** |
| `API-041` | `GET /api/admin/orders` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/route.ts` | **Pass** | **Blocked** |
| `API-042` | `GET /api/admin/orders/{id}` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/route.ts` | **Pass** | **Blocked** |
| `API-043` | `POST /api/admin/orders/{id}/actions/confirm` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/confirm/route.ts` | **Pass** | **Blocked** |
| `API-044` | `POST /api/admin/orders/{id}/actions/prepare` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/prepare/route.ts` | **Pass** | **Blocked** |
| `API-045` | `POST /api/admin/orders/{id}/actions/ready` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/ready/route.ts` | **Pass** | **Blocked** |
| `API-046` | `POST /api/admin/orders/{id}/actions/dispatch` | 11 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/dispatch/route.ts` | **Pass** | **Blocked** |
| `API-047` | `POST /api/admin/orders/{id}/actions/revoke` | 11 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/revoke/route.ts` | **Pass** | **Blocked** |
| `API-048` | `POST /api/admin/orders/{id}/actions/cancel` | 9 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/cancel/route.ts` | **Pass** | **Blocked** |
| `API-049` | `POST /api/admin/orders/{id}/actions/resolve-failure` | 12 | `role:admin` | `apps/web/src/app/api/admin/orders/[id]/actions/resolve-failure/route.ts` | **Pass** | **Blocked** |
| `API-050` | `GET /api/admin/dispatch` | 11 | `role:admin` | `apps/web/src/app/api/admin/dispatch/route.ts` | **Pass** | **Blocked** |
| `API-051` | `PATCH /api/delivery/availability` | 11 | `role:delivery` | `apps/web/src/app/api/delivery/availability/route.ts` | **Pass** | **Blocked** |
| `API-052` | `GET /api/delivery/assignments` | 11 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/route.ts` | **Pass** | **Blocked** |
| `API-053` | `GET /api/delivery/active-order` | 11 | `role:delivery` | `apps/web/src/app/api/delivery/active-order/route.ts` | **Pass** | **Blocked** |
| `API-054` | `POST /api/delivery/assignments/{id}/claim` | 11 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/claim/route.ts` | **Pass** | **Blocked** |
| `API-055` | `POST /api/delivery/assignments/{id}/decline` | 11 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/decline/route.ts` | **Pass** | **Blocked** |
| `API-056` | `POST /api/delivery/assignments/{id}/pickup` | 12 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/pickup/route.ts` | **Pass** | **Blocked** |
| `API-057` | `POST /api/delivery/assignments/{id}/start` | 12 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/start/route.ts` | **Pass** | **Blocked** |
| `API-058` | `POST /api/delivery/assignments/{id}/fail` | 12 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/fail/route.ts` | **Pass** | **Blocked** |
| `API-059` | `POST /api/delivery/assignments/{id}/verify-otp` | 14 | `role:delivery` | `apps/web/src/app/api/delivery/assignments/[id]/verify-otp/route.ts` | **Pass** | **Blocked** |
| `API-060` | `GET /api/orders/{id}/tracking` | 12 | `role:customer\|delivery\|admin` | `apps/web/src/app/api/orders/[id]/tracking/route.ts` | **Pass** | **Blocked** |
| `API-061` | `GET /api/orders/{id}/otp` | 14 | `role:customer` | `apps/web/src/app/api/orders/[id]/otp/route.ts` | **Pass** | **Blocked** |
| `API-062` | `POST /api/orders/{id}/otp/regenerate` | 14 | `role:customer` | `apps/web/src/app/api/orders/[id]/otp/regenerate/route.ts` | **Pass** | **Blocked** |
| `API-063` | `GET /api/chat/{assignmentId}` | 13 | `role:customer\|delivery` | `apps/web/src/app/api/chat/[assignmentId]/route.ts` | **Pass** | **Blocked** |
| `API-064` | `PATCH /api/chat/{assignmentId}/read` | 13 | `role:customer\|delivery` | `apps/web/src/app/api/chat/[assignmentId]/read/route.ts` | **Pass** | **Blocked** |
| `API-065` | `POST /api/chat/{assignmentId}/messages` | 13 | `role:customer\|delivery` | `apps/web/src/app/api/chat/[assignmentId]/messages/route.ts` | **Pass** | **Blocked** |
| `API-066` | `GET /api/notifications` | 15 | `role:customer\|delivery\|admin` | `apps/web/src/app/api/notifications/route.ts` | **Pass** | **Blocked** |
| `API-067` | `GET /api/notifications/unread-count` | 15 | `role:customer\|delivery\|admin` | `apps/web/src/app/api/notifications/unread-count/route.ts` | **Pass** | **Blocked** |
| `API-068` | `PATCH /api/notifications/{id}/read` | 15 | `role:customer\|delivery\|admin` | `apps/web/src/app/api/notifications/[id]/read/route.ts` | **Pass** | **Blocked** |
| `API-069` | `GET /api/delivery/earnings` | 15 | `role:delivery` | `apps/web/src/app/api/delivery/earnings/route.ts` | **Pass** | **Blocked** |
| `API-070` | `GET /api/admin/payments` | 8 | `role:admin` | `apps/web/src/app/api/admin/payments/route.ts` | **Pass** | **Blocked** |
| `API-071` | `GET /api/admin/refunds` | 8 | `role:admin` | `apps/web/src/app/api/admin/refunds/route.ts` | **Pass** | **Blocked** |
| `API-072` | `POST /api/admin/refunds/{id}/retry` | 8 | `role:admin` | `apps/web/src/app/api/admin/refunds/[id]/retry/route.ts` | **Pass** | **Blocked** |
| `API-073` | `POST /api/admin/payments/{id}/reconcile` | 8 | `role:admin` | `apps/web/src/app/api/admin/payments/[id]/reconcile/route.ts` | **Pass** | **Blocked** |
| `API-074` | `GET /api/admin/recovery` | 16 | `role:admin` | `apps/web/src/app/api/admin/recovery/route.ts` | **Pass** | **Blocked** |
| `API-075` | `POST /api/admin/recovery/{kind}/{id}/retry` | 16 | `role:admin` | `apps/web/src/app/api/admin/recovery/[kind]/[id]/retry/route.ts` | **Pass** | **Blocked** |
| `API-076` | `GET /api/admin/audit` | 16 | `role:admin` | `apps/web/src/app/api/admin/audit/route.ts` | **Pass** | **Blocked** |
| `API-077` | `GET /api/admin/dashboard` | 15 | `role:admin` | `apps/web/src/app/api/admin/dashboard/route.ts` | **Pass** | **Blocked** |
| `API-078` | `GET /api/admin/courier-earnings` | 15 | `role:admin` | `apps/web/src/app/api/admin/courier-earnings/route.ts` | **Pass** | **Blocked** |
| `API-079` | `GET /api/admin/settings` | 4 | `role:admin` | `apps/web/src/app/api/admin/settings/route.ts` | **Pass** | **Blocked** |
| `API-080` | `PATCH /api/admin/settings` | 4 | `role:admin` | `apps/web/src/app/api/admin/settings/route.ts` | **Pass** | **Blocked** |
| `API-081` | `GET /api/health/live` | 1 | `public` | `apps/web/src/app/api/health/live/route.ts` | **Pass** (`200 OK` probed) | **Pass** (DB-independent) |
| `API-082` | `GET /api/health/ready` | 1 | `public` | `apps/web/src/app/api/health/ready/route.ts` | **Pass** (`503 NOT_READY` redacted without DB) | **Blocked** (`200 ready` requires `MONGODB_URI`) |
| `API-083` | `POST /internal/broadcast` | 10 | `internal_disabled` | Disabled (`STAGE_10_API_083_ENABLED = false`) | **Pass** (`x-status: disabled`) | **Not Run** (Architectural exclusion) |

---

## 4. UXD v1.0 Screens Matrix (`46` UI IDs: `A01`–`A09`, `C01`–`C12`, `M01`–`M18`, `D01`–`D07`)

Zero App Router pages render `SmokePlaceholderView` (`DEF-001` resolved and enforced by `verify-contracts-parity.ts` and `stage17-api-contracts.test.ts`).

| UI ID | Route | Page File | Primary View Component | Stage 17 Status |
| --- | --- | --- | --- | --- |
| `A01` | `/login` | `apps/web/src/app/(public)/login/page.tsx` | `LoginView` | **Pass** (`1024x768` rendered, `axe-core` `0` violations) |
| `A02` | `/register` | `apps/web/src/app/(public)/register/page.tsx` | `RegisterView` | **Pass** (`375x812` rendered, `axe-core` `0` violations) |
| `A03` | `/verify-email` | `apps/web/src/app/(public)/verify-email/page.tsx` | `VerifyEmailView` | **Pass** (`DEF-001` fixed; `1440x900` rendered, `axe-core` `0`) |
| `A04` | `/forgot-password` | `apps/web/src/app/(public)/forgot-password/page.tsx` | `ForgotPasswordView` | **Pass** (`375x812` rendered, `axe-core` `0` violations) |
| `A05` | `/reset-password` | `apps/web/src/app/(public)/reset-password/page.tsx` | `ResetPasswordView` | **Pass** (`DEF-001` fixed; `375x812` rendered, `axe-core` `0`) |
| `A06` | `/account` | `apps/web/src/app/(customer)/account/page.tsx` | `ProfileAccountView` | **Pass** (Compile & Guard) / **Blocked** (Authenticated E2E) |
| `A07` | `/account/verify-phone` | `apps/web/src/app/(customer)/account/verify-phone/page.tsx` | `VerifyPhoneView` | **Pass** (`DEF-001` fixed; unauth `/login?returnTo=` verified) |
| `A08` | `/staff/activate` | `apps/web/src/app/(public)/staff/activate/page.tsx` | `StaffActivateView` | **Pass** (`DEF-001` fixed; `1440x900` rendered, `axe-core` `0`) |
| `A09` | `/notifications` | `apps/web/src/app/notifications/page.tsx` | `NotificationsCenterView` | **Pass** (Compile & Guard) / **Blocked** (Authenticated E2E) |
| `C01` | `/` | `apps/web/src/app/(public)/page.tsx` | `StorefrontHome` / `PublicCatalogBrowser` | **Pass** (`1440x900` & `320x640` rendered, `axe-core` `0`) |
| `C02` | `/products` | `apps/web/src/app/(public)/products/page.tsx` | `PublicCatalogBrowser` | **Pass** (`375x812` rendered, `axe-core` `0` violations) |
| `C03` | `/products/[id]` | `apps/web/src/app/(public)/products/[id]/page.tsx` | `ProductDetailPurchaseModule` | **Pass** (Compile) / **Blocked** (Seeded Product DB ID) |
| `C04` | `/cart` | `apps/web/src/app/(public)/cart/page.tsx` | `CartPageView` | **Pass** (`640x900` rendered, `axe-core` `0` violations) |
| `C05` | `/checkout` | `apps/web/src/app/(customer)/checkout/page.tsx` | `CheckoutServiceabilityView` | **Pass** (Redirect guard & `customer` RBAC verified) / **Blocked** (Authenticated E2E) |
| `C06` | `/checkout/review` | `apps/web/src/app/(customer)/checkout/review/page.tsx` | `CheckoutReviewView` | **Pass** (Redirect guard & `customer` RBAC verified) / **Blocked** (Authenticated E2E) |
| `C07` | `/payment/return` | `apps/web/src/app/(customer)/payment/return/page.tsx` | `PaymentReturnView` | **Pass** (Compile) / **Blocked** (Authenticated Stripe Return/Cancel) |
| `C08` | `/orders/[id]/payment` | `apps/web/src/app/(customer)/orders/[id]/payment/page.tsx` | `OrderPaymentView` | **Pass** (Compile) / **Blocked** (Authenticated E2E) |
| `C09` | `/orders` | `apps/web/src/app/(customer)/orders/page.tsx` | `OrdersHistoryView` | **Pass** (Compile) / **Blocked** (Authenticated E2E) |
| `C10` | `/orders/[id]` | `apps/web/src/app/(customer)/orders/[id]/page.tsx` | `OrderReceiptView` | **Pass** (Compile) / **Blocked** (Authenticated E2E) |
| `C11` | `/orders/[id]/tracking` | `apps/web/src/app/(customer)/orders/[id]/tracking/page.tsx` | `OrderLiveTrackingView` | **Pass** (Compile) / **Blocked** (Authenticated E2E) |
| `C12` | `/orders/[id]/chat` | `apps/web/src/app/(customer)/orders/[id]/chat/page.tsx` | `CustomerOrderChatView` | **Pass** (`DEF-001` fixed; unauth `/login?returnTo=` verified) |
| `M01` | `/admin` | `apps/web/src/app/(admin)/admin/page.tsx` | `AdminDashboardView` | **Pass** (Redirect guard verified) / **Blocked** (Admin E2E) |
| `M02` | `/admin/orders` | `apps/web/src/app/(admin)/admin/orders/page.tsx` | `AdminOrdersView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M03` | `/admin/orders/[id]` | `apps/web/src/app/(admin)/admin/orders/[id]/page.tsx` | `AdminOrderDetailView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M04` | `/admin/categories` | `apps/web/src/app/(admin)/admin/categories/page.tsx` | `AdminCategoriesView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M05` | `/admin/products` | `apps/web/src/app/(admin)/admin/products/page.tsx` | `AdminProductsView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M06` | `/admin/products/new` | `apps/web/src/app/(admin)/admin/products/new/page.tsx` | `AdminProductFormView` (shared with `/admin/products/[id]/edit`) | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M07` | `/admin/inventory` | `apps/web/src/app/(admin)/admin/inventory/page.tsx` | `AdminInventoryView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M08` | `/admin/inventory/adjustments` | `apps/web/src/app/(admin)/admin/inventory/adjustments/page.tsx` | `AdminInventoryAdjustmentsView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M09` | `/admin/inventory/history` | `apps/web/src/app/(admin)/admin/inventory/history/page.tsx` | `AdminInventoryHistoryView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M10` | `/admin/dispatch` | `apps/web/src/app/(admin)/admin/dispatch/page.tsx` | `AdminDispatchView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M11` | `/admin/dispatch/failures` | `apps/web/src/app/(admin)/admin/dispatch/failures/page.tsx` | `AdminFailureResolutionView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M12` | `/admin/payments` | `apps/web/src/app/(admin)/admin/payments/page.tsx` | `AdminPaymentsView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M13` | `/admin/refunds` | `apps/web/src/app/(admin)/admin/refunds/page.tsx` | `AdminRefundsView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M14` | `/admin/users` | `apps/web/src/app/(admin)/admin/users/page.tsx` | `AdminUsersView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M15` | `/admin/staff/invite` | `apps/web/src/app/(admin)/admin/staff/invite/page.tsx` | `StaffInviteView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M16` | `/admin/settings` | `apps/web/src/app/(admin)/admin/settings/page.tsx` | `AdminSettingsView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M17` | `/admin/audit` | `apps/web/src/app/(admin)/admin/audit/page.tsx` | `AdminAuditView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `M18` | `/admin/recovery` | `apps/web/src/app/(admin)/admin/recovery/page.tsx` | `AdminRecoveryView` | **Pass** (Compile) / **Blocked** (Admin E2E) |
| `D01` | `/delivery` | `apps/web/src/app/(delivery)/delivery/page.tsx` | `CourierWorkspaceClient` (home mode) | **Pass** (Redirect guard verified) / **Blocked** (Courier E2E) |
| `D02` | `/delivery/assignments` | `apps/web/src/app/(delivery)/delivery/assignments/page.tsx` | `CourierWorkspaceClient` (offers mode) | **Pass** (Compile) / **Blocked** (Courier E2E) |
| `D03` | `/delivery/active` | `apps/web/src/app/(delivery)/delivery/active/page.tsx` | `CourierActiveTripView` | **Pass** (Compile) / **Blocked** (Courier E2E) |
| `D04` | `/delivery/active/complete` | `apps/web/src/app/(delivery)/delivery/active/complete/page.tsx` | `CourierCompleteDeliveryView` | **Pass** (Compile) / **Blocked** (Courier E2E) |
| `D05` | `/delivery/active/fail` | `apps/web/src/app/(delivery)/delivery/active/fail/page.tsx` | `CourierFailDeliveryView` | **Pass** (Compile) / **Blocked** (Courier E2E) |
| `D06` | `/delivery/earnings` | `apps/web/src/app/(delivery)/delivery/earnings/page.tsx` | `CourierEarningsView` | **Pass** (Compile) / **Blocked** (Courier E2E) |
| `D07` | `/delivery/profile` | `apps/web/src/app/(delivery)/delivery/profile/page.tsx` | `ProfileAccountView` (delivery mode) | **Pass** (Compile) / **Blocked** (Courier E2E) |

> **Companion App Router pages (`2` extra `page.tsx` files, `48` total)**:
> - `/admin/products/[id]/edit` (`apps/web/src/app/(admin)/admin/products/[id]/edit/page.tsx`) — shared edit mode for `M06` (`AdminProductFormView`).
> - `/admin/finance` (`apps/web/src/app/(admin)/admin/finance/page.tsx`) — admin finance navigation hub linking to `M12` and `M13`.

---

## 5. Active Socket.io Event Registry (`15` Events)

Registry file: `docs/socketio-registry.quickcart.v1.json`; enforced by `npm run socket:verify` and `tests/unit/stage17-socket-registry.test.ts`. Deprecated `chat-send` is explicitly excluded and rejected.

| Event Name | Direction | Authorized Rooms / Scope | TQS Test IDs | Stage 17 Status |
| --- | --- | --- | --- | --- |
| `heartbeat` | `client_to_server` | Active courier / user socket | `SOCK-01`, `SOCK-02` | **Pass** (`realtime-socket-stage10.test.ts`) |
| `join-order-room` | `client_to_server` | Customer owner or assigned courier -> `assignment:{assignmentId}` | `SOCK-03`, `SOCK-08` | **Pass** (`realtime-socket-stage10.test.ts`, `stage17-socket-registry.test.ts`) |
| `subscribe-tracking` | `client_to_server` | Customer owner, assigned courier (pre-fail), or admin -> `tracking:{assignmentId}` | `SOCK-05`, `SOCK-06` | **Pass** (`realtime-socket-stage12.test.ts`) |
| `driver-location-update` | `client_to_server` | Active assigned courier only (`streamEpoch` verified) | `SOCK-05`, `SOCK-07` | **Pass** (`realtime-socket-stage12.test.ts`, `stage17-socket-registry.test.ts`) |
| `send-chat-message` | `client_to_server` | Customer owner or assigned active courier (admins rejected) | `TC-065`, `SEC-05` | **Pass** (`realtime-socket-stage13.test.ts`) |
| `order-status-updated` | `server_to_client` | `user:{customerId}`, `assignment:{assignmentId}`, `admin:operations` | `SOCK-04` | **Pass** (`realtime-socket-stage10.test.ts`) |
| `access-revoked` | `server_to_client` | `socket:{id}` (`scope: session \| assignment`) | `SOCK-02`, `SOCK-06`, `SEC-04` | **Pass** (`realtime-socket-stage10/12/13.test.ts`) |
| `new-delivery-request` | `server_to_client` | `role:delivery_partners` (pruned eligible couriers only; zero PII) | `DSP-01`, `DSP-02` | **Pass** (`dispatch-stage11.test.ts`, `stage17-socket-registry.test.ts`) |
| `assignment-taken` | `server_to_client` | `role:delivery_partners`, `admin:operations` | `DSP-03`, `RACE-03` | **Pass** (`dispatch-stage11.test.ts`) |
| `assignment-revoked` | `server_to_client` | `user:{courierId}`, `admin:operations`, `role:delivery_partners` | `DSP-04`, `SOCK-08` | **Pass** (`dispatch-stage11.test.ts`, `realtime-socket-stage13.test.ts`) |
| `courier-location-updated` | `server_to_client` | `tracking:{assignmentId}` | `SOCK-05`, `SOCK-07` | **Pass** (`realtime-socket-stage12.test.ts`) |
| `tracking-stale` | `server_to_client` | `tracking:{assignmentId}` (`status: 'stale' \| 'ended'`) | `SOCK-06`, `SOCK-07` | **Pass** (`realtime-socket-stage12.test.ts`) |
| `receive-chat-message` | `server_to_client` | `assignment:{assignmentId}`, participant `user:{id}` (never admin) | `TC-063`, `TC-065`, `SEC-05` | **Pass** (`realtime-socket-stage13.test.ts`) |
| `chat-read-updated` | `server_to_client` | `assignment:{assignmentId}`, participant `user:{id}` (never admin) | `TC-064` | **Pass** (`realtime-socket-stage13.test.ts`) |
| `notification-created` | `server_to_client` | Strictly `user:{userId}` recipient room (zero secrets/OTP) | `TC-066..068`, `SEC-03` | **Pass** (`realtime-socket-stage15.test.ts`) |

---

## 6. DSS v1.1 Database Collections (`23` Collections) & Index Parity (`104` Planned Indexes)

Static `autoIndex: false` policy (`ROOT_SCHEMA_OPTIONS`) and index manifest completeness are verified by `npm run db:verify` (`23/23` collections, `104` planned indexes) and `npm run db:migrate -- --plan`. Live index creation and query `explain("executionStats")` in `tests/integration/stage17-rc-verification.test.ts` remain **Blocked** until `MONGODB_URI` is provided.

| # | Collection (`DSS v1.1`) | Model File | Stage Introduced | Static `autoIndex: false` | Live Replica Set `IXSCAN` |
| --- | --- | --- | --- | --- | --- |
| 1 | `storesettings` | `StoreSettingsModel.ts` | Stage 02 | **Pass** | **Blocked** |
| 2 | `notifications` | `NotificationModel.ts` | Stage 02 (+Stage 15 idx) | **Pass** | **Blocked** |
| 3 | `eventoutboxes` | `EventOutboxModel.ts` | Stage 02 (+Stage 16 idx) | **Pass** | **Blocked** |
| 4 | `auditlogs` | `AuditLogModel.ts` | Stage 02 (+Stage 16 idx) | **Pass** | **Blocked** |
| 5 | `operationjobs` | `OperationJobModel.ts` | Stage 02 (+Stage 16 idx) | **Pass** | **Blocked** |
| 6 | `users` | `UserModel.ts` | Stage 03 | **Pass** | **Blocked** |
| 7 | `accountlinks` | `AccountLinkModel.ts` | Stage 03 | **Pass** | **Blocked** |
| 8 | `accounttokens` | `AccountTokenModel.ts` | Stage 03 | **Pass** | **Blocked** |
| 9 | `usersessions` | `UserSessionModel.ts` | Stage 03 | **Pass** | **Blocked** |
| 10 | `categories` | `CategoryModel.ts` | Stage 05 | **Pass** | **Blocked** |
| 11 | `groceryitems` | `GroceryItemModel.ts` | Stage 05 | **Pass** | **Blocked** |
| 12 | `inventorymovements` | `InventoryMovementModel.ts` | Stage 05 | **Pass** | **Blocked** |
| 13 | `orders` | `OrderModel.ts` | Stage 07 (+Stage 09/15 idx) | **Pass** | **Blocked** |
| 14 | `orderstatushistories` | `OrderStatusHistoryModel.ts` | Stage 07 (+Stage 09 fields) | **Pass** | **Blocked** |
| 15 | `inventoryreservations` | `InventoryReservationModel.ts` | Stage 07 (+Stage 09 fields) | **Pass** | **Blocked** |
| 16 | `paymentattempts` | `PaymentAttemptModel.ts` | Stage 07 (+Stage 08/15 idx) | **Pass** | **Blocked** |
| 17 | `refunds` | `RefundModel.ts` | Stage 08 (+Stage 15 idx) | **Pass** | **Blocked** |
| 18 | `webhookevents` | `WebhookEventModel.ts` | Stage 08 (+Stage 16 idx) | **Pass** | **Blocked** |
| 19 | `deliveryassignments` | `DeliveryAssignmentModel.ts` | Stage 11 (+Stage 12/15 idx) | **Pass** | **Blocked** |
| 20 | `assignmentdeclines` | `AssignmentDeclineModel.ts` | Stage 11 | **Pass** | **Blocked** |
| 21 | `deliveryotps` | `DeliveryOtpModel.ts` | Stage 12 (+Stage 14 rotation fields) | **Pass** | **Blocked** |
| 22 | `chatmessages` | `ChatMessageModel.ts` | Stage 13 | **Pass** | **Blocked** |
| 23 | `chatreadstates` | `ChatReadStateModel.ts` | Stage 13 | **Pass** | **Blocked** |
