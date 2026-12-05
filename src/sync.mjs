import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadLedgerFromDir } from './reconcile.mjs';
import { isValidMemberId } from './schema.mjs';

function runGit(cwd, args, { encoding = 'utf8' } = {}) {
  const out = execFileSync('git', args, {
    cwd,
    encoding,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return encoding === 'buffer' ? out : out.trim();
}

function isGitRepo(dir) {
  try {
    return runGit(dir, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

function resolveRepoAndLedgerPrefix(ledgerDir) {
  const absLedger = fs.realpathSync(path.resolve(ledgerDir));
  const repoRoot = fs.realpathSync(runGit(absLedger, ['rev-parse', '--show-toplevel']));
  const rel = path.relative(repoRoot, absLedger).replace(/\\/g, '/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Ledger directory "${absLedger}" is outside Git repository "${repoRoot}"`);
  }
  const prefix = rel === '' || rel === '.' ? '' : `${rel}/`;
  return { repoRoot, ledgerPrefix: prefix };
}

function listOwnJsonlFiles(ledgerDir, memberId) {
  const results = [];
  for (const kind of ['members', 'witnesses']) {
    const dir = path.join(ledgerDir, kind, memberId);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      results.push(path.join(kind, memberId, entry.name));
    }
  }
  return results;
}

/**
 * Conflict-free, index-safe Git sync:
 *  - Refuses to commit if unrelated files are already staged in the Git index (Fixes P1 #12).
 *  - Stages ONLY validated `.jsonl` files under this member's own folders.
 */
export function syncLedgerRepo(ledgerDir, memberId, { maxRetries = 3 } = {}) {
  if (!isValidMemberId(memberId)) {
    throw new Error(`Invalid memberId: ${memberId}`);
  }
  if (!isGitRepo(ledgerDir)) {
    throw new Error(`Not a Git repository: ${ledgerDir}`);
  }

  const { repoRoot, ledgerPrefix } = resolveRepoAndLedgerPrefix(ledgerDir);
  const allowedRe = new RegExp(
    `^${ledgerPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:members|witnesses)/${memberId}/[^/]+\\.jsonl$`
  );

  // P1 #12 guard: abort if user already has unrelated staged changes in index.
  const preStagedRaw = runGit(repoRoot, ['diff', '--cached', '--name-only']);
  const preStaged = preStagedRaw ? preStagedRaw.split(/\r?\n/).filter(Boolean) : [];
  const unrelatedStaged = preStaged.filter((f) => !allowedRe.test(f.replace(/\\/g, '/')));
  if (unrelatedStaged.length > 0) {
    throw new Error(
      `Refusing to sync: unrelated file(s) already staged in Git index (${unrelatedStaged.join(', ')}). Unstage or commit them first.`
    );
  }

  const ownRelFiles = listOwnJsonlFiles(ledgerDir, memberId).map((rel) =>
    `${ledgerPrefix}${rel.replace(/\\/g, '/')}`
  );
  if (ownRelFiles.length === 0) {
    return { committed: false, pushed: false, message: 'No member ledger JSONL files to sync' };
  }

  runGit(repoRoot, ['add', '--', ...ownRelFiles]);
  const stagedRaw = runGit(repoRoot, ['diff', '--cached', '--name-only']);
  const staged = stagedRaw ? stagedRaw.split(/\r?\n/).filter(Boolean) : [];

  const unexpectedStaged = staged.filter((f) => !allowedRe.test(f.replace(/\\/g, '/')));
  if (unexpectedStaged.length > 0) {
    throw new Error(`Unexpected staged file(s) outside member namespace: ${unexpectedStaged.join(', ')}`);
  }

  let committed = false;
  if (staged.length > 0) {
    const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
    runGit(repoRoot, ['commit', '-m', `ledger(${memberId}): append usage & witness @ ${ts}Z`]);
    committed = true;
  }

  const remotes = runGit(repoRoot, ['remote']);
  if (!remotes) {
    return { committed, pushed: false, message: 'Committed locally (no git remote configured)' };
  }

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      runGit(repoRoot, ['pull', '--rebase', '--autostash']);
      runGit(repoRoot, ['push']);
      return { committed, pushed: true, attempt, message: 'Synced with remote Git ledger' };
    } catch (err) {
      if (attempt === maxRetries) {
        throw new Error(`Git sync failed after ${maxRetries} attempts: ${err.stderr || err.message}`);
      }
    }
  }
  return { committed, pushed: false, message: 'Sync aborted' };
}

function readGitBlob(repoRoot, ref, repoRelPath) {
  return runGit(repoRoot, ['show', `${ref}:${repoRelPath}`], { encoding: 'buffer' });
}

function getGitFileMode(repoRoot, ref, repoRelPath) {
  const out = runGit(repoRoot, ['ls-tree', ref, '--', repoRelPath]);
  if (!out) return null;
  return out.split(/\s+/)[0] || null;
}

/**
 * Hardened ledger integrity verifier (Fixes P0 #1, #2, #3):
 *  1. Strict schema, fixed-roster, and privacy-whitelist validation across ALL JSONL files.
 *  2. Resolves paths from Git repo root and strips the verified `ledgerPrefix` (works for both repo root and `repo/ledger/`).
 *  3. Enforces STRICT BYTE-PREFIX APPEND-ONLY on existing JSONL blobs (blocks deletion, rewrite, AND middle-of-file insertion).
 *  4. Rejects non-regular files (symlinks) and deleted JSONL files.
 *  5. In `strictMemberOnly` mode (or when `expectedMember` is set), blocks ANY edits to config/src/workflows/other members.
 */
export function verifyLedgerIntegrity(
  ledgerDir,
  { baseRef = null, headRef = 'HEAD', expectedMember = null, strictMemberOnly = false } = {}
) {
  const issues = [];
  const loaded = loadLedgerFromDir(ledgerDir);

  for (const err of loaded.validationErrors) {
    issues.push({
      type: 'SCHEMA_VIOLATION',
      file: err.file,
      line: err.line,
      message: err.error,
    });
  }

  if (baseRef) {
    if (!isGitRepo(ledgerDir)) {
      issues.push({
        type: 'NOT_A_GIT_REPO',
        message: `baseRef "${baseRef}" specified, but "${ledgerDir}" is not inside a Git repository`,
      });
    } else {
      const { repoRoot, ledgerPrefix } = resolveRepoAndLedgerPrefix(ledgerDir);
      const diffRange = `${baseRef}..${headRef}`;
      const statusRaw = runGit(repoRoot, ['diff', '--name-status', '--no-renames', diffRange]);
      const statusLines = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [];
      const touchedMembers = new Set();

      for (const line of statusLines) {
        const [statusCode, ...rest] = line.split('\t');
        const repoRel = rest.join('\t').replace(/\\/g, '/');
        if (!repoRel) continue;

        const isUnderLedger = ledgerPrefix === '' || repoRel.startsWith(ledgerPrefix);
        const insideLedger = isUnderLedger ? repoRel.slice(ledgerPrefix.length) : null;
        const mMatch = insideLedger
          ? insideLedger.match(/^(members|witnesses)\/([^/]+)\/((?:usage|pool)-\d{4}-\d{2}-\d{2}\.jsonl)$/)
          : null;

        if (!mMatch) {
          if (strictMemberOnly || expectedMember) {
            issues.push({
              type: 'DISALLOWED_PATH_CHANGE',
              file: repoRel,
              message: `Change to non-member-ledger path "${repoRel}" is blocked in member-only verification (requires maintainer approval)`,
            });
          }
          continue;
        }

        const [, , owner] = mMatch;
        touchedMembers.add(owner);

        if (expectedMember && owner !== expectedMember) {
          issues.push({
            type: 'CROSS_MEMBER_WRITE',
            file: repoRel,
            message: `Member "${expectedMember}" modified another member's ledger "${owner}" (${repoRel})`,
          });
        }

        if (statusCode === 'D') {
          issues.push({
            type: 'HISTORY_DELETED',
            file: repoRel,
            message: `Historical ledger file deleted: ${repoRel}`,
          });
          continue;
        }

        // Verify regular file mode (reject symlinks 120000 or submodules 160000).
        const headMode = getGitFileMode(repoRoot, headRef, repoRel);
        if (headMode !== '100644' && headMode !== '100755') {
          issues.push({
            type: 'INVALID_FILE_TYPE',
            file: repoRel,
            mode: headMode,
            message: `Ledger path "${repoRel}" must be a regular file, got git mode ${headMode}`,
          });
          continue;
        }

        // For modified existing files, enforce strict byte-prefix append-only (blocks mid-file insertion & rewrite).
        if (statusCode === 'M') {
          const oldBuf = readGitBlob(repoRoot, baseRef, repoRel);
          const newBuf = readGitBlob(repoRoot, headRef, repoRel);
          const isStrictPrefix =
            newBuf.length >= oldBuf.length &&
            newBuf.subarray(0, oldBuf.length).equals(oldBuf);

          if (!isStrictPrefix) {
            issues.push({
              type: 'HISTORY_TAMPERED',
              file: repoRel,
              message: `Non-append-only modification in ${repoRel}: new content does not start with the exact historical byte prefix (rewrite, deletion, or mid-file insertion detected)`,
            });
          }
        }
      }

      if (!expectedMember && touchedMembers.size > 1) {
        issues.push({
          type: 'MULTI_MEMBER_COMMIT',
          members: [...touchedMembers].sort(),
          message: `Single diff modified multiple members' namespaces: ${[...touchedMembers].sort().join(', ')}`,
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    checked_usage_events: loaded.usageEvents.length,
    checked_witness_snapshots: loaded.witnessSnapshots.length,
    issues,
  };
}
