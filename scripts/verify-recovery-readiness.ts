import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function hasCommand(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const runnerPath = path.join(
    rootDir,
    'packages',
    'persistence',
    'src',
    'migrations',
    'runner.ts',
  );
  const runnerSource = fs.readFileSync(runnerPath, 'utf8');

  const destructivePatterns = [/\.dropCollection\s*\(/, /\.dropIndex\s*\(/, /\.dropDatabase\s*\(/];
  for (const pat of destructivePatterns) {
    if (pat.test(runnerSource)) {
      throw new Error(`Forbidden destructive migration primitive found in runner.ts: ${pat}`);
    }
  }

  const runbookPath = path.join(rootDir, 'docs', 'stage-16-recovery-runbook.md');
  if (!fs.existsSync(runbookPath)) {
    throw new Error('Missing docs/stage-16-recovery-runbook.md');
  }
  const runbook = fs.readFileSync(runbookPath, 'utf8');
  const requiredSections = [
    'No 24th MongoDB collection',
    'No arbitrary status overrides',
    'No OTP bypass',
    'API-059',
    'API-049',
    'API-073',
    'RETENTION_POLICY_UNAPPROVED',
  ];
  for (const marker of requiredSections) {
    if (!runbook.includes(marker)) {
      throw new Error(`Runbook missing required invariant/anchor: ${marker}`);
    }
  }

  const backupTooling = {
    mongodump: hasCommand('mongodump'),
    mongorestore: hasCommand('mongorestore'),
    liveReplicaSetConfigured: Boolean(process.env['MONGODB_URI']?.trim()),
  };

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      additiveRollbackSafe: true,
      runbookVerified: true,
      backupRestoreDrill:
        backupTooling.mongodump &&
        backupTooling.mongorestore &&
        backupTooling.liveReplicaSetConfigured
          ? 'ready_to_execute'
          : 'blocked_no_replica_set_or_mongodump',
      backupTooling,
    })}\n`,
  );
}

main();
