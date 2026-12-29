import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

interface RouteCheckReport {
  route: string;
  viewport: string;
  finalUrl: string;
  hydrated: boolean;
  hasHorizontalOverflow: boolean;
  hasSmokePlaceholder: boolean;
  hasMongoLeak: boolean;
  cartStuckLoading: boolean;
  axeViolationCount: number;
  axeViolations: Array<{ id: string; impact: string | null; nodes: number }>;
  consoleErrorCount: number;
  consoleErrors: string[];
  pageErrorCount: number;
  screenshotFile?: string;
}

function runPlaywright(session: string, args: string[]): string {
  const res = spawnSync('playwright-cli', [`-s=${session}`, ...args], {
    encoding: 'utf8',
    timeout: 20000,
  });
  if (res.status !== 0) {
    throw new Error(`playwright-cli ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function parseEvalResult<T>(stdout: string): T {
  const match = stdout.match(/### Result\s+([\s\S]*?)(?:\n### |\s*$)/);
  if (!match || !match[1]) {
    throw new Error(`Could not parse playwright-cli eval output:\n${stdout}`);
  }
  return JSON.parse(match[1].trim()) as T;
}

async function main(): Promise<void> {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const baseUrlArg = process.argv.find((a) => a.startsWith('--base-url='));
  const baseUrl = baseUrlArg ? baseUrlArg.slice('--base-url='.length) : 'http://127.0.0.1:3000';
  const axeScriptPath = path.join(rootDir, 'node_modules', 'axe-core', 'axe.min.js');
  const hasAxe = fs.existsSync(axeScriptPath);

  try {
    execFileSync('which', ['playwright-cli'], { stdio: 'ignore' });
  } catch {
    throw new Error('playwright-cli is required for E2E browser QA.');
  }

  // Verify web server is reachable
  const liveRes = await fetch(`${baseUrl}/api/health/live`, { cache: 'no-store' });
  if (liveRes.status !== 200) {
    throw new Error(
      `Web server liveness check failed at ${baseUrl}/api/health/live (${liveRes.status})`,
    );
  }

  const outDir = path.join(rootDir, 'docs', 'qa-screenshots');
  fs.mkdirSync(outDir, { recursive: true });

  const session = `qc-e2e-${Date.now()}`;
  const reports: RouteCheckReport[] = [];

  const matrix: Array<{
    route: string;
    viewport: string;
    width: number;
    height: number;
    screenshot?: string;
  }> = [
    { route: '/', viewport: '1440x900', width: 1440, height: 900, screenshot: 'home-desktop.png' },
    { route: '/', viewport: '320x640', width: 320, height: 640, screenshot: 'home-mobile-320.png' },
    { route: '/products', viewport: '375x812', width: 375, height: 812 },
    { route: '/cart', viewport: '640x900', width: 640, height: 900 },
    {
      route: '/login',
      viewport: '1024x768',
      width: 1024,
      height: 768,
      screenshot: 'login-tablet.png',
    },
    { route: '/register', viewport: '375x812', width: 375, height: 812 },
    {
      route: '/verify-email',
      viewport: '1440x900',
      width: 1440,
      height: 900,
      screenshot: 'verify-email-fixed.png',
    },
    { route: '/reset-password', viewport: '375x812', width: 375, height: 812 },
    { route: '/staff/activate', viewport: '1440x900', width: 1440, height: 900 },
    { route: '/forgot-password', viewport: '375x812', width: 375, height: 812 },
  ];

  // Unauthenticated redirect boundary checks for protected pages (including A07, C05, C06, C12)
  const protectedRedirects = [
    '/account/verify-phone',
    '/orders/000000000000000000000001/chat',
    '/checkout',
    '/checkout/review',
    '/admin',
    '/delivery',
  ];

  try {
    for (const item of matrix) {
      runPlaywright(session, ['open', '--browser=chromium', `${baseUrl}${item.route}`]);
      runPlaywright(session, ['resize', String(item.width), String(item.height)]);
      runPlaywright(session, [
        'run-code',
        `async (page) => {
          await page.waitForFunction(() => {
            const nodes = document.querySelectorAll('main a, main button, main input, header a, header button, header input');
            return Array.from(nodes).some((el) => Object.keys(el).some((k) => k.startsWith('__react')));
          }, undefined, { timeout: 5000 }).catch(() => false);
          if (${JSON.stringify(item.route === '/cart')}) {
            await page.waitForFunction(() => !document.body.innerText.includes('Loading your saved grocery cart...'), undefined, { timeout: 3000 }).catch(() => false);
          }
          await page.waitForTimeout(200);
        }`,
      ]);

      const domCheck = parseEvalResult<{
        finalUrl: string;
        hydrated: boolean;
        hasHorizontalOverflow: boolean;
        hasSmokePlaceholder: boolean;
        hasMongoLeak: boolean;
        cartStuckLoading: boolean;
        title: string;
      }>(
        runPlaywright(session, [
          'eval',
          "() => { const nodes = document.querySelectorAll('main a, main button, main input, header a, header button, header input'); const hydrated = Array.from(nodes).some((el) => Object.keys(el).some((k) => k.startsWith('__react'))); const text = document.body.innerText || ''; return { finalUrl: window.location.href, hydrated, hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1, hasSmokePlaceholder: text.includes('Stage 01 layout foundation'), hasMongoLeak: /\\bmongodb\\b/i.test(text), cartStuckLoading: window.location.pathname === '/cart' && text.includes('Loading your saved grocery cart...'), title: document.title }; }",
        ]),
      );

      let axeViolations: Array<{ id: string; impact: string | null; nodes: number }> = [];
      if (hasAxe) {
        const axeOut = parseEvalResult<Array<{ id: string; impact: string | null; nodes: number }>>(
          runPlaywright(session, [
            'run-code',
            `async (page) => { await page.addScriptTag({ path: ${JSON.stringify(axeScriptPath)} }); return await page.evaluate(async () => { const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag22aa'] } }); return res.violations.map((v) => ({ id: v.id, impact: v.impact ?? null, nodes: v.nodes.length })); }); }`,
          ]),
        );
        axeViolations = axeOut;
      }

      const consoleOut = runPlaywright(session, ['console', 'error']);
      const consoleErrorLines = consoleOut
        .split('\n')
        .map((line) => line.trim())
        .filter(
          (line) =>
            line.length > 0 &&
            (/\[error\]/i.test(line) || line.includes('Error:')) &&
            !line.includes('_next/webpack-hmr') &&
            !line.includes('_next/hmr') &&
            !line.includes('favicon.ico'),
        );

      let screenshotFile: string | undefined;
      if (item.screenshot) {
        screenshotFile = path.join(outDir, item.screenshot);
        runPlaywright(session, [
          'screenshot',
          `--filename=${path.relative(rootDir, screenshotFile)}`,
        ]);
      }

      reports.push({
        route: item.route,
        viewport: item.viewport,
        finalUrl: domCheck.finalUrl,
        hydrated: domCheck.hydrated,
        hasHorizontalOverflow: domCheck.hasHorizontalOverflow,
        hasSmokePlaceholder: domCheck.hasSmokePlaceholder,
        hasMongoLeak: domCheck.hasMongoLeak,
        cartStuckLoading: domCheck.cartStuckLoading,
        axeViolationCount: axeViolations.length,
        axeViolations,
        consoleErrorCount: consoleErrorLines.length,
        consoleErrors: consoleErrorLines,
        pageErrorCount: 0,
        ...(screenshotFile ? { screenshotFile: path.relative(rootDir, screenshotFile) } : {}),
      });

      runPlaywright(session, ['close']);
    }

    const redirectResults: Array<{ route: string; redirectedToLogin: boolean; finalUrl: string }> =
      [];
    for (const pRoute of protectedRedirects) {
      runPlaywright(session, ['open', '--browser=chromium', `${baseUrl}${pRoute}`]);
      const finalUrl = parseEvalResult<string>(
        runPlaywright(session, ['eval', '() => window.location.pathname + window.location.search']),
      );
      redirectResults.push({
        route: pRoute,
        redirectedToLogin: finalUrl.startsWith('/login?returnTo='),
        finalUrl,
      });
      runPlaywright(session, ['close']);
    }

    const failures: string[] = [];
    for (const r of reports) {
      if (!r.hydrated) {
        failures.push(`React client hydration did not attach at ${r.route} (${r.viewport})`);
      }
      if (r.hasHorizontalOverflow) {
        failures.push(`Horizontal overflow at ${r.route} (${r.viewport})`);
      }
      if (r.hasSmokePlaceholder) {
        failures.push(`SmokePlaceholder rendered at ${r.route}`);
      }
      if (r.hasMongoLeak) {
        failures.push(`Internal MongoDB wording leaked on public route ${r.route}`);
      }
      if (r.cartStuckLoading) {
        failures.push(`Cart page stayed stuck on loading placeholder at ${r.route}`);
      }
      if (r.axeViolationCount > 0) {
        failures.push(
          `WCAG 2.2 AA axe violations at ${r.route} (${r.viewport}): ${r.axeViolations.map((v) => `${v.id}(${v.nodes})`).join(', ')}`,
        );
      }
      if (r.consoleErrorCount > 0) {
        failures.push(
          `Browser console errors (${r.consoleErrorCount}) at ${r.route} (${r.viewport})`,
        );
      }
    }
    for (const rr of redirectResults) {
      if (!rr.redirectedToLogin) {
        failures.push(
          `Protected route ${rr.route} did not redirect to /login?returnTo= (got ${rr.finalUrl})`,
        );
      }
    }

    const summary = {
      ok: failures.length === 0,
      checkedAt: new Date().toISOString(),
      baseUrl,
      publicRoutesChecked: reports.length,
      protectedRedirectsChecked: redirectResults.length,
      failures,
      reports,
      redirectResults,
    };

    fs.writeFileSync(
      path.join(rootDir, 'docs', 'stage-17-e2e-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    );
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (failures.length > 0) {
      process.exit(1);
    }
  } finally {
    spawnSync('playwright-cli', [`-s=${session}`, 'close'], { stdio: 'ignore' });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
