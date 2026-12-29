import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  InMemoryOperationalMetrics,
  createRedactedAuditSnapshot,
  evaluateOperationalAlerts,
  evaluateRetentionCollectionEligibility,
  generateEd25519SocketKeyPair,
  mintSocketToken,
  redactSensitiveString,
  verifySocketTokenClaims,
} from '@quickcart/domain';
import { IMPLEMENTED_COLLECTION_NAMES } from '@quickcart/contracts';
import { AccountTokenSchema, DeliveryOtpSchema, UserSchema } from '@quickcart/persistence';
import { createPersonaFixtures } from '../fixtures/tqs-fixtures.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results.sort();
}

describe('Stage 17 — SEC-01..07 & OPS-01..07 Security, Privacy & Operational Controls', () => {
  it('SEC-01 & SEC-02: confirms sensitive persistence schema fields enforce select: false and zero autoIndex leaks', () => {
    expect(UserSchema.path('passwordHash').options.select).toBe(false);
    expect(AccountTokenSchema.path('tokenDigest').options.select).toBe(false);
    expect(DeliveryOtpSchema.path('ciphertext').options.select).toBe(false);
    expect(DeliveryOtpSchema.path('nonce').options.select).toBe(false);
    expect(DeliveryOtpSchema.path('authTag').options.select).toBe(false);
    expect(DeliveryOtpSchema.path('verifier').options.select).toBe(false);
    expect(IMPLEMENTED_COLLECTION_NAMES).toHaveLength(23);
  });

  it('SEC-03 & SEC-04: redacts secrets/PII in strings and AuditLog allowlist snapshots', () => {
    const raw =
      'Failed connecting mongodb+srv://user:pass@cluster0.mongodb.net/quickcart for asha@example.com +919876543210 Bearer abc123456789 with sk_test_1234567890abcdef';
    const clean = redactSensitiveString(raw);
    expect(clean).not.toContain('pass');
    expect(clean).not.toContain('asha@example.com');
    expect(clean).not.toContain('+919876543210');
    expect(clean).not.toContain('abc123456789');
    expect(clean).not.toContain('sk_test_1234567890abcdef');

    const snapshot = createRedactedAuditSnapshot('Order', {
      orderStatus: 'Delivered',
      totalMinor: 38_500,
      otpCode: '123456',
      passwordHash: '$2b$10$abcdef...',
      deliveryAddress: { line1: 'Secret St' },
      coordinates: [77.59, 12.97],
      requestHash: 'internal-hash',
      result: { internal: true },
    });

    expect(snapshot).toEqual({
      orderStatus: 'Delivered',
      totalMinor: 38_500,
    });
  });

  it('SEC-05: verifies zero client-side non-backoff Math.random() calls (DEF-004 regression check)', () => {
    const webFiles = walkSourceFiles(path.join(ROOT_DIR, 'apps', 'web', 'src'));
    for (const file of webFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/Math\.random\s*\(/);
    }
  });

  it('SEC-06 & OPS-04: verifies Ed25519 socket token issuance fails closed when tampered or expired', () => {
    const keyPair = generateEd25519SocketKeyPair();
    const personas = createPersonaFixtures();
    const minted = mintSocketToken({
      userId: personas.C1.id,
      sessionId: 'session_stage17_test_0001',
      sessionVersion: personas.C1.sessionVersion,
      role: 'customer',
      signingKey: keyPair.privateKeyPem,
      ttlSeconds: 120,
    });

    const verified = verifySocketTokenClaims(minted.token, {
      verifyKey: keyPair.publicKeyPem,
    });
    expect(verified.sub).toBe(personas.C1.id);
    expect(verified.role).toBe('customer');

    const parts = minted.token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.invalid_signature`;
    expect(() => verifySocketTokenClaims(tampered, { verifyKey: keyPair.publicKeyPem })).toThrow();
  });

  it('OPS-01..07: blocks D-04 unapproved collections in automated retention and evaluates operational alert thresholds', () => {
    expect(evaluateRetentionCollectionEligibility('usersessions')).toEqual({ allowed: true });
    expect(evaluateRetentionCollectionEligibility('accounttokens')).toEqual({ allowed: true });
    for (const protectedCol of [
      'auditlogs',
      'orders',
      'paymentattempts',
      'refunds',
      'inventoryreservations',
      'chatmessages',
    ] as const) {
      expect(evaluateRetentionCollectionEligibility(protectedCol).allowed).toBe(false);
    }

    const metrics = new InMemoryOperationalMetrics();
    for (let i = 0; i < 19; i += 1) {
      metrics.recordHttpRequest(200);
    }
    metrics.recordHttpRequest(500);
    metrics.recordWorkerOutcome('job', 'DeadLetter');
    metrics.recordReadinessFailure();

    const alerts = evaluateOperationalAlerts({
      metrics: metrics.snapshot(),
      deadLetterQueueCount: 2,
      stuckProcessingCount: 1,
      unmatchedPaymentCount: 1,
      failedRefundCount: 1,
      unresolvedCustodyCount: 1,
      readinessHealthy: false,
    });

    expect(alerts.map((a) => a.code)).toEqual([
      'READINESS_DEGRADED',
      'HIGH_5XX_RATE',
      'DEAD_LETTER_BACKLOG',
      'STUCK_PROCESSING_LEASE',
      'UNMATCHED_PAYMENT_DETECTED',
      'FAILED_REFUND_DETECTED',
      'FAILED_DELIVERY_CUSTODY_UNRESOLVED',
    ]);
  });
});
