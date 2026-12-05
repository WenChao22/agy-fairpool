import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA_VERSION,
  computeAgentFingerprint,
  isValidMemberId,
  validateUsageEvent,
  validateWitnessSnapshot,
} from './schema.mjs';
import { scanTranscripts, getDefaultBrainRoots } from './transcript-scanner.mjs';
import { fetchPoolQuota } from './quota-fetch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function utcDateKey(isoTs) {
  return new Date(isoTs).toISOString().slice(0, 10);
}

export function getDefaultStatePath(homeDir = os.homedir()) {
  return path.join(homeDir, '.agy-fairpool', 'state.json');
}

export function loadLocalState(statePath) {
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          salt: parsed.salt || crypto.randomBytes(16).toString('hex'),
          heartbeat_seq: Number(parsed.heartbeat_seq || 0),
          cursor: parsed.cursor && typeof parsed.cursor === 'object' ? parsed.cursor : {},
        };
      }
    }
  } catch {
    /* recreate clean state */
  }
  return {
    salt: crypto.randomBytes(16).toString('hex'),
    heartbeat_seq: 0,
    cursor: {},
  };
}

export function saveLocalState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmp, statePath);
}

function readExistingKeys(filePath, keyFn) {
  const keys = new Set();
  if (!fs.existsSync(filePath)) return keys;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      keys.add(keyFn(JSON.parse(trimmed)));
    } catch {
      /* ignore malformed line */
    }
  }
  return keys;
}

/**
 * Appends validated usage events and witness snapshots ONLY into this member's own namespace.
 */
export function appendLedgerRecords(ledgerDir, memberId, usageEvents, witnessSnapshots) {
  let appendedUsage = 0;
  let appendedWitness = 0;

  // Group usage events by UTC date file.
  const usageByDate = new Map();
  for (const ev of usageEvents) {
    const res = validateUsageEvent(ev);
    if (!res.ok) throw new Error(`Refusing to write invalid usage event: ${res.errors.join('; ')}`);
    const day = utcDateKey(ev.ts);
    if (!usageByDate.has(day)) usageByDate.set(day, []);
    usageByDate.get(day).push(ev);
  }

  for (const [day, list] of usageByDate.entries()) {
    const filePath = path.join(ledgerDir, 'members', memberId, `usage-${day}.jsonl`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const existing = readExistingKeys(filePath, (r) => `${r.source}|${r.conv_hash}|${r.step}`);
    const fresh = [];
    for (const ev of list) {
      const k = `${ev.source}|${ev.conv_hash}|${ev.step}`;
      if (!existing.has(k)) {
        existing.add(k);
        fresh.push(ev);
      }
    }
    if (fresh.length > 0) {
      fs.appendFileSync(filePath, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      appendedUsage += fresh.length;
    }
  }

  // Group witness snapshots by UTC date file.
  const witnessByDate = new Map();
  for (const snap of witnessSnapshots) {
    const res = validateWitnessSnapshot(snap);
    if (!res.ok) throw new Error(`Refusing to write invalid witness snapshot: ${res.errors.join('; ')}`);
    const day = utcDateKey(snap.ts);
    if (!witnessByDate.has(day)) witnessByDate.set(day, []);
    witnessByDate.get(day).push(snap);
  }

  for (const [day, list] of witnessByDate.entries()) {
    const filePath = path.join(ledgerDir, 'witnesses', memberId, `pool-${day}.jsonl`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // P1 #9 fix: deduplicate identical (pool, window, ts, remaining_fraction) so an unchanged local cache is never re-logged.
    const existing = readExistingKeys(filePath, (r) => `${r.pool}|${r.window}|${r.ts}|${r.remaining_fraction}`);
    const fresh = [];
    for (const snap of list) {
      const k = `${snap.pool}|${snap.window}|${snap.ts}|${snap.remaining_fraction}`;
      if (!existing.has(k)) {
        existing.add(k);
        fresh.push(snap);
      }
    }
    if (fresh.length > 0) {
      fs.appendFileSync(filePath, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      appendedWitness += fresh.length;
    }
  }

  return { appendedUsage, appendedWitness };
}

/**
 * Executes one local collection pass (transcript token deltas + shared pool witness snapshot).
 */
export async function collectOnce({
  ledgerDir,
  memberId,
  homeDir = os.homedir(),
  statePath = getDefaultStatePath(homeDir),
  roots = getDefaultBrainRoots(homeDir),
  sinceMs = 0,
  skipQuota = false,
  dryRun = false,
}) {
  if (!isValidMemberId(memberId)) {
    throw new Error(`Invalid member id "${memberId}". Use lowercase letters, digits, "-" or "_".`);
  }

  const agentSha256 = computeAgentFingerprint(__dirname);
  const state = loadLocalState(statePath);

  const scanRes = scanTranscripts({
    memberId,
    roots,
    cursor: state.cursor,
    salt: state.salt,
    agentSha256,
    sinceMs,
  });

  let quotaRes = { ok: false, source: 'skipped', buckets: [] };
  const witnessSnapshots = [];

  if (!skipQuota) {
    quotaRes = await fetchPoolQuota(homeDir);
    const fetchedAtIso = new Date().toISOString();
    if (quotaRes.ok) {
      state.heartbeat_seq += 1;
      for (const b of quotaRes.buckets) {
        witnessSnapshots.push({
          v: SCHEMA_VERSION,
          ts: b.observed_at || fetchedAtIso,
          member: memberId,
          pool: b.pool,
          window: b.window,
          remaining_fraction: b.remaining_fraction,
          reset_time: b.reset_time,
          source: b.source,
          heartbeat_seq: state.heartbeat_seq,
          agent_sha256: agentSha256,
        });
      }
    }
  }

  let written = { appendedUsage: 0, appendedWitness: 0 };
  if (!dryRun && ledgerDir) {
    written = appendLedgerRecords(ledgerDir, memberId, scanRes.events, witnessSnapshots);
    state.cursor = scanRes.nextCursor;
    saveLocalState(statePath, state);
  }

  return {
    memberId,
    agentSha256,
    dryRun,
    scannedFiles: scanRes.scannedFiles,
    usageEventsFound: scanRes.events.length,
    quotaSource: quotaRes.source,
    witnessSnapshotsFound: witnessSnapshots.length,
    written,
    sampleEvents: scanRes.events.slice(-3),
    sampleWitnesses: witnessSnapshots,
  };
}
