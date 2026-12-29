import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import {
  createInMemorySlidingWindowRateLimiter,
  generateEd25519SocketKeyPair,
  mintSocketToken,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import { createRealtimeServer } from '../apps/realtime/src/server.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    minMs: sorted.length > 0 ? Number((sorted[0] ?? 0).toFixed(2)) : 0,
    p50Ms: percentile(sorted, 50),
    p75Ms: percentile(sorted, 75),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted.length > 0 ? Number((sorted[sorted.length - 1] ?? 0).toFixed(2)) : 0,
  };
}

async function measureWarmApi(baseUrl: string, endpoint: string, iterations = 30) {
  const latencies: number[] = [];
  const statusCodes = new Set<number>();

  // Warmup 3 requests
  for (let i = 0; i < 3; i += 1) {
    await fetch(`${baseUrl}${endpoint}`, { cache: 'no-store' }).catch(() => undefined);
  }

  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    const res = await fetch(`${baseUrl}${endpoint}`, { cache: 'no-store' });
    await res.text();
    const elapsed = performance.now() - start;
    statusCodes.add(res.status);
    latencies.push(elapsed);
  }

  return {
    endpoint,
    statuses: [...statusCodes],
    ...summarize(latencies),
  };
}

async function measureSocketLoopback(iterations = 30) {
  const keys = generateEd25519SocketKeyPair();
  const userId = new Types.ObjectId().toHexString();
  const now = new Date();
  const userSnapshot: SocketIdentitySnapshot = {
    userId,
    role: 'delivery',
    status: 'Active',
    isAvailable: true,
    activeOrderId: null,
    activeAssignmentId: null,
    sessionVersion: 1,
  };
  const sessionSnapshot: SocketSessionSnapshot = {
    sessionId: 'sess_perf_probe_0001',
    userId,
    sessionVersion: 1,
    revokedAt: null,
    expiresAt: new Date(now.getTime() + 600_000),
  };

  const authStores: RealtimeAuthStores = {
    findUserById: (id) => Promise.resolve(id === userId ? userSnapshot : null),
    findSessionById: (sid) =>
      Promise.resolve(sid === sessionSnapshot.sessionId ? sessionSnapshot : null),
    findOrderById: () => Promise.resolve(null),
    findAssignmentById: () => Promise.resolve(null),
    getStoreSettings: () => Promise.resolve(null),
    touchUserLastSeen: () => Promise.resolve(true),
    touchSessionLastSeen: () => Promise.resolve(true),
    verifyAssignmentAccess: () => Promise.resolve(false),
  };

  const server = createRealtimeServer({
    listenPort: 0,
    enableDurableWorker: false,
    enableWebhookWorker: false,
    nowFn: () => new Date(),
    authStores,
    socketRateLimiter: createInMemorySlidingWindowRateLimiter(),
    rawEnv: {
      NODE_ENV: 'test',
      ENVIRONMENT: 'test',
      PORT: '4000',
      LOG_LEVEL: 'error',
      APP_ORIGIN: 'http://localhost:3000',
      SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
      SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
      SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
    },
  });

  const { port } = await server.start();
  const url = `http://127.0.0.1:${port}`;
  const token = mintSocketToken({
    userId,
    sessionId: sessionSnapshot.sessionId,
    sessionVersion: 1,
    role: 'delivery',
    ttlSeconds: 120,
    signingKey: keys.privateKeyPem,
    now,
  }).token;

  let socket: Socket | null = null;
  try {
    socket = await new Promise<Socket>((resolve, reject) => {
      const client = createSocketClient(url, {
        path: '/socket.io',
        transports: ['websocket'],
        autoConnect: false,
        reconnection: false,
        auth: { token },
        extraHeaders: { Origin: 'http://localhost:3000' },
      });
      client.once('connect', () => resolve(client));
      client.once('connect_error', reject);
      client.connect();
    });

    // Warmup
    for (let i = 0; i < 3; i += 1) {
      await new Promise<void>((resolve) => {
        socket!.emit('heartbeat', {}, () => resolve());
      });
    }

    const rtts: number[] = [];
    for (let i = 0; i < iterations; i += 1) {
      const start = performance.now();
      await new Promise<void>((resolve) => {
        socket!.emit('heartbeat', {}, () => resolve());
      });
      rtts.push(performance.now() - start);
    }

    return {
      targetP95Ms: 500,
      passedP95: summarize(rtts).p95Ms <= 500,
      ...summarize(rtts),
    };
  } finally {
    socket?.disconnect();
    await server.shutdown('PERF_PROBE_DONE');
  }
}

function measureColdBrowserFcp(baseUrl: string, count = 30) {
  let playwrightCliAvailable = false;
  try {
    execFileSync('which', ['playwright-cli'], { stdio: 'ignore' });
    playwrightCliAvailable = true;
  } catch {
    playwrightCliAvailable = false;
  }

  if (!playwrightCliAvailable) {
    return { status: 'blocked_playwright_cli_missing', count: 0 };
  }

  const samples: number[] = [];
  const routes = ['/', '/products', '/login'];
  const sessionName = `perf-${Date.now()}`;

  for (let i = 0; i < count; i += 1) {
    const url = `${baseUrl}${routes[i % routes.length]}`;
    const res = spawnSync(
      'playwright-cli',
      [`-s=${sessionName}`, 'open', '--browser=chromium', url],
      { encoding: 'utf8', timeout: 15000 },
    );
    if (res.status !== 0) {
      spawnSync('playwright-cli', [`-s=${sessionName}`, 'close'], { stdio: 'ignore' });
      throw new Error(`playwright-cli open failed at sample ${i}: ${res.stderr}`);
    }
    const evalRes = spawnSync(
      'playwright-cli',
      [
        `-s=${sessionName}`,
        'eval',
        "() => { const nav = performance.getEntriesByType('navigation')[0]; const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? (nav && 'domContentLoadedEventEnd' in nav ? Number(nav.domContentLoadedEventEnd) : 0); return Math.round(fcp * 100) / 100; }",
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    spawnSync('playwright-cli', [`-s=${sessionName}`, 'close'], { stdio: 'ignore' });
    const match = evalRes.stdout.match(/### Result\s+([\d.]+)/);
    if (match && match[1]) {
      samples.push(Number(match[1]));
    }
  }

  const stats = summarize(samples);
  return {
    status: 'measured',
    routesTested: routes,
    targetP75Ms: 2000,
    passedP75: stats.p75Ms <= 2000,
    ...stats,
  };
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--staging-load')) {
    if (process.env['QUICKCART_APPROVED_D05'] !== 'true') {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          status: 'blocked',
          reason:
            'Staging load test requires explicit Stage 00 D-05 approval (QUICKCART_APPROVED_D05=true).',
        })}\n`,
      );
      return;
    }
  }

  const baseUrlArg = process.argv.find((a) => a.startsWith('--base-url='));
  const baseUrl = baseUrlArg ? baseUrlArg.slice('--base-url='.length) : 'http://127.0.0.1:3000';
  const skipBrowser = args.has('--skip-browser');
  const coldCountArg = process.argv.find((a) => a.startsWith('--cold-count='));
  const coldCount = coldCountArg ? Number(coldCountArg.slice('--cold-count='.length)) : 30;

  let webReachable = false;
  try {
    const liveRes = await fetch(`${baseUrl}/api/health/live`, { cache: 'no-store' });
    webReachable = liveRes.status === 200;
  } catch {
    webReachable = false;
  }

  const socketLoopback = await measureSocketLoopback(30);
  const apiWarm: Record<string, unknown> = webReachable
    ? {
        healthLive: await measureWarmApi(baseUrl, '/api/health/live', 30),
        healthReady: await measureWarmApi(baseUrl, '/api/health/ready', 10),
        productsApi: await measureWarmApi(baseUrl, '/api/products', 20),
      }
    : { status: 'skipped_web_server_not_running', baseUrl };

  const browserColdFcp =
    webReachable && !skipBrowser
      ? measureColdBrowserFcp(baseUrl, coldCount)
      : {
          status: webReachable ? 'skipped_flag' : 'skipped_web_server_not_running',
          count: 0,
        };

  const out = {
    measuredAt: new Date().toISOString(),
    baseUrl,
    webReachable,
    socketLoopback,
    apiWarm,
    browserColdFcp,
    stagingLoad: {
      status: 'blocked_d05_unapproved',
      note: 'DRP §6 / Stage 00 D-05 target load concurrency pending staging approval.',
    },
  };

  fs.writeFileSync('docs/stage-17-perf-summary.json', `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
