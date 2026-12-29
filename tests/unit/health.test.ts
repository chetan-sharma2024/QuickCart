import { describe, expect, it } from 'vitest';
import { checkReadiness, getLivenessStatus } from '@quickcart/domain';

describe('Stage 01 liveness and readiness domain services (TC-081 / TC-082)', () => {
  it('TC-081: liveness succeeds independently of database configuration', () => {
    const liveness = getLivenessStatus();
    expect(liveness).toEqual({ status: 'ok' });
  });

  it('TC-082: readiness rejects missing MONGODB_URI without leaking secret details', async () => {
    const result = await checkReadiness({
      target: 'web',
      rawEnv: {
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
      },
    });

    expect(result).toEqual({
      ready: false,
      reasonCode: 'ENV_INVALID',
      safeMessage: 'Service dependencies are not ready.',
    });
  });

  it('TC-082: readiness never caches prior healthy or unhealthy probe results', async () => {
    const sequence = [false, true, false];
    let calls = 0;

    const fakeProbe = () => {
      const ok = sequence[calls] ?? false;
      calls += 1;
      return Promise.resolve(
        ok ? { ready: true } : { ready: false, reasonCode: 'DB_UNAVAILABLE' as const },
      );
    };

    const rawEnv = {
      ENVIRONMENT: 'test',
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/quickcart_test',
    };

    const first = await checkReadiness({
      target: 'web',
      rawEnv,
      probeDatabase: fakeProbe,
    });
    const second = await checkReadiness({
      target: 'web',
      rawEnv,
      probeDatabase: fakeProbe,
    });
    const third = await checkReadiness({
      target: 'realtime',
      rawEnv: {
        ...rawEnv,
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
      },
      probeDatabase: fakeProbe,
    });

    expect(calls).toBe(3);
    expect(first.ready).toBe(false);
    expect(second).toEqual({ ready: true, data: { status: 'ready' } });
    expect(third.ready).toBe(false);
  });
});
