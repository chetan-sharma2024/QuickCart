# QuickCart Stage 01 — Setup, Environment & Verification Guide

## 1. Prerequisites

- **Target Node.js**: `Node.js 24 LTS` (`.nvmrc` pinned to `24`; `package.json` `engines` specifies `>=24.0.0 <25.0.0`).
- **Package Manager**: `npm >= 10.9.0`.
- **Database (for `API-082 /api/health/ready` `200 ready`)**: Reachable MongoDB replica-set instance (`MONGODB_URI`). Stage 01 contains zero database schemas/migrations; Stage 02 adds models and multi-document ACID transactions requiring a replica set.

---

## 2. Environment Ownership (Stage 01)

Copy `.env.example` values into untracked `.env.local` (never commit secrets):

- `apps/web` reads: `ENVIRONMENT`, `NODE_ENV`, `LOG_LEVEL`, `MONGODB_URI`, `APP_ORIGIN`, `NEXT_PUBLIC_SOCKET_URL`.
- `apps/realtime` reads: `ENVIRONMENT`, `NODE_ENV`, `LOG_LEVEL`, `MONGODB_URI`, `PORT`, `SOCKET_ALLOWED_ORIGINS`.
- Provider secrets (Google OAuth, Stripe, Cloudinary, Email, SMS, OTP HMAC/AEAD) are **not** used in Stage 01.

---

## 3. Disposable Local MongoDB Replica Set

### Windows PowerShell

```powershell
docker run -d --name quickcart-mongo -p 27017:27017 mongo:8.0 --replSet rs0
Start-Sleep -Seconds 3
docker exec quickcart-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"
$env:MONGODB_URI="mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0"
```

### Linux / macOS Bash

```bash
docker run -d --name quickcart-mongo -p 27017:27017 mongo:8.0 --replSet rs0
sleep 3
docker exec quickcart-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"
export MONGODB_URI="mongodb://127.0.0.1:27017/quickcart_local?replicaSet=rs0"
```

---

## 4. Install, Run, and Verify Commands

Works identically in Windows PowerShell and Linux/macOS shells:

```bash
npm ci
npm run env:check
npm run format:check
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm run security:scan
```

### Start Both Runtimes Locally

Terminal 1 (`apps/web` on port `3000`):
```bash
npm run dev:web
```

Terminal 2 (`apps/realtime` on port `4000`):
```bash
npm run dev:realtime
```

### Probe Health Endpoints

```bash
curl -i http://127.0.0.1:3000/api/health/live
curl -i http://127.0.0.1:3000/api/health/ready
curl -i http://127.0.0.1:4000/health/live
curl -i http://127.0.0.1:4000/health/ready
```
