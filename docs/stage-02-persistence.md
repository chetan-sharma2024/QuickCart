# QuickCart Stage 02 — Persistence & Durable Work Foundation

This guide covers local replica-set setup (PowerShell and Bash), explicit index migrations, safe development seeding, and read-only `mongosh` verification queries for Stage 02.

---

## 1. Stage 02 Scope & Collection Inventory

Stage 02 introduces **five** explicit physical MongoDB collections (`autoIndex: false`):

1. `storesettings` (`StoreSettings`, DSS §9) — singleton `storeKey: "default"`, separate `version` and `adminGuardVersion` concurrency counters.
2. `notifications` (`Notification`, DSS §18) — user-scoped durable notices with unique `(userId, eventId, type)` deduplication.
3. `eventoutboxes` (`EventOutbox`, DSS §§18, 20) — transactional outbox with unique `eventId` and shared lease/retry state.
4. `auditlogs` (`AuditLog`, DSS §19) — strictly append-only governance audit trail with unique `operationKey`.
5. `operationjobs` (`OperationJob`, DSS §§19, 20) — durable background work with allowlisted `jobType` payloads and lease/recovery state.

> **Open Stage 00 Idempotency Decision**: Generic HTTP `Idempotency-Key` + `requestHash` replay persistence (`ASD §30`) remains pending owner approval on whether to extend DSS v1.1 records or ratify a 24th collection. Stage 02 enforces unique deduplication on `operationKey`, `eventId`, and `(userId, eventId, type)` without adding any unapproved collection.

---

## 2. Local Single-Node Replica Set & Environment Setup

Multi-document ACID transactions fail on a standalone `mongod` even when `{ ping: 1 }` succeeds. Start MongoDB with `--replSet rs0`:

### Windows PowerShell

```powershell
docker run -d --name quickcart-mongo -p 27017:27017 mongo:8.0 --replSet rs0
Start-Sleep -Seconds 3
docker exec quickcart-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"

$env:ENVIRONMENT="local"
$env:NODE_ENV="development"
$env:MONGODB_URI="mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0"
```

### Linux / macOS Bash

```bash
docker run -d --name quickcart-mongo -p 27017:27017 mongo:8.0 --replSet rs0
sleep 3
docker exec quickcart-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"

export ENVIRONMENT="local"
export NODE_ENV="development"
export MONGODB_URI="mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0"
```

*(Or store `MONGODB_URI` in untracked `.env.local`; never commit real credentials or print URIs in logs/errors.)*

---

## 3. Migrations, Safe Seeding & Tests

Run from the repository root:

```powershell
npm run env:check -- --strict-db
npm run db:migrate
npm run db:migrate
npm run db:seed:dev
npm run db:seed:dev
npm run test:unit
npm run test:integration
```

- `db:migrate` explicitly ensures the 5 collections exist, detects pre-existing duplicates or incompatible index options without altering data, and skips already-applied indexes.
- `db:seed:dev` refuses to run when `ENVIRONMENT=production` (or against `*_prod`/`*_production` database names), seeds `storesettings` (`storeKey: "default"`) with insert-only `$setOnInsert` semantics (`isOrderingEnabled: false`, `enabledPaymentMethods: []`, `location` omitted), and never overwrites modified settings on subsequent runs.
- Optional TTL indexes on `purgeAt` are **disabled by default** until Stage 00 D-04 retention rules are approved (`QUICKCART_ENABLE_APPROVED_RETENTION_TTL=true` only after approval; unresolved work never sets `purgeAt`).

---

## 4. Read-Only `mongosh` Inspection Commands

Use these read-only commands against your local container (`quickcart_local`):

```powershell
# Confirm replica set primary and collections (must show exactly the 5 Stage 02 collections)
docker exec quickcart-mongo mongosh "mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0" --quiet --eval "JSON.stringify({ setName: db.hello().setName, isPrimary: db.hello().isWritablePrimary, collections: db.getCollectionNames().sort() })"

# Inspect indexes across all 5 Stage 02 collections
docker exec quickcart-mongo mongosh "mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0" --quiet --eval "['storesettings','notifications','eventoutboxes','auditlogs','operationjobs'].forEach(c => { print('=== ' + c + ' ==='); printjson(db.getCollection(c).getIndexes()); })"

# Inspect seeded StoreSettings singleton without modifying data
docker exec quickcart-mongo mongosh "mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0" --quiet --eval "printjson(db.storesettings.findOne({ storeKey: 'default' }))"

# Inspect work-queue counts by status
docker exec quickcart-mongo mongosh "mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0" --quiet --eval "printjson({ operationjobs: db.operationjobs.aggregate([{ \$group: { _id: '\$status', count: { \$sum: 1 } } }]).toArray(), eventoutboxes: db.eventoutboxes.aggregate([{ \$group: { _id: '\$status', count: { \$sum: 1 } } }]).toArray(), auditlogsCount: db.auditlogs.countDocuments({}), notificationsCount: db.notifications.countDocuments({}) })"
```
