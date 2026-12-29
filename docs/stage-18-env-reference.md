# QuickCart Release 1.0 — Complete Environment Variable Reference (Stage 18)

All environment variables below are validated at startup via `@quickcart/contracts` (`parseWebEnv`, `parseRealtimeEnv`, and `npm run env:check`). Validation errors automatically redact secret values. **Never store real secrets in Git, `.env.example`, or client-exposed `NEXT_PUBLIC_*` variables.**

---

## 1. Shared Core Runtime & Database Variables

| Variable | Req/Opt | Secret/Public | Consumers | Build/Run | Local / Test | Staging / Prod | Source / Provider | Validation Rule | Rotation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ENVIRONMENT` | Req | Public | Web, Realtime, Scripts | Build + Run | `local` or `test` | `staging` or `production` | Host env | Enum (`local\|test\|preview\|staging\|production`); `dev` maps to `local` | Static |
| `NODE_ENV` | Req | Public | Web, Realtime, Next.js | Build + Run | `development` or `test` | `production` | Vercel/Render | Must equal `production` when `ENVIRONMENT=production` | Static |
| `MONGODB_URI` | Req (deployed) | Secret | Web, Realtime, Migrations | Runtime only | Optional (or `?replicaSet=rs0`) | **Required** (`mongodb+srv://...`) | MongoDB Atlas | Valid URI; forbids `localhost`/`_local`/`_test` DB in prod; forbids `_prod` in test | Dual DB user window, update Web+Realtime, revoke old user |
| `LOG_LEVEL` | Opt (`info`) | Public | Web, Realtime | Runtime | `debug` or `info` | `info` | Operator config | `debug \| info \| warn \| error` | No secret |

---

## 2. Web & Realtime Transport & Auth Variables

| Variable | Req/Opt | Secret/Public | Consumers | Build/Run | Local / Test | Staging / Prod | Source / Provider | Validation Rule | Rotation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `APP_ORIGIN` | Req | Public | Web, Realtime | Build + Run | `http://localhost:3000` | Exact `https://` web URL | Vercel domain | Valid URL; forbids loopback and non-`https://` in staging/prod | Redeploy on domain change |
| `ALLOWED_DEV_ORIGINS` | Opt | Public | Web (`next dev` only) | Dev only | Optional | Ignored in prod | Operator config | Comma-separated hostnames or URLs merged into `next.config.ts` `allowedDevOrigins` alongside `localhost`, `127.0.0.1`, `::1`, `APP_ORIGIN`, and `AUTH_URL` | No secret |
| `NEXT_PUBLIC_SOCKET_URL` | Req | **Client-Public** | Web browser (`SocketProvider`) | **Build-time** + Run | `http://localhost:4000` | Exact `https://` Render URL | Render domain | Valid URL; forbids loopback and non-`https://` in staging/prod; **requires Vercel rebuild if changed** | Redeploy Web |
| `PORT` | Opt (`4000`) | Public | Realtime | Runtime | `4000` | Render injected `PORT` | Render | Integer `1..65535` | Managed by Render |
| `SOCKET_ALLOWED_ORIGINS` | Req | Public | Realtime Socket.io CORS/WS | Runtime | `http://localhost:3000` | Exact `https://` Vercel URL(s) | Render env | Comma-separated origins; forbids `*`, trailing paths, loopback, non-`https://` in staging/prod | Update + restart Realtime |
| `AUTH_SECRET` | Req (deployed) | **Secret** | Web (`Auth.js v5`) | Runtime | Optional (ephemeral in dev) | **Required** (`>=32` chars) | Generated 32-byte hex | Fails in staging/prod if `<32` chars | Invalidates existing login JWT cookies immediately |
| `AUTH_URL` | Req (deployed) | Public | Web (`Auth.js v5`) | Runtime | `http://localhost:3000` | Exact `https://` Vercel URL | Vercel domain | Valid URL; forbids loopback & non-`https://` in staging/prod; defaults to `APP_ORIGIN` | Redeploy Web |
| `GOOGLE_CLIENT_ID` | Opt | Public/OAuth | Web | Runtime | Optional | Optional (paired) | Google Cloud OAuth | Must pair with `GOOGLE_CLIENT_SECRET` | Update in Google + Vercel |
| `GOOGLE_CLIENT_SECRET` | Opt | **Secret** | Web | Runtime | Optional | Optional (paired) | Google Cloud OAuth | Must pair with `GOOGLE_CLIENT_ID` | Rotate in Google -> update Vercel -> revoke old |
| `SOCKET_TOKEN_SIGNING_KEY` | Req (deployed) | **Secret** | Web **ONLY** | Runtime | Optional (ephemeral) | **Required** (`>=32` chars / Ed25519 private PEM) | Generated locally | Required in staging/prod (`>=32` chars) | Rotate Web+Realtime keys cleanly during maintenance |
| `SOCKET_TOKEN_VERIFY_KEY` | Req (deployed) | Public/Verify | Realtime **ONLY** | Runtime | Optional | **Required** (`>=32` chars / Ed25519 public PEM) | Generated locally | Required in staging/prod (`>=32` chars); matches signing key | Update paired with `SOCKET_TOKEN_SIGNING_KEY` |
| `SOCKET_TOKEN_TTL_SECONDS` | Opt (`120`) | Public | Web | Runtime | `120` | `60..120` | Config | Integer `30..900` | Static |
| `SOCKET_HEARTBEAT_INTERVAL_MS` | Opt (`25000`) | Public | Web, Realtime | Runtime | `25000` | `25000` | Config | Integer `5000..120000` | Static |
| `SOCKET_ACK_TIMEOUT_MS` | Opt (`5000`) | Public | Web, Realtime | Runtime | `5000` | `5000` | Config | Integer `500..30000` | Static |
| `SOCKET_SESSION_CHECK_INTERVAL_MS` | Opt (`10000`) | Public | Realtime | Runtime | `10000` | `10000` | Config | Integer `1000..60000` | Static |
| `INTERNAL_SOCKET_SECRET` | Unused | Secret | Disabled (`API-083`) | N/A | Leave unset | Leave unset (`STAGE_10_API_083_ENABLED=false`) | N/A | Ignored while in-process outbox worker handles broadcasts | N/A |

---

## 3. Account Messaging, Identity Policy & Security Keys

| Variable | Req/Opt | Secret/Public | Consumers | Build/Run | Local / Test | Staging / Prod | Source / Provider | Validation Rule | Rotation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ACCOUNT_TOKEN_HMAC_KEY` | Req (deployed) | **Secret** | Web, Realtime | Runtime | Optional | **Required** (`>=32` chars) | Generated 32-byte hex | Required in staging/prod (`>=32` chars); same value on Web & Realtime | Invalidates unconsumed email/reset/invite tokens (`API-003`/`016` resend recovers) |
| `ACCOUNT_MESSAGE_ENCRYPTION_KEY` | Req (deployed) | **Secret** | Web, Realtime | Runtime | Optional | **Required** (`>=32` chars) | Generated 32-byte hex | Required in staging/prod (`>=32` chars); same value on Web & Realtime | Drain pending `AccountMessage` jobs first before rotating |
| `EMAIL_PROVIDER_KEY` | Opt | **Secret** | Web, Realtime | Runtime | Unset (capture mode) | Recommended (`re_...`) | Resend | Non-empty string if set | Create new key in Resend -> update Web+Realtime -> revoke old |
| `EMAIL_FROM` | Opt | Public | Web, Realtime | Runtime | `QuickCart <no-reply@quickcart.local>` | Verified domain sender | Resend Domains | `3..200` chars | Static |
| `SMS_PROVIDER_KEY` | Opt | **Secret** | Web, Realtime | Runtime | Unset (capture mode) | Recommended | Twilio | Must match `<accountSid>:<authToken>:<fromNumber>` | Roll Twilio auth token -> update Web+Realtime |
| `AUTH_BCRYPT_COST` | Opt (`10`) | Public | Web | Runtime | `10` (or `>=4`) | `>=10` (`10..12`) | Config | Integer `4..14`; staging/prod requires `>=10` | Applies to new passwords |
| `AUTH_SESSION_MAX_AGE_SECONDS` | Opt (`604800`) | Public | Web | Runtime | `604800` (7d) | `604800` | Config | Integer `300..2592000` | Static |
| `AUTH_HEARTBEAT_CUTOFF_SECONDS` | Opt (`90`) | Public | Web, Realtime | Runtime | `90` | `90` | Config | Integer `15..3600` | Static |
| `EMAIL_VERIFY_TTL_MINUTES` | Opt (`1440`) | Public | Web | Runtime | `1440` | `1440` | Config | Integer `5..10080` | Static |
| `PASSWORD_RESET_TTL_MINUTES` | Opt (`30`) | Public | Web | Runtime | `30` | `30` | Config | Integer `5..1440` | Static |
| `STAFF_INVITE_TTL_HOURS` | Opt (`72`) | Public | Web | Runtime | `72` | `72` | Config | Integer `1..336` | Static |
| `OTP_TTL_MINUTES` | Opt (`30`) | Public | Web | Runtime | `30` | `30` | Config | Integer `1..120` | Static |
| `OTP_MAX_ATTEMPTS` | Opt (`5`) | Public | Web | Runtime | `5` | `5` | Config | Integer `1..20` | Static |
| `OTP_RESEND_COOLDOWN_SECONDS` | Opt (`60`) | Public | Web | Runtime | `60` | `60` | Config | Integer `10..3600` | Static |

---

## 4. Delivery OTP Dual-Key Ring, Maps & GPS Policy

| Variable | Req/Opt | Secret/Public | Consumers | Build/Run | Local / Test | Staging / Prod | Source / Provider | Validation Rule | Rotation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `OTP_ENCRYPTION_KEY` | Req (deployed) | **Secret** | Web, Realtime | Runtime | Required for trip start | **Required** (`>=32` chars) | Generated 32-byte hex | Required in staging/prod; **must differ from `OTP_HMAC_KEY`** | Zero-downtime dual-key rotation via `OTP_PREVIOUS_ENCRYPTION_KEY` |
| `OTP_ENCRYPTION_KEY_ID` | Opt (`enc-v1`) | Public | Web, Realtime | Runtime | `enc-v1` | `enc-v1` -> `enc-v2` | Config | `^[a-zA-Z0-9._-]{1,32}$` | Bump version string on rotation |
| `OTP_PREVIOUS_ENCRYPTION_KEY` | Opt | **Secret** | Web, Realtime | Runtime | Unset | Set during rotation | Prior active key | Must pair with `OTP_PREVIOUS_ENCRYPTION_KEY_ID` (`!=` active ID) | Clear after active trips complete |
| `OTP_PREVIOUS_ENCRYPTION_KEY_ID` | Opt | Public | Web, Realtime | Runtime | Unset | Set during rotation | Prior active ID | Must pair with `OTP_PREVIOUS_ENCRYPTION_KEY` | Clear with previous key |
| `OTP_HMAC_KEY` | Req (deployed) | **Secret** | Web, Realtime | Runtime | Required for trip start | **Required** (`>=32` chars) | Generated 32-byte hex | Required in staging/prod; **must differ from `OTP_ENCRYPTION_KEY`** | Zero-downtime dual-key rotation via `OTP_PREVIOUS_HMAC_KEY` |
| `OTP_HMAC_KEY_ID` | Opt (`hmac-v1`) | Public | Web, Realtime | Runtime | `hmac-v1` | `hmac-v1` -> `hmac-v2` | Config | `^[a-zA-Z0-9._-]{1,32}$` | Bump version string on rotation |
| `OTP_PREVIOUS_HMAC_KEY` | Opt | **Secret** | Web, Realtime | Runtime | Unset | Set during rotation | Prior active key | Must pair with `OTP_PREVIOUS_HMAC_KEY_ID` (`!=` active ID) | Clear after active trips complete |
| `OTP_PREVIOUS_HMAC_KEY_ID` | Opt | Public | Web, Realtime | Runtime | Unset | Set during rotation | Prior active ID | Must pair with `OTP_PREVIOUS_HMAC_KEY` | Clear with previous key |
| `OTP_MAX_TOTAL_FAILED_ATTEMPTS` | Opt (`15`) | Public | Web | Runtime | `15` | `15` | Config | Integer `5..100` | Static |
| `OTP_MAX_REGENERATIONS` | Opt (`3`) | Public | Web | Runtime | `3` | `3` | Config | Integer `1..20` | Static |
| `NEXT_PUBLIC_MAP_TILE_URL` | Opt | **Client-Public** | Web browser (Leaflet) | **Build-time** + Run | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | HTTPS tile template | OSM / MapTiler | Valid URL; must use `https://` in staging/prod | Rebuild Web if changed |
| `NEXT_PUBLIC_MAP_TILE_ATTRIBUTION` | Opt | **Client-Public** | Web browser (Leaflet) | **Build-time** + Run | `© OpenStreetMap contributors` | Provider attribution | Tile provider | `1..200` chars | Rebuild Web if changed |
| `GPS_MAX_ACCURACY_METERS` | Opt (`150`) | Public | Realtime | Runtime | `150` | `150` | Config | `10..1000` | Static |
| `GPS_MAX_FUTURE_SKEW_SECONDS` | Opt (`15`) | Public | Realtime | Runtime | `15` | `15` | Config | Integer `1..120` | Static |
| `GPS_MAX_AGE_SECONDS` | Opt (`60`) | Public | Realtime | Runtime | `60` | `60` | Config | Integer `5..300` | Static |
| `GPS_MIN_RATE_LIMIT_MS` | Opt (`1000`) | Public | Realtime | Runtime | `1000` | `1000` | Config | Integer `200..10000` | Static |
| `GPS_MIN_DISTANCE_METERS` | Opt (`25`) | Public | Realtime | Runtime | `25` | `25` | Config | `1..250` | Static |
| `GPS_TARGET_INTERVAL_MS` | Opt (`5000`) | Public | Web / Docs | Runtime | `5000` | `5000` | Config | Integer `1000..30000` | Static |
| `GPS_STALE_CHECK_INTERVAL_MS` | Opt (`5000`) | Public | Realtime | Runtime | `5000` | `5000` | Config | Integer `1000..60000` | Static |

---

## 5. Media (Cloudinary), Payments (Stripe), Background Workers, Retention & Monitoring

| Variable | Req/Opt | Secret/Public | Consumers | Build/Run | Local / Test | Staging / Prod | Source / Provider | Validation Rule | Rotation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `CLOUDINARY_CLOUD_NAME` | Opt (paired) | Public | Web, Realtime | Runtime | Optional | Recommended | Cloudinary | Must set all 3 `CLOUDINARY_*` vars together | Static |
| `CLOUDINARY_API_KEY` | Opt (paired) | Server Key | Web, Realtime | Runtime | Optional | Recommended | Cloudinary | Paired triple required if any set | Generate second key -> deploy -> delete old |
| `CLOUDINARY_API_SECRET` | Opt (paired) | **Secret** | Web, Realtime | Runtime | Optional | Recommended | Cloudinary | Paired triple required if any set | Rotate paired with API key |
| `CLOUDINARY_UPLOAD_FOLDER` | Opt (`quickcart`) | Public | Web, Realtime | Runtime | `quickcart` | `quickcart_staging` / `quickcart_prod` | Config | `^[a-zA-Z0-9_-]{1,64}$` | Static |
| `MEDIA_MAX_UPLOAD_BYTES` | Opt (`5242880`) | Public | Web | Runtime | `5242880` (5 MB) | `5242880` | Config | `102400..10485760` | Static |
| `CHECKOUT_QUOTE_TTL_SECONDS` | Opt (`300`) | Public | Web | Runtime | `300` | `300` | Config | Integer `30..3600` | Static |
| `STRIPE_SECRET_KEY` | Opt (paired in deployed) | **Secret** | Web, Realtime | Runtime | Optional (`sk_test_`) | Test mode `sk_test_...` (`D-02`) | Stripe | Must start `sk_test_`/`rk_test_`/`sk_live_`/`rk_live_`; `sk_live_` forbidden outside approved prod | Roll in Stripe -> update Web+Realtime |
| `STRIPE_WEBHOOK_SECRET` | Opt (paired in deployed) | **Secret** | Web **ONLY** | Runtime | Optional (`whsec_`) | Paired `whsec_...` in staging/prod | Stripe Webhooks | Must start `whsec_`; must pair with `STRIPE_SECRET_KEY` in staging/prod | Roll endpoint secret in Stripe -> update Vercel |
| `STRIPE_API_VERSION` | Opt | Public | Web, Realtime | Runtime | `2026-11-18.endive` | `2026-11-18.endive` | Pinned SDK | `4..64` chars | Coupled to `stripe` npm SDK |
| `STRIPE_LIVE_MODE_APPROVED` | Opt (`false`) | Public Guard | Web, Realtime | Runtime | `false` | `false` (`D-02` pending) | Owner approval | Can ONLY be `true` when `ENVIRONMENT=production` | Guardrail flag |
| `OUTBOX_POLL_INTERVAL_MS` | Opt (`1000`) | Public | Realtime | Runtime | `1000` | `1000` | Config (maps DVG `WORKER_POLL_MS`) | Integer `200..30000`; lease/attempts live in `DEFAULT_WORK_LEASE_CONFIG` (`30000`ms / `5`) | Static |
| `RESERVATION_EXPIRY_POLL_MS` | Opt (`5000`) | Public | Realtime | Runtime | `5000` | `5000` | Config | Integer `500..300000` | Static |
| `RESERVATION_EXPIRY_BATCH_LIMIT` | Opt (`50`) | Public | Realtime | Runtime | `50` | `50` | Config | Integer `1..500` | Static |
| `OFFER_EXPIRY_POLL_MS` | Opt (`5000`) | Public | Realtime | Runtime | `5000` | `5000` | Config | Integer `500..300000` | Static |
| `OFFER_EXPIRY_BATCH_LIMIT` | Opt (`50`) | Public | Realtime | Runtime | `50` | `50` | Config | Integer `1..500` | Static |
| `CHAT_RETENTION_DAYS` | Opt (`90`) | Public | Web, Realtime | Runtime | `90` | `90` | Config | Integer `1..3650` | Static |
| `CHAT_RATE_LIMIT_MAX_MESSAGES` | Opt (`20`) | Public | Web, Realtime | Runtime | `20` | `20` | Config | Integer `1..120` | Static |
| `CHAT_RATE_LIMIT_WINDOW_MS` | Opt (`10000`) | Public | Web, Realtime | Runtime | `10000` | `10000` | Config | Integer `1000..60000` | Static |
| `RETENTION_CLEANUP_ENABLED` | Opt (`false`) | Public Guard | Realtime | Runtime | `false` | `false` (`D-04` pending) | Owner approval | Must be `true` if `D04_RETENTION_POLICY_APPROVED=true` | Static |
| `D04_RETENTION_POLICY_APPROVED` | Opt (`false`) | Public Guard | Realtime | Runtime | `false` | `false` (`D-04` pending) | Owner approval | Requires `RETENTION_CLEANUP_ENABLED=true` | Static |
| `QUICKCART_ENABLE_APPROVED_RETENTION_TTL` | Opt (`false`) | Public Guard | Migrations, Realtime | Migrate/Run | `false` | `false` (`D-04` pending) | Owner approval | Keeps TTL retention indexes off until D-04 sign-off | Static |
| `ERROR_REPORTING_DSN` | Opt | URL/Ingest | Web, Realtime | Runtime | Optional | Optional HTTPS URL | Sentry/Monitor | Valid URL; must use `https://` in staging/prod | Rotate DSN in provider |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Opt | URL/Endpoint | Web, Realtime | Runtime | Optional | Optional HTTPS URL | OTLP collector | Valid URL; must use `https://` in staging/prod | Rotate endpoint/headers |
| `BOOTSTRAP_ADMIN_*` | CLI only | **Secret** | `scripts/bootstrap-admin.ts` | Operator CLI | Operator prompt | **Never store in Vercel/Render** | Operator shell | Temporary CLI-only inputs for first Admin creation (`EMAIL`, `NAME`, `PHONE`, `PASSWORD`) | Clear shell history after run |
| `QUICKCART_APPROVED_D05` | Opt (`false`) | Public Guard | `scripts/perf-probe.ts` | Operator CLI | `false` | `true` only after D-05 staging load-test approval | Owner approval | Keeps automated staging load probe disabled until Decision D-05 is approved | Static |

> **Legacy Auth.js aliases:** `packages/contracts/src/env.ts` also accepts `NEXTAUTH_SECRET` as a fallback alias for `AUTH_SECRET` and `NEXTAUTH_URL` as a fallback alias for `AUTH_URL`. Always prefer `AUTH_SECRET` and `AUTH_URL` in new environments.
