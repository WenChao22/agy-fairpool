#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { defaultLedgerConfig, isValidMemberId } from '../src/schema.mjs';
import { collectOnce } from '../src/collector.mjs';
import { reconcileLedgerDir } from '../src/reconcile.mjs';
import { syncLedgerRepo, verifyLedgerIntegrity } from '../src/sync.mjs';
import { generateDemoLedger } from '../src/simulate.mjs';
import { startDashboardServer } from '../src/serve.mjs';

function parseArgs(argv) {
  const [cmd = 'help', ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd, flags, positional };
}

function pct(v) {
  return `${(Number(v || 0) * 100).toFixed(2)}%`;
}

function printReportSummary(report) {
  console.log(`\n=== ${report.group_name} ===`);
  console.log(
    `Events: ${report.stats.total_usage_events} | Witness Snapshots: ${report.stats.total_witness_snapshots} | Alerts: ${report.stats.alert_count}`
  );
  if (report.consensus_agent_hash) {
    console.log(`Consensus Agent SHA-256: ${report.consensus_agent_hash}`);
  }

  for (const [seriesKey, poolData] of Object.entries(report.pools)) {
    const c = poolData.latest_cycle;
    if (!c) continue;
    console.log(`\n[${seriesKey}] Cycle #${c.cycle_index} (Reset: ${c.reset_time || 'n/a'})`);
    console.log(
      `  Given Pool Drop: ${pct(c.given_pool_drop)} (${pct(c.start_remaining)} -> ${pct(c.end_remaining)})`
    );
    console.log(
      `  Conservation: ${c.conservation_ok ? 'PASS' : 'FAIL'} | Members ${pct(c.sum_members_attributed)} + Unattributed ${pct(c.unattributed_drop)} = ${pct(c.given_pool_drop)}`
    );
    for (const m of c.members) {
      const ratioStr = m.calibration_ratio !== null ? ` | cal=${m.calibration_ratio}x` : '';
      const badge = m.trust_status === 'ok' ? 'OK' : m.trust_status.toUpperCase();
      console.log(
        `  - ${m.display_name.padEnd(20)} total=${pct(m.attributed_fraction).padStart(7)} (solo=${pct(m.solo_attributed_fraction)}, shared=${pct(m.shared_attributed_fraction)}) | share=${pct(m.share_of_consumed)} vs fair=${pct(m.fair_target_share)}${ratioStr} [${badge}]`
      );
    }
  }

  if (report.alerts.length > 0) {
    console.log('\n[Audit Alerts]');
    for (const a of report.alerts) {
      console.log(`  ! [${a.type}] ${a.message}`);
    }
  }
}

function parseStrictSinceMs(sinceFlag) {
  if (!sinceFlag) return 0;
  const ms = Date.parse(String(sinceFlag));
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid --since timestamp "${sinceFlag}". Use ISO-8601 with timezone, e.g. 2026-12-05T00:00:00Z`);
  }
  return ms;
}

function printHelp() {
  console.log(`agy-fairpool - Zero-server conservation-verified Antigravity quota ledger

Commands:
  init       --ledger <dir> [--group <name>] [--members alice,bob,charlie]
  collect    --ledger <dir> --member <id> [--since <ISO>] [--no-quota] [--dry-run] [--sync]
  watch      --ledger <dir> --member <id> [--since <ISO>] [--interval <sec=180>] [--sync]
  reconcile  --ledger <dir> [--out <report.json>] [--json] [--strict]
  verify     --ledger <dir> [--base <git-ref>] [--member <id>] [--strict-member-only]
  demo       [--dir <demo-ledger>]
  serve      [--ledger <dir>] [--port <8765>]
`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'init') {
    const ledgerDir = path.resolve(flags.ledger || './ledger');
    const members = String(flags.members || 'alice,bob')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const m of members) {
      if (!isValidMemberId(m)) {
        throw new Error(`Invalid member id: ${m}`);
      }
    }
    fs.mkdirSync(path.join(ledgerDir, 'members'), { recursive: true });
    fs.mkdirSync(path.join(ledgerDir, 'witnesses'), { recursive: true });
    fs.mkdirSync(path.join(ledgerDir, 'reports'), { recursive: true });
    const cfg = defaultLedgerConfig(flags.group || 'Gemini One Family Pool', members);
    fs.writeFileSync(path.join(ledgerDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log(`Initialized ledger at ${ledgerDir} with members: ${members.join(', ')}`);
    return;
  }

  if (cmd === 'collect') {
    const ledgerDir = flags.ledger ? path.resolve(flags.ledger) : null;
    const memberId = flags.member;
    if (!memberId) throw new Error('Missing required flag: --member <id>');
    if (!flags['dry-run'] && !ledgerDir) throw new Error('Missing required flag: --ledger <dir>');

    const sinceMs = parseStrictSinceMs(flags.since);
    const res = await collectOnce({
      ledgerDir,
      memberId,
      sinceMs,
      skipQuota: Boolean(flags['no-quota']),
      dryRun: Boolean(flags['dry-run']),
    });
    console.log(JSON.stringify(res, null, 2));

    if (flags.sync && !flags['dry-run'] && ledgerDir) {
      const syncRes = syncLedgerRepo(ledgerDir, memberId);
      console.log('[sync]', syncRes.message);
    }
    return;
  }

  if (cmd === 'watch') {
    const ledgerDir = path.resolve(flags.ledger || './ledger');
    const memberId = flags.member;
    if (!memberId) throw new Error('Missing required flag: --member <id>');
    const intervalSec = Math.max(30, Number(flags.interval || 180));
    const sinceMs = parseStrictSinceMs(flags.since);

    const tick = async () => {
      try {
        const res = await collectOnce({ ledgerDir, memberId, sinceMs });
        console.log(
          `[${new Date().toISOString()}] member=${memberId} +usage=${res.written.appendedUsage} +witness=${res.written.appendedWitness} (quota=${res.quotaSource})`
        );
        if (flags.sync && (res.written.appendedUsage > 0 || res.written.appendedWitness > 0)) {
          const syncRes = syncLedgerRepo(ledgerDir, memberId);
          console.log(`  sync: ${syncRes.message}`);
        }
      } catch (err) {
        console.error(`[watch error] ${err.message}`);
      }
    };

    console.log(`Watching AGY usage for "${memberId}" every ${intervalSec}s -> ${ledgerDir}`);
    await tick();
    setInterval(tick, intervalSec * 1000);
    return;
  }

  if (cmd === 'reconcile') {
    const ledgerDir = path.resolve(flags.ledger || './ledger');
    const report = reconcileLedgerDir(ledgerDir);
    const outPath = flags.out ? path.resolve(flags.out) : path.join(ledgerDir, 'reports', 'latest.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReportSummary(report);
      console.log(`\nReport saved -> ${outPath}`);
    }
    if (flags.strict) {
      const failedConservation = Object.values(report.pools).some((p) =>
        (p.cycles || []).some((c) => !c.conservation_ok)
      );
      if (failedConservation || report.stats.validation_error_count > 0) {
        console.error('Strict reconciliation failed: conservation error or ledger validation error detected.');
        process.exitCode = 1;
      }
    }
    return;
  }

  if (cmd === 'verify') {
    const ledgerDir = path.resolve(flags.ledger || './ledger');
    const res = verifyLedgerIntegrity(ledgerDir, {
      baseRef: flags.base || null,
      expectedMember: flags.member || null,
      strictMemberOnly: Boolean(flags['strict-member-only']),
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'demo') {
    const targetDir = path.resolve(flags.dir || './demo-ledger');
    const report = generateDemoLedger(targetDir);
    printReportSummary(report);
    console.log(`\nDemo ledger & report generated at ${targetDir}`);
    console.log(`Preview dashboard: node ./bin/agy-fairpool.mjs serve --ledger "${targetDir}"`);
    return;
  }

  if (cmd === 'serve') {
    const ledgerDir = path.resolve(flags.ledger || './demo-ledger');
    const port = Number(flags.port || 8765);
    startDashboardServer({ ledgerDir, port });
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
