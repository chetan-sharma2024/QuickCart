import { afterEach, describe, expect, it } from 'vitest';
import {
  CORRELATION_ID_HEADER,
  HealthFailureEnvelopeSchema,
  LiveHealthEnvelopeSchema,
  ReadyHealthEnvelopeSchema,
} from '@quickcart/contracts';
import { checkReadiness } from '@quickcart/domain';
import { disconnectFromDatabase, probeDatabaseReadiness } from '@quickcart/persistence';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

describe('Stage 01 HTTP & persistence health integration', () => {
  const activeServers: RealtimeServerHandle[] = [];

  afterEach(async () => {
    while (activeServers.length > 0) {
      const server = activeServers.pop();
      if (server) {
        await server.shutdown('TEST_TEARDOWN');
      }
    }
    await disconnectFromDatabase().catch(() => undefined);
  });

  it('realtime runtime serves 200 live and 503 redacted ready when DB is unconfigured', async () => {
    const server = createRealtimeServer({
      listenPort: 0,
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
      },
    });
    activeServers.push(server);

    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const liveRes = await fetch(`${baseUrl}/health/live`, {
      headers: { [CORRELATION_ID_HEADER]: 'it_live_corr_001' },
    });
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get('cache-control')).toBe('no-store');
    expect(liveRes.headers.get('x-correlation-id')).toBe('it_live_corr_001');
    const liveBody = LiveHealthEnvelopeSchema.parse(await liveRes.json());
    expect(liveBody.data.status).toBe('ok');

    const readyRes = await fetch(`${baseUrl}/health/ready`);
    expect(readyRes.status).toBe(503);
    expect(readyRes.headers.get('cache-control')).toBe('no-store');
    const rawReadyText = await readyRes.text();
    expect(rawReadyText).not.toContain('mongodb');
    expect(rawReadyText).not.toContain('127.0.0.1');
    const readyBody = HealthFailureEnvelopeSchema.parse(JSON.parse(rawReadyText));
    expect(readyBody.error.code).toBe('NOT_READY');
  });

  it('bounded probe returns 503 NOT_READY without host/URI leaks for unreachable MongoDB port', async () => {
    const unreachableUri = 'mongodb://secret_user:secret_pass@127.0.0.1:27999/quickcart_test';

    const probeResult = await probeDatabaseReadiness(unreachableUri, 350);
    expect(probeResult.ready).toBe(false);

    const readiness = await checkReadiness({
      target: 'web',
      probeTimeoutMs: 350,
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        MONGODB_URI: unreachableUri,
      },
    });

    expect(readiness.ready).toBe(false);
    if (!readiness.ready) {
      expect(readiness.safeMessage).not.toContain('secret_user');
      expect(readiness.safeMessage).not.toContain('secret_pass');
      expect(readiness.safeMessage).not.toContain('27999');
      expect(readiness.safeMessage).not.toContain('127.0.0.1');
    }
  });

  const liveMongoUri = process.env.MONGODB_URI?.trim();
  const maybeLiveTest = liveMongoUri ? it : it.skip;

  maybeLiveTest('probes live MongoDB and returns 200 ready on realtime HTTP endpoint', async () => {
    const server = createRealtimeServer({
      listenPort: 0,
      rawEnv: {
        ENVIRONMENT: process.env.ENVIRONMENT ?? 'test',
        NODE_ENV: process.env.NODE_ENV ?? 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
        MONGODB_URI: liveMongoUri,
      },
    });
    activeServers.push(server);

    const { port } = await server.start();
    const readyRes = await fetch(`http://127.0.0.1:${port}/health/ready`);
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get('cache-control')).toBe('no-store');
    const parsed = ReadyHealthEnvelopeSchema.parse(await readyRes.json());
    expect(parsed.data.status).toBe('ready');
  });
});
