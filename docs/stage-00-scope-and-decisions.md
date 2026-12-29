# QuickCart Stage 00 — Scope Freeze & Decision Register

**Status**: Baseline frozen for engineering implementation; deferred commercial, provider, and policy choices remain **pending owner approval** (per PRD v1.1 §18, DRP v1.0 Stage 00 p. 4, ASD v1.0 §30 p. 32).  
**Note**: This file reconstructs the Stage 00 scope and decision register from the eight canonical Stage 00 specifications (`public/assets/aistudio/*.pdf`) because no standalone `docs/stage-00-scope-and-decisions.md` existed at Stage 01 startup.

---

## 1. Release 1.0 Scope Freeze (Confirmed)

- **Included**:
  - Single-store grocery ordering and delivery web application (public/customer, store admin, delivery partner).
  - Prepackaged whole-unit inventory (`0 <= reserved <= onHand`; integer quantities only).
  - One active trip/custody lock per courier and at most one active assignment per order.
  - Full refunds only (`RefundPending | Refunded | RefundFailed`), tied to verified settled payment attempts.
  - Foreground-only browser GPS telemetry (`watchPosition`) during `OutForDelivery` (`latestLocation` snapshot only; no routine GPS history).
  - Client-side Redux + namespaced `localStorage` cart with server-authoritative checkout quotes and orders.
  - Physical design targets 23 baseline MongoDB collections (`DSS-QC-001 v1.1`).
- **Explicitly Excluded (No Release 1.0 Implementation)**:
  - Multi-store marketplace, server-side persistent cart (`/api/cart`), saved address book, coupon/promo engine, product ratings/reviews, customer support ticket portal, AI assistant/chatbots, native mobile apps, background GPS tracking, statutory invoicing, discretionary partial refunds, automatic courier bank payout transfers.

---

## 2. Deferred Business Defaults & Owner Decisions (`D-01` – `D-06` & `BR-01` – `BR-12`)

**CRITICAL**: Permission to start Stage 01 does **NOT** approve any proposed business default below. All numeric and commercial parameters remain configurable via seeded `storesettings` (Stage 02/04) or security deployment env config, and **no tax rate is assumed** in code.

| Gate / ID | Topic | Proposed Baseline (Unapproved) | Target Milestone Blocker |
| --- | --- | --- | --- |
| **D-01 / BR-01–03, BR-09** | Currency, time zone, radius, fees, payout, hours | `INR`, `Asia/Kolkata`, 5 km radius, Rs 100 (`10000` minor) minimum, Rs 30 (`3000` minor) fee, free >= Rs 500 (`50000` minor), Rs 40 (`4000` minor) courier payout | **G2** (Stage 04/07 checkout & quotes) |
| **D-02 / BR-04–05, BR-11** | Merchant eligibility, tax policy, reservation deadline, full refund | No assumed tax rate (`taxPolicyVersion` required before live commerce); 30-min stock reservation/COD acceptance; Stripe sandbox until merchant + tax approval | **G5** (Live payments blocked until approved) |
| **D-03 / BR-08** | Email/SMS verification providers & security policy | 6-digit OTP, 30 min expiry, 5 failed attempts/code, 60 s regen cooldown; bcrypt cost, session TTL, reset/verify token TTL, per-order aggregate OTP limit | **G1** (Stage 03 Auth & Stage 14 OTP) |
| **D-04 / BR-07, BR-12** | Privacy, retention & tracking frequency | GPS target 5 s / 25 m, max 1 accepted/sec, stale at 30 s; chat retention 90 days; audit/financial retention & location deletion policy | **G3 / G5** |
| **D-05 / BR-06, BR-10** | Cart caps, offer expiry, capacity, hosting & backup | 5-min dispatch offer expiry; 99 units/line, 50 distinct lines; Atlas/Vercel/Render tiers; RPO <= 24 h / RTO <= 4 h | **G4** |
| **D-06** | Future capabilities | Saved addresses, coupons, ratings, AI, native apps, multi-store | Out of R1.0 |

---

## 3. Unresolved ASD §30 / DSS v1.1 Refinements (To Resolve Before Schema Freeze in Stage 02)

1. **Generic `Idempotency-Key` Replay Storage (`requestHash` Persistence)**:
   - ASD §2 requires `Idempotency-Key` (`16..128` chars) on consequential commands marked `K` (`API-015`, `028`, `031`, `034`, `037`, `039`, `043`–`049`, `054`, `056`–`059`, `062`, `072`, `073`, `075`).
   - DSS v1.1 models `orders.payloadHash` + `(customerId, idempotencyKey)` and unique `operationKey` on `inventorymovements`, `orderstatushistories`, `auditlogs`, and `operationjobs`, **but does NOT include a 24th generic idempotency collection**.
   - **Rule**: Do NOT silently invent a 24th collection. Before Stage 02 schema freeze, resolve whether to amend DSS v1.1 records (`operationKey` + `requestHash` + minimal safe result identifier) or add an approved idempotency table amendment. Until resolved, `packages/contracts` provides canonical payload hashing (`canonicalJson` + `sha256`) and header schema validation without fabricating persistence.
2. **Exact Security / Rate-Limit Constants**:
   - Password complexity/length bounds, Auth.js cookie/session lifetime, socket token lifetime, heartbeat interval/timeout cutoff, quote `validUntil` duration, OTP per-order aggregate failure limit, and endpoint rate-limit thresholds (`AUTH`, `OTP`, `CHECKOUT`, `CHAT`, `GPS`, `INTERNAL`) must be pinned via deployment config prior to Stage 03/10/14.
3. **Media Upload & Staff Activation Refinements**:
   - Exact raster MIME allowlist and file-size cap (proposed 5 MB), signed `uploadRef` structure/TTL (`API-018`), and existing-account conflict handling during staff activation (`API-011`) to be finalized alongside Stage 03/05 provider setup.
4. **Canonical Transport & Query Rules Confirmed**:
   - No `/v1` prefix on REST URLs.
   - Transport exceptions to standard JSON `{ success, data, meta?, correlationId }` envelope: `API-006` Auth.js native routes (`/api/auth/[...nextauth]`) and `API-040` raw-body Stripe webhook (`{ received: true }`).
   - Courier presence derived from `users.status === "Active"` + `users.isAvailable` + `lastSeenAt` cutoff (no persisted `isOnline` boolean).
   - `driver-location-update` uses `accuracyMeters` (mapped from TAD `accuracy`) and `streamEpoch`.

---

## 4. Missing Upstream Artifacts & Owner Action Required

- **Stage 00 Artifact Absence**: `docs/stage-00-scope-and-decisions.md` was absent at Stage 01 start; this register serves as the canonical workspace record.
- **Stage 01 Local Verification Dependencies**:
  - Target runtime is **Node.js 24 LTS** (pinned in `.nvmrc`, `package.json` `engines`, and `.github/workflows/ci.yml`).
  - Live database readiness (`GET /api/health/ready` -> `200 ready`) and Stage 02+ transaction tests require a reachable **MongoDB replica-set URI** (`MONGODB_URI`).
