import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_WEIGHT_CONFIG } from './weights.mjs';

export const SCHEMA_VERSION = 1;

export const VALID_POOLS = new Set(['google', 'claude', 'argon']);
export const VALID_WINDOWS = new Set(['weekly', 'fiveHour']);
export const VALID_SOURCES = new Set(['cli', 'ide']);
export const VALID_WITNESS_SOURCES = new Set([
  'local-ls',
  'powertools-cache',
  'hud-cache',
  'cloud-pa',
  'cli',
  'ide',
]);

// Safe integer business bounds (Fixes P2 #16)
export const MAX_TOKENS_PER_STEP = 100_000_000;
export const MAX_STEP_INDEX = 10_000_000;

// Strict field whitelists guarantee zero leakage of prompts, code, paths, or tokens.
export const USAGE_EVENT_KEYS = new Set([
  'v',
  'ts',
  'member',
  'source',
  'conv_hash',
  'step',
  'pool',
  'model',
  'input_tokens',
  'cache_read_tokens',
  'output_tokens',
  'agent_sha256',
]);

export const WITNESS_SNAPSHOT_KEYS = new Set([
  'v',
  'ts',
  'member',
  'pool',
  'window',
  'remaining_fraction',
  'reset_time',
  'source',
  'heartbeat_seq',
  'agent_sha256',
]);

const MEMBER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
// Requires explicit timezone suffix (Z or ±HH:MM) to prevent cross-timezone spoofing (Fixes P1 #7).
const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
// Strict canonical model identifier characters (no freeform text/HTML leakage, Fixes P1 #14).
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\-\s()/]{0,95}$/;

export function isValidMemberId(id) {
  return typeof id === 'string' && MEMBER_ID_RE.test(id);
}

export function isIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TZ_RE.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

export function isBoundedNonNegInt(value, max = Number.MAX_SAFE_INTEGER) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/**
 * Irreversible conversation identifier hash.
 * Uses per-member local salt so raw conversation UUIDs cannot be correlated externally.
 */
export function hashConversation(conversationId, salt = '') {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${String(conversationId || '')}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * Computes deterministic SHA-256 fingerprint of the open-source collector modules.
 * Informational version signal (cannot alone prove honesty; paired with mathematical checks).
 */
export function computeAgentFingerprint(srcDir) {
  const trackedFiles = [
    'schema.mjs',
    'weights.mjs',
    'transcript-scanner.mjs',
    'quota-fetch.mjs',
    'collector.mjs',
  ];
  const hash = crypto.createHash('sha256');
  for (const rel of trackedFiles) {
    const fullPath = path.join(srcDir, rel);
    if (fs.existsSync(fullPath)) {
      const normalized = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
      hash.update(`--${rel}--\n`);
      hash.update(normalized);
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Strict validator for usage events.
 */
export function validateUsageEvent(event) {
  const errors = [];
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { ok: false, errors: ['Event must be a plain object'] };
  }

  for (const key of Object.keys(event)) {
    if (!USAGE_EVENT_KEYS.has(key)) {
      errors.push(`Forbidden or unknown key: ${key}`);
    }
  }

  if (event.v !== SCHEMA_VERSION) errors.push(`Unsupported schema version: ${event.v}`);
  if (!isIsoTimestamp(event.ts)) errors.push(`Invalid timezone-explicit ISO ts: ${event.ts}`);
  if (!isValidMemberId(event.member)) errors.push(`Invalid member id: ${event.member}`);
  if (!VALID_SOURCES.has(event.source)) errors.push(`Invalid source: ${event.source}`);
  if (typeof event.conv_hash !== 'string' || !/^[a-f0-9]{8,64}$/.test(event.conv_hash)) {
    errors.push(`Invalid conv_hash: ${event.conv_hash}`);
  }
  if (!isBoundedNonNegInt(event.step, MAX_STEP_INDEX)) errors.push(`Invalid step: ${event.step}`);
  if (!VALID_POOLS.has(event.pool)) errors.push(`Invalid pool: ${event.pool}`);
  if (typeof event.model !== 'string' || !MODEL_ID_RE.test(event.model.trim())) {
    errors.push(`Invalid model identifier: ${event.model}`);
  }
  if (!isBoundedNonNegInt(event.input_tokens, MAX_TOKENS_PER_STEP)) {
    errors.push(`Invalid input_tokens: ${event.input_tokens}`);
  }
  if (!isBoundedNonNegInt(event.cache_read_tokens, MAX_TOKENS_PER_STEP)) {
    errors.push(`Invalid cache_read_tokens: ${event.cache_read_tokens}`);
  }
  if (!isBoundedNonNegInt(event.output_tokens, MAX_TOKENS_PER_STEP)) {
    errors.push(`Invalid output_tokens: ${event.output_tokens}`);
  }
  if (
    event.agent_sha256 !== undefined &&
    (typeof event.agent_sha256 !== 'string' || !/^[a-f0-9]{8,64}$/.test(event.agent_sha256))
  ) {
    errors.push(`Invalid agent_sha256: ${event.agent_sha256}`);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Strict validator for shared-pool witness snapshots.
 */
export function validateWitnessSnapshot(snap) {
  const errors = [];
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    return { ok: false, errors: ['Snapshot must be a plain object'] };
  }

  for (const key of Object.keys(snap)) {
    if (!WITNESS_SNAPSHOT_KEYS.has(key)) {
      errors.push(`Forbidden or unknown key: ${key}`);
    }
  }

  if (snap.v !== SCHEMA_VERSION) errors.push(`Unsupported schema version: ${snap.v}`);
  if (!isIsoTimestamp(snap.ts)) errors.push(`Invalid timezone-explicit ISO ts: ${snap.ts}`);
  if (!isValidMemberId(snap.member)) errors.push(`Invalid member id: ${snap.member}`);
  if (!VALID_POOLS.has(snap.pool)) errors.push(`Invalid pool: ${snap.pool}`);
  if (!VALID_WINDOWS.has(snap.window)) errors.push(`Invalid window: ${snap.window}`);
  if (
    typeof snap.remaining_fraction !== 'number' ||
    !Number.isFinite(snap.remaining_fraction) ||
    snap.remaining_fraction < 0 ||
    snap.remaining_fraction > 1
  ) {
    errors.push(`Invalid remaining_fraction: ${snap.remaining_fraction}`);
  }
  if (snap.reset_time !== null && snap.reset_time !== undefined && !isIsoTimestamp(snap.reset_time)) {
    errors.push(`Invalid reset_time: ${snap.reset_time}`);
  }
  if (snap.source !== undefined && !VALID_WITNESS_SOURCES.has(snap.source)) {
    errors.push(`Invalid witness source: ${snap.source}`);
  }
  if (snap.heartbeat_seq !== undefined && !isBoundedNonNegInt(snap.heartbeat_seq, MAX_STEP_INDEX)) {
    errors.push(`Invalid heartbeat_seq: ${snap.heartbeat_seq}`);
  }
  if (
    snap.agent_sha256 !== undefined &&
    (typeof snap.agent_sha256 !== 'string' || !/^[a-f0-9]{8,64}$/.test(snap.agent_sha256))
  ) {
    errors.push(`Invalid agent_sha256: ${snap.agent_sha256}`);
  }

  return { ok: errors.length === 0, errors };
}

export function defaultLedgerConfig(groupName = 'Gemini One Family Pool', members = []) {
  return {
    schema_version: SCHEMA_VERSION,
    group_name: groupName,
    members: members.map((m) =>
      typeof m === 'string'
        ? { id: m, display_name: m, share_weight: 1 }
        : { id: m.id, display_name: m.display_name || m.id, share_weight: m.share_weight ?? 1 }
    ),
    reconciliation: {
      settlement_window_sec: 300,
      max_settlement_gap_sec: 3600,
      api_lag_grace_sec: 45,
      witness_agreement_window_sec: 90,
      witness_disagreement_threshold: 0.015,
      offline_heartbeat_timeout_sec: 900,
      min_drop_epsilon: 0.00005,
      underreport_ratio_warn: 1.8,
      underreport_ratio_alert: 2.5,
      min_solo_samples_for_calibration: 2,
      excess_strip_multiplier: 2.0,
      min_excess_strip_drop: 0.005,
    },
    weights: structuredClone(DEFAULT_WEIGHT_CONFIG),
  };
}
