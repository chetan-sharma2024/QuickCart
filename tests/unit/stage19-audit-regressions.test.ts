import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relativePath), 'utf8');
}

const CANONICAL_UXD_MAPPINGS: ReadonlyArray<{ uiId: string; route: string; pageFile: string }> = [
  { uiId: 'A01', route: '/login', pageFile: 'apps/web/src/app/(public)/login/page.tsx' },
  { uiId: 'A02', route: '/register', pageFile: 'apps/web/src/app/(public)/register/page.tsx' },
  {
    uiId: 'A03',
    route: '/verify-email',
    pageFile: 'apps/web/src/app/(public)/verify-email/page.tsx',
  },
  {
    uiId: 'A04',
    route: '/forgot-password',
    pageFile: 'apps/web/src/app/(public)/forgot-password/page.tsx',
  },
  {
    uiId: 'A05',
    route: '/reset-password',
    pageFile: 'apps/web/src/app/(public)/reset-password/page.tsx',
  },
  { uiId: 'A06', route: '/account', pageFile: 'apps/web/src/app/(customer)/account/page.tsx' },
  {
    uiId: 'A07',
    route: '/account/verify-phone',
    pageFile: 'apps/web/src/app/(customer)/account/verify-phone/page.tsx',
  },
  {
    uiId: 'A08',
    route: '/staff/activate',
    pageFile: 'apps/web/src/app/(public)/staff/activate/page.tsx',
  },
  { uiId: 'A09', route: '/notifications', pageFile: 'apps/web/src/app/notifications/page.tsx' },
  { uiId: 'C01', route: '/', pageFile: 'apps/web/src/app/(public)/page.tsx' },
  { uiId: 'C02', route: '/products', pageFile: 'apps/web/src/app/(public)/products/page.tsx' },
  {
    uiId: 'C03',
    route: '/products/[id]',
    pageFile: 'apps/web/src/app/(public)/products/[id]/page.tsx',
  },
  { uiId: 'C04', route: '/cart', pageFile: 'apps/web/src/app/(public)/cart/page.tsx' },
  { uiId: 'C05', route: '/checkout', pageFile: 'apps/web/src/app/(customer)/checkout/page.tsx' },
  {
    uiId: 'C06',
    route: '/checkout/review',
    pageFile: 'apps/web/src/app/(customer)/checkout/review/page.tsx',
  },
  {
    uiId: 'C07',
    route: '/payment/return',
    pageFile: 'apps/web/src/app/(customer)/payment/return/page.tsx',
  },
  {
    uiId: 'C08',
    route: '/orders/[id]/payment',
    pageFile: 'apps/web/src/app/(customer)/orders/[id]/payment/page.tsx',
  },
  { uiId: 'C09', route: '/orders', pageFile: 'apps/web/src/app/(customer)/orders/page.tsx' },
  {
    uiId: 'C10',
    route: '/orders/[id]',
    pageFile: 'apps/web/src/app/(customer)/orders/[id]/page.tsx',
  },
  {
    uiId: 'C11',
    route: '/orders/[id]/tracking',
    pageFile: 'apps/web/src/app/(customer)/orders/[id]/tracking/page.tsx',
  },
  {
    uiId: 'C12',
    route: '/orders/[id]/chat',
    pageFile: 'apps/web/src/app/(customer)/orders/[id]/chat/page.tsx',
  },
  { uiId: 'M01', route: '/admin', pageFile: 'apps/web/src/app/(admin)/admin/page.tsx' },
  {
    uiId: 'M02',
    route: '/admin/orders',
    pageFile: 'apps/web/src/app/(admin)/admin/orders/page.tsx',
  },
  {
    uiId: 'M03',
    route: '/admin/orders/[id]',
    pageFile: 'apps/web/src/app/(admin)/admin/orders/[id]/page.tsx',
  },
  {
    uiId: 'M04',
    route: '/admin/categories',
    pageFile: 'apps/web/src/app/(admin)/admin/categories/page.tsx',
  },
  {
    uiId: 'M05',
    route: '/admin/products',
    pageFile: 'apps/web/src/app/(admin)/admin/products/page.tsx',
  },
  {
    uiId: 'M06',
    route: '/admin/products/new',
    pageFile: 'apps/web/src/app/(admin)/admin/products/new/page.tsx',
  },
  {
    uiId: 'M07',
    route: '/admin/inventory',
    pageFile: 'apps/web/src/app/(admin)/admin/inventory/page.tsx',
  },
  {
    uiId: 'M08',
    route: '/admin/inventory/adjustments',
    pageFile: 'apps/web/src/app/(admin)/admin/inventory/adjustments/page.tsx',
  },
  {
    uiId: 'M09',
    route: '/admin/inventory/history',
    pageFile: 'apps/web/src/app/(admin)/admin/inventory/history/page.tsx',
  },
  {
    uiId: 'M10',
    route: '/admin/dispatch',
    pageFile: 'apps/web/src/app/(admin)/admin/dispatch/page.tsx',
  },
  {
    uiId: 'M11',
    route: '/admin/dispatch/failures',
    pageFile: 'apps/web/src/app/(admin)/admin/dispatch/failures/page.tsx',
  },
  {
    uiId: 'M12',
    route: '/admin/payments',
    pageFile: 'apps/web/src/app/(admin)/admin/payments/page.tsx',
  },
  {
    uiId: 'M13',
    route: '/admin/refunds',
    pageFile: 'apps/web/src/app/(admin)/admin/refunds/page.tsx',
  },
  { uiId: 'M14', route: '/admin/users', pageFile: 'apps/web/src/app/(admin)/admin/users/page.tsx' },
  {
    uiId: 'M15',
    route: '/admin/staff/invite',
    pageFile: 'apps/web/src/app/(admin)/admin/staff/invite/page.tsx',
  },
  {
    uiId: 'M16',
    route: '/admin/settings',
    pageFile: 'apps/web/src/app/(admin)/admin/settings/page.tsx',
  },
  { uiId: 'M17', route: '/admin/audit', pageFile: 'apps/web/src/app/(admin)/admin/audit/page.tsx' },
  {
    uiId: 'M18',
    route: '/admin/recovery',
    pageFile: 'apps/web/src/app/(admin)/admin/recovery/page.tsx',
  },
  { uiId: 'D01', route: '/delivery', pageFile: 'apps/web/src/app/(delivery)/delivery/page.tsx' },
  {
    uiId: 'D02',
    route: '/delivery/assignments',
    pageFile: 'apps/web/src/app/(delivery)/delivery/assignments/page.tsx',
  },
  {
    uiId: 'D03',
    route: '/delivery/active',
    pageFile: 'apps/web/src/app/(delivery)/delivery/active/page.tsx',
  },
  {
    uiId: 'D04',
    route: '/delivery/active/complete',
    pageFile: 'apps/web/src/app/(delivery)/delivery/active/complete/page.tsx',
  },
  {
    uiId: 'D05',
    route: '/delivery/active/fail',
    pageFile: 'apps/web/src/app/(delivery)/delivery/active/fail/page.tsx',
  },
  {
    uiId: 'D06',
    route: '/delivery/earnings',
    pageFile: 'apps/web/src/app/(delivery)/delivery/earnings/page.tsx',
  },
  {
    uiId: 'D07',
    route: '/delivery/profile',
    pageFile: 'apps/web/src/app/(delivery)/delivery/profile/page.tsx',
  },
];

describe('Stage 19 — Audit Defect Regression Guards (F-001 through F-009)', () => {
  it('F-001: maps all 46 canonical UXD v1.0 IDs 1:1 in verify-contracts-parity.ts and stage-17-traceability-matrix.md', () => {
    expect(CANONICAL_UXD_MAPPINGS).toHaveLength(46);

    const parityScript = readRepoFile('scripts/verify-contracts-parity.ts');
    const matrixDoc = readRepoFile('docs/stage-17-traceability-matrix.md');

    const parsedEntries = [
      ...parityScript.matchAll(
        /uiId:\s*'([^']+)'[\s\S]*?route:\s*'([^']+)'[\s\S]*?pageFile:\s*'([^']+)'/g,
      ),
    ].map((match) => ({
      uiId: match[1] ?? '',
      route: match[2] ?? '',
      pageFile: match[3] ?? '',
    }));

    expect(parsedEntries).toEqual(CANONICAL_UXD_MAPPINGS);

    for (const entry of CANONICAL_UXD_MAPPINGS) {
      expect(fs.existsSync(path.join(ROOT_DIR, entry.pageFile))).toBe(true);
      expect(matrixDoc).toContain(`| \`${entry.uiId}\` | \`${entry.route}\` |`);
    }

    expect(
      fs.existsSync(
        path.join(ROOT_DIR, 'apps/web/src/app/(admin)/admin/products/[id]/edit/page.tsx'),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(ROOT_DIR, 'apps/web/src/app/(admin)/admin/finance/page.tsx')),
    ).toBe(true);
  });

  it('F-002: enforces customer-only allowedRoles on /checkout and /checkout/review pages', () => {
    for (const pagePath of [
      'apps/web/src/app/(customer)/checkout/page.tsx',
      'apps/web/src/app/(customer)/checkout/review/page.tsx',
    ]) {
      const source = readRepoFile(pagePath);
      expect(source).toContain('requireVerifiedPageSession');
      expect(source).toContain("allowedRoles: ['customer']");
      expect(source).toContain('allowPendingActivation: true');
      expect(source).toContain('AccessDeniedView');
    }
  });

  it('F-003: uses BSON ObjectId in db-verify.ts explainChecks and removes stale stage wording in realtime', () => {
    const dbVerify = readRepoFile('scripts/db-verify.ts');
    expect(dbVerify).toContain("import { Types } from 'mongoose'");
    expect(dbVerify).toContain("new Types.ObjectId('000000000000000000000001')");
    expect(dbVerify).toContain('categoryId: probeObjectId');
    expect(dbVerify).toContain('customerId: probeObjectId');
    expect(dbVerify).toContain('assignmentId: probeObjectId');

    const socketRuntime = readRepoFile('apps/realtime/src/socket-runtime.ts');
    expect(socketRuntime).not.toContain('not active in Stage 13');
    expect(socketRuntime).toContain('not an active Socket.io event');

    const durableWorker = readRepoFile('apps/realtime/src/jobs/durable-worker.ts');
    expect(durableWorker).not.toContain('registered in Stage 02');
  });

  it('F-004: excludes internal MongoDB technology wording from the public storefront home page', () => {
    const homePage = readRepoFile('apps/web/src/app/(public)/page.tsx');
    expect(homePage).not.toMatch(/mongodb/i);
  });

  it('F-005: separates PasswordInput label from (Required) and preserves 44px mobile utility targets', () => {
    const passwordInput = readRepoFile('apps/web/src/components/identity/PasswordInput.tsx');
    expect(passwordInput).toContain("{' '}");
    expect(passwordInput).toContain('(Required)');

    const storefrontShell = readRepoFile('apps/web/src/components/shell/StorefrontShell.tsx');
    const mobileBarStart = storefrontShell.indexOf('sm:hidden');
    expect(mobileBarStart).toBeGreaterThan(-1);
    const mobileBarSlice = storefrontShell.slice(mobileBarStart, mobileBarStart + 1400);
    expect(mobileBarSlice).not.toContain('min-h-[32px]');
    expect((mobileBarSlice.match(/min-h-\[44px\]/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it('F-006: configures allowedDevOrigins in next.config.ts including localhost and 127.0.0.1 and excludes HMR from proxy', async () => {
    const configSource = readRepoFile('apps/web/next.config.ts');
    expect(configSource).toContain('allowedDevOrigins');
    expect(configSource).toContain('ALLOWED_DEV_ORIGINS');

    const configModule = await import('../../apps/web/next.config.js');
    const origins = configModule.default.allowedDevOrigins ?? [];
    expect(origins).toContain('localhost');
    expect(origins).toContain('127.0.0.1');

    const proxySource = readRepoFile('apps/web/src/proxy.ts');
    expect(proxySource).toContain('_next/hmr');
  });

  it('F-007: checks console errors case-insensitively and hydration in run-e2e-qa.ts, and skips empty-cart settings fetch', () => {
    const e2eScript = readRepoFile('scripts/run-e2e-qa.ts');
    expect(e2eScript).toContain('/\\[error\\]/i');
    expect(e2eScript).toContain('hydrated');
    expect(e2eScript).toContain("'/checkout/review'");

    const cartView = readRepoFile('apps/web/src/components/cart/CartPageView.tsx');
    expect(cartView).toContain('if (productIds.length === 0)');
  });

  it('F-008: marks root html element with data-scroll-behavior="smooth" for Next.js 16', () => {
    const layoutSource = readRepoFile('apps/web/src/app/layout.tsx');
    expect(layoutSource).toContain('data-scroll-behavior="smooth"');
  });

  it('F-009: runs assertSameOriginRequest and parseJsonBody before DB connection on all 6 public auth POST routes', () => {
    const publicAuthRoutes = [
      'apps/web/src/app/api/auth/register/route.ts',
      'apps/web/src/app/api/auth/verify-email/route.ts',
      'apps/web/src/app/api/auth/resend-verification/route.ts',
      'apps/web/src/app/api/auth/forgot-password/route.ts',
      'apps/web/src/app/api/auth/reset-password/route.ts',
      'apps/web/src/app/api/auth/staff/activate/route.ts',
    ];

    for (const routePath of publicAuthRoutes) {
      const source = readRepoFile(routePath);
      const csrfIdx = source.indexOf('assertSameOriginRequest(');
      const parseIdx = source.indexOf('parseJsonBody(');
      const dbIdx = source.indexOf('ensureIdentityDbAndContext(');
      expect(csrfIdx, `${routePath} missing assertSameOriginRequest`).toBeGreaterThan(-1);
      expect(parseIdx, `${routePath} missing parseJsonBody`).toBeGreaterThan(-1);
      expect(dbIdx, `${routePath} missing ensureIdentityDbAndContext`).toBeGreaterThan(-1);
      expect(csrfIdx, `${routePath} must check same-origin before DB connect`).toBeLessThan(dbIdx);
      expect(parseIdx, `${routePath} must validate JSON payload before DB connect`).toBeLessThan(
        dbIdx,
      );
    }
  });
});
