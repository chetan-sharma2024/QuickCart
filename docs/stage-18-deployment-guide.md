# QuickCart Release 1.0 — Beginner-Friendly Cloud Deployment Guide (Stage 18)

This guide explains step-by-step how to take QuickCart from your workspace code to a running **Staging** and **Production** environment using free/standard cloud accounts, even if you have never deployed a two-service Node.js application before.

---

## How QuickCart Fits Together (2-Service Architecture)

QuickCart runs as two separate processes sharing one MongoDB Atlas database:
1. **Web Application (`apps/web`) — Hosted on Vercel**:
   - Next.js `16.5.0` App Router (`Node.js 24 LTS`).
   - Serves customer pages, admin pages, courier pages, and all `83` HTTP API routes (`/api/*`), including Auth.js login and the Stripe webhook endpoint.
2. **Realtime & Worker Service (`apps/realtime`) — Hosted on Render (or Railway/Fly.io)**:
   - Persistent always-on `Node.js 24 LTS` server (`node dist/index.js`).
   - Runs the Socket.io live server (`/socket.io`), background workers (`EventOutbox`, `ReservationExpiry`, `OfferExpiry`, `WebhookInbox`, `OperationJob` payments/refunds/email/SMS/media cleanup/retention), and health endpoints (`/health/live`, `/health/ready`).
3. **Database — Hosted on MongoDB Atlas**:
   - Must be an Atlas **Replica Set** (`M0` free sandbox or `M10+` dedicated) because QuickCart uses multi-document ACID transactions (`withTransaction`). Do not use a standalone MongoDB instance.

---

## Important Safety Rules Before You Start

- **Staging First, Always**: Deploy and fully test **Staging** with test-mode Stripe keys and staging secrets before creating or touching **Production**.
- **Keep Environments Isolated**: Never reuse the same `MONGODB_URI`, `AUTH_SECRET`, `SOCKET_TOKEN_*`, `OTP_*`, or `STRIPE_*` keys between Staging and Production.
- **Keep Stripe in Test Mode by Default (`Decision D-02`)**: Release 1.0 stays in Stripe Test Mode (`sk_test_...`, `whsec_...`, `STRIPE_LIVE_MODE_APPROVED=false`) until commercial/tax/merchant legal sign-off is explicitly approved.
- **No Secrets in Code or Git**: Only paste real keys into Vercel, Render, or GitHub Actions secret managers—never into `.env.example`, Git commits, or `NEXT_PUBLIC_*` variables.

---

## Step 1 — Push Code to GitHub & Set Up Repository Protections

- **Service**: GitHub
- **Where to click**: Repository -> `Settings` -> `Branches` and `Environments`
- **Project values needed**: Create two GitHub Environments named `staging` and `production`.
- **Where values are stored**: GitHub Repository Settings -> Environments (`staging`, `production`) secrets/variables.
- **How to configure**:
  1. Push the QuickCart repository (`apps/`, `packages/`, `scripts/`, `docs/`, `.nvmrc`, `package.json`, `package-lock.json`) to your GitHub `main` branch. Verify `.env.local` and `.env*` files are ignored by `.gitignore` and never committed.
  2. In GitHub `Settings -> Branches`, add a branch protection rule for `main` requiring pull requests and passing `.github/workflows/ci.yml` (`QuickCart CI`) status checks.
  3. In GitHub `Settings -> Environments`, create:
     - `staging` environment (optionally allow automated/operator dispatch).
     - `production` environment with **Required reviewers** enabled so nobody can trigger `.github/workflows/release.yml` to production without manual approval.
- **Verification**: Open the GitHub `Actions` tab and confirm `QuickCart CI` appears and runs cleanly on `main`.
- **Common errors**:
  - *Error*: CI fails on `npm ci` -> Make sure `package-lock.json` is committed and up to date.

---

## Step 2 — Create Separate MongoDB Atlas Replica-Set Clusters (Staging & Production)

- **Service**: MongoDB Atlas (`https://cloud.mongodb.com`)
- **Where to click**: `Database` -> `+ Create`
- **Project values needed**:
  - Staging database name in URI: `quickcart_staging` (NOT `_local` or `_test`)
  - Production database name in URI: `quickcart_prod`
  - Connection format: `mongodb+srv://<username>:<password>@<cluster-host>/quickcart_staging?retryWrites=true&w=majority&appName=quickcart`
- **Where values are stored**:
  - Staging URI -> Staging Vercel `MONGODB_URI` & Staging Render `MONGODB_URI`
  - Production URI -> Production Vercel `MONGODB_URI` & Production Render `MONGODB_URI`
- **How to configure**:
  1. Create a **Staging** project/cluster (e.g., free `M0` replica set) and a separate **Production** project/cluster (`M10+` with Continuous Cloud Backup enabled for `RPO <= 24h`).
  2. Under `Database Access`, create least-privilege `readWrite` database users (different usernames and strong randomly generated passwords for Staging vs Production).
  3. Under `Network Access`, allow access from your Vercel and Render outbound IP ranges (or temporary `0.0.0.0/0` only with strong password auth if Vercel dynamic IPs are used; upgrade to PrivateLink/IP allowlists in Production where supported).
  4. Click `Connect -> Drivers -> Node.js` and copy the `mongodb+srv://...` connection string, adding `/quickcart_staging` or `/quickcart_prod` before the `?`.
  5. Confirm automated cloud backups / snapshots are **ON** for the Production cluster.
- **Verification**: Run locally against Staging URI only: `MONGODB_URI="<staging-uri>" npm run db:migrate -- --plan`.
- **Common errors**:
  - *Error*: `Replica set topology required` -> Do not use a standalone single `mongod` server without `--replSet rs0` or Atlas `mongodb+srv://`.
  - *Error*: `ENV_INVALID: Production ENVIRONMENT must not point to localhost or test/local database names` -> Ensure URI database path uses `quickcart_staging` or `quickcart_prod`.

---

## Step 3 — Generate Cryptographic Keys Locally (Do Not Commit Them)

Before setting up Vercel and Render, generate unique random keys (`>= 64` hex chars) in your local terminal for **each** environment separately:

```bash
# Run once per secret key (use separate values for Staging vs Production)
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

You need **distinct** random keys for each of the following in Staging, and a fresh set in Production:
1. `AUTH_SECRET`
2. `ACCOUNT_TOKEN_HMAC_KEY`
3. `ACCOUNT_MESSAGE_ENCRYPTION_KEY` (64 hex chars / 32 bytes for AES-256-GCM)
4. `OTP_ENCRYPTION_KEY` (64 hex chars / 32 bytes)
5. `OTP_HMAC_KEY` (**must differ from `OTP_ENCRYPTION_KEY`**)
6. Socket token keypair (recommended Ed25519 PEM pair, or a `>= 32`-char HMAC secret):
   ```bash
   # Ed25519 keypair (copy multiline PEM or single-line \n escaped PEM per host UI):
   node -e "const c=require('node:crypto'); const {publicKey,privateKey}=c.generateKeyPairSync('ed25519',{publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}}); console.log('SIGNING:\n'+privateKey); console.log('VERIFY:\n'+publicKey);"
   ```
   - Store **Private key** ONLY in `SOCKET_TOKEN_SIGNING_KEY` (`apps/web` / Vercel).
   - Store **Public key** ONLY in `SOCKET_TOKEN_VERIFY_KEY` (`apps/realtime` / Render).

---

## Step 4 — Create the Persistent Realtime & Worker Service (`apps/realtime` on Render)

Deploy **`apps/realtime` first** (or reserve its HTTPS URL) because `apps/web` needs `NEXT_PUBLIC_SOCKET_URL` during build.

- **Service**: Render (`https://dashboard.render.com`) -> `New +` -> `Web Service`
- **Where to configure**: Service Build & Deploy settings + Environment Variables
- **Project values needed**:
  - **Root Directory**: *(leave blank — monorepo root)*
  - **Runtime**: `Node` (pinned to Node 24 via `.nvmrc`)
  - **Build Command**: `npm ci && npm run build:packages && npm run build --workspace=apps/realtime`
  - **Start Command**: `npm run start --workspace=apps/realtime`
  - **Health Check Path**: `/health/ready`
  - **Plan / Scaling**: Choose an always-on instance (`Starter` or higher — **must NOT auto-scale >1 instance** or sleep, because QuickCart uses in-memory Socket.io rooms and background worker leases on one persistent instance in Release 1.0).
- **Where values are stored**: Render Service -> `Environment` tab (Staging service, then separate Production service).
- **Required env vars on Render** (see `docs/stage-18-env-reference.md` for full table):
  - `ENVIRONMENT=staging` (or `production`), `NODE_ENV=production`, `LOG_LEVEL=info`
  - `MONGODB_URI`, `APP_ORIGIN` (HTTPS Vercel web URL), `SOCKET_ALLOWED_ORIGINS` (exact HTTPS Vercel web URL, no trailing slash)
  - `SOCKET_TOKEN_VERIFY_KEY`
  - `ACCOUNT_TOKEN_HMAC_KEY`, `ACCOUNT_MESSAGE_ENCRYPTION_KEY`
  - `OTP_ENCRYPTION_KEY`, `OTP_ENCRYPTION_KEY_ID=enc-v1`, `OTP_HMAC_KEY`, `OTP_HMAC_KEY_ID=hmac-v1`
  - `EMAIL_PROVIDER_KEY`, `EMAIL_FROM`, `SMS_PROVIDER_KEY`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  - `STRIPE_SECRET_KEY`, `STRIPE_API_VERSION=2026-11-18.endive`, `STRIPE_LIVE_MODE_APPROVED=false`
  - `RETENTION_CLEANUP_ENABLED=false`, `D04_RETENTION_POLICY_APPROVED=false`
- **Verification**: Open `https://<your-render-realtime-url>/health/live` -> HTTP `200 {"success":true,"data":{"status":"ok"},...}`. Open `/health/ready` once MongoDB URI is connected -> HTTP `200 {"status":"ready"}`.
- **Common errors**:
  - *Error*: `ENV_INVALID` on boot -> Check `APP_ORIGIN` and `SOCKET_ALLOWED_ORIGINS` start with `https://`, contain no trailing `/` or `*`, and `OTP_HMAC_KEY !== OTP_ENCRYPTION_KEY`.
  - *Error*: Free tier sleeps -> Upgrade off sleeping free tier; sleeping breaks live Socket.io tracking/chat and background expiry/outbox workers.

---

## Step 5 — Deploy the Web App (`apps/web` on Vercel)

- **Service**: Vercel (`https://vercel.com`) -> `Add New...` -> `Project`
- **Where to configure**: Project `Build & Development Settings` + `Environment Variables`
- **Project values needed**:
  - **Framework Preset**: `Next.js`
  - **Root Directory**: *(leave as monorepo root `.`, OR use `apps/web` ONLY with monorepo ignore rules — keeping monorepo root `.` works out of the box with root `npm` workspaces)*:
    - If Root Directory is `.` (recommended):
      - **Build Command**: `npm run build:packages && npm run build --workspace=apps/web`
      - **Output Directory**: `apps/web/.next`
      - **Install Command**: `npm ci`
    - **Node.js Version**: `24.x` (matches `.nvmrc`)
- **Where values are stored**: Vercel Project -> `Settings -> Environment Variables` (configure `Preview` and `Production` scopes separately, or create two Vercel projects: `quickcart-staging` and `quickcart-prod`).
- **Required env vars on Vercel**:
  - `ENVIRONMENT=staging` (in Staging) / `ENVIRONMENT=production` (in Production)
  - `NODE_ENV=production`
  - `MONGODB_URI`, `APP_ORIGIN` (`https://...`), `AUTH_URL` (`https://...`), `NEXT_PUBLIC_SOCKET_URL` (`https://<render-realtime-url>`)
  - `AUTH_SECRET`, `SOCKET_TOKEN_SIGNING_KEY`
  - `ACCOUNT_TOKEN_HMAC_KEY`, `ACCOUNT_MESSAGE_ENCRYPTION_KEY`
  - `OTP_ENCRYPTION_KEY`, `OTP_ENCRYPTION_KEY_ID=enc-v1`, `OTP_HMAC_KEY`, `OTP_HMAC_KEY_ID=hmac-v1`
  - `NEXT_PUBLIC_MAP_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png`, `NEXT_PUBLIC_MAP_TILE_ATTRIBUTION="© OpenStreetMap contributors"`
  - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (optional)
  - `EMAIL_PROVIDER_KEY`, `EMAIL_FROM`, `SMS_PROVIDER_KEY`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  - `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_VERSION=2026-11-18.endive`, `STRIPE_LIVE_MODE_APPROVED=false`
- **Important Note on `NEXT_PUBLIC_*`**: `NEXT_PUBLIC_SOCKET_URL`, `NEXT_PUBLIC_MAP_TILE_URL`, and `NEXT_PUBLIC_MAP_TILE_ATTRIBUTION` are baked into the browser JavaScript bundle at build time. If you change them later, you **must trigger a fresh Vercel rebuild**.
- **Verification**:
  - `curl -i https://<your-vercel-url>/api/health/live` -> `200 ok`
  - `curl -i https://<your-vercel-url>/api/health/ready` -> `200 ready`
- **Common errors**:
  - *Error*: Socket shows disconnected in browser -> Rebuild Vercel after setting `NEXT_PUBLIC_SOCKET_URL` AND confirm Render's `SOCKET_ALLOWED_ORIGINS` matches Vercel's exact origin (`https://...` without trailing slash).

---

## Step 6 — Set Up Google OAuth (Optional Sign-In with Google)

If you want customers to sign in or link accounts with Google (Credentials email/password sign-in works without this):

- **Service**: Google Cloud Console (`https://console.cloud.google.com`)
- **Where to click**: `APIs & Services` -> `OAuth consent screen` & `Credentials` -> `Create OAuth client ID (Web application)`
- **Project values needed**:
  - **Authorized JavaScript origins**: `https://<your-vercel-domain>` (create separate OAuth clients for Staging and Production)
  - **Authorized redirect URIs**: `https://<your-vercel-domain>/api/auth/callback/google`
- **Where values are stored**: Vercel (`apps/web`) env vars `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. (`apps/realtime` does NOT need these.)
- **Verification**: Visit `https://<your-vercel-domain>/login` — "Continue with Google" button appears and redirects to Google consent screen cleanly.
- **Common errors**:
  - *Error*: `redirect_uri_mismatch` -> Verify `AUTH_URL` on Vercel equals `https://<your-vercel-domain>` and the callback URL ends with `/api/auth/callback/google` with exact scheme/subdomain.
  - *Error*: Env validation fails -> Both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` must be set together or both omitted.

---

## Step 7 — Configure Stripe Test Mode & Webhooks (`Decision D-02`)

Release 1.0 uses Stripe **Test Mode** until commercial/tax/merchant legal sign-off is complete.

- **Service**: Stripe Dashboard (`https://dashboard.stripe.com` with **Test mode** toggle ON)
- **Where to click**: `Developers` -> `API keys` and `Developers` -> `Webhooks` -> `Add endpoint`
- **Project values needed**:
  - **Secret Key**: `sk_test_...` (use separate test keys or separate Stripe sandbox accounts if desired for Staging vs Production test-mode)
  - **Webhook Endpoint URL**: `https://<your-vercel-domain>/api/webhooks/stripe`
  - **Events to listen for**:
    - `checkout.session.completed`
    - `checkout.session.expired`
    - `payment_intent.succeeded`
    - `payment_intent.payment_failed`
    - `refund.created`
    - `refund.updated`
    - `refund.failed`
    - `charge.refunded`
  - **Webhook Signing Secret**: `whsec_...`
- **Where values are stored**:
  - Vercel (`apps/web`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_VERSION=2026-11-18.endive`, `STRIPE_LIVE_MODE_APPROVED=false`
  - Render (`apps/realtime`): `STRIPE_SECRET_KEY`, `STRIPE_API_VERSION=2026-11-18.endive`, `STRIPE_LIVE_MODE_APPROVED=false`
- **Verification**: In Stripe Dashboard Webhooks, send a test webhook event to `/api/webhooks/stripe` -> verify HTTP `200 {"received":true}` and check Stripe test payments in `/admin/payments`.
- **Common errors**:
  - *Error*: `400 INVALID_SIGNATURE` -> You copied the CLI `whsec_...` secret instead of the Dashboard Webhook Endpoint's signing secret, or mixed Staging/Production secrets.
  - *Error*: `ENV_INVALID` mentioning `STRIPE_LIVE_MODE_APPROVED` -> You accidentally pasted an `sk_live_...` key. Switch back to `sk_test_...`.

---

## Step 8 — Configure Cloudinary Image Storage

- **Service**: Cloudinary (`https://cloudinary.com`)
- **Where to click**: Dashboard -> `Programmable Media` -> `Product Environment Credentials`
- **Project values needed**:
  - `CLOUDINARY_CLOUD_NAME`
  - `CLOUDINARY_API_KEY`
  - `CLOUDINARY_API_SECRET`
  - `CLOUDINARY_UPLOAD_FOLDER` (recommended: `quickcart_staging` for Staging, `quickcart_prod` for Production so Staging test cleanups never overlap Production folders)
  - `MEDIA_MAX_UPLOAD_BYTES=5242880`
- **Where values are stored**: Both **Vercel (`apps/web`)** (for `POST /api/media/upload` product/avatar uploads) and **Render (`apps/realtime`)** (for abandoned/replaced media cleanup worker). Never prefix with `NEXT_PUBLIC_`.
- **Verification**: Sign in as Admin -> `/admin/products/new` -> upload a product PNG/JPEG -> verify it returns a Cloudinary URL and saves cleanly.
- **Common errors**:
  - *Error*: Env fails on startup -> All three (`CLOUD_NAME`, `API_KEY`, `API_SECRET`) must be set together.

---

## Step 9 — Configure Email (Resend) & SMS OTP (Twilio)

QuickCart sends email verification, password reset, and staff invite emails through Resend, and phone verification OTP codes through Twilio (inside encrypted `AccountMessage` worker jobs in `apps/realtime`).

1. **Email (Resend — `https://resend.com`)**:
   - **Where to click**: `Domains` (verify your sending domain) -> `API Keys` -> `Create API Key`
   - **Values**:
     - `EMAIL_PROVIDER_KEY`: `re_...`
     - `EMAIL_FROM`: `QuickCart <no-reply@your-verified-domain.com>`
   - **Where stored**: **Both Vercel (`apps/web`) and Render (`apps/realtime`)**. (If unset, QuickCart captures notifications internally instead of delivering real emails.)
2. **SMS (Twilio — `https://console.twilio.com`)**:
   - **Where to click**: Account Dashboard (`Account SID`, `Auth Token`) + `Phone Numbers` -> `Manage` -> `Active numbers`
   - **Value format** (strictly 3 colon-separated fields):
     `SMS_PROVIDER_KEY="<AccountSID>:<AuthToken>:<E164FromNumber>"`
     (Example format: `ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:your_auth_token:+15551234567`)
   - **Where stored**: **Both Vercel (`apps/web`) and Render (`apps/realtime`)**.
- **Common errors**:
  - *Error*: Emails land in spam or return 403 -> Verify DNS records (SPF/DKIM) on Resend for the exact domain used in `EMAIL_FROM`.
  - *Error*: `SMS_PROVIDER_KEY must use format <accountSid>:<authToken>:<fromNumber>` -> Check no missing colons or blank segments.

---

## Step 10 — Connect Map Tiles (`Leaflet`)

- **Service**: OpenStreetMap standard tiles (default) or MapTiler/Thunderforest/self-hosted HTTPS tile CDN
- **Where stored**: Vercel (`apps/web`) `NEXT_PUBLIC_MAP_TILE_URL` & `NEXT_PUBLIC_MAP_TILE_ATTRIBUTION`
- **Production Note**: Public OpenStreetMap tile servers throttle heavy commercial traffic under OSM's Tile Usage Policy. For real public launch traffic, configure a commercial HTTPS tile template URL in `NEXT_PUBLIC_MAP_TILE_URL` (e.g., `https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=<client-public-tile-token>`).
- **Verification**: Open `/admin/settings` and `/orders/[id]/tracking` on desktop and mobile; verify map tiles render without mixed-content browser warnings.

---

## Step 11 — Run Database Migrations, Bootstrap First Admin & Configure Store Settings

Run these one-time commands from a secure operator shell (or protected CI job) pointing to your target Staging or Production `MONGODB_URI`:

1. **Inspect Migration Plan** (dry run, zero writes):
   ```bash
   ENVIRONMENT=staging NODE_ENV=production MONGODB_URI="<uri>" npm run db:migrate -- --plan
   ```
2. **Apply Stage 02–16 Additive Collections & Indexes**:
   ```bash
   ENVIRONMENT=staging NODE_ENV=production MONGODB_URI="<uri>" npm run db:migrate -- --apply
   ```
3. **Verify Live Replica Set, 23 Collections, Indexes & Query Explain Plans**:
   ```bash
   ENVIRONMENT=staging NODE_ENV=production MONGODB_URI="<uri>" npm run db:verify -- --live
   ```
4. **NEVER run `db:seed:dev` against Staging or Production** (it explicitly aborts outside `local`/`test`). Instead, bootstrap your first active Admin user interactively:
   ```bash
   ENVIRONMENT=staging NODE_ENV=production MONGODB_URI="<uri>" npm run admin:bootstrap
   ```
   *(Enter email, name, E.164 phone number, and password interactively when prompted.)*
5. **Configure Store Settings (`M16 /admin/settings`)**:
   - Sign in with the Admin account -> go to `/admin/settings`.
   - Set Store Name, Contact Phone, Timezone (`Asia/Kolkata`), Currency (`INR` — locks after first order), Service Center Lat/Lng pin, Service Radius (`5` km baseline), Minimum Subtotal, Delivery Fee, Free-Delivery Threshold, Courier Payout, Operating Hours, Enabled Payment Methods (`cod` and/or `stripe`), and toggle Ordering Enabled ON when ready for smoke tests.

---

## Step 12 — Verify Staging Smoke & Promote to Production via Protected Release Gate

1. Complete every check in `docs/stage-18-launch-checklists.md` (Section 1: Staging Verification Checklist).
2. Obtain owner sign-off (`G5`) covering Store Settings (`D-01`), Tax/Stripe Mode (`D-02`), OTP/Messaging (`D-03`), Retention (`D-04`), and Backup (`D-05`).
3. Run `.github/workflows/release.yml` via GitHub Actions `Run workflow`:
   - First validate `staging` with `confirm_g5_signoff = false`.
   - After G5 sign-off, validate `production` with `confirm_g5_signoff = true` and manually approve the `production` GitHub Environment gate.
4. Deploy Production Render (`apps/realtime`) first, wait for `/health/ready` = `200 ready`, then deploy Production Vercel (`apps/web`), run `db:migrate -- --apply` + `db:verify -- --live` + `admin:bootstrap` on Production DB, and execute the Controlled Production Smoke Checklist.
5. Configure uptime monitors on both `/api/health/live`, `/api/health/ready`, and Render `/health/ready`, and monitor continuously per the Post-Launch Stabilization Plan (`docs/stage-18-launch-checklists.md`).
