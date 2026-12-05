import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanTranscripts, importPowertoolsDeviceSnapshot } from '../src/transcript-scanner.mjs';
import { USAGE_EVENT_KEYS, validateUsageEvent } from '../src/schema.mjs';
import { parseAvailableModelsBuckets, fetchFromPowertoolsCache, fetchFromLocalLanguageServer } from '../src/quota-fetch.mjs';

test('scanTranscripts reads CLI and IDE transcripts incrementally and strips all private content', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fairpool-scan-'));
  try {
    const cliBrain = path.join(tmpRoot, 'cli-brain');
    const ideBrain = path.join(tmpRoot, 'ide-brain');
    const cliLog = path.join(cliBrain, 'conv-secret-uuid-1', '.system_generated', 'logs', 'transcript.jsonl');
    const ideLog = path.join(ideBrain, 'conv-secret-uuid-2', '.system_generated', 'logs', 'transcript.jsonl');

    fs.mkdirSync(path.dirname(cliLog), { recursive: true });
    fs.mkdirSync(path.dirname(ideLog), { recursive: true });

    fs.writeFileSync(
      cliLog,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-05T07:00:00Z', content: 'MY_TOP_SECRET_PROMPT' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-05T07:00:05Z',
          model: 'gemini-4-neon-high',
          input_tokens: 12000,
          cache_read_tokens: 34000,
          output_tokens: 900,
          content: 'TOP_SECRET_CODE_ANSWER',
          thinking: 'PRIVATE_THINKING',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      ideLog,
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T07:01:00Z',
        model: 'claude-opus-5-5-high',
        input_tokens: 40000,
        cache_read_tokens: 0,
        output_tokens: 500,
        content: 'IDE_SECRET_TEXT',
      }) + '\n',
      'utf8'
    );

    const roots = [
      { source: 'cli', brainDir: cliBrain },
      { source: 'ide', brainDir: ideBrain },
    ];

    const first = scanTranscripts({ memberId: 'alice', roots, cursor: {}, salt: 'local-salt', agentSha256: '0123456789abcdef' });
    assert.equal(first.events.length, 2);

    const serialized = JSON.stringify(first.events);
    assert.equal(serialized.includes('TOP_SECRET'), false, 'Private content must never appear in output');
    assert.equal(serialized.includes('conv-secret-uuid'), false, 'Raw conversation UUID must be hashed');

    for (const ev of first.events) {
      assert.equal(validateUsageEvent(ev).ok, true);
      for (const key of Object.keys(ev)) {
        assert.equal(USAGE_EVENT_KEYS.has(key), true);
      }
    }

    assert.equal(first.events[0].pool, 'google');
    assert.equal(first.events[0].source, 'cli');
    assert.equal(first.events[1].pool, 'claude');
    assert.equal(first.events[1].source, 'ide');

    // Second scan with no new lines returns 0 events.
    const second = scanTranscripts({ memberId: 'alice', roots, cursor: first.nextCursor, salt: 'local-salt' });
    assert.equal(second.events.length, 0);

    // Append a new step and verify incremental pickup only returns the new line.
    fs.appendFileSync(
      cliLog,
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T07:05:00Z',
        model: 'gemini-4-argon',
        input_tokens: 5000,
        cache_read_tokens: 10000,
        output_tokens: 400,
      }) + '\n',
      'utf8'
    );

    const third = scanTranscripts({ memberId: 'alice', roots, cursor: second.nextCursor, salt: 'local-salt' });
    assert.equal(third.events.length, 1);
    assert.equal(third.events[0].step, 3);
    assert.equal(third.events[0].pool, 'argon');

    // P2 #18 regression: equal-length file replacement must be detected via headSig and rescanned.
    const origSize = fs.statSync(ideLog).size;
    const replacementObj = {
      step_index: 9,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-05T07:09:00Z',
      model: 'claude-opus-5-5-high',
      input_tokens: 40000,
      cache_read_tokens: 0,
      output_tokens: 500,
      content: 'ROTATED_SECRET',
    };
    let rotatedLine = JSON.stringify(replacementObj) + '\n';
    if (Buffer.byteLength(rotatedLine, 'utf8') < origSize) {
      const pad = 'x'.repeat(origSize - Buffer.byteLength(rotatedLine, 'utf8'));
      replacementObj.content += pad;
      rotatedLine = JSON.stringify(replacementObj) + '\n';
    }
    fs.writeFileSync(ideLog, rotatedLine, 'utf8');
    assert.equal(fs.statSync(ideLog).size, origSize);

    const fourth = scanTranscripts({ memberId: 'alice', roots, cursor: third.nextCursor, salt: 'local-salt' });
    assert.equal(fourth.events.length, 1);
    assert.equal(fourth.events[0].step, 9);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('validateUsageEvent rejects any injected private field', () => {
  const bad = {
    v: 1,
    ts: '2026-12-05T07:00:00Z',
    member: 'alice',
    source: 'cli',
    conv_hash: '0123456789ab',
    step: 1,
    pool: 'google',
    model: 'gemini-4-neon-high',
    input_tokens: 100,
    cache_read_tokens: 0,
    output_tokens: 10,
    content: 'leaked prompt',
  };
  const res = validateUsageEvent(bad);
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /Forbidden or unknown key: content/);
});

test('parseAvailableModelsBuckets extracts Google fiveHour and weekly pools from fetchAvailableModels', () => {
  const now = Date.parse('2026-12-05T07:00:00Z');
  const buckets = parseAvailableModelsBuckets(
    {
      models: {
        'gemini-3.5-flash-lite': {
          modelProvider: 'MODEL_PROVIDER_GOOGLE',
          quotaInfo: { remainingFraction: 0.9013366, resetTime: '2026-12-05T09:26:21Z' },
        },
        'tab_jump_flash_lite_preview': {
          modelProvider: 'MODEL_PROVIDER_GOOGLE',
          quotaInfo: { remainingFraction: 1 },
        },
        'claude-opus-5-5-high': {
          modelProvider: 'MODEL_PROVIDER_ANTHROPIC',
          quotaInfo: { remainingFraction: 0.85, resetTime: '2026-12-10T00:00:00Z' },
        },
      },
    },
    'cloud-pa',
    now
  );
  assert.equal(buckets.length, 2);
  const g = buckets.find((b) => b.pool === 'google');
  const c = buckets.find((b) => b.pool === 'claude');
  assert.equal(g.window, 'fiveHour');
  assert.equal(g.remaining_fraction, 0.901337);
  assert.equal(c.window, 'weekly');
  assert.equal(c.remaining_fraction, 0.85);
});

test('interoperates with agy-powertools accounts.json cache and device snapshot format', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fairpool-pt-'));
  try {
    const ptDir = path.join(tmpHome, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    fs.mkdirSync(ptDir, { recursive: true });
    const now = Date.parse('2026-12-05T07:30:00Z');
    fs.writeFileSync(
      path.join(ptDir, 'accounts.json'),
      JSON.stringify({
        activeId: 'acct-1',
        accounts: [
          {
            id: 'acct-1',
            syncedAtMs: now - 60_000,
            groups: [
              {
                displayName: 'Gemini',
                buckets: [
                  { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.8421, resetTimeMs: now + 3 * 86400_000 },
                  { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.91, resetTimeMs: now + 3600_000 },
                ],
              },
              {
                displayName: 'Claude / GPT',
                buckets: [
                  { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.99, resetTimeMs: now + 4 * 86400_000 },
                ],
              },
            ],
          },
        ],
      }),
      'utf8'
    );

    const buckets = fetchFromPowertoolsCache(tmpHome, now);
    assert.equal(buckets.length, 3);
    assert.equal(buckets.find((b) => b.pool === 'google' && b.window === 'weekly').remaining_fraction, 0.8421);

    const devSnap = path.join(tmpHome, 'device-macbook.json');
    fs.writeFileSync(
      devSnap,
      JSON.stringify({
        format: 'agy-powertools-usage-sync',
        schemaVersion: 1,
        kind: 'device',
        deviceId: 'macbook',
        requests: [
          {
            id: 'conv1-1',
            conversationId: 'conv-private-1',
            stepIndex: 1,
            timestampMs: now - 120_000,
            model: 'Orchestrator (Claude Opus 5.5)',
            inputTokens: 10000,
            cacheReadTokens: 50000,
            outputTokens: 1200,
          },
        ],
      }),
      'utf8'
    );

    const imported = importPowertoolsDeviceSnapshot(devSnap, { memberId: 'alice', salt: 's' });
    assert.equal(imported.length, 1);
    assert.equal(imported[0].pool, 'claude');
    assert.equal(imported[0].input_tokens, 10000);

    // P1 #9 regression: future syncedAtMs must be rejected
    fs.writeFileSync(
      path.join(ptDir, 'accounts.json'),
      JSON.stringify({
        activeId: 'acct-1',
        accounts: [{ id: 'acct-1', syncedAtMs: now + 3600_000, groups: [{ displayName: 'Gemini', buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.5, resetTimeMs: now + 86400_000 }] }] }],
      }),
      'utf8'
    );
    assert.equal(fetchFromPowertoolsCache(tmpHome, now), null);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('P1 #15/#7 regression: rejects non-loopback LS host (CSRF guard) and timezone-less timestamps', async () => {
  await assert.rejects(
    () =>
      fetchFromLocalLanguageServer(os.tmpdir(), {
        ANTIGRAVITY_LS_ADDRESS: '192.168.1.99:9999',
        ANTIGRAVITY_CSRF_TOKEN: 'secret-csrf',
      }),
    /non-loopback host/i
  );

  const noTz = validateUsageEvent({
    v: 1,
    ts: '2026-12-05T07:00:00',
    member: 'alice',
    source: 'cli',
    conv_hash: '0123456789ab',
    step: 1,
    pool: 'google',
    model: 'gemini-4-neon-high',
    input_tokens: 100,
    cache_read_tokens: 0,
    output_tokens: 10,
  });
  assert.equal(noTz.ok, false);
});
