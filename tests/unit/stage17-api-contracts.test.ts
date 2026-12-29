import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STAGE_10_API_083_ENABLED } from '@quickcart/contracts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');

function walkFiles(dir: string, filename: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, filename));
    } else if (entry.name === filename) {
      out.push(full);
    }
  }
  return out.sort();
}

describe('Stage 17 — API-001..083 Contracts, OpenAPI Parity & UI Stub Elimination', () => {
  it('verifies docs/openapi.quickcart.v1.json documents OpenAPI 3.1.0 and unique API-001..083 operations', () => {
    const specPath = path.join(ROOT_DIR, 'docs', 'openapi.quickcart.v1.json');
    expect(fs.existsSync(specPath)).toBe(true);

    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as {
      openapi: string;
      paths: Record<string, Record<string, Record<string, unknown>>>;
      components: { schemas: Record<string, unknown> };
    };

    expect(spec.openapi).toBe('3.1.0');
    const seenPrimaryApiIds = new Set<string>();
    const seenOperationIds = new Set<string>();
    const apiToOp = new Map<
      string,
      { method: string; path: string; status?: unknown; raw?: unknown }
    >();

    for (const [apiPath, methodsObj] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(methodsObj)) {
        const opId = op['operationId'];
        expect(typeof opId).toBe('string');
        expect(seenOperationIds.has(String(opId))).toBe(false);
        seenOperationIds.add(String(opId));

        const apiId = String(op['x-api-id']);
        if (op['x-http-alias-of'] === undefined) {
          expect(seenPrimaryApiIds.has(apiId)).toBe(false);
          seenPrimaryApiIds.add(apiId);
          apiToOp.set(apiId, {
            method: method.toUpperCase(),
            path: apiPath,
            status: op['x-status'],
            raw: op['x-raw-webhook-ack'],
          });
        }
      }
    }

    expect(seenPrimaryApiIds.size).toBe(83);
    for (let i = 1; i <= 83; i += 1) {
      const id = `API-${String(i).padStart(3, '0')}`;
      expect(seenPrimaryApiIds.has(id)).toBe(true);
    }

    // Special endpoint contract invariants: API-006 Auth.js native, API-040 raw webhook, API-083 disabled
    expect(apiToOp.get('API-006')?.path).toBe('/api/auth/{nextauth}');
    expect(spec.paths['/api/auth/{nextauth}']?.['post']?.['x-api-id']).toBe('API-006');
    const api040Resp = spec.paths['/api/webhooks/stripe']?.['post']?.['responses'] as
      | Record<string, { content?: { 'application/json'?: { schema?: { $ref?: string } } } }>
      | undefined;
    expect(api040Resp?.['200']?.content?.['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/API040Data',
    );
    expect(JSON.stringify(spec.components.schemas['API040Data'])).toContain('received');
    expect(apiToOp.get('API-083')?.status).toBe('disabled');
    expect(STAGE_10_API_083_ENABLED).toBe(false);
  });

  it('verifies every API-001..082 route handler is force-dynamic, guards mutations with assertSameOriginRequest, and avoids API-083/openapi live routes', () => {
    const apiDir = path.join(ROOT_DIR, 'apps', 'web', 'src', 'app', 'api');
    const routeFiles = walkFiles(apiDir, 'route.ts');
    const foundIds = new Set<string>();

    for (const routeFile of routeFiles) {
      const rel = path.relative(ROOT_DIR, routeFile).replace(/\\/g, '/');
      const content = fs.readFileSync(routeFile, 'utf8');

      expect(content).toContain("export const dynamic = 'force-dynamic'");
      expect(rel.includes('openapi') || rel.includes('swagger')).toBe(false);
      expect(rel.includes('/internal/broadcast')).toBe(false);

      if (rel === 'apps/web/src/app/api/auth/[...nextauth]/route.ts') {
        foundIds.add('API-006');
        continue;
      }

      const matches = [...content.matchAll(/API-(\d{3})/g)].map((m) => `API-${m[1]}`);
      expect(matches.length).toBeGreaterThan(0);
      for (const id of matches) {
        foundIds.add(id);
      }

      const isMutation = /export\s+async\s+function\s+(POST|PATCH|PUT|DELETE)\b/.test(content);
      if (isMutation && rel !== 'apps/web/src/app/api/webhooks/stripe/route.ts') {
        expect(content).toContain('assertSameOriginRequest');
      }
    }

    for (let i = 1; i <= 82; i += 1) {
      expect(foundIds.has(`API-${String(i).padStart(3, '0')}`)).toBe(true);
    }
    expect(foundIds.has('API-083')).toBe(false);
  });

  it('verifies DEF-001 elimination: zero App Router pages import or render SmokePlaceholderView and A03/A05/A07/A08/C12 render real views', () => {
    const appDir = path.join(ROOT_DIR, 'apps', 'web', 'src', 'app');
    const pages = walkFiles(appDir, 'page.tsx');
    expect(pages.length).toBeGreaterThanOrEqual(45);

    for (const page of pages) {
      const content = fs.readFileSync(page, 'utf8');
      expect(content).not.toContain('SmokePlaceholderView');
    }

    const verifyEmail = fs.readFileSync(
      path.join(appDir, '(public)/verify-email/page.tsx'),
      'utf8',
    );
    expect(verifyEmail).toContain('VerifyEmailView');
    expect(verifyEmail).toContain('searchParams');

    const resetPassword = fs.readFileSync(
      path.join(appDir, '(public)/reset-password/page.tsx'),
      'utf8',
    );
    expect(resetPassword).toContain('ResetPasswordView');
    expect(resetPassword).toContain('searchParams');

    const staffActivate = fs.readFileSync(
      path.join(appDir, '(public)/staff/activate/page.tsx'),
      'utf8',
    );
    expect(staffActivate).toContain('StaffActivateView');
    expect(staffActivate).toContain('searchParams');

    const verifyPhone = fs.readFileSync(
      path.join(appDir, '(customer)/account/verify-phone/page.tsx'),
      'utf8',
    );
    expect(verifyPhone).toContain('requireVerifiedPageSession');
    expect(verifyPhone).toContain('loadOwnProfile');
    expect(verifyPhone).toContain('VerifyPhoneView');

    const customerChat = fs.readFileSync(
      path.join(appDir, '(customer)/orders/[id]/chat/page.tsx'),
      'utf8',
    );
    expect(customerChat).toContain('requireVerifiedPageSession');
    expect(customerChat).toContain("allowedRoles: ['customer']");
    expect(customerChat).toContain('loadCustomerOrderChatPageData');
    expect(customerChat).toContain('CustomerOrderChatView');
  });
});
