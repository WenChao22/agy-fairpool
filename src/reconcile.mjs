import fs from 'node:fs';
import path from 'node:path';
import {
  defaultLedgerConfig,
  validateUsageEvent,
  validateWitnessSnapshot,
} from './schema.mjs';
import { computeWeightedUnits, resolveActiveModelRate, resolvePoolFromModel } from './weights.mjs';

const MICRO = 1_000_000; // 1.000000 fraction = 1,000,000 micro-units (exact integer conservation)
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_CYCLE_DRIFT_MS = 2 * 60 * 60 * 1000;
const WEEKLY_CYCLE_DRIFT_MS = 24 * 60 * 60 * 1000;

function toMicro(fraction) {
  return Math.round(Math.max(0, Math.min(1, Number(fraction) || 0)) * MICRO);
}

function fromMicro(micro) {
  return Number((micro / MICRO).toFixed(6));
}

function median(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Distributes an exact integer `totalMicro` across members proportionally to `weightsByMember`
 * using the Largest Remainder (Hamilton) method so sum(shares) === totalMicro strictly.
 * Enforces finiteness assertions (Fixes P2 #16).
 */
export function distributeMicroProportionally(totalMicro, weightsByMember) {
  if (!Number.isSafeInteger(totalMicro) || totalMicro < 0) {
    throw new Error(`Invalid totalMicro for distribution: ${totalMicro}`);
  }
  const entries = Object.entries(weightsByMember).filter(
    ([, w]) => typeof w === 'number' && Number.isFinite(w) && w > 0
  );
  if (totalMicro === 0 || entries.length === 0) return {};

  if (entries.length === 1) {
    return { [entries[0][0]]: totalMicro };
  }

  const totalWeight = entries.reduce((acc, [, w]) => acc + w, 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new Error(`Non-finite totalWeight during proportional distribution: ${totalWeight}`);
  }

  const provisional = entries.map(([member, w]) => {
    const exact = (totalMicro * w) / totalWeight;
    const floor = Math.floor(exact);
    return { member, floor, remainder: exact - floor };
  });

  let assigned = provisional.reduce((acc, item) => acc + item.floor, 0);
  let leftover = totalMicro - assigned;

  provisional.sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    return a.member.localeCompare(b.member);
  });

  for (let i = 0; i < leftover; i++) {
    provisional[i % provisional.length].floor += 1;
  }

  const out = {};
  let checkSum = 0;
  for (const item of provisional) {
    out[item.member] = item.floor;
    checkSum += item.floor;
  }
  if (checkSum !== totalMicro) {
    throw new Error(`Conservation invariant violated in distributeMicroProportionally: ${checkSum} !== ${totalMicro}`);
  }
  return out;
}

function readJsonlFiles(dirPath) {
  const rows = [];
  if (!fs.existsSync(dirPath)) return rows;
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith('.jsonl'))
    .sort();
  for (const file of files) {
    const fullPath = path.join(dirPath, file);
    const dateMatch = file.match(/^(?:usage|pool)-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    const expectedUtcDate = dateMatch ? dateMatch[1] : null;
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (!trimmed) continue;
      try {
        rows.push({
          record: JSON.parse(trimmed),
          file: fullPath,
          expectedUtcDate,
          line: idx + 1,
        });
      } catch (err) {
        rows.push({
          parseError: err.message,
          file: fullPath,
          expectedUtcDate,
          line: idx + 1,
        });
      }
    }
  }
  return rows;
}

/**
 * Loads config, member usage events, and witness snapshots from a ledger directory.
 * Enforces directory ownership, UTC file-date matching (P1 #7), and fixed roster (P0 #4).
 */
export function loadLedgerFromDir(ledgerDir) {
  const configPath = path.join(ledgerDir, 'config.json');
  const baseConfig = defaultLedgerConfig();
  let config = baseConfig;
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config = {
      ...baseConfig,
      ...parsed,
      reconciliation: { ...baseConfig.reconciliation, ...(parsed.reconciliation || {}) },
      weights: {
        ...baseConfig.weights,
        ...(parsed.weights || {}),
      },
    };
  }

  const fixedRoster = Array.isArray(config.members) && config.members.length > 0
    ? new Set(config.members.map((m) => m.id))
    : null;

  const usageEvents = [];
  const witnessSnapshots = [];
  const validationErrors = [];

  const membersRoot = path.join(ledgerDir, 'members');
  if (fs.existsSync(membersRoot)) {
    for (const memberDir of fs.readdirSync(membersRoot).sort()) {
      const fullDir = path.join(membersRoot, memberDir);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      for (const item of readJsonlFiles(fullDir)) {
        if (item.parseError) {
          validationErrors.push({ file: item.file, line: item.line, error: `JSON parse error: ${item.parseError}` });
          continue;
        }
        const res = validateUsageEvent(item.record);
        if (!res.ok) {
          validationErrors.push({ file: item.file, line: item.line, error: res.errors.join('; ') });
          continue;
        }
        if (item.record.member !== memberDir) {
          validationErrors.push({
            file: item.file,
            line: item.line,
            error: `Directory/member mismatch: dir=${memberDir}, record.member=${item.record.member}`,
          });
          continue;
        }
        if (fixedRoster && !fixedRoster.has(item.record.member)) {
          validationErrors.push({
            file: item.file,
            line: item.line,
            error: `Unregistered member "${item.record.member}" rejected by fixed roster`,
          });
          continue;
        }
        if (item.expectedUtcDate) {
          const recDate = new Date(item.record.ts).toISOString().slice(0, 10);
          if (recDate !== item.expectedUtcDate) {
            validationErrors.push({
              file: item.file,
              line: item.line,
              error: `UTC date mismatch: file=${item.expectedUtcDate}, record.ts=${recDate}`,
            });
            continue;
          }
        }
        usageEvents.push(item.record);
      }
    }
  }

  const witnessRoot = path.join(ledgerDir, 'witnesses');
  if (fs.existsSync(witnessRoot)) {
    for (const memberDir of fs.readdirSync(witnessRoot).sort()) {
      const fullDir = path.join(witnessRoot, memberDir);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      for (const item of readJsonlFiles(fullDir)) {
        if (item.parseError) {
          validationErrors.push({ file: item.file, line: item.line, error: `JSON parse error: ${item.parseError}` });
          continue;
        }
        const res = validateWitnessSnapshot(item.record);
        if (!res.ok) {
          validationErrors.push({ file: item.file, line: item.line, error: res.errors.join('; ') });
          continue;
        }
        if (item.record.member !== memberDir) {
          validationErrors.push({
            file: item.file,
            line: item.line,
            error: `Directory/witness mismatch: dir=${memberDir}, record.member=${item.record.member}`,
          });
          continue;
        }
        if (fixedRoster && !fixedRoster.has(item.record.member)) {
          validationErrors.push({
            file: item.file,
            line: item.line,
            error: `Unregistered witness "${item.record.member}" rejected by fixed roster`,
          });
          continue;
        }
        if (item.expectedUtcDate) {
          const recDate = new Date(item.record.ts).toISOString().slice(0, 10);
          if (recDate !== item.expectedUtcDate) {
            validationErrors.push({
              file: item.file,
              line: item.line,
              error: `UTC date mismatch: file=${item.expectedUtcDate}, record.ts=${recDate}`,
            });
            continue;
          }
        }
        witnessSnapshots.push(item.record);
      }
    }
  }

  return { config, usageEvents, witnessSnapshots, validationErrors };
}

function segmentSnapshotsIntoCycles(snapshots, windowType) {
  if (snapshots.length === 0) return [];
  const driftThresholdMs = windowType === 'weekly' ? WEEKLY_CYCLE_DRIFT_MS : FIVE_HOUR_CYCLE_DRIFT_MS;
  const cycles = [];

  for (const snap of snapshots) {
    const snapResetMs = snap.reset_time ? Date.parse(snap.reset_time) : null;
    const current = cycles[cycles.length - 1];

    if (!current) {
      cycles.push({
        resetTime: snap.reset_time || null,
        resetMs: snapResetMs,
        snapshots: [snap],
      });
      continue;
    }

    const lastSnap = current.snapshots[current.snapshots.length - 1];
    let isNewCycle = false;

    if (snapResetMs !== null && current.resetMs !== null) {
      if (Math.abs(snapResetMs - current.resetMs) > driftThresholdMs) {
        isNewCycle = true;
      }
    } else if (snap.remaining_fraction - lastSnap.remaining_fraction > 0.05) {
      isNewCycle = true;
    }

    if (isNewCycle) {
      cycles.push({
        resetTime: snap.reset_time || null,
        resetMs: snapResetMs,
        snapshots: [snap],
      });
    } else {
      current.snapshots.push(snap);
      if (snap.reset_time && !current.resetTime) {
        current.resetTime = snap.reset_time;
        current.resetMs = snapResetMs;
      }
    }
  }

  return cycles;
}

function detectWitnessDisagreements(snapshots, pool, windowType, cycleIndex, recCfg) {
  const alerts = [];
  const winMs = (recCfg.witness_agreement_window_sec ?? 90) * 1000;
  const threshold = recCfg.witness_disagreement_threshold ?? 0.015;
  const seenBuckets = new Set();

  for (let i = 0; i < snapshots.length; i++) {
    const a = snapshots[i];
    for (let j = i + 1; j < snapshots.length; j++) {
      const b = snapshots[j];
      if (b.tsMs - a.tsMs > winMs) break;
      if (a.member === b.member) continue;
      const diff = Math.abs(a.remaining_fraction - b.remaining_fraction);
      if (diff > threshold) {
        const pairKey = [a.member, b.member].sort().join(':') + ':' + Math.floor(a.tsMs / winMs);
        if (seenBuckets.has(pairKey)) continue;
        seenBuckets.add(pairKey);
        alerts.push({
          type: 'WITNESS_DISAGREEMENT',
          severity: 'alert',
          pool,
          window: windowType,
          cycle_index: cycleIndex,
          ts: a.ts,
          members: [a.member, b.member],
          values: { [a.member]: a.remaining_fraction, [b.member]: b.remaining_fraction },
          diff: Number(diff.toFixed(4)),
          message: `同一时段(${Math.round((b.tsMs - a.tsMs) / 1000)}s 内)见证快照偏差 ${(diff * 100).toFixed(2)}%: ${a.member}=${(a.remaining_fraction * 100).toFixed(2)}% vs ${b.member}=${(b.remaining_fraction * 100).toFixed(2)}%（该争议检查点已隔离，不锁死总额度）`,
        });
      }
    }
  }
  return alerts;
}

/**
 * Hardened consensus checkpoint builder (Fixes P0 #4):
 *  1. Quarantines any bucket where peers disagree by > threshold (NEVER advances runningMinMicro!).
 *  2. Backward-consistency filter: if a lone single-witness bucket claims a much lower balance
 *     than a later multi-witness confirmed checkpoint, reject that lone low outlier so a single
 *     malicious witness can NEVER permanently lock `runningMinMicro` to a fake low value!
 */
function buildConsensusCheckpoints(snapshots, pool, windowType, cycleIndex, recCfg) {
  const bucketMs = Math.max(30, Number(recCfg.settlement_window_sec || 300)) * 1000;
  const agreementWindowMs = (recCfg.witness_agreement_window_sec ?? 90) * 1000;
  const thresholdMicro = toMicro(recCfg.witness_disagreement_threshold ?? 0.015);

  const buckets = new Map();
  for (const snap of snapshots) {
    const bucketKey = Math.floor(snap.tsMs / bucketMs);
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(snap);
  }

  const rawCandidates = [];
  const quarantined = [];

  for (const bucketKey of [...buckets.keys()].sort((a, b) => a - b)) {
    const list = buckets.get(bucketKey).sort((a, b) => a.tsMs - b.tsMs);
    const latestTsMs = list[list.length - 1].tsMs;

    const latestPerMember = new Map();
    for (const s of list) {
      if (latestTsMs - s.tsMs <= agreementWindowMs) {
        latestPerMember.set(s.member, s);
      }
    }
    const nearEnd = [...latestPerMember.values()];
    const rawMicros = nearEnd.map((s) => toMicro(s.remaining_fraction));
    const witnesses = nearEnd.map((s) => s.member).sort();

    if (rawMicros.length === 2) {
      const spread = Math.abs(rawMicros[0] - rawMicros[1]);
      if (spread > thresholdMicro) {
        // P0 #4 fix: NEVER blindly take min() on a 2-witness conflict; quarantine it!
        quarantined.push({
          ts: new Date(latestTsMs).toISOString(),
          reason: 'TWO_WITNESS_CONFLICT',
          witnesses,
          values: Object.fromEntries(nearEnd.map((s) => [s.member, s.remaining_fraction])),
        });
        continue;
      }
      rawCandidates.push({
        tsMs: latestTsMs,
        ts: new Date(latestTsMs).toISOString(),
        rawMicro: Math.round((rawMicros[0] + rawMicros[1]) / 2),
        witnesses,
        multiWitness: true,
      });
    } else if (rawMicros.length >= 3) {
      // With >=3 witnesses, median resists a single lying minority; quarantine only if majority itself is split.
      const med = Math.round(median(rawMicros));
      const agreeing = rawMicros.filter((v) => Math.abs(v - med) <= thresholdMicro);
      if (agreeing.length < Math.ceil(rawMicros.length / 2)) {
        quarantined.push({
          ts: new Date(latestTsMs).toISOString(),
          reason: 'NO_WITNESS_MAJORITY',
          witnesses,
          values: Object.fromEntries(nearEnd.map((s) => [s.member, s.remaining_fraction])),
        });
        continue;
      }
      rawCandidates.push({
        tsMs: latestTsMs,
        ts: new Date(latestTsMs).toISOString(),
        rawMicro: med,
        witnesses,
        multiWitness: true,
      });
    } else {
      rawCandidates.push({
        tsMs: latestTsMs,
        ts: new Date(latestTsMs).toISOString(),
        rawMicro: toMicro(list[list.length - 1].remaining_fraction),
        witnesses,
        multiWitness: false,
      });
    }
  }

  // Backward-consistency check: reject any lone single-witness low outlier contradicted by a later multi-witness checkpoint.
  const outlierAlerts = [];
  let maxFutureMultiMicro = -1;
  const accepted = new Array(rawCandidates.length).fill(true);

  for (let i = rawCandidates.length - 1; i >= 0; i--) {
    const c = rawCandidates[i];
    if (c.multiWitness) {
      if (c.rawMicro > maxFutureMultiMicro) maxFutureMultiMicro = c.rawMicro;
    } else if (maxFutureMultiMicro >= 0 && c.rawMicro < maxFutureMultiMicro - thresholdMicro) {
      accepted[i] = false;
      const member = c.witnesses[0];
      quarantined.push({
        ts: c.ts,
        reason: 'LONE_LOW_OUTLIER_CONTRADICTED',
        witnesses: c.witnesses,
        values: { [member]: fromMicro(c.rawMicro) },
        later_confirmed_fraction: fromMicro(maxFutureMultiMicro),
      });
      outlierAlerts.push({
        type: 'OUTLIER_WITNESS_REJECTED',
        severity: 'alert',
        pool,
        window: windowType,
        cycle_index: cycleIndex,
        member,
        ts: c.ts,
        message: `单方见证异常已剔除：${member} 在 ${c.ts.slice(11, 16)} 上报剩余 ${(fromMicro(c.rawMicro) * 100).toFixed(2)}%，但后续多方共识确认余额高达 ${(fromMicro(maxFutureMultiMicro) * 100).toFixed(2)}%（疑似伪造低余额）`,
      });
    }
  }

  const checkpoints = [];
  let runningMinMicro = null;
  for (let i = 0; i < rawCandidates.length; i++) {
    if (!accepted[i]) continue;
    const c = rawCandidates[i];
    if (runningMinMicro === null) {
      runningMinMicro = c.rawMicro;
    } else {
      runningMinMicro = Math.min(runningMinMicro, c.rawMicro);
    }
    checkpoints.push({
      tsMs: c.tsMs,
      ts: c.ts,
      remainingMicro: runningMinMicro,
      remainingFraction: fromMicro(runningMinMicro),
      witnesses: c.witnesses,
      multiWitness: c.multiWitness,
    });
  }

  return { checkpoints, quarantined, outlierAlerts };
}

function findOfflineMembers(allMemberIds, heartbeatsByMember, startMs, endMs, timeoutMs) {
  const offline = [];
  for (const memberId of allMemberIds) {
    const times = heartbeatsByMember.get(memberId) || [];
    // Only count heartbeats up to the end of the drop window (+ small clock skew) so post-hoc heartbeats don't mask offline gaps.
    const hasNearby = times.some((t) => t >= startMs - timeoutMs && t <= endMs + 60_000);
    if (!hasNearby) offline.push(memberId);
  }
  return offline;
}

/**
 * Core pure deterministic reconciliation engine.
 * Strictly enforces:
 *   sum(member.attributed_micro) + unattributed_micro + sub_epsilon_residual_micro === given_pool_drop_micro
 */
export function reconcileLedger({ config, usageEvents, witnessSnapshots, validationErrors = [] }) {
  const baseCfg = defaultLedgerConfig();
  const cfg = {
    ...baseCfg,
    ...(config || {}),
    reconciliation: { ...baseCfg.reconciliation, ...(config?.reconciliation || {}) },
    weights: {
      ...baseCfg.weights,
      ...(config?.weights || {}),
    },
  };
  const recCfg = cfg.reconciliation;
  const allValidationErrors = [...validationErrors];

  // Fixed roster enforcement (Fixes P0 #4: unknown IDs from input records cannot expand roster or pollute votes).
  const fixedRoster = Array.isArray(cfg.members) && cfg.members.length > 0
    ? new Set(cfg.members.map((m) => m.id))
    : null;

  // 1. Deduplicate and sort usage events deterministically (deriving pool from canonical model ID).
  const eventMap = new Map();
  for (const raw of usageEvents || []) {
    if (fixedRoster && !fixedRoster.has(raw.member)) {
      allValidationErrors.push({ error: `Unregistered member "${raw.member}" ignored in usageEvents` });
      continue;
    }
    const key = `${raw.member}|${raw.source}|${raw.conv_hash}|${raw.step}`;
    if (!eventMap.has(key)) {
      const tsMs = Date.parse(raw.ts);
      const { priced } = resolveActiveModelRate(raw, cfg.weights);
      const canonicalPool = resolvePoolFromModel(raw.model);
      eventMap.set(key, {
        ...raw,
        pool: canonicalPool,
        tsMs,
        priced,
        weighted_units: computeWeightedUnits(raw, cfg.weights),
      });
    }
  }
  const dedupedEvents = [...eventMap.values()].sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    if (a.member !== b.member) return a.member.localeCompare(b.member);
    return a.step - b.step;
  });

  // 2. Deduplicate and sort witness snapshots deterministically.
  const snapMap = new Map();
  for (const raw of witnessSnapshots || []) {
    if (fixedRoster && !fixedRoster.has(raw.member)) {
      allValidationErrors.push({ error: `Unregistered witness "${raw.member}" ignored in witnessSnapshots` });
      continue;
    }
    const key = `${raw.member}|${raw.pool}|${raw.window}|${raw.ts}|${raw.remaining_fraction}`;
    if (!snapMap.has(key)) {
      snapMap.set(key, {
        ...raw,
        tsMs: Date.parse(raw.ts),
      });
    }
  }
  const dedupedSnaps = [...snapMap.values()].sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    return a.member.localeCompare(b.member);
  });

  // 3. Build authoritative member roster, heartbeats, and agent code hashes.
  const memberMeta = new Map();
  for (const m of cfg.members || []) {
    memberMeta.set(m.id, {
      id: m.id,
      display_name: m.display_name || m.id,
      share_weight: Number(m.share_weight ?? 1) || 1,
    });
  }
  if (!fixedRoster) {
    for (const e of dedupedEvents) {
      if (!memberMeta.has(e.member)) {
        memberMeta.set(e.member, { id: e.member, display_name: e.member, share_weight: 1 });
      }
    }
    for (const s of dedupedSnaps) {
      if (!memberMeta.has(s.member)) {
        memberMeta.set(s.member, { id: s.member, display_name: s.member, share_weight: 1 });
      }
    }
  }
  const allMemberIds = [...memberMeta.keys()].sort();
  const totalShareWeight = allMemberIds.reduce((acc, id) => acc + memberMeta.get(id).share_weight, 0) || 1;

  const heartbeatsByMember = new Map(allMemberIds.map((id) => [id, []]));
  const hashesByMember = new Map(allMemberIds.map((id) => [id, new Set()]));
  const hashVoteCount = new Map();

  for (const s of dedupedSnaps) {
    heartbeatsByMember.get(s.member)?.push(s.tsMs);
    if (s.agent_sha256) hashesByMember.get(s.member)?.add(s.agent_sha256);
  }
  for (const e of dedupedEvents) {
    heartbeatsByMember.get(e.member)?.push(e.tsMs);
    if (e.agent_sha256) hashesByMember.get(e.member)?.add(e.agent_sha256);
  }
  for (const set of hashesByMember.values()) {
    for (const h of set) {
      hashVoteCount.set(h, (hashVoteCount.get(h) || 0) + 1);
    }
  }
  let consensusAgentHash = null;
  let maxVotes = 0;
  for (const [h, votes] of hashVoteCount.entries()) {
    if (votes > maxVotes || (votes === maxVotes && (!consensusAgentHash || h < consensusAgentHash))) {
      consensusAgentHash = h;
      maxVotes = votes;
    }
  }

  // 4. Group snapshots by (pool, window) and reconcile each cycle.
  const seriesMap = new Map();
  for (const s of dedupedSnaps) {
    const key = `${s.pool}:${s.window}`;
    if (!seriesMap.has(key)) seriesMap.set(key, []);
    seriesMap.get(key).push(s);
  }

  const eventsByPool = new Map();
  for (const e of dedupedEvents) {
    if (!eventsByPool.has(e.pool)) eventsByPool.set(e.pool, []);
    eventsByPool.get(e.pool).push(e);
  }

  const minDropMicro = Math.max(1, toMicro(recCfg.min_drop_epsilon ?? 0.00005));
  const lagGraceMs = (recCfg.api_lag_grace_sec ?? 45) * 1000;
  const offlineTimeoutMs = (recCfg.offline_heartbeat_timeout_sec ?? 900) * 1000;
  const maxSettlementGapMs = (recCfg.max_settlement_gap_sec ?? 3600) * 1000;

  const poolsReport = {};
  const globalAlerts = [];

  for (const seriesKey of [...seriesMap.keys()].sort()) {
    const [pool, windowType] = seriesKey.split(':');
    const poolSnaps = seriesMap.get(seriesKey);
    const poolEvents = eventsByPool.get(pool) || [];
    const cyclesRaw = segmentSnapshotsIntoCycles(poolSnaps, windowType);

    const cyclesReport = [];

    for (let cIdx = 0; cIdx < cyclesRaw.length; cIdx++) {
      const cycle = cyclesRaw[cIdx];
      const cycleIndex = cIdx + 1;
      const witnessAlerts = detectWitnessDisagreements(cycle.snapshots, pool, windowType, cycleIndex, recCfg);
      globalAlerts.push(...witnessAlerts);

      const { checkpoints, quarantined, outlierAlerts } = buildConsensusCheckpoints(
        cycle.snapshots,
        pool,
        windowType,
        cycleIndex,
        recCfg
      );
      globalAlerts.push(...outlierAlerts);
      if (checkpoints.length === 0) continue;

      const startMicro = checkpoints[0].remainingMicro;
      const endMicro = checkpoints[checkpoints.length - 1].remainingMicro;
      const givenDropMicro = Math.max(0, startMicro - endMicro);

      const memberStats = {};
      for (const id of allMemberIds) {
        const meta = memberMeta.get(id);
        memberStats[id] = {
          id,
          display_name: meta.display_name,
          fair_target_share: Number((meta.share_weight / totalShareWeight).toFixed(4)),
          attributed_micro: 0,
          solo_attributed_micro: 0,
          shared_attributed_micro: 0,
          reported_weighted_units: 0,
          reported_input_tokens: 0,
          reported_cache_read_tokens: 0,
          reported_output_tokens: 0,
          reported_steps: 0,
          solo_episodes: 0,
          solo_partial_coverage_episodes: 0,
          shared_episodes: 0,
          solo_rates: [],
        };
      }

      const windowSpanMs = windowType === 'weekly' ? SEVEN_DAYS_MS : FIVE_HOURS_MS;
      const nominalCycleStartMs = cycle.resetMs !== null ? cycle.resetMs - windowSpanMs : checkpoints[0].tsMs - windowSpanMs;
      const cycleStartMs = Math.max(checkpoints[0].tsMs - lagGraceMs, nominalCycleStartMs);
      const cycleEndMs = checkpoints[checkpoints.length - 1].tsMs;
      let unpricedSteps = 0;
      for (const e of poolEvents) {
        if (e.tsMs >= cycleStartMs && e.tsMs <= cycleEndMs) {
          const st = memberStats[e.member];
          if (st) {
            st.reported_weighted_units += e.weighted_units;
            st.reported_input_tokens += e.input_tokens;
            st.reported_cache_read_tokens += e.cache_read_tokens;
            st.reported_output_tokens += e.output_tokens;
            st.reported_steps += 1;
            if (!e.priced) unpricedSteps += 1;
          }
        }
      }

      // Pre-scan drop windows so we can compute a robust group reference burn rate
      // AND signed cross-window lag carry-over before attributing episodes.
      // This prevents an honest sole/concurrent reporter from paying for a hidden pipe (Theorem 3 defense).
      const consumedEventIdx = new Set();
      const rawDropWindows = [];
      let totalEpisodeDropMicro = 0;

      for (let k = 1; k < checkpoints.length; k++) {
        const prev = checkpoints[k - 1];
        const curr = checkpoints[k];
        const deltaMicro = prev.remainingMicro - curr.remainingMicro;
        if (deltaMicro < minDropMicro) continue;

        totalEpisodeDropMicro += deltaMicro;

        const winStartMs = Math.max(prev.tsMs - lagGraceMs, nominalCycleStartMs);
        const winEndMs = curr.tsMs;
        const offlineMembers = findOfflineMembers(
          allMemberIds,
          heartbeatsByMember,
          prev.tsMs,
          curr.tsMs,
          offlineTimeoutMs
        );
        const longGap = curr.tsMs - prev.tsMs > maxSettlementGapMs;

        const weightsByMember = {};
        for (let ei = 0; ei < poolEvents.length; ei++) {
          if (consumedEventIdx.has(ei)) continue;
          const ev = poolEvents[ei];
          if (ev.tsMs > winEndMs) break;
          if (ev.tsMs >= winStartMs && ev.tsMs <= winEndMs) {
            consumedEventIdx.add(ei);
            weightsByMember[ev.member] = (weightsByMember[ev.member] || 0) + ev.weighted_units;
          }
        }

        const activeMembers = Object.keys(weightsByMember)
          .filter((m) => weightsByMember[m] > 0)
          .sort();
        const totalWeight = activeMembers.reduce((acc, m) => acc + weightsByMember[m], 0);

        rawDropWindows.push({
          prev,
          curr,
          deltaMicro,
          offlineMembers,
          longGap,
          weightsByMember,
          activeMembers,
          totalWeight,
          fullCoverage: offlineMembers.length === 0 && !longGap,
        });
      }

      // Compute cycle reference burn rate (quota fraction per weighted USD unit) from full-coverage solo episodes.
      // Using median of per-member medians resists both one-off hidden-pipe spikes and a single cheater.
      const prelimSoloRatesByMember = new Map();
      const allPrelimSoloRates = [];
      for (const win of rawDropWindows) {
        if (win.activeMembers.length === 1 && win.fullCoverage && win.totalWeight > 0) {
          const mId = win.activeMembers[0];
          const r = fromMicro(win.deltaMicro) / win.totalWeight;
          if (!prelimSoloRatesByMember.has(mId)) prelimSoloRatesByMember.set(mId, []);
          prelimSoloRatesByMember.get(mId).push(r);
          allPrelimSoloRates.push(r);
        }
      }
      const perMemberMedians = [...prelimSoloRatesByMember.values()]
        .filter((arr) => arr.length >= 1)
        .map((arr) => median(arr));
      const groupRefBurnRate =
        perMemberMedians.length >= 2 && allPrelimSoloRates.length >= 3
          ? median(perMemberMedians)
          : (allPrelimSoloRates.length >= 3 ? median(allPrelimSoloRates) : null);

      const excessStripMultiplier = Number(recCfg.excess_strip_multiplier ?? 2.0);
      const minExcessStripMicro = toMicro(recCfg.min_excess_strip_drop ?? 0.005);

      let unattributedMicro = 0;
      const episodes = [];
      let prevLagCreditFraction = 0; // Signed cross-window carry-over from delayed API billing

      for (const win of rawDropWindows) {
        const {
          prev,
          curr,
          deltaMicro,
          offlineMembers,
          weightsByMember,
          activeMembers,
          totalWeight,
          fullCoverage,
        } = win;

        if (activeMembers.length === 0) {
          unattributedMicro += deltaMicro;
          prevLagCreditFraction = 0;
          episodes.push({
            index: episodes.length + 1,
            start_ts: prev.ts,
            end_ts: curr.ts,
            start_remaining: prev.remainingFraction,
            end_remaining: curr.remainingFraction,
            delta_fraction: fromMicro(deltaMicro),
            mode: 'unattributed',
            coverage: offlineMembers.length === 0 ? 'full' : 'partial',
            witness_count: curr.witnesses.length,
            shares: {},
            unattributed_fraction: fromMicro(deltaMicro),
            offline_members: offlineMembers,
          });
          globalAlerts.push({
            type: 'UNATTRIBUTED_DROP',
            severity: 'alert',
            pool,
            window: windowType,
            cycle_index: cycleIndex,
            ts: curr.ts,
            delta_fraction: fromMicro(deltaMicro),
            offline_members: offlineMembers,
            message: `${prev.ts.slice(11, 16)}–${curr.ts.slice(11, 16)} 共享池下降 ${(fromMicro(deltaMicro) * 100).toFixed(2)}%，但窗口内无人上报用量（离线成员: ${offlineMembers.length ? offlineMembers.join(', ') : '无/全部在线'}）`,
          });
          continue;
        }

        // Check for hidden-pipe excess drop using signed cross-window lag credit.
        const actualDropFrac = fromMicro(deltaMicro);
        const expectedDropFrac = groupRefBurnRate ? groupRefBurnRate * totalWeight : null;
        const lagAdjustedExpectedFrac = expectedDropFrac !== null ? expectedDropFrac + prevLagCreditFraction : null;

        // Track raw full-coverage solo rate for personal calibration BEFORE stripping,
        // EXCEPT when a single spike is stripped on an otherwise normal member (protects honest reporter!).
        const isExcessAnomaly =
          expectedDropFrac !== null &&
          lagAdjustedExpectedFrac !== null &&
          actualDropFrac > lagAdjustedExpectedFrac * excessStripMultiplier &&
          deltaMicro - toMicro(lagAdjustedExpectedFrac) >= minExcessStripMicro;

        if (expectedDropFrac !== null) {
          const signedRes = actualDropFrac - expectedDropFrac;
          prevLagCreditFraction = signedRes < 0 ? Math.min(0.1, -signedRes) : 0;
        } else {
          prevLagCreditFraction = 0;
        }

        if (isExcessAnomaly) {
          const explainedMicro = Math.min(deltaMicro, Math.max(0, toMicro(lagAdjustedExpectedFrac)));
          const strippedExcessMicro = deltaMicro - explainedMicro;
          unattributedMicro += strippedExcessMicro;

          const sharesMicro = explainedMicro > 0 ? distributeMicroProportionally(explainedMicro, weightsByMember) : {};
          const sharesFrac = {};
          const roundedWeights = {};
          for (const mId of activeMembers) {
            const sm = sharesMicro[mId] || 0;
            memberStats[mId].attributed_micro += sm;
            if (activeMembers.length === 1) {
              memberStats[mId].solo_attributed_micro += sm;
              memberStats[mId].solo_episodes += 1;
              // Record raw rate only if this member's median itself is consistently elevated (catches chronic under-reporter),
              // while protecting an honest member whose other solo windows are ~1.0x from a one-off hidden pipe spike.
              const memberPrelimMed = median(prelimSoloRatesByMember.get(mId) || []);
              if (fullCoverage && memberPrelimMed !== null && groupRefBurnRate && memberPrelimMed >= groupRefBurnRate * (recCfg.underreport_ratio_warn ?? 1.8)) {
                memberStats[mId].solo_rates.push(actualDropFrac / totalWeight);
              }
            } else {
              memberStats[mId].shared_attributed_micro += sm;
              memberStats[mId].shared_episodes += 1;
            }
            sharesFrac[mId] = fromMicro(sm);
            roundedWeights[mId] = Number(weightsByMember[mId].toFixed(4));
          }

          episodes.push({
            index: episodes.length + 1,
            start_ts: prev.ts,
            end_ts: curr.ts,
            start_remaining: prev.remainingFraction,
            end_remaining: curr.remainingFraction,
            delta_fraction: fromMicro(deltaMicro),
            mode: 'excess_stripped',
            coverage: fullCoverage ? 'full' : 'partial',
            witness_count: curr.witnesses.length,
            shares: sharesFrac,
            weights: roundedWeights,
            unattributed_fraction: fromMicro(strippedExcessMicro),
            offline_members: offlineMembers,
          });
          globalAlerts.push({
            type: 'EXCESS_UNEXPLAINED_DROP',
            severity: 'alert',
            pool,
            window: windowType,
            cycle_index: cycleIndex,
            ts: curr.ts,
            delta_fraction: fromMicro(deltaMicro),
            explained_fraction: fromMicro(explainedMicro),
            unattributed_fraction: fromMicro(strippedExcessMicro),
            reporters: activeMembers,
            message: `${prev.ts.slice(11, 16)}–${curr.ts.slice(11, 16)} 共享池下降 ${(actualDropFrac * 100).toFixed(2)}%，但已上报用量（${activeMembers.join(', ')}）按组基线仅能解释 ${(fromMicro(explainedMicro) * 100).toFixed(2)}%；已将超额 ${(fromMicro(strippedExcessMicro) * 100).toFixed(2)}% 剥离进组级未认领黑洞，避免上报者替暗管买单`,
          });
        } else if (activeMembers.length === 1) {
          const mId = activeMembers[0];
          const w = weightsByMember[mId];
          memberStats[mId].attributed_micro += deltaMicro;
          memberStats[mId].solo_attributed_micro += deltaMicro;
          memberStats[mId].solo_episodes += 1;
          if (fullCoverage) {
            const rate = fromMicro(deltaMicro) / w;
            memberStats[mId].solo_rates.push(rate);
          } else {
            memberStats[mId].solo_partial_coverage_episodes += 1;
          }

          episodes.push({
            index: episodes.length + 1,
            start_ts: prev.ts,
            end_ts: curr.ts,
            start_remaining: prev.remainingFraction,
            end_remaining: curr.remainingFraction,
            delta_fraction: fromMicro(deltaMicro),
            mode: fullCoverage ? 'solo_verified' : 'solo_partial_coverage',
            coverage: fullCoverage ? 'full' : 'partial',
            witness_count: curr.witnesses.length,
            shares: { [mId]: fromMicro(deltaMicro) },
            weights: { [mId]: Number(w.toFixed(4)) },
            unattributed_fraction: 0,
            offline_members: offlineMembers,
          });
        } else {
          const sharesMicro = distributeMicroProportionally(deltaMicro, weightsByMember);
          const sharesFrac = {};
          const roundedWeights = {};
          for (const mId of activeMembers) {
            const sm = sharesMicro[mId] || 0;
            memberStats[mId].attributed_micro += sm;
            memberStats[mId].shared_attributed_micro += sm;
            memberStats[mId].shared_episodes += 1;
            sharesFrac[mId] = fromMicro(sm);
            roundedWeights[mId] = Number(weightsByMember[mId].toFixed(4));
          }
          episodes.push({
            index: episodes.length + 1,
            start_ts: prev.ts,
            end_ts: curr.ts,
            start_remaining: prev.remainingFraction,
            end_remaining: curr.remainingFraction,
            delta_fraction: fromMicro(deltaMicro),
            mode: 'shared',
            coverage: fullCoverage ? 'full' : 'partial',
            witness_count: curr.witnesses.length,
            shares: sharesFrac,
            weights: roundedWeights,
            unattributed_fraction: 0,
            offline_members: offlineMembers,
          });
        }
      }

      // Separate sub-epsilon measurement dust from black-hole unattributed drops (Fixes P2 #17).
      const subEpsilonResidualMicro = Math.max(0, givenDropMicro - totalEpisodeDropMicro);

      // Anti-framing calibration (Fixes P1 #6):
      //  - >= 3 calibrated members: group median baseline -> individual UNDERREPORT_SUSPECT allowed.
      //  - === 2 calibrated members: NO single-person blame (prevents 3x over-report framing attack);
      //    only emit neutral CALIBRATION_DIVERGENCE warning showing both members' rates.
      const minSamples = recCfg.min_solo_samples_for_calibration ?? 2;
      const calibratedRates = [];
      for (const id of allMemberIds) {
        const st = memberStats[id];
        if (st.solo_rates.length >= minSamples) {
          st.median_burn_rate = median(st.solo_rates);
          calibratedRates.push({ id, rate: st.median_burn_rate });
        } else {
          st.median_burn_rate = st.solo_rates.length > 0 ? median(st.solo_rates) : null;
        }
      }

      let baselineBurnRate = null;
      let calibrationMode = 'insufficient_solo_samples';
      const warnRatio = recCfg.underreport_ratio_warn ?? 1.8;
      const alertRatio = recCfg.underreport_ratio_alert ?? 2.5;
      let pairwiseDivergence = null;

      if (calibratedRates.length >= 3) {
        baselineBurnRate = median(calibratedRates.map((x) => x.rate));
        calibrationMode = 'group_median';
      } else if (calibratedRates.length === 2) {
        calibrationMode = 'pairwise_divergence_only';
        const r0 = calibratedRates[0].rate;
        const r1 = calibratedRates[1].rate;
        const lo = Math.min(r0, r1);
        const hi = Math.max(r0, r1);
        if (lo > 0) {
          pairwiseDivergence = Number((hi / lo).toFixed(2));
          if (pairwiseDivergence >= warnRatio) {
            globalAlerts.push({
              type: 'CALIBRATION_DIVERGENCE',
              severity: 'warn',
              pool,
              window: windowType,
              cycle_index: cycleIndex,
              members: [calibratedRates[0].id, calibratedRates[1].id],
              divergence_ratio: pairwiseDivergence,
              message: `2 人组校准差异达 ${pairwiseDivergence}x（${calibratedRates[0].id}=${r0.toExponential(2)} vs ${calibratedRates[1].id}=${r1.toExponential(2)}）：缺少第 3 方基准，无法单凭该比值判定是某方少报还是另一方虚报，建议双方核对本机采集配置`,
            });
          }
        }
      }

      const memberSumMicro = allMemberIds.reduce((acc, id) => acc + memberStats[id].attributed_micro, 0);
      const conservationDiffMicro = Math.abs(
        memberSumMicro + unattributedMicro + subEpsilonResidualMicro - givenDropMicro
      );

      const membersOut = allMemberIds.map((id) => {
        const st = memberStats[id];
        const shareOfGiven = givenDropMicro > 0 ? st.attributed_micro / givenDropMicro : 0;
        let calibrationRatio = null;
        let trustStatus = st.solo_rates.length >= minSamples ? 'ok' : 'insufficient_data';
        const trustNotes = [];

        if (
          calibrationMode === 'group_median' &&
          baselineBurnRate &&
          baselineBurnRate > 0 &&
          st.median_burn_rate !== null &&
          st.solo_rates.length >= minSamples
        ) {
          calibrationRatio = Number((st.median_burn_rate / baselineBurnRate).toFixed(2));
          if (calibrationRatio >= alertRatio) {
            trustStatus = 'alert';
            trustNotes.push(`单人全覆盖窗口实掉/上报系数 ${calibrationRatio}x，高度疑似本地少报或存在未采集设备`);
            globalAlerts.push({
              type: 'UNDERREPORT_SUSPECT',
              severity: 'alert',
              pool,
              window: windowType,
              cycle_index: cycleIndex,
              member: id,
              calibration_ratio: calibrationRatio,
              solo_samples: st.solo_rates.length,
              message: `成员 ${st.display_name}(${id}) 单人全覆盖窗口实掉配额/上报 Token 系数达 ${calibrationRatio}x（群组中位基准 1.0x，样本数 ${st.solo_rates.length}），高度疑似改脚本少报或存在未采集设备`,
            });
          } else if (calibrationRatio >= warnRatio) {
            trustStatus = 'warn';
            trustNotes.push(`单人窗口实掉/上报系数偏高 (${calibrationRatio}x)，建议核查模型配置或是否漏采`);
          }
        } else if (calibrationMode === 'pairwise_divergence_only' && pairwiseDivergence !== null && pairwiseDivergence >= warnRatio) {
          trustStatus = 'warn';
          trustNotes.push(`2 人组存在 ${pairwiseDivergence}x 校准差异（无第 3 方基准，仅提示核查，不直接定罪）`);
        }

        const memberHashes = [...(hashesByMember.get(id) || [])].sort();
        const hashMatchesConsensus =
          !consensusAgentHash ||
          memberHashes.length === 0 ||
          (memberHashes.length === 1 && memberHashes[0] === consensusAgentHash);
        if (!hashMatchesConsensus && memberHashes.length > 0) {
          if (trustStatus === 'ok' || trustStatus === 'insufficient_data') trustStatus = 'warn';
          trustNotes.push(`采集脚本版本指纹 (${memberHashes.join(',')}) 与车队主流版本 (${consensusAgentHash}) 不完全一致`);
        }

        return {
          id: st.id,
          display_name: st.display_name,
          fair_target_share: st.fair_target_share,
          attributed_fraction: fromMicro(st.attributed_micro),
          solo_attributed_fraction: fromMicro(st.solo_attributed_micro),
          shared_attributed_fraction: fromMicro(st.shared_attributed_micro),
          share_of_consumed: Number(shareOfGiven.toFixed(4)),
          reported_weighted_units: Number(st.reported_weighted_units.toFixed(4)),
          reported_input_tokens: st.reported_input_tokens,
          reported_cache_read_tokens: st.reported_cache_read_tokens,
          reported_output_tokens: st.reported_output_tokens,
          reported_steps: st.reported_steps,
          solo_episodes: st.solo_episodes,
          solo_partial_coverage_episodes: st.solo_partial_coverage_episodes,
          shared_episodes: st.shared_episodes,
          calibration_ratio: calibrationRatio,
          agent_hashes: memberHashes,
          hash_matches_consensus: hashMatchesConsensus,
          trust_status: trustStatus,
          trust_notes: trustNotes,
        };
      });

      const unattributedRatio = givenDropMicro > 0 ? Number((unattributedMicro / givenDropMicro).toFixed(4)) : 0;

      cyclesReport.push({
        cycle_index: cycleIndex,
        reset_time: cycle.resetTime,
        start_ts: checkpoints[0].ts,
        end_ts: checkpoints[checkpoints.length - 1].ts,
        start_remaining: fromMicro(startMicro),
        end_remaining: fromMicro(endMicro),
        given_pool_drop: fromMicro(givenDropMicro),
        sum_members_attributed: fromMicro(memberSumMicro),
        unattributed_drop: fromMicro(unattributedMicro),
        sub_epsilon_residual: fromMicro(subEpsilonResidualMicro),
        unattributed_ratio: unattributedRatio,
        conservation_ok: conservationDiffMicro === 0,
        conservation_diff: fromMicro(conservationDiffMicro),
        calibration_mode: calibrationMode,
        baseline_burn_rate: baselineBurnRate ? Number(baselineBurnRate.toExponential(4)) : null,
        unpriced_steps: unpricedSteps,
        quarantined_checkpoints: quarantined,
        witness_count: new Set(cycle.snapshots.map((s) => s.member)).size,
        checkpoints: checkpoints.map((cp) => ({
          ts: cp.ts,
          remaining_fraction: cp.remainingFraction,
          witnesses: cp.witnesses,
          multi_witness: cp.multiWitness,
        })),
        members: membersOut,
        episodes,
      });
    }

    poolsReport[seriesKey] = {
      pool,
      window: windowType,
      cycles: cyclesReport,
      latest_cycle: cyclesReport.length > 0 ? cyclesReport[cyclesReport.length - 1] : null,
    };
  }

  return {
    generated_at: new Date().toISOString(),
    schema_version: cfg.schema_version,
    group_name: cfg.group_name,
    consensus_agent_hash: consensusAgentHash,
    members_roster: allMemberIds.map((id) => memberMeta.get(id)),
    reconciliation_config: recCfg,
    weight_config: cfg.weights,
    stats: {
      total_usage_events: dedupedEvents.length,
      total_witness_snapshots: dedupedSnaps.length,
      validation_error_count: allValidationErrors.length,
      alert_count: globalAlerts.filter((a) => a.severity === 'alert').length,
    },
    validation_errors: allValidationErrors,
    alerts: globalAlerts,
    pools: poolsReport,
  };
}

export function reconcileLedgerDir(ledgerDir) {
  const loaded = loadLedgerFromDir(ledgerDir);
  return reconcileLedger(loaded);
}
