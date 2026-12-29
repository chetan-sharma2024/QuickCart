import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface V8Range {
  startOffset: number;
  endOffset: number;
  count: number;
}

interface V8FunctionCov {
  functionName: string;
  isBlockCoverage: boolean;
  ranges: V8Range[];
}

interface V8ScriptCov {
  url: string;
  functions: V8FunctionCov[];
}

interface FileCoverageMetrics {
  file: string;
  linePct: number;
  coveredLines: number;
  totalLines: number;
  blockPct: number;
  coveredBlocks: number;
  totalBlocks: number;
  functionPct: number;
  coveredFunctions: number;
  totalFunctions: number;
}

function computeLineOffsets(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function mergeFileCoverage(
  rootDir: string,
  targetPrefix: string,
  v8Dir: string,
): {
  files: FileCoverageMetrics[];
  overallLinePct: number;
  overallBlockPct: number;
  overallFunctionPct: number;
} {
  const mergedByFile = new Map<string, Map<string, V8Range>>();
  const funcHitsByFile = new Map<string, Map<string, number>>();

  const jsonFiles = fs.readdirSync(v8Dir).filter((f) => f.endsWith('.json'));
  for (const jf of jsonFiles) {
    const parsed = JSON.parse(fs.readFileSync(path.join(v8Dir, jf), 'utf8')) as {
      result?: V8ScriptCov[];
    };
    for (const script of parsed.result ?? []) {
      if (!script.url.startsWith('file://')) {
        continue;
      }
      const fsPath = path.resolve(fileURLToPath(script.url));
      if (!fsPath.startsWith(targetPrefix) || !fsPath.endsWith('.js')) {
        continue;
      }
      if (path.basename(fsPath) === 'index.js') {
        continue;
      }

      const rangeMap = mergedByFile.get(fsPath) ?? new Map<string, V8Range>();
      const funcMap = funcHitsByFile.get(fsPath) ?? new Map<string, number>();

      for (const fn of script.functions) {
        if (fn.ranges.length === 0) {
          continue;
        }
        const rootRange = fn.ranges[0]!;
        const fnKey = `${rootRange.startOffset}:${rootRange.endOffset}:${fn.functionName}`;
        funcMap.set(fnKey, Math.max(funcMap.get(fnKey) ?? 0, rootRange.count));

        for (const r of fn.ranges) {
          const rKey = `${r.startOffset}:${r.endOffset}`;
          const prev = rangeMap.get(rKey);
          if (!prev || r.count > prev.count) {
            rangeMap.set(rKey, {
              startOffset: r.startOffset,
              endOffset: r.endOffset,
              count: r.count,
            });
          }
        }
      }

      mergedByFile.set(fsPath, rangeMap);
      funcHitsByFile.set(fsPath, funcMap);
    }
  }

  const metrics: FileCoverageMetrics[] = [];
  let sumLines = 0;
  let sumCoveredLines = 0;
  let sumBlocks = 0;
  let sumCoveredBlocks = 0;
  let sumFuncs = 0;
  let sumCoveredFuncs = 0;

  for (const fsPath of [...mergedByFile.keys()].sort()) {
    if (!fs.existsSync(fsPath)) {
      continue;
    }
    const source = fs.readFileSync(fsPath, 'utf8');
    const lines = source.split('\n');
    const lineStarts = computeLineOffsets(source);
    const charCovered = new Uint8Array(source.length + 1);
    const charTouched = new Uint8Array(source.length + 1);

    const ranges = [...(mergedByFile.get(fsPath)?.values() ?? [])].sort(
      (a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset,
    );

    for (const r of ranges) {
      const start = Math.max(0, r.startOffset);
      const end = Math.min(source.length, r.endOffset);
      for (let idx = start; idx < end; idx += 1) {
        charTouched[idx] = 1;
        charCovered[idx] = r.count > 0 ? 1 : 0;
      }
    }

    let totalLines = 0;
    let coveredLines = 0;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      const rawLine = lines[lineIdx] ?? '';
      const trimmed = rawLine.trim();
      if (
        trimmed.length === 0 ||
        trimmed.startsWith('//') ||
        trimmed.startsWith('/*') ||
        trimmed.startsWith('*') ||
        trimmed === '};' ||
        trimmed === '}' ||
        trimmed.startsWith('export {') ||
        trimmed.startsWith('import ') ||
        trimmed.startsWith('//# sourceMappingURL=')
      ) {
        continue;
      }
      const lineStart = lineStarts[lineIdx] ?? 0;
      const lineEnd = Math.min(source.length, lineStart + rawLine.length);
      let anyTouched = false;
      let anyCovered = false;
      for (let pos = lineStart; pos < lineEnd; pos += 1) {
        if (charTouched[pos] === 1) {
          anyTouched = true;
          if (charCovered[pos] === 1) {
            anyCovered = true;
            break;
          }
        }
      }
      if (anyTouched) {
        totalLines += 1;
        if (anyCovered) {
          coveredLines += 1;
        }
      }
    }

    const totalBlocks = ranges.length;
    const coveredBlocks = ranges.filter((r) => r.count > 0).length;
    const funcs = [...(funcHitsByFile.get(fsPath)?.values() ?? [])];
    const totalFunctions = funcs.length;
    const coveredFunctions = funcs.filter((c) => c > 0).length;

    sumLines += totalLines;
    sumCoveredLines += coveredLines;
    sumBlocks += totalBlocks;
    sumCoveredBlocks += coveredBlocks;
    sumFuncs += totalFunctions;
    sumCoveredFuncs += coveredFunctions;

    metrics.push({
      file: path.relative(rootDir, fsPath).replace(/\\/g, '/'),
      linePct: totalLines > 0 ? Number(((coveredLines / totalLines) * 100).toFixed(2)) : 100,
      coveredLines,
      totalLines,
      blockPct: totalBlocks > 0 ? Number(((coveredBlocks / totalBlocks) * 100).toFixed(2)) : 100,
      coveredBlocks,
      totalBlocks,
      functionPct:
        totalFunctions > 0 ? Number(((coveredFunctions / totalFunctions) * 100).toFixed(2)) : 100,
      coveredFunctions,
      totalFunctions,
    });
  }

  return {
    files: metrics,
    overallLinePct: sumLines > 0 ? Number(((sumCoveredLines / sumLines) * 100).toFixed(2)) : 0,
    overallBlockPct: sumBlocks > 0 ? Number(((sumCoveredBlocks / sumBlocks) * 100).toFixed(2)) : 0,
    overallFunctionPct: sumFuncs > 0 ? Number(((sumCoveredFuncs / sumFuncs) * 100).toFixed(2)) : 0,
  };
}

function main(): void {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const tempCovDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quickcart-v8-cov-'));

  try {
    const buildRes = spawnSync('npm', ['run', 'build:packages'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (buildRes.status !== 0) {
      process.exit(buildRes.status ?? 1);
    }

    const setupPath = path.join(tempCovDir, 'setup-v8-cov.mjs');
    const configPath = path.join(tempCovDir, 'vitest.cov.config.mjs');

    fs.writeFileSync(
      setupPath,
      `import fs from 'node:fs';
import path from 'node:path';
import inspector from 'node:inspector';
import crypto from 'node:crypto';
import { afterAll } from 'vitest';

const outDir = ${JSON.stringify(tempCovDir)};
const session = new inspector.Session();
session.connect();

await new Promise((resolve, reject) => {
  session.post('Profiler.enable', (err) => (err ? reject(err) : resolve()));
});
await new Promise((resolve, reject) => {
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, (err) =>
    err ? reject(err) : resolve(),
  );
});

afterAll(async () => {
  const res = await new Promise((resolve, reject) => {
    session.post('Profiler.takePreciseCoverage', (err, data) =>
      err ? reject(err) : resolve(data),
    );
  });
  const file = path.join(outDir, \`v8-\${process.pid}-\${crypto.randomUUID()}.json\`);
  fs.writeFileSync(file, JSON.stringify({ result: res.result ?? [] }), 'utf8');
});
`,
      'utf8',
    );

    fs.writeFileSync(
      configPath,
      `export default {
  test: {
    setupFiles: [${JSON.stringify(setupPath)}],
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
};
`,
      'utf8',
    );

    const testRes = spawnSync('npx', ['vitest', 'run', 'tests/unit', '--config', configPath], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (testRes.status !== 0) {
      process.exit(testRes.status ?? 1);
    }

    const targetPrefix = path.join(rootDir, 'packages', 'domain', 'dist', 'features');
    const summary = mergeFileCoverage(rootDir, targetPrefix, tempCovDir);
    const pureFiles = summary.files.filter(
      (f) =>
        !f.file.endsWith('service.js') &&
        !f.file.endsWith('reconciliation.js') &&
        !f.file.endsWith('retention.js'),
    );
    const pureLines = pureFiles.reduce((acc, f) => acc + f.totalLines, 0);
    const pureCoveredLines = pureFiles.reduce((acc, f) => acc + f.coveredLines, 0);
    const pureLinePct =
      pureLines > 0 ? Number(((pureCoveredLines / pureLines) * 100).toFixed(2)) : 0;

    const outPath = path.join(rootDir, 'docs', 'stage-17-coverage-summary.json');
    fs.writeFileSync(
      outPath,
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          scope: 'packages/domain/dist/features/**/*.js (Node V8 unit-test coverage)',
          overallLinePct: summary.overallLinePct,
          overallBlockPct: summary.overallBlockPct,
          overallFunctionPct: summary.overallFunctionPct,
          pureDomainLinePct: pureLinePct,
          pureDomainFilesCount: pureFiles.length,
          filesCount: summary.files.length,
          note: 'Service/reconciliation/retention modules require live MongoDB replica set via test:integration (Blocked in local container).',
          files: summary.files,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        scope: 'packages/domain/dist/features/**/*.js',
        filesAnalyzed: summary.files.length,
        overallLinePct: summary.overallLinePct,
        overallBlockPct: summary.overallBlockPct,
        overallFunctionPct: summary.overallFunctionPct,
        pureDomainLinePct: pureLinePct,
        pureDomainFilesCount: pureFiles.length,
        artifact: 'docs/stage-17-coverage-summary.json',
      })}\n`,
    );
  } finally {
    fs.rmSync(tempCovDir, { recursive: true, force: true });
  }
}

main();
