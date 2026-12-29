# QuickCart Stage 16 — Operational Recovery & Hardening Runbook

This runbook documents production-safe diagnostics, lease recovery, durable work retries, retention gates, reconciliation checks, and alert thresholds across the QuickCart web (`apps/web`) and realtime/worker (`apps/realtime`) services.

## 1. Non-Override & Invariant Policy
Operators and tools must **never** bypass QuickCart domain invariants:
- **No 24th MongoDB collection**: All operational queues, audits, and diagnostics read exclusively from the 23 existing collections.
- **No arbitrary status overrides**: Do not manually patch `Order.orderStatus`, `Order.paymentStatus`, `PaymentAttempt.status`, `Refund.status`, or stock counters (`onHand`/`reserved`) via raw DB writes.
- **No OTP bypass**: Delivery completion strictly requires customer OTP verification (`API-059`) or admin failure custody resolution (`/admin/dispatch/failures`).
- **Append-only `AuditLog`**: `auditlogs` blocks updates and deletes at the Mongoose middleware and repository layers.

## 2. Schema Migrations & Additive Indexes
Always apply additive indexes before rolling out application traffic:
```bash
npm run db:migrate
```
Stage 16 (`runStage16Migrations` / `getStage16IndexManifest`) adds non-breaking indexes (`autoIndex: false` across all models):
- `auditlogs`: `auditlogs_action_occurredAt_idx`, `auditlogs_entityType_occurredAt_idx`
- `operationjobs`: `operationjobs_status_updatedAt_idx`
- `eventoutboxes`: `eventoutboxes_status_updatedAt_idx`
- `webhookevents`: `webhookevents_status_receivedAt_idx`

## 3. Health Probes & Dependency Diagnostics
- **Web Liveness (`API-081`)**: `GET /api/health/live` — synchronous, zero-DB process heartbeat (`200 { status: "ok" }`).
- **Web Readiness (`API-082`)**: `GET /api/health/ready` — validates runtime environment and executes a bounded read-only database ping (`200 { status: "ready" }` or `503 NOT_READY`).
- **Realtime Liveness / Readiness**: `GET /health/live` and `GET /health/ready` on `apps/realtime`.

If readiness fails (`503 NOT_READY`):
1. Capture the response `X-Correlation-Id`.
2. Inspect structured JSON logs matching that `correlationId` (`MONGODB_URI` credentials and secrets are automatically redacted).
3. Verify replica-set primary electability and network reachability before restarting instances.

## 4. Structured Logging & Correlation IDs
All web and realtime JSON logs include `timestamp`, `level`, `service`, `correlationId`, and `event`. Redaction (`redactSensitiveString`, `redactLogMeta`) strips:
- MongoDB connection strings (`mongodb://`, `mongodb+srv://`)
- `Bearer` tokens, Stripe keys (`sk_*`, `rk_*`, `whsec_*`), `leaseToken`
- Emails, phone numbers, street addresses, exact GPS coordinates, OTPs, and raw webhook payloads

## 5. Worker Leases & Periodic Renewal
Background workers (`PaymentSessionCreate`, `PaymentReconcile`, `RefundSubmit`, `RefundReconcile`, `MediaCleanup`, `Retention`, `WebhookEvent`, and `EventOutbox`) acquire short-lived `leaseToken` locks with bounded `leaseUntil`.
- Long-running provider I/O (`Stripe`, `Cloudinary`, `Retention` sweeps) uses `withPeriodicLeaseRenewal` to extend `leaseUntil` while work is actively executing.
- If a worker crashes mid-flight, `runDurableLeaseRecoverySweep` / `recoverExpiredWebhookLeases` reclaims expired `Processing` leases back to `Retry` or `DeadLetter` using atomic `leaseToken` fencing.

## 6. Triaging the 9 Recovery Categories (`M18 /admin/recovery`, `API-074`)
Navigate to `/admin/recovery` (`GET /api/admin/recovery`):

1. **`OperationJob` (`kind=job`)** — `Pending`, `Retry`, `DeadLetter`, or expired `Processing`.
   - *Action*: After verifying downstream provider health, click **Retry work** (`POST /api/admin/recovery/job/:id/retry`, HTTP `202`) with a mandatory operational reason.
   - *Safety*: Active leases reject with `409 LEASE_ACTIVE`; `Completed` or `>= 50` attempt items reject with `409 NOT_RETRYABLE`; original `operationKey` is preserved.
2. **`EventOutbox` (`kind=outbox`)** — Failed or dead-letter realtime fan-out events.
   - *Action*: Requeue via `POST /api/admin/recovery/outbox/:id/retry` once `apps/realtime` socket dispatch is healthy.
3. **`WebhookEvent` (`kind=webhook`)** — Failed or dead-letter verified Stripe webhook records.
   - *Action*: Inspect linked payment/refund in `/admin/payments` or `/admin/refunds`, then requeue via `POST /api/admin/recovery/webhook/:id/retry`. Original `providerEventId` and `payloadDigest` remain unchanged.
4. **`PaymentAttempt` (`kind=payment`)** — `Failed`, `Expired`, or `Mismatch`.
   - *Action*: Follow the **Inspect** link to `/admin/payments` and run payment reconciliation (`API-073`) rather than overriding payment status.
5. **`Refund` (`kind=refund`)** — `RefundFailed` or stuck `RefundPending`.
   - *Action*: Follow **Inspect** to `/admin/refunds` and use `POST /api/admin/refunds/:id/retry` (`API-072`) with optimistic `expectedVersion` and `Idempotency-Key`, which advances `providerOperationVersion` cleanly. If a `POST /api/admin/refunds/:id/retry` response was lost mid-network, retry with the exact same `Idempotency-Key` and payload to replay the original `202` result safely.
6. **Overdue `InventoryReservation` (`kind=reservation`)** — Active reservations past `expiresAt`.
   - *Action*: Verify expiration sweep execution (`expireDueReservations`) and inspect the order at `/admin/orders/:id`.
7. **Expired `DeliveryAssignment` (`kind=assignment`)** — Unclaimed courier offers past `expiresAt`.
   - *Action*: Open `/admin/dispatch` (`API-046` / `API-047`) to redispatch the `ReadyForPickup` order as a new attempt.
8. **Held Custody / `DeliveryFailed` (`kind=custody`)** — Courier holds physical goods after delivery failure.
   - *Action*: Open `/admin/dispatch/failures` (`API-049`) to record returned/damaged/missing inventory disposition and select `retry` or `cancel`.
9. **Orphaned / Inconsistent States** — Detected via `runOperationalReconciliationChecks`.
   - *Action*: Investigate the correlation ID in `/admin/audit` and resolve via domain-authorized endpoints only.

## 7. Privileged Audit Log Inspection (`M17 /admin/audit`, `API-076`)
- Navigate to `/admin/audit` (`GET /api/admin/audit`).
- Filter by `actorId`, `entityType`, `entityId`, `action`, or store timezone calendar dates (`from`, `to`).
- `before` and `after` snapshots pass through `redactAuditSnapshot` (allowlist-first), stripping `operationKey`, internal idempotency `requestHash`/`result` fields, OTPs, tokens, coordinates, and PII.

## 8. Retention Jobs & Stage 00 D-04 Policy
`Retention` `OperationJob` execution is strictly gated by `evaluateRetentionCollectionEligibility`:
- **Permitted**: Expired or revoked `usersessions`, and expired, consumed, or revoked `accounttokens`.
- **Blocked (`RETENTION_POLICY_UNAPPROVED`, non-retryable)**: `auditlogs` (permanently append-only), `inventoryreservations`, `orders`, `orderstatushistories`, `paymentattempts`, `refunds`, `inventorymovements`, `deliveryassignments`, and chat/operational collections governed by unapproved Stage 00 decision `D-04`.

## 9. Read-Only Reconciliation & DVG §14 Alert Thresholds
`runOperationalReconciliationChecks()` performs read-only diagnostics across inventory counters, overdue reservations, orphaned order references, unmatched `Paid` attempts, `RefundFailed` obligations, stuck `Processing` leases, dead-letter outbox records, and unresolved `DeliveryFailed` custody.

`evaluateOperationalAlerts()` surfaces structured operator alerts when:
- `READINESS_DEGRADED`: Any DB readiness check failure (`metrics.dbReadinessFailuresTotal > 0`)
- `HIGH_5XX_RATE`: `http5xxTotal / httpRequestsTotal >= 0.05` (with sample floor `>= 20`)
- `DEAD_LETTER_BACKLOG`: Any `OperationJob`, `EventOutbox`, or `WebhookEvent` in `DeadLetter`
- `STUCK_PROCESSING_LEASE`: Any expired `Processing` lease
- `UNMATCHED_PAYMENT_DETECTED`: Settled `Paid` attempt inconsistent with `Order.paymentStatus` or missing compensating refund
- `FAILED_REFUND_DETECTED`: Any `RefundFailed` obligation
- `FAILED_DELIVERY_CUSTODY_UNRESOLVED`: Any `DeliveryFailed` assignment with `custodyStatus=Held`

---

## 10. Stage 18 Production Rollback Playbooks

Never run destructive rollbacks (`dropCollection`, `dropIndex`, or manual status/stock mutation). Follow these safe procedures when a deployment introduces regression:

### A. Application Release Rollback (`apps/web` on Vercel + `apps/realtime` on Render)
1. **Vercel (`apps/web`)**: Open Vercel Dashboard -> Project -> `Deployments` -> locate last known healthy deployment -> `...` -> **Instant Rollback** (or promote previous production build).
2. **Render (`apps/realtime`)**: Open Render Dashboard -> Service -> `Events` / `Deploys` -> click **Rollback to this commit/deploy** on last healthy build. Wait for `GET /health/ready` (`200`).
3. **Database Compatibility Guarantee**: Stage 02–16 indexes are strictly additive (`autoIndex: false`); prior release binaries run cleanly without rolling back additive indexes.
4. **Verify**: Re-run health checks on `/api/health/live`, `/api/health/ready`, and Render `/health/ready`, then inspect `/admin/recovery` (`M18`).

### B. Realtime Socket.io Outage Rollback / Containment
1. Confirm Render instance is healthy (`GET /health/ready`) and check `SOCKET_ALLOWED_ORIGINS` matches exact HTTPS `APP_ORIGIN` (no trailing slash).
2. Confirm Vercel `NEXT_PUBLIC_SOCKET_URL` matches the HTTPS Render URL and was present at Next.js build time.
3. While Socket.io recovers, QuickCart degrades safely: `SocketConnectionBanner` shows reconnecting/recovery status and REST snapshots (`C09`, `C10`, `M02`, `M03`, `C12`) keep orders, dispatch, chat, and OTP functional via REST fallbacks.

### C. Payment / Webhook Failure Recovery
1. Check Stripe Dashboard Webhooks delivery logs for `/api/webhooks/stripe` (`API-040`).
2. Never mark an order paid manually. Use `/admin/payments` (`M12`) -> **Reconcile payment** (`API-073`) and `/admin/refunds` (`M13`) -> **Retry refund** (`API-072`), or `/admin/recovery` (`M18`) for `DeadLetter` `WebhookEvent` / `PaymentSessionCreate` / `RefundSubmit` jobs.
3. Temporary emergency checkout halt: Disable ordering or Stripe in `/admin/settings` (`M16`) while leaving existing in-flight webhooks and refunds active.

### D. Inventory or Assignment Inconsistency
1. Never edit `GroceryItem.onHand` or `GroceryItem.reserved` directly in MongoDB.
2. Wait up to 60s for `ReservationExpiry` or `OfferExpiry` workers, or use `/admin/inventory/adjustments` (`M08`), `/admin/orders/:id` revoke/cancel (`M03`), or `/admin/dispatch/failures` (`M11`, `API-049`) so `InventoryMovement` and `AuditLog` stay balanced.

---

## 11. MongoDB Atlas Backup & Disaster Recovery Procedure (`RPO <= 24h`, `RTO <= 4h`)

- **Target Recovery Objectives (Stage 00 D-05 baseline)**: `RPO <= 24 hours`, `RTO <= 4 hours`.
- **Live Verification Status**: **`BLOCKED — NO LIVE ATLAS CLUSTER OR EXECUTED RESTORE DRILL IN THIS WORKSPACE`** (must be executed on Staging Atlas cluster prior to `G5` production open).

### Step-by-Step Restore Drill / Disaster Recovery Procedure
1. Declare incident severity (`Sev-1`) and note UTC failure timestamp in the Incident Register (`docs/stage-18-launch-checklists.md`).
2. **Freeze Write Traffic**: Temporarily enable Maintenance/Close ordering in `/admin/settings` (`M16`) or pause Render background workers and place Vercel frontend in maintenance mode if DB is corrupted.
3. Open **MongoDB Atlas** -> Production Project -> `Database` -> `Backup` -> `Snapshots` (or Point-in-Time Restore).
4. **Never overwrite a live database blindly** — first restore the target snapshot to a **clean staging/recovery cluster** (or side-by-side Atlas cluster) using Atlas Cloud Backup Restore or `mongorestore --oplogReplay` (preserving replica-set consistency).
5. Point an isolated operator shell (`MONGODB_URI=<recovery-cluster-uri>`) at the restored database.
6. Run `npm run db:migrate -- --plan` and `npm run db:verify -- --live` to confirm all `23` collections, replica-set primary status, indexes, and explain plans are intact.
7. Run cross-check invariants: verify latest `AuditLog`, `Order`, `PaymentAttempt`, `Refund`, and `InventoryMovement` totals match Stripe Dashboard settled payments/refunds from the restore point forward.
8. For any post-snapshot Stripe webhooks that occurred between snapshot time and outage: replay/re-deliver via Stripe Dashboard Webhooks -> Resend Events (idempotent `WebhookEvent` inbox deduplicates safely).
9. Update `MONGODB_URI` in Vercel (`apps/web`) and Render (`apps/realtime`) to the validated recovery cluster URI (or execute Atlas cluster cutover), then redeploy/restart both services.
10. Verify `/api/health/ready` (`200`) and Render `/health/ready` (`200`), process any `DeadLetter` / `Retry` items in `/admin/recovery` (`M18`), execute the Controlled Production Smoke Checklist (`docs/stage-18-launch-checklists.md`), and resume customer ordering.

