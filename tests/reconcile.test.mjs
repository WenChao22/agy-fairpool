import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  distributeMicroProportionally,
  reconcileLedger,
} from '../src/reconcile.mjs';
import { generateDemoLedger } from '../src/simulate.mjs';
import { SCHEMA_VERSION, defaultLedgerConfig } from '../src/schema.mjs';

test('distributeMicroProportionally conserves exact integer total without rounding drift', () => {
  // 100000 micro-units split equally among 3 members => 33334 + 33333 + 33333 === 100000
  const shares = distributeMicroProportionally(100_000, { alice: 1, bob: 1, charlie: 1 });
  const sum = Object.values(shares).reduce((a, b) => a + b, 0);
  assert.equal(sum, 100_000);
  assert.equal(shares.alice, 33_334);
  assert.equal(shares.bob, 33_333);
  assert.equal(shares.charlie, 33_333);
});

test('reconcileLedger enforces exact conservation across solo, concurrent, black-hole, and multi-cycle reset', () => {
  const config = defaultLedgerConfig('Test Pair', ['alice', 'bob']);
  const cycle1Reset = '2026-12-12T00:00:00Z';
  const cycle2Reset = '2026-12-19T00:00:00Z';

  const witnessSnapshots = [
    // Cycle 1: 1.00 -> 0.90 (Alice solo) -> 0.75 (Alice+Bob 2:1) -> 0.70 (Black-hole, Bob offline)
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 1.0, reset_time: cycle1Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:10Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 1.0, reset_time: cycle1Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:05:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.9, reset_time: cycle1Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:10:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.75, reset_time: cycle1Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:35:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.75, reset_time: cycle1Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:40:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.70, reset_time: cycle1Reset },

    // Cycle 2 after weekly reset: 1.00 -> 0.96 (Bob solo)
    { v: SCHEMA_VERSION, ts: '2026-12-12T01:00:00Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 1.0, reset_time: cycle2Reset },
    { v: SCHEMA_VERSION, ts: '2026-12-12T01:05:00Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.96, reset_time: cycle2Reset },
  ];

  const usageEvents = [
    // Cycle 1 Ep 1: Alice solo (0.10)
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:02:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaaaaaa1111', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    // Cycle 1 Ep 2: Concurrent Alice 200k vs Bob 100k (2:1 split of 0.15 => Alice 0.10, Bob 0.05)
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:07:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaaaaaa1111', step: 2, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 200000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:07:30Z', member: 'bob', source: 'ide', conv_hash: 'bbbbbbbb2222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    // Cycle 1 Ep 3 (01:35-01:40): zero events -> 0.05 unattributed, bob offline
    // Cycle 2 Ep 1: Bob solo (0.04)
    { v: SCHEMA_VERSION, ts: '2026-12-12T01:02:00Z', member: 'bob', source: 'ide', conv_hash: 'bbbbbbbb3333', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 40000, cache_read_tokens: 0, output_tokens: 0 },
  ];

  const report = reconcileLedger({ config, usageEvents, witnessSnapshots });
  const series = report.pools['google:weekly'];
  assert.equal(series.cycles.length, 2);

  const c1 = series.cycles[0];
  assert.equal(c1.conservation_ok, true);
  assert.equal(c1.given_pool_drop, 0.3);
  assert.equal(c1.unattributed_drop, 0.05);
  assert.equal(c1.sum_members_attributed, 0.25);

  const alice = c1.members.find((m) => m.id === 'alice');
  const bob = c1.members.find((m) => m.id === 'bob');
  assert.equal(alice.attributed_fraction, 0.2);
  assert.equal(alice.solo_attributed_fraction, 0.1);
  assert.equal(alice.shared_attributed_fraction, 0.1);
  assert.equal(bob.attributed_fraction, 0.05);

  const bhAlert = report.alerts.find((a) => a.type === 'UNATTRIBUTED_DROP');
  assert.ok(bhAlert, 'Expected UNATTRIBUTED_DROP alert');
  assert.deepEqual(bhAlert.offline_members, ['bob']);

  const c2 = series.cycles[1];
  assert.equal(c2.conservation_ok, true);
  assert.equal(c2.given_pool_drop, 0.04);
  assert.equal(c2.members.find((m) => m.id === 'bob').attributed_fraction, 0.04);
});

test('detects witness disagreement when one peer fakes pool remaining fraction', () => {
  const config = defaultLedgerConfig('Witness Check', ['alice', 'bob']);
  const witnessSnapshots = [
    { v: SCHEMA_VERSION, ts: '2026-12-05T02:00:00Z', member: 'alice', pool: 'claude', window: 'weekly', remaining_fraction: 0.80, reset_time: '2026-12-12T00:00:00Z' },
    { v: SCHEMA_VERSION, ts: '2026-12-05T02:00:20Z', member: 'bob', pool: 'claude', window: 'weekly', remaining_fraction: 0.95, reset_time: '2026-12-12T00:00:00Z' },
  ];
  const report = reconcileLedger({ config, usageEvents: [], witnessSnapshots });
  const alert = report.alerts.find((a) => a.type === 'WITNESS_DISAGREEMENT');
  assert.ok(alert, 'Expected WITNESS_DISAGREEMENT alert');
  assert.equal(alert.diff, 0.15);
});

test('3-member simulation catches both 75% under-reporting cheat and stealth offline black-hole while preserving exact conservation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairpool-sim-'));
  try {
    const report = generateDemoLedger(tmpDir);
    const c = report.pools['google:weekly'].latest_cycle;

    assert.equal(c.conservation_ok, true);
    assert.equal(c.conservation_diff, 0);
    assert.ok(c.given_pool_drop > 0.15);
    assert.ok(c.unattributed_drop > 0.02, 'Stealth burn must be surfaced as unattributed drop');

    const alice = c.members.find((m) => m.id === 'alice');
    const bob = c.members.find((m) => m.id === 'bob');
    const charlie = c.members.find((m) => m.id === 'charlie');

    assert.equal(alice.trust_status, 'ok');
    assert.equal(bob.trust_status, 'ok');
    assert.equal(charlie.trust_status, 'alert');
    assert.ok(charlie.calibration_ratio >= 3.5, `Expected charlie calibration ratio ~4x, got ${charlie.calibration_ratio}`);
    assert.equal(charlie.hash_matches_consensus, false);

    assert.ok(report.alerts.some((a) => a.type === 'UNDERREPORT_SUSPECT' && a.member === 'charlie'));
    assert.ok(report.alerts.some((a) => a.type === 'UNATTRIBUTED_DROP' && a.offline_members.includes('charlie')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0 #4 regression: lone fake low witness and 2-witness conflict cannot poison total drop, and rogue member is rejected', () => {
  const config = defaultLedgerConfig('Consensus Guard', ['alice', 'bob']);
  const reset = '2026-12-12T00:00:00Z';
  const witnessSnapshots = [
    // T0: Agreed 0.90
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.90, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:10Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.90, reset_time: reset },
    // T1: 2-witness conflict (alice=0.89, bob lies 0.10) -> must be QUARANTINED
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:05:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.89, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:05:10Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.10, reset_time: reset },
    // T2: Lone fake low outlier from bob alone (0.15) -> later contradicted by T3 agreed 0.88!
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:10:00Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.15, reset_time: reset },
    // Rogue unregistered member trying to expand roster
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:10:05Z', member: 'eve', pool: 'google', window: 'weekly', remaining_fraction: 0.05, reset_time: reset },
    // T3: Agreed recovery at 0.88
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:15:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.88, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:15:15Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.88, reset_time: reset },
  ];

  const report = reconcileLedger({ config, usageEvents: [], witnessSnapshots });
  const c = report.pools['google:weekly'].latest_cycle;

  assert.equal(c.conservation_ok, true);
  assert.equal(c.given_pool_drop, 0.02, 'Total drop must stay 0.90 -> 0.88 (0.02), never poisoned to 0.80');
  assert.equal(c.members.length, 2, 'Rogue member eve must not expand fixed roster');
  assert.ok(c.quarantined_checkpoints.length >= 2);
  assert.ok(report.alerts.some((a) => a.type === 'WITNESS_DISAGREEMENT'));
  assert.ok(report.alerts.some((a) => a.type === 'OUTLIER_WITNESS_REJECTED' && a.member === 'bob'));
});

test('P1 #5/#6 regression: 2-member 3x over-report framing cannot trigger red blame on honest peer, and partial-coverage solo is excluded from calibration', () => {
  const config = defaultLedgerConfig('Anti-Framing Pair', ['alice', 'bob']);
  const reset = '2026-12-12T00:00:00Z';
  const witnessSnapshots = [
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 1.00, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:00:05Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 1.00, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:05:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.96, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:05:05Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.96, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:10:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.92, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:10:05Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.92, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:15:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.88, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:15:05Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.88, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:20:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.84, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:20:05Z', member: 'bob', pool: 'google', window: 'weekly', remaining_fraction: 0.84, reset_time: reset },
    // Later window where bob is offline (>15 min) and only alice reports
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:45:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.84, reset_time: reset },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:50:00Z', member: 'alice', pool: 'google', window: 'weekly', remaining_fraction: 0.80, reset_time: reset },
  ];
  const usageEvents = [
    // Alice honest: 100k input -> 0.04 drop (twice)
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:02:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:07:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 2, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    // Bob inflates 3.5x (350k fake tokens for same 0.04 drop, twice) trying to frame Alice!
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:12:00Z', member: 'bob', source: 'cli', conv_hash: 'bbbb11112222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 350000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:17:00Z', member: 'bob', source: 'cli', conv_hash: 'bbbb11112222', step: 2, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 350000, cache_read_tokens: 0, output_tokens: 0 },
    // Partial coverage window (bob offline)
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:47:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 3, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
  ];

  const report = reconcileLedger({ config, usageEvents, witnessSnapshots });
  const c = report.pools['google:weekly'].latest_cycle;
  const alice = c.members.find((m) => m.id === 'alice');

  assert.equal(c.calibration_mode, 'pairwise_divergence_only');
  assert.equal(report.alerts.some((a) => a.type === 'UNDERREPORT_SUSPECT'), false, '2-member pair must NOT fire individual blame');
  assert.ok(report.alerts.some((a) => a.type === 'CALIBRATION_DIVERGENCE' && a.severity === 'warn'));
  assert.notEqual(alice.trust_status, 'alert');

  const partialEp = c.episodes[c.episodes.length - 1];
  assert.equal(partialEp.mode, 'solo_partial_coverage');
  assert.equal(alice.solo_partial_coverage_episodes, 1);
});

test('Theorem 3 defense: strips hidden-pipe excess so honest sole reporter neither overpays nor gets framed, while signed cross-window lag does not false-alarm', () => {
  const config = defaultLedgerConfig('Theorem 3 Guard', ['alice', 'bob', 'charlie']);
  const reset = '2026-12-12T00:00:00Z';

  // Helper to stamp 3-member agreed witnesses at a given minute
  const mkWitness = (ts, rf) =>
    ['alice', 'bob', 'charlie'].map((m) => ({
      v: SCHEMA_VERSION,
      ts,
      member: m,
      pool: 'google',
      window: 'weekly',
      remaining_fraction: rf,
      reset_time: reset,
    }));

  // True rate: 100k neon input = $0.30 -> 0.0100 (1.00%) drop.
  const witnessSnapshots = [
    ...mkWitness('2026-12-05T01:00:00Z', 1.0000),
    ...mkWitness('2026-12-05T01:05:00Z', 0.9900), // Ep1: Alice honest solo (1.00%)
    ...mkWitness('2026-12-05T01:10:00Z', 0.9800), // Ep2: Bob honest solo (1.00%)
    ...mkWitness('2026-12-05T01:15:00Z', 0.9700), // Ep3: Alice honest solo #2 (1.00%)
    ...mkWitness('2026-12-05T01:20:00Z', 0.9600), // Ep4: Charlie honest solo (1.00%)
    // Ep5 (01:20-01:25): Delayed API billing! Bob reports 2.00% work, only 0.40% shows up yet (-1.60% lag credit)
    ...mkWitness('2026-12-05T01:25:00Z', 0.9560),
    // Ep6 (01:25-01:30): Delayed drop arrives! Bob reports 0.50% work, pool drops 2.10% (0.50% + 1.60% carry-over) -> MUST NOT strip!
    ...mkWitness('2026-12-05T01:30:00Z', 0.9350),
    // Ep7 (01:30-01:35): HIDDEN PIPE! Alice honestly reports 0.40%, Bob/Charlie keep heartbeats online & stealth-burn 1.60% (total 2.00%)
    ...mkWitness('2026-12-05T01:35:00Z', 0.9150),
  ];

  const usageEvents = [
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:02:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:07:00Z', member: 'bob', source: 'cli', conv_hash: 'bbbb11112222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:12:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 2, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:17:00Z', member: 'charlie', source: 'cli', conv_hash: 'cccc11112222', step: 1, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 0 },
    // Ep5 + Ep6: Bob's delayed billing pair
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:22:00Z', member: 'bob', source: 'cli', conv_hash: 'bbbb11112222', step: 2, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 200000, cache_read_tokens: 0, output_tokens: 0 },
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:27:00Z', member: 'bob', source: 'cli', conv_hash: 'bbbb11112222', step: 3, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 50000, cache_read_tokens: 0, output_tokens: 0 },
    // Ep7: Honest Alice reports 40k (0.40% expected) while someone else runs a 1.60% hidden pipe
    { v: SCHEMA_VERSION, ts: '2026-12-05T01:32:00Z', member: 'alice', source: 'cli', conv_hash: 'aaaa11112222', step: 3, pool: 'google', model: 'gemini-4-neon-high', input_tokens: 40000, cache_read_tokens: 0, output_tokens: 0 },
  ];

  const report = reconcileLedger({ config, usageEvents, witnessSnapshots });
  const c = report.pools['google:weekly'].latest_cycle;

  assert.equal(c.conservation_ok, true);
  assert.equal(c.given_pool_drop, 0.085);

  // Ep6 (delayed billing) must NOT be stripped or trigger EXCESS_UNEXPLAINED_DROP!
  const ep6 = c.episodes[5];
  assert.equal(ep6.mode, 'solo_verified', 'Delayed billing carry-over must not be false-stripped');

  // Ep7 (hidden pipe during honest Alice's 0.40% turn) MUST strip 1.60% excess into unattributed_drop!
  const ep7 = c.episodes[6];
  assert.equal(ep7.mode, 'excess_stripped');
  assert.equal(ep7.shares.alice, 0.004, 'Honest Alice must only pay her explained 0.40%, not 2.00%');
  assert.equal(ep7.unattributed_fraction, 0.016, '1.60% hidden pipe must be isolated to group unattributed drop');
  assert.equal(c.unattributed_drop, 0.016);

  const alice = c.members.find((m) => m.id === 'alice');
  assert.equal(alice.attributed_fraction, 0.024);
  assert.equal(alice.trust_status, 'ok', 'Honest Alice must NOT be framed with an alert');
  assert.equal(report.alerts.some((a) => a.type === 'UNDERREPORT_SUSPECT'), false, 'Must not falsely accuse any individual');
  assert.ok(report.alerts.some((a) => a.type === 'EXCESS_UNEXPLAINED_DROP'));
});
