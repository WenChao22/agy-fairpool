import fs from 'node:fs';
import path from 'node:path';
import {
  SCHEMA_VERSION,
  defaultLedgerConfig,
  hashConversation,
} from './schema.mjs';
import { computeWeightedUnits } from './weights.mjs';
import { reconcileLedgerDir } from './reconcile.mjs';

function writeJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const text = records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
  fs.writeFileSync(filePath, text, 'utf8');
}

/**
 * Generates a realistic 3-member family carpool simulation covering:
 *  1. Solo windows (exact 100% attribution)
 *  2. Concurrent overlap windows (strictly conserved proportional split)
 *  3. Stealth offline burn (charlie turns off agent -> caught as Unattributed + offline)
 *  4. Script tampering / under-reporting (charlie divides reported tokens by 4 -> caught by calibration_ratio ≈ 4.0x)
 *  5. Multi-witness consensus snapshots across alice & bob
 */
export function generateDemoLedger(targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  const config = defaultLedgerConfig('Gemini One 3人家庭拼车演示组', [
    { id: 'alice', display_name: 'Alice (车主)', share_weight: 1 },
    { id: 'bob', display_name: 'Bob', share_weight: 1 },
    { id: 'charlie', display_name: 'Charlie (模拟造假)', share_weight: 1 },
  ]);
  fs.writeFileSync(path.join(targetDir, 'config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');

  const day = '2026-12-05';
  const resetTime = '2026-12-12T00:00:00Z';
  const officialHash = 'a1b2c3d4e5f67890';
  const tamperedHash = 'deadbeef00001111';

  const usageByMember = { alice: [], bob: [], charlie: [] };
  const witnessByMember = { alice: [], bob: [], charlie: [] };

  // True physical conversion on Google's backend: $1.00 official API equivalent = 0.045 (4.5%) weekly pool drop.
  const TRUE_RATE_PER_UNIT = 0.045;
  let poolRemaining = 1.0;
  let hb = { alice: 1, bob: 1, charlie: 1 };

  const addWitness = (tsIso, members = ['alice', 'bob', 'charlie'], customRemaining = null) => {
    for (const m of members) {
      witnessByMember[m].push({
        v: SCHEMA_VERSION,
        ts: tsIso,
        member: m,
        pool: 'google',
        window: 'weekly',
        remaining_fraction: Number((customRemaining ?? poolRemaining).toFixed(4)),
        reset_time: resetTime,
        source: 'cli',
        heartbeat_seq: hb[m]++,
        agent_sha256: m === 'charlie' ? tamperedHash : officialHash,
      });
    }
  };

  const emitUsage = ({ tsIso, member, model, input, cache, output, reportScale = 1.0, step }) => {
    const trueEv = {
      model,
      input_tokens: input,
      cache_read_tokens: cache,
      output_tokens: output,
    };
    const trueUnits = computeWeightedUnits(trueEv, config.weights);
    poolRemaining = Math.max(0, poolRemaining - trueUnits * TRUE_RATE_PER_UNIT);

    if (reportScale > 0) {
      usageByMember[member].push({
        v: SCHEMA_VERSION,
        ts: tsIso,
        member,
        source: member === 'bob' ? 'ide' : 'cli',
        conv_hash: hashConversation(`conv-${member}-${day}`, 'demo'),
        step,
        pool: 'google',
        model,
        input_tokens: Math.max(1, Math.round(input * reportScale)),
        cache_read_tokens: Math.round(cache * reportScale),
        output_tokens: Math.max(1, Math.round(output * reportScale)),
        agent_sha256: member === 'charlie' ? tamperedHash : officialHash,
      });
    }
  };

  // T0: Initial baseline witness (100.00%)
  addWitness(`${day}T01:00:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 1 (01:00 - 01:05): Alice solo normal coding
  emitUsage({ tsIso: `${day}T01:02:10Z`, member: 'alice', model: 'gemini-4-neon-high', input: 80000, cache: 120000, output: 18000, step: 1 });
  emitUsage({ tsIso: `${day}T01:04:05Z`, member: 'alice', model: 'gemini-4-neon-high', input: 65000, cache: 160000, output: 15000, step: 2 });
  addWitness(`${day}T01:05:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 2 (01:05 - 01:10): Bob solo normal coding (IDE)
  emitUsage({ tsIso: `${day}T01:06:30Z`, member: 'bob', model: 'gemini-4-neon-high', input: 95000, cache: 80000, output: 20000, step: 1 });
  emitUsage({ tsIso: `${day}T01:08:40Z`, member: 'bob', model: 'gemini-3.5-flash-low', input: 150000, cache: 50000, output: 25000, step: 2 });
  addWitness(`${day}T01:10:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 3 (01:10 - 01:15): Alice solo #2 (builds Alice calibration samples)
  emitUsage({ tsIso: `${day}T01:12:00Z`, member: 'alice', model: 'gemini-4-neon-high', input: 70000, cache: 100000, output: 14000, step: 3 });
  addWitness(`${day}T01:15:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 4 (01:15 - 01:20): Bob solo #2 (builds Bob calibration samples)
  emitUsage({ tsIso: `${day}T01:17:20Z`, member: 'bob', model: 'gemini-4-neon-high', input: 85000, cache: 90000, output: 16000, step: 3 });
  addWitness(`${day}T01:20:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 5 (01:20 - 01:25): Concurrent window — Alice + Bob working at the exact same time
  emitUsage({ tsIso: `${day}T01:21:10Z`, member: 'alice', model: 'gemini-4-neon-high', input: 110000, cache: 140000, output: 22000, step: 4 });
  emitUsage({ tsIso: `${day}T01:22:45Z`, member: 'bob', model: 'gemini-4-neon-high', input: 55000, cache: 70000, output: 11000, step: 4 });
  addWitness(`${day}T01:25:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 6 (01:25 - 01:30): Charlie solo #1 — TAMPERED CLIENT reports only 25% of real tokens!
  emitUsage({ tsIso: `${day}T01:27:00Z`, member: 'charlie', model: 'gemini-4-neon-high', input: 140000, cache: 100000, output: 30000, reportScale: 0.25, step: 1 });
  addWitness(`${day}T01:30:00Z`, ['alice', 'bob', 'charlie']);

  // Episode 7 (01:30 - 01:35): Charlie solo #2 — TAMPERED CLIENT reports only 25% again!
  emitUsage({ tsIso: `${day}T01:32:15Z`, member: 'charlie', model: 'gemini-4-neon-high', input: 160000, cache: 120000, output: 32000, reportScale: 0.25, step: 2 });
  addWitness(`${day}T01:35:00Z`, ['alice', 'bob', 'charlie']);

  // Idle gap so Charlie goes offline (>15 min no heartbeat)
  addWitness(`${day}T01:55:00Z`, ['alice', 'bob']);

  // Episode 8 (01:55 - 02:00): STEALTH BLACK-HOLE — Charlie killed his script and burned quota silently!
  emitUsage({ tsIso: `${day}T01:57:30Z`, member: 'charlie', model: 'gemini-4-neon-high', input: 200000, cache: 100000, output: 45000, reportScale: 0, step: 99 });
  addWitness(`${day}T02:00:00Z`, ['alice', 'bob']);

  for (const m of ['alice', 'bob', 'charlie']) {
    writeJsonl(path.join(targetDir, 'members', m, `usage-${day}.jsonl`), usageByMember[m]);
    writeJsonl(path.join(targetDir, 'witnesses', m, `pool-${day}.jsonl`), witnessByMember[m]);
  }

  const report = reconcileLedgerDir(targetDir);
  fs.mkdirSync(path.join(targetDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'reports', 'latest.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  return report;
}
