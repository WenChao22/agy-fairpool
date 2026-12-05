import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { verifyLedgerIntegrity, syncLedgerRepo } from '../src/sync.mjs';
import { appendLedgerRecords } from '../src/collector.mjs';
import { SCHEMA_VERSION, defaultLedgerConfig } from '../src/schema.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('verifyLedgerIntegrity allows append-only commits and blocks historical tampering or cross-member edits', () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairpool-git-'));
  try {
    git(repoDir, ['init']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Test User']);

    const ev1 = {
      v: SCHEMA_VERSION,
      ts: '2026-12-05T01:00:00Z',
      member: 'alice',
      source: 'cli',
      conv_hash: 'abcdef123456',
      step: 1,
      pool: 'google',
      model: 'gemini-4-neon-high',
      input_tokens: 50000,
      cache_read_tokens: 0,
      output_tokens: 2000,
    };
    appendLedgerRecords(repoDir, 'alice', [ev1], []);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'init alice']);

    // Commit 2: legitimate append-only event for alice -> PASS
    const ev2 = { ...ev1, ts: '2026-12-05T01:05:00Z', step: 2, input_tokens: 60000 };
    appendLedgerRecords(repoDir, 'alice', [ev2], []);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'append alice']);

    const okRes = verifyLedgerIntegrity(repoDir, { baseRef: 'HEAD~1', expectedMember: 'alice' });
    assert.equal(okRes.ok, true);

    // Commit 3: tamper with historical line (rewrite 50000 -> 500) -> FAIL with HISTORY_TAMPERED
    const aliceFile = path.join(repoDir, 'members', 'alice', 'usage-2026-12-05.jsonl');
    const tampered = fs.readFileSync(aliceFile, 'utf8').replace('50000', '500');
    fs.writeFileSync(aliceFile, tampered, 'utf8');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'tamper history']);

    const badHistory = verifyLedgerIntegrity(repoDir, { baseRef: 'HEAD~1', expectedMember: 'alice' });
    assert.equal(badHistory.ok, false);
    assert.ok(badHistory.issues.some((i) => i.type === 'HISTORY_TAMPERED'));

    // Commit 4: cross-member write (bob edits alice's file) -> FAIL with CROSS_MEMBER_WRITE
    const ev3 = { ...ev1, ts: '2026-12-05T01:10:00Z', step: 3 };
    appendLedgerRecords(repoDir, 'alice', [ev3], []);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'bob touches alice']);

    const badOwner = verifyLedgerIntegrity(repoDir, { baseRef: 'HEAD~1', expectedMember: 'bob' });
    assert.equal(badOwner.ok, false);
    assert.ok(badOwner.issues.some((i) => i.type === 'CROSS_MEMBER_WRITE'));
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('P0 #1/#3/#12 regression: subdir repo/ledger/ catches mid-file insertion, config tampering, and unrelated staged files', () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairpool-subdir-'));
  try {
    git(repoDir, ['init']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Test User']);

    const ledgerDir = path.join(repoDir, 'ledger');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(
      path.join(ledgerDir, 'config.json'),
      JSON.stringify(defaultLedgerConfig('Subdir Pool', ['alice', 'bob']), null, 2) + '\n',
      'utf8'
    );

    const ev1 = {
      v: SCHEMA_VERSION,
      ts: '2026-12-05T01:00:00Z',
      member: 'alice',
      source: 'cli',
      conv_hash: 'abcdef123456',
      step: 1,
      pool: 'google',
      model: 'gemini-4-neon-high',
      input_tokens: 10000,
      cache_read_tokens: 0,
      output_tokens: 500,
    };
    const ev2 = { ...ev1, ts: '2026-12-05T01:10:00Z', step: 2 };
    appendLedgerRecords(ledgerDir, 'alice', [ev1, ev2], []);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'init subdir ledger']);

    // Exploit 1 (P0 #1): mid-file line insertion inside repo/ledger/members/alice/... (zero deleted lines!)
    const aliceFile = path.join(ledgerDir, 'members', 'alice', 'usage-2026-12-05.jsonl');
    const lines = fs.readFileSync(aliceFile, 'utf8').trim().split('\n');
    const injected = JSON.stringify({ ...ev1, ts: '2026-12-05T01:05:00Z', step: 99 });
    fs.writeFileSync(aliceFile, [lines[0], injected, lines[1]].join('\n') + '\n', 'utf8');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'mid-file insert']);

    const midInsertRes = verifyLedgerIntegrity(ledgerDir, { baseRef: 'HEAD~1', expectedMember: 'alice' });
    assert.equal(midInsertRes.ok, false);
    assert.ok(midInsertRes.issues.some((i) => i.type === 'HISTORY_TAMPERED'), 'Mid-file insertion must be caught in subdir layout');

    // Exploit 2 (P0 #3): member modifies config.json in member-only verification
    fs.writeFileSync(
      path.join(ledgerDir, 'config.json'),
      JSON.stringify(defaultLedgerConfig('Hacked Pool', ['alice']), null, 2) + '\n',
      'utf8'
    );
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'tamper config']);

    const cfgRes = verifyLedgerIntegrity(ledgerDir, { baseRef: 'HEAD~1', strictMemberOnly: true });
    assert.equal(cfgRes.ok, false);
    assert.ok(cfgRes.issues.some((i) => i.type === 'DISALLOWED_PATH_CHANGE'), 'Config edit must be blocked in strictMemberOnly mode');

    // Exploit 3 (P1 #12): unrelated staged file must NOT be committed by syncLedgerRepo
    const secretFile = path.join(repoDir, 'unrelated-secret.txt');
    fs.writeFileSync(secretFile, 'do-not-commit', 'utf8');
    git(repoDir, ['add', 'unrelated-secret.txt']);
    assert.throws(
      () => syncLedgerRepo(ledgerDir, 'alice'),
      /unrelated file\(s\) already staged/i
    );
    const stillStaged = git(repoDir, ['diff', '--cached', '--name-only']);
    assert.equal(stillStaged, 'unrelated-secret.txt');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
