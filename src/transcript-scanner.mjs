import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCHEMA_VERSION,
  hashConversation,
  validateUsageEvent,
} from './schema.mjs';
import { resolvePoolFromModel } from './weights.mjs';

/**
 * Default Antigravity transcript roots on Windows, macOS, and Linux.
 * Supports BOTH Antigravity CLI (`agy`) and Antigravity IDE (`antigravity`).
 */
export function getDefaultBrainRoots(homeDir = os.homedir()) {
  return [
    { source: 'cli', brainDir: path.join(homeDir, '.gemini', 'antigravity-cli', 'brain') },
    { source: 'ide', brainDir: path.join(homeDir, '.gemini', 'antigravity', 'brain') },
  ];
}

function computeFileHeadSig(filePath, fileSize) {
  const len = Math.min(256, fileSize);
  if (len <= 0) return '';
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, len, 0);
  } finally {
    fs.closeSync(fd);
  }
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function readNewCompleteLines(filePath, startOffset) {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;

  // Handle truncated/rotated files safely.
  const offset = startOffset > fileSize ? 0 : startOffset;
  if (fileSize <= offset) {
    return { lines: [], nextOffset: offset };
  }

  const length = fileSize - offset;
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, length, offset);
  } finally {
    fs.closeSync(fd);
  }

  // Only consume up to the last newline so we never parse a half-written JSON line.
  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline === -1) {
    return { lines: [], nextOffset: offset };
  }

  const completeSlice = buf.subarray(0, lastNewline).toString('utf8');
  return {
    lines: completeSlice.split(/\r?\n/),
    nextOffset: offset + lastNewline + 1,
  };
}

/**
 * Incrementally scans Antigravity CLI and IDE transcript.jsonl files.
 * PRIVACY GUARANTEE: Extracts ONLY numeric token counters, model slug, timestamp,
 * step index, and an irreversible salted SHA-256 hash of the conversation UUID.
 * Prompt text, model responses, thinking traces, tool calls, and file paths are NEVER read out.
 */
export function scanTranscripts({
  memberId,
  roots = getDefaultBrainRoots(),
  cursor = {},
  salt = '',
  agentSha256 = undefined,
  sinceMs = 0,
}) {
  const nextCursor = { ...cursor };
  const events = [];
  let scannedFiles = 0;

  for (const root of roots) {
    if (!root || !root.brainDir || !fs.existsSync(root.brainDir)) continue;

    let convDirs;
    try {
      convDirs = fs.readdirSync(root.brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of convDirs) {
      if (!dirent.isDirectory()) continue;
      const convId = dirent.name;
      const transcriptPath = path.join(
        root.brainDir,
        convId,
        '.system_generated',
        'logs',
        'transcript.jsonl'
      );

      let stat;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }

      // Skip untouched files older than sinceMs when never scanned before.
      const prevEntry = nextCursor[transcriptPath];
      const headSig = computeFileHeadSig(transcriptPath, stat.size);
      if (!prevEntry && sinceMs > 0 && stat.mtimeMs < sinceMs) {
        nextCursor[transcriptPath] = { byteOffset: stat.size, mtimeMs: stat.mtimeMs, headSig };
        continue;
      }
      // P2 #18 fix: detect equal-length or replaced file via headSig mismatch and rescan from byte 0.
      const wasReplaced = Boolean(prevEntry && prevEntry.headSig && prevEntry.headSig !== headSig);
      if (prevEntry && !wasReplaced && prevEntry.byteOffset === stat.size) {
        continue;
      }

      scannedFiles += 1;
      const { lines, nextOffset } = readNewCompleteLines(
        transcriptPath,
        prevEntry && !wasReplaced ? prevEntry.byteOffset : 0
      );

      const convHash = hashConversation(convId, salt);

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;

        let entry;
        try {
          entry = JSON.parse(trimmed);
        } catch {
          continue;
        }

        if (entry.type !== 'PLANNER_RESPONSE') continue;
        if (!entry.created_at || !entry.model) continue;

        const tsMs = Date.parse(entry.created_at);
        if (!Number.isFinite(tsMs)) continue;
        if (sinceMs > 0 && tsMs < sinceMs) continue;

        const inputTokens = Number(entry.input_tokens ?? 0);
        const cacheReadTokens = Number(entry.cache_read_tokens ?? entry.cache_read_input_tokens ?? 0);
        const outputTokens = Number(entry.output_tokens ?? 0);

        if (
          !Number.isFinite(inputTokens) ||
          !Number.isFinite(cacheReadTokens) ||
          !Number.isFinite(outputTokens)
        ) {
          continue;
        }
        if (inputTokens + cacheReadTokens + outputTokens <= 0) continue;

        const sanitized = {
          v: SCHEMA_VERSION,
          ts: new Date(tsMs).toISOString(),
          member: memberId,
          source: root.source,
          conv_hash: convHash,
          step: Math.max(0, Math.floor(Number(entry.step_index ?? 0))),
          pool: resolvePoolFromModel(entry.model),
          model: String(entry.model).trim().slice(0, 96),
          input_tokens: Math.max(0, Math.round(inputTokens)),
          cache_read_tokens: Math.max(0, Math.round(cacheReadTokens)),
          output_tokens: Math.max(0, Math.round(outputTokens)),
          ...(agentSha256 ? { agent_sha256: agentSha256 } : {}),
        };

        const check = validateUsageEvent(sanitized);
        if (check.ok) {
          events.push(sanitized);
        }
      }

      nextCursor[transcriptPath] = {
        byteOffset: nextOffset,
        mtimeMs: stat.mtimeMs,
        headSig,
      };
    }
  }

  events.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return { events, nextCursor, scannedFiles };
}

/**
 * Converts an `agy-powertools-usage-sync` v1 `device-*.json` snapshot into strictly
 * whitelisted AGY FairPool usage events (compatible with members already running agy-powertools sync).
 */
export function importPowertoolsDeviceSnapshot(snapshotPath, { memberId, salt = '', agentSha256 = undefined, sinceMs = 0 }) {
  const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  if (!raw || raw.format !== 'agy-powertools-usage-sync' || !Array.isArray(raw.requests)) {
    throw new Error(`Unsupported snapshot format in ${snapshotPath}`);
  }
  const events = [];
  for (const r of raw.requests) {
    if (!r || !Number.isFinite(r.timestampMs) || (sinceMs > 0 && r.timestampMs < sinceMs)) continue;
    const input = Math.max(0, Math.round(Number(r.inputTokens || 0)));
    const cache = Math.max(0, Math.round(Number(r.cacheReadTokens || 0)));
    const output = Math.max(0, Math.round(Number(r.outputTokens || 0)));
    if (input + cache + output <= 0) continue;

    const sanitized = {
      v: SCHEMA_VERSION,
      ts: new Date(r.timestampMs).toISOString(),
      member: memberId,
      source: 'ide',
      conv_hash: hashConversation(r.conversationId || r.id || '', salt),
      step: Math.max(0, Math.floor(Number(r.stepIndex ?? 0))),
      pool: resolvePoolFromModel(r.model),
      model: String(r.model || 'unknown').trim().slice(0, 96),
      input_tokens: input,
      cache_read_tokens: cache,
      output_tokens: output,
      ...(agentSha256 ? { agent_sha256: agentSha256 } : {}),
    };
    if (validateUsageEvent(sanitized).ok) {
      events.push(sanitized);
    }
  }
  events.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return events;
}
