import fs from 'node:fs';
import path from 'node:path';

interface Finding {
  file: string;
  rule: string;
}

const rootDir = path.resolve(import.meta.dirname, '..');
const SOURCE_ROOTS = ['apps', 'packages', 'scripts'];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

const SOURCE_RULES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'FORBIDDEN_AUTO_INDEX_TRUE', pattern: /autoIndex\s*:\s*true/ },
  { name: 'HARDCODED_STRIPE_SECRET', pattern: /\bsk_(live|test)_[0-9a-zA-Z]{10,}/ },
  { name: 'HARDCODED_WEBHOOK_SECRET', pattern: /\bwhsec_[0-9a-zA-Z]{10,}/ },
  {
    name: 'CREDENTIALED_MONGO_URI_IN_SOURCE',
    pattern: /mongodb(?:\+srv)?:\/\/[^/\s"']+:[^/\s"']+@/,
  },
];

const BUNDLE_FORBIDDEN_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'LEAKED_PERSISTENCE_PACKAGE', pattern: /@quickcart\/persistence/ },
  { name: 'LEAKED_DOMAIN_PACKAGE', pattern: /@quickcart\/domain/ },
  { name: 'LEAKED_INTEGRATIONS_PACKAGE', pattern: /@quickcart\/integrations/ },
  { name: 'LEAKED_MONGODB_URI_LITERAL', pattern: /mongodb(?:\+srv)?:\/\// },
  { name: 'LEAKED_MONGOOSE_RUNTIME', pattern: /mongoose/ },
];

function walkFiles(dir: string, collector: string[]): void {
  if (!fs.existsSync(dir)) {
    return;
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === '.git' ||
      entry.name === '.next'
    ) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, collector);
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      collector.push(fullPath);
    }
  }
}

function walkStaticChunks(dir: string, collector: string[]): void {
  if (!fs.existsSync(dir)) {
    return;
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkStaticChunks(fullPath, collector);
    } else if (path.extname(entry.name) === '.js') {
      collector.push(fullPath);
    }
  }
}

function main(): void {
  const findings: Finding[] = [];

  const sourceFiles: string[] = [];
  for (const relRoot of SOURCE_ROOTS) {
    walkFiles(path.join(rootDir, relRoot), sourceFiles);
  }

  for (const filePath of sourceFiles) {
    const relativePath = path.relative(rootDir, filePath).replaceAll('\\', '/');
    if (relativePath === 'scripts/security-scan.ts') {
      continue;
    }

    const content = fs.readFileSync(filePath, 'utf8');
    for (const rule of SOURCE_RULES) {
      if (rule.pattern.test(content)) {
        findings.push({ file: relativePath, rule: rule.name });
      }
    }
  }

  const nextStaticDir = path.join(rootDir, 'apps/web/.next/static');
  const bundleFiles: string[] = [];
  walkStaticChunks(nextStaticDir, bundleFiles);

  for (const filePath of bundleFiles) {
    const relativePath = path.relative(rootDir, filePath).replaceAll('\\', '/');
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rule of BUNDLE_FORBIDDEN_PATTERNS) {
      if (rule.pattern.test(content)) {
        findings.push({ file: relativePath, rule: rule.name });
      }
    }
  }

  if (findings.length > 0) {
    for (const finding of findings) {
      process.stderr.write(`SECURITY_SCAN_FAIL ${finding.rule}: ${finding.file}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      scannedSourceFiles: sourceFiles.length,
      scannedClientChunks: bundleFiles.length,
    })}\n`,
  );
}

main();
