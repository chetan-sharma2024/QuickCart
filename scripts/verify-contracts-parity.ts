import fs from 'node:fs';
import path from 'node:path';
import {
  IMPLEMENTED_COLLECTION_NAMES,
  SOCKET_EVENT_CONTRACT_REGISTRY,
  STAGE_10_API_083_ENABLED,
  STAGE_13_ACTIVE_CLIENT_COMMANDS,
  STAGE_15_ACTIVE_SERVER_EVENTS,
} from '@quickcart/contracts';

type VerifyMode = 'openapi' | 'socket' | 'traceability' | 'all';

const REQUIRED_UXD_ROUTES: ReadonlyArray<{ uiId: string; route: string; pageFile: string }> = [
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
  {
    uiId: 'D01',
    route: '/delivery',
    pageFile: 'apps/web/src/app/(delivery)/delivery/page.tsx',
  },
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

// Companion App Router pages sharing a UXD screen or serving as an internal hub (46 + 2 = 48 pages).
const COMPANION_APP_ROUTES: ReadonlyArray<{ uiRef: string; route: string; pageFile: string }> = [
  {
    uiRef: 'M06 (edit)',
    route: '/admin/products/[id]/edit',
    pageFile: 'apps/web/src/app/(admin)/admin/products/[id]/edit/page.tsx',
  },
  {
    uiRef: 'M12/M13 (hub)',
    route: '/admin/finance',
    pageFile: 'apps/web/src/app/(admin)/admin/finance/page.tsx',
  },
];

function walkFiles(dir: string, filenameFilter: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, filenameFilter));
    } else if (entry.name === filenameFilter) {
      results.push(full);
    }
  }
  return results.sort();
}

function collectJsonRefs(node: unknown, refs: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectJsonRefs(item, refs);
    }
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        refs.add(value);
      } else {
        collectJsonRefs(value, refs);
      }
    }
  }
}

function verifyOpenApiParity(rootDir: string): Record<string, unknown> {
  const errors: string[] = [];
  const openApiPath = path.join(rootDir, 'docs', 'openapi.quickcart.v1.json');
  if (!fs.existsSync(openApiPath)) {
    throw new Error('Missing docs/openapi.quickcart.v1.json; run npm run openapi:generate.');
  }

  const rawText = fs.readFileSync(openApiPath, 'utf8');
  const doc = JSON.parse(rawText) as {
    openapi?: string;
    paths?: Record<string, Record<string, Record<string, unknown>>>;
    components?: { schemas?: Record<string, unknown> };
  };

  if (doc.openapi !== '3.1.0') {
    errors.push(`Expected openapi "3.1.0", received "${String(doc.openapi)}"`);
  }

  const paths = doc.paths ?? {};
  const schemas = doc.components?.schemas ?? {};
  const seenApiIds = new Set<string>();
  const seenOperationIds = new Set<string>();
  const apiIdToOperation = new Map<
    string,
    { path: string; method: string; routeFile: string | null }
  >();

  for (const [apiPath, methodsObj] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(methodsObj)) {
      const apiId = op['x-api-id'];
      const opId = op['operationId'];
      if (typeof opId !== 'string' || opId.length === 0) {
        errors.push(`Missing operationId at ${method.toUpperCase()} ${apiPath}`);
      } else if (seenOperationIds.has(opId)) {
        errors.push(`Duplicate operationId "${opId}"`);
      } else {
        seenOperationIds.add(opId);
      }

      if (typeof apiId !== 'string') {
        errors.push(`Missing x-api-id at ${method.toUpperCase()} ${apiPath}`);
        continue;
      }

      if (op['x-http-alias-of'] === undefined) {
        if (seenApiIds.has(apiId)) {
          errors.push(`Duplicate primary x-api-id "${apiId}"`);
        }
        seenApiIds.add(apiId);
        apiIdToOperation.set(apiId, {
          path: apiPath,
          method: method.toUpperCase(),
          routeFile: typeof op['x-route-file'] === 'string' ? op['x-route-file'] : null,
        });
      }
    }
  }

  // Verify exact API-001 through API-083 presence
  for (let i = 1; i <= 83; i += 1) {
    const id = `API-${String(i).padStart(3, '0')}`;
    if (!seenApiIds.has(id)) {
      errors.push(`Missing operation "${id}" in docs/openapi.quickcart.v1.json`);
    }
  }
  if (seenApiIds.size !== 83) {
    errors.push(`Expected exactly 83 unique API IDs, found ${seenApiIds.size}`);
  }

  // Verify all $ref targets resolve cleanly
  const refs = new Set<string>();
  collectJsonRefs(doc, refs);
  for (const ref of refs) {
    if (!ref.startsWith('#/components/schemas/')) {
      errors.push(`Unexpected external or non-component $ref: ${ref}`);
      continue;
    }
    const schemaKey = ref.slice('#/components/schemas/'.length);
    if (!(schemaKey in schemas)) {
      errors.push(`Unresolved schema $ref: ${ref}`);
    }
  }

  // Scan all Next.js API route files and check bidirectional parity
  const routeFiles = walkFiles(path.join(rootDir, 'apps', 'web', 'src', 'app', 'api'), 'route.ts');
  const foundRouteApiIds = new Set<string>();
  for (const fullPath of routeFiles) {
    const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    const content = fs.readFileSync(fullPath, 'utf8');

    if (!content.includes("export const dynamic = 'force-dynamic'")) {
      errors.push(`Route ${rel} missing export const dynamic = 'force-dynamic'`);
    }

    if (rel === 'apps/web/src/app/api/auth/[...nextauth]/route.ts') {
      foundRouteApiIds.add('API-006');
      continue;
    }

    const matches = [...content.matchAll(/API-(\d{3})/g)].map((m) => `API-${m[1]}`);
    if (matches.length === 0) {
      errors.push(`Route ${rel} does not declare any API-xxx contract identifier`);
    }
    for (const id of matches) {
      const numericId = Number.parseInt(id.slice(4), 10);
      if (Number.isFinite(numericId) && numericId >= 84) {
        continue;
      }
      foundRouteApiIds.add(id);
      const specOp = apiIdToOperation.get(id);
      if (!specOp) {
        errors.push(`Route ${rel} declares ${id} which is missing from OpenAPI spec`);
      } else if (specOp.routeFile !== rel) {
        errors.push(
          `OpenAPI ${id} routeFile mismatch: expected "${rel}", found "${String(specOp.routeFile)}"`,
        );
      }
    }

    const hasMutationHandler = /export\s+async\s+function\s+(POST|PATCH|PUT|DELETE)\b/.test(
      content,
    );
    if (
      hasMutationHandler &&
      rel !== 'apps/web/src/app/api/webhooks/stripe/route.ts' &&
      !content.includes('assertSameOriginRequest')
    ) {
      errors.push(`Mutating route ${rel} is missing assertSameOriginRequest guard`);
    }
  }

  // Verify every API-001..082 is implemented in route.ts and API-083 is disabled
  for (let i = 1; i <= 82; i += 1) {
    const id = `API-${String(i).padStart(3, '0')}`;
    if (!foundRouteApiIds.has(id)) {
      errors.push(`ASD endpoint ${id} is missing from apps/web/src/app/api/**/route.ts`);
    }
  }

  if (STAGE_10_API_083_ENABLED !== false) {
    errors.push('STAGE_10_API_083_ENABLED must remain false');
  }

  // Ensure no live openapi/swagger endpoint exists
  for (const rel of routeFiles.map((f) => path.relative(rootDir, f).replace(/\\/g, '/'))) {
    if (rel.includes('openapi') || rel.includes('swagger')) {
      errors.push(`Forbidden live OpenAPI route exposed: ${rel}`);
    }
  }

  // Ensure no live secrets leaked into OpenAPI file
  if (/mongodb(?:\+srv)?:\/\/|sk_live_|sk_test_|whsec_|ghp_/i.test(rawText)) {
    errors.push('Detected secret-like credential pattern inside docs/openapi.quickcart.v1.json');
  }

  if (errors.length > 0) {
    throw new Error(`OpenAPI parity check failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    ok: true,
    openapiVersion: doc.openapi,
    documentedApiIds: seenApiIds.size,
    routeFilesChecked: routeFiles.length,
    resolvedSchemaRefs: refs.size,
  };
}

function verifySocketParity(rootDir: string): Record<string, unknown> {
  const errors: string[] = [];
  const registryPath = path.join(rootDir, 'docs', 'socketio-registry.quickcart.v1.json');
  if (!fs.existsSync(registryPath)) {
    throw new Error(
      'Missing docs/socketio-registry.quickcart.v1.json; run npm run openapi:generate.',
    );
  }

  const registryDoc = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as {
    activeClientCommands?: string[];
    activeServerEvents?: string[];
    events?: Array<{ eventName: string; direction: string }>;
  };

  const docEventNames = new Set((registryDoc.events ?? []).map((e) => e.eventName));
  const expectedActiveEvents = new Set<string>([
    ...STAGE_13_ACTIVE_CLIENT_COMMANDS,
    ...STAGE_15_ACTIVE_SERVER_EVENTS,
  ]);

  if (expectedActiveEvents.size !== 15) {
    errors.push(`Expected 15 active ASD Socket.io events, got ${expectedActiveEvents.size}`);
  }

  for (const evt of expectedActiveEvents) {
    if (!docEventNames.has(evt)) {
      errors.push(
        `Missing active Socket.io event "${evt}" in docs/socketio-registry.quickcart.v1.json`,
      );
    }
    const contract =
      SOCKET_EVENT_CONTRACT_REGISTRY[evt as keyof typeof SOCKET_EVENT_CONTRACT_REGISTRY];
    if (!contract || !contract.stage15Active) {
      errors.push(`SOCKET_EVENT_CONTRACT_REGISTRY["${evt}"] missing or inactive in stage15Active`);
    }
  }

  if (docEventNames.has('chat-send')) {
    errors.push('Deprecated event "chat-send" must not be listed in active events');
  }

  const socketRuntimePath = path.join(rootDir, 'apps', 'realtime', 'src', 'socket-runtime.ts');
  const outboxHandlerPath = path.join(
    rootDir,
    'apps',
    'realtime',
    'src',
    'jobs',
    'outbox-handler.ts',
  );
  const providerPath = path.join(
    rootDir,
    'apps',
    'web',
    'src',
    'components',
    'providers',
    'SocketProvider.tsx',
  );
  const mapperPath = path.join(
    rootDir,
    'packages',
    'domain',
    'src',
    'features',
    'realtime',
    'outbox-mapper.ts',
  );

  const runtimeContent = [
    fs.existsSync(socketRuntimePath) ? fs.readFileSync(socketRuntimePath, 'utf8') : '',
    fs.existsSync(outboxHandlerPath) ? fs.readFileSync(outboxHandlerPath, 'utf8') : '',
    fs.existsSync(mapperPath) ? fs.readFileSync(mapperPath, 'utf8') : '',
  ].join('\n');
  const providerContent = fs.existsSync(providerPath) ? fs.readFileSync(providerPath, 'utf8') : '';

  for (const cmd of STAGE_13_ACTIVE_CLIENT_COMMANDS) {
    if (!runtimeContent.includes(`'${cmd}'`)) {
      errors.push(`apps/realtime runtime missing client command handler for '${cmd}'`);
    }
  }

  for (const srvEvt of STAGE_15_ACTIVE_SERVER_EVENTS) {
    if (!runtimeContent.includes(`'${srvEvt}'`)) {
      errors.push(`apps/realtime runtime/mapper missing server emit for '${srvEvt}'`);
    }
    if (!providerContent.includes(`'${srvEvt}'`)) {
      errors.push(`SocketProvider.tsx missing subscription/listener for '${srvEvt}'`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Socket parity check failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    ok: true,
    activeEventCount: docEventNames.size,
    clientCommands: STAGE_13_ACTIVE_CLIENT_COMMANDS.length,
    serverEvents: STAGE_15_ACTIVE_SERVER_EVENTS.length,
  };
}

function verifyTraceabilityParity(
  rootDir: string,
  requireMatrixFile: boolean,
): Record<string, unknown> {
  const errors: string[] = [];

  // 1. Zero SmokePlaceholderView usage across app routes
  const appPages = walkFiles(path.join(rootDir, 'apps', 'web', 'src', 'app'), 'page.tsx');
  for (const pagePath of appPages) {
    const content = fs.readFileSync(pagePath, 'utf8');
    if (content.includes('SmokePlaceholderView')) {
      errors.push(
        `App page still uses SmokePlaceholderView: ${path.relative(rootDir, pagePath).replace(/\\/g, '/')}`,
      );
    }
  }

  // 2. All 46 unique canonical UXD UI routes and 2 companion App Router pages exist
  const seenUiIds = new Set<string>();
  const seenPageFiles = new Set<string>();
  for (const route of REQUIRED_UXD_ROUTES) {
    if (seenUiIds.has(route.uiId)) {
      errors.push(`Duplicate UXD ID ${route.uiId} in REQUIRED_UXD_ROUTES`);
    }
    seenUiIds.add(route.uiId);
    if (seenPageFiles.has(route.pageFile)) {
      errors.push(`Duplicate pageFile ${route.pageFile} in REQUIRED_UXD_ROUTES (${route.uiId})`);
    }
    seenPageFiles.add(route.pageFile);
    const full = path.join(rootDir, route.pageFile);
    if (!fs.existsSync(full)) {
      errors.push(`Missing UXD route ${route.uiId} (${route.route}) at ${route.pageFile}`);
    }
  }
  for (const companion of COMPANION_APP_ROUTES) {
    const full = path.join(rootDir, companion.pageFile);
    if (!fs.existsSync(full)) {
      errors.push(
        `Missing companion route ${companion.uiRef} (${companion.route}) at ${companion.pageFile}`,
      );
    }
  }

  // 3. All 23 DSS collections present and using ROOT_SCHEMA_OPTIONS
  const modelsDir = path.join(rootDir, 'packages', 'persistence', 'src', 'models');
  const modelFiles = fs.readdirSync(modelsDir).filter((f) => f.endsWith('Model.ts'));
  const collectionCount: number = IMPLEMENTED_COLLECTION_NAMES.length;
  if (collectionCount !== 23) {
    errors.push(`Expected 23 DSS collections, got ${collectionCount}`);
  }
  for (const mf of modelFiles) {
    const content = fs.readFileSync(path.join(modelsDir, mf), 'utf8');
    if (!content.includes('ROOT_SCHEMA_OPTIONS')) {
      errors.push(`Persistence model ${mf} missing ROOT_SCHEMA_OPTIONS (autoIndex: false)`);
    }
  }

  // 4. Optional/required check on docs/stage-17-traceability-matrix.md
  const matrixPath = path.join(rootDir, 'docs', 'stage-17-traceability-matrix.md');
  let matrixPresent = false;
  if (fs.existsSync(matrixPath)) {
    matrixPresent = true;
    const matrix = fs.readFileSync(matrixPath, 'utf8');
    for (let i = 1; i <= 12; i += 1) {
      const ac = `AC-${String(i).padStart(2, '0')}`;
      const br = `BR-${String(i).padStart(2, '0')}`;
      if (!matrix.includes(ac)) {
        errors.push(`Traceability matrix missing ${ac}`);
      }
      if (!matrix.includes(br)) {
        errors.push(`Traceability matrix missing ${br}`);
      }
    }
    for (let i = 1; i <= 83; i += 1) {
      const api = `API-${String(i).padStart(3, '0')}`;
      if (!matrix.includes(api)) {
        errors.push(`Traceability matrix missing ${api}`);
      }
    }
    for (const ui of REQUIRED_UXD_ROUTES) {
      const expectedPair = `| \`${ui.uiId}\` | \`${ui.route}\` |`;
      if (!matrix.includes(expectedPair)) {
        errors.push(`Traceability matrix missing exact UXD mapping ${expectedPair}`);
      }
    }
    for (const col of IMPLEMENTED_COLLECTION_NAMES) {
      if (!matrix.includes(col)) {
        errors.push(`Traceability matrix missing DSS collection "${col}"`);
      }
    }
  } else if (requireMatrixFile) {
    errors.push('Missing docs/stage-17-traceability-matrix.md');
  }

  if (errors.length > 0) {
    throw new Error(`Traceability parity check failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    ok: true,
    appPagesChecked: appPages.length,
    uxdRoutesVerified: REQUIRED_UXD_ROUTES.length,
    dssCollectionsVerified: IMPLEMENTED_COLLECTION_NAMES.length,
    modelFilesVerified: modelFiles.length,
    matrixVerified: matrixPresent,
  };
}

function parseArgs(argv: string[]): { mode: VerifyMode; allowMissingMatrix: boolean } {
  let mode: VerifyMode = 'all';
  let allowMissingMatrix = false;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const raw = arg.slice('--mode='.length);
      if (raw === 'openapi' || raw === 'socket' || raw === 'traceability' || raw === 'all') {
        mode = raw;
      } else {
        throw new Error(`Invalid --mode value: ${raw}`);
      }
    } else if (arg === '--allow-missing-matrix') {
      allowMissingMatrix = true;
    }
  }

  return { mode, allowMissingMatrix };
}

function main(): void {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const { mode, allowMissingMatrix } = parseArgs(process.argv.slice(2));
  const summary: Record<string, unknown> = { mode };

  if (mode === 'openapi' || mode === 'all') {
    summary['openapi'] = verifyOpenApiParity(rootDir);
  }
  if (mode === 'socket' || mode === 'all') {
    summary['socket'] = verifySocketParity(rootDir);
  }
  if (mode === 'traceability' || mode === 'all') {
    summary['traceability'] = verifyTraceabilityParity(rootDir, !allowMissingMatrix);
  }

  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

main();
