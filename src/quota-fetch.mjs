import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CLOUD_QUOTA_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
const CLOUD_MODELS_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels';
const FIVE_HOUR_THRESHOLD_MS = 12 * 60 * 60 * 1000;
const LOCAL_CACHE_MAX_AGE_MS = 15 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;

/**
 * Strict loopback guard (Fixes P1 #15): never send local LS CSRF token to non-loopback hosts.
 */
export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/**
 * Parses Google's RetrieveUserQuotaSummary payload into normalized witness entries.
 * Aligned with agy-powertools/lib/accounts.mjs `sanitizeGroups` & `accountBucketStatus`:
 *  - Skips disabled buckets
 *  - Treats `remainingFraction >= 1 && description === ''` as unstarted (reset_time = null)
 *  - Skips expired snapshots where `now >= resetTimeMs && remainingFraction < 1`
 */
export function parseQuotaSummaryBuckets(rawData, sourceLabel = 'local-ls', nowMs = Date.now()) {
  const root = rawData?.response || rawData;
  if (!root || !Array.isArray(root.groups)) return [];

  const best = new Map();

  for (const group of root.groups) {
    if (!group || !Array.isArray(group.buckets)) continue;
    const displayName = String(group.displayName || '').toLowerCase();
    const buckets = group.buckets.filter((b) => b && b.disabled !== true);
    const combinedIds = buckets.map((b) => String(b?.bucketId || '')).join(' ');
    const combined = `${displayName} ${combinedIds}`;

    let pool = null;
    if (/argon/i.test(combined)) pool = 'argon';
    else if (/claude|gpt|openai|\b3p\b/i.test(combined)) pool = 'claude';
    else if (/gemini/i.test(combined)) pool = 'google';
    else continue;

    for (const b of buckets) {
      const bucketId = String(b.bucketId || '').toLowerCase();
      const winRaw = String(b.window || b.windowVal || '').toLowerCase();

      let windowType = null;
      if (winRaw === 'weekly' || bucketId.includes('weekly')) windowType = 'weekly';
      else if (winRaw === '5h' || bucketId.includes('5h') || bucketId.includes('fivehour')) windowType = 'fiveHour';
      else continue;

      const rawReset = b.resetTime ?? b.reset ?? b.resetTimeMs ?? null;
      const rawResetMs =
        typeof rawReset === 'number'
          ? (Number.isFinite(rawReset) ? rawReset : null)
          : (typeof rawReset === 'string' && Number.isFinite(Date.parse(rawReset)) ? Date.parse(rawReset) : null);

      let rf = b.remainingFraction ?? b.remaining;
      if (rf === undefined || rf === null) {
        rf = rawResetMs ? 0 : 1;
      }
      rf = Number(rf);
      if (!Number.isFinite(rf)) continue;
      if (rf > 1) rf = rf / 100;
      rf = Math.max(0, Math.min(1, Number(rf.toFixed(6))));

      // agy-powertools unstarted & expired bucket guards
      const isUnstarted = rf >= 1 && b.description === '';
      const resetMs = isUnstarted ? null : rawResetMs;
      if (resetMs !== null && nowMs >= resetMs && rf < 1) {
        continue; // Skip stale expired bucket
      }

      const key = `${pool}:${windowType}`;
      const existing = best.get(key);
      if (!existing || rf < existing.remaining_fraction) {
        best.set(key, {
          pool,
          window: windowType,
          remaining_fraction: rf,
          reset_time: resetMs !== null ? new Date(resetMs).toISOString() : null,
          source: sourceLabel,
        });
      }
    }
  }

  return [...best.values()];
}

/**
 * Parses Google's fetchAvailableModels response into provider-level buckets,
 * inferring fiveHour vs weekly from resetTime distance (<12h => fiveHour, >=12h => weekly).
 */
export function parseAvailableModelsBuckets(rawData, sourceLabel = 'cloud-pa', nowMs = Date.now()) {
  const models = rawData?.models || rawData?.response?.models;
  if (!models || typeof models !== 'object') return [];

  const best = new Map();
  for (const [id, m] of Object.entries(models)) {
    if (!m || !m.quotaInfo) continue;
    const qi = m.quotaInfo;
    const resetTime = qi.resetTime || null;
    if (!resetTime) continue;
    const resetMs = Date.parse(resetTime);
    if (!Number.isFinite(resetMs) || resetMs <= nowMs) continue;

    const lowerId = id.toLowerCase();
    const provider = String(m.modelProvider || '');
    let pool = null;
    if (lowerId.includes('argon')) pool = 'argon';
    else if (provider === 'MODEL_PROVIDER_ANTHROPIC' || /claude|opus|sonnet|haiku|gpt/.test(lowerId)) pool = 'claude';
    else if (provider === 'MODEL_PROVIDER_GOOGLE' || /gemini|neon|hydrogen|carbon/.test(lowerId)) pool = 'google';
    else continue;

    const windowType = resetMs - nowMs < FIVE_HOUR_THRESHOLD_MS ? 'fiveHour' : 'weekly';
    let rf = qi.remainingFraction;
    if (rf === undefined || rf === null) {
      // Only treat omitted remainingFraction as 0 if explicit quota exhaustion is not ambiguous; skip unknown null values (P1 #10).
      continue;
    }
    rf = Number(rf);
    if (!Number.isFinite(rf)) continue;
    if (rf > 1) rf = rf / 100;
    rf = Math.max(0, Math.min(1, Number(rf.toFixed(6))));

    const key = `${pool}:${windowType}`;
    const existing = best.get(key);
    if (!existing || rf < existing.remaining_fraction) {
      best.set(key, {
        pool,
        window: windowType,
        remaining_fraction: rf,
        reset_time: new Date(resetMs).toISOString(),
        source: sourceLabel,
      });
    }
  }
  return [...best.values()];
}

function mergeBucketLists(primaryList, fallbackList) {
  const merged = new Map();
  for (const b of fallbackList || []) {
    merged.set(`${b.pool}:${b.window}`, b);
  }
  for (const b of primaryList || []) {
    merged.set(`${b.pool}:${b.window}`, b);
  }
  return [...merged.values()].sort((a, b) => `${a.pool}:${a.window}`.localeCompare(`${b.pool}:${b.window}`));
}

function requestLocalRpc(host, port, csrfToken, rpcPath, useHttps) {
  return new Promise((resolve, reject) => {
    const client = useHttps ? https : http;
    // Strictly passive read (NO forceRefresh: true) matching agy-powertools #231.
    const body = JSON.stringify({
      metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' },
    });
    const req = client.request(
      {
        hostname: host || '127.0.0.1',
        port,
        path: rpcPath,
        method: 'POST',
        rejectUnauthorized: false,
        timeout: 2500,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'X-Codeium-Csrf-Token': csrfToken || '',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.write(body);
    req.end();
  });
}

export async function fetchFromLocalLanguageServer(homeDir = os.homedir(), env = process.env) {
  let addr = env.ANTIGRAVITY_LS_ADDRESS || '';
  let csrf = env.ANTIGRAVITY_CSRF_TOKEN || '';
  let preferHttps = false;

  if (!addr) {
    const envPath = path.join(homeDir, '.gemini', 'tmp', 'antigravity_ls_env.json');
    try {
      const saved = JSON.parse(fs.readFileSync(envPath, 'utf8'));
      addr = saved.ls_address || '';
      csrf = saved.csrf_token || '';
      preferHttps = Boolean(saved.prefer_https);
    } catch {
      return null;
    }
  }

  if (!addr || !addr.includes(':')) return null;
  const lastColon = addr.lastIndexOf(':');
  const host = addr.slice(0, lastColon);
  const port = Number.parseInt(addr.slice(lastColon + 1), 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;

  // P1 #15 security guard: NEVER send local CSRF token to a non-loopback host!
  if (!isLoopbackHost(host)) {
    throw new Error(`Refusing to send local language server CSRF token to non-loopback host "${host}"`);
  }

  const callRpc = (rpcPath) =>
    requestLocalRpc(host, port, csrf, rpcPath, preferHttps).catch((err) => {
      if (err.message?.startsWith('HTTP ')) throw err;
      return requestLocalRpc(host, port, csrf, rpcPath, !preferHttps);
    });

  try {
    const [summaryData, modelsData] = await Promise.all([
      callRpc('/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary').catch(() => null),
      callRpc('/exa.language_server_pb.LanguageServerService/GetAvailableModels').catch(() => null),
    ]);
    const observedAt = new Date().toISOString();
    const summaryBuckets = summaryData ? parseQuotaSummaryBuckets(summaryData, 'local-ls') : [];
    const modelBuckets = modelsData ? parseAvailableModelsBuckets(modelsData, 'local-ls') : [];
    const merged = mergeBucketLists(summaryBuckets, modelBuckets).map((b) => ({
      ...b,
      observed_at: observedAt,
    }));
    return merged.length > 0 ? merged : null;
  } catch {
    return null;
  }
}

/**
 * Reads agy-powertools' local passive quota cache (`accounts.json`) when fresh.
 * Hardened (Fixes P1 #9):
 *  - Only uses the active account (never silently falls back to another account)
 *  - Requires valid, non-future, fresh `syncedAtMs`
 *  - Preserves source `observed_at` from `syncedAtMs` instead of forging current time
 */
export function fetchFromPowertoolsCache(homeDir = os.homedir(), nowMs = Date.now()) {
  const accountsPath = path.join(
    homeDir,
    '.gemini',
    'antigravity',
    'plugin_data',
    'agy-powertools',
    'accounts.json'
  );
  try {
    if (!fs.existsSync(accountsPath)) return null;
    const raw = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
    const accounts = Array.isArray(raw?.accounts) ? raw.accounts : [];
    const active = raw?.activeId
      ? accounts.find((a) => a && a.id === raw.activeId)
      : (accounts.length === 1 ? accounts[0] : null);

    if (!active || !Array.isArray(active.groups) || active.groups.length === 0) return null;
    if (!Number.isFinite(active.syncedAtMs)) return null;
    if (active.syncedAtMs > nowMs + MAX_FUTURE_SKEW_MS) return null;
    if (nowMs - active.syncedAtMs > LOCAL_CACHE_MAX_AGE_MS) return null;

    const observedAt = new Date(active.syncedAtMs).toISOString();
    const buckets = parseQuotaSummaryBuckets({ groups: active.groups }, 'powertools-cache', nowMs).map((b) => ({
      ...b,
      observed_at: observedAt,
    }));
    return buckets.length > 0 ? buckets : null;
  } catch {
    return null;
  }
}

function fetchFromHudCache(homeDir = os.homedir(), nowMs = Date.now()) {
  const cachePath = path.join(homeDir, '.gemini', 'antigravity-cli', 'agy-hud-quota-cache.json');
  try {
    if (!fs.existsSync(cachePath)) return null;
    const stat = fs.statSync(cachePath);
    if (stat.mtimeMs > nowMs + MAX_FUTURE_SKEW_MS) return null;
    if (nowMs - stat.mtimeMs > LOCAL_CACHE_MAX_AGE_MS) return null;
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const observedAt = new Date(stat.mtimeMs).toISOString();

    const best = new Map();
    const record = (pool, win, rf, resetTime) => {
      if (typeof rf !== 'number' || !Number.isFinite(rf)) return;
      const resetMs = resetTime ? Date.parse(resetTime) : null;
      if (resetMs && Number.isFinite(resetMs) && nowMs >= resetMs && rf < 1) return;
      const clamped = Math.max(0, Math.min(1, Number(rf.toFixed(6))));
      const key = `${pool}:${win}`;
      const prev = best.get(key);
      if (!prev || clamped < prev.remaining_fraction) {
        best.set(key, {
          pool,
          window: win,
          remaining_fraction: clamped,
          reset_time: resetMs && Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null,
          source: 'hud-cache',
          observed_at: observedAt,
        });
      }
    };

    if (Array.isArray(raw?.data)) {
      for (const m of raw.data) {
        if (!m || !m.windows) continue;
        const id = String(m.id || '').toLowerCase();
        const prov = String(m.modelProvider || '');
        const pool = id.includes('argon')
          ? 'argon'
          : (prov === 'MODEL_PROVIDER_ANTHROPIC' || /claude|opus|sonnet|haiku|gpt/.test(id) ? 'claude' : 'google');
        for (const win of ['weekly', 'fiveHour']) {
          const w = m.windows[win];
          if (w && typeof w.remainingFraction === 'number') {
            record(pool, win, w.remainingFraction, w.resetTime);
          }
        }
      }
    }

    const pq = raw?.providerQuota;
    if (pq && typeof pq === 'object') {
      for (const pool of ['google', 'claude', 'argon']) {
        if (!pq[pool]) continue;
        for (const win of ['weekly', 'fiveHour']) {
          const entry = pq[pool][win];
          if (!entry || typeof entry.remainingFraction !== 'number') continue;
          const resetMs = entry.resetTime ? Date.parse(entry.resetTime) : null;
          if (resetMs && Number.isFinite(resetMs) && nowMs >= resetMs && entry.remainingFraction < 1) continue;
          best.set(`${pool}:${win}`, {
            pool,
            window: win,
            remaining_fraction: Math.max(0, Math.min(1, Number(entry.remainingFraction.toFixed(6)))),
            reset_time: resetMs && Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null,
            source: 'hud-cache',
            observed_at: observedAt,
          });
        }
      }
    }

    const out = [...best.values()].sort((a, b) => `${a.pool}:${a.window}`.localeCompare(`${b.pool}:${b.window}`));
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function extractAccessTokenFromObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.token && typeof obj.token.access_token === 'string') return obj.token.access_token;
  if (typeof obj.access_token === 'string') return obj.access_token;
  if (typeof obj.accessToken === 'string') return obj.accessToken;
  if (Array.isArray(obj.tokens) && obj.tokens[0]?.accessToken) return obj.tokens[0].accessToken;
  return null;
}

function readLocalAccessToken(homeDir = os.homedir()) {
  const candidates = [
    path.join(homeDir, '.gemini', 'antigravity-cli', 'agy-hud-token.json'),
    path.join(homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    path.join(homeDir, '.gemini', 'antigravity', 'antigravity-oauth-token'),
  ];

  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const tok = extractAccessTokenFromObject(parsed);
      if (tok) return tok;
    } catch {
      /* try next */
    }
  }

  if (process.platform === 'darwin') {
    try {
      const out = execFileSync(
        '/usr/bin/security',
        ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w'],
        { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (out) {
        const decoded = out.startsWith('go-keyring-base64:')
          ? Buffer.from(out.slice(18), 'base64').toString('utf8')
          : out;
        try {
          return extractAccessTokenFromObject(JSON.parse(decoded));
        } catch {
          return /\s/.test(decoded) ? null : decoded;
        }
      }
    } catch {
      /* ignore */
    }
  }

  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference="SilentlyContinue"',
      'Add-Type -Language CSharp -TypeDefinition @"',
      'using System; using System.Runtime.InteropServices;',
      'public class FPWC {',
      '  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]',
      '  public struct CRED { public uint Flags,Type; public string Target,Comment; public long LastWritten; public uint BlobSize; public IntPtr Blob; public uint Persist,AttrCount; public IntPtr Attrs; public string Alias,User; }',
      '  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]',
      '  public static extern bool CredRead(string target,uint type,int reservedFlag,out IntPtr ptr);',
      '  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr p);',
      '}',
      '"@',
      'foreach($t in @("gemini:antigravity","LegacyGeneric:target=gemini:antigravity")){',
      '  $p=[IntPtr]::Zero',
      '  if([FPWC]::CredRead($t,1,0,[ref]$p)){',
      '    try {',
      '      $c=[Runtime.InteropServices.Marshal]::PtrToStructure($p,[type][FPWC+CRED])',
      '      if($c.BlobSize -gt 0){',
      '        $b=New-Object byte[] $c.BlobSize; [Runtime.InteropServices.Marshal]::Copy($c.Blob,$b,0,$c.BlobSize)',
      '        foreach($enc in @([Text.Encoding]::UTF8,[Text.Encoding]::Unicode)){',
      '          try { $o=$enc.GetString($b)|ConvertFrom-Json; if($o.token.access_token){ Write-Output $o.token.access_token; exit 0 } elseif($o.access_token){ Write-Output $o.access_token; exit 0 } } catch {}',
      '        }',
      '      }',
      '    } finally { [FPWC]::CredFree($p) }',
      '  }',
      '}',
    ].join('\n');
    try {
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (out && !/\s/.test(out)) return out;
    } catch {
      /* ignore */
    }
  }

  return null;
}

async function fetchFromCloudApi(homeDir = os.homedir()) {
  const token = readLocalAccessToken(homeDir);
  if (!token) return null;

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'antigravity/fairpool',
    'Client-Metadata': JSON.stringify({
      ideType: 'IDE_UNSPECIFIED',
      platform: 'PLATFORM_UNSPECIFIED',
      pluginType: 'GEMINI',
    }),
  };

  const postJson = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { method: 'POST', headers, body: '{}', signal: controller.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const [summaryData, modelsData] = await Promise.all([
    postJson(CLOUD_QUOTA_URL),
    postJson(CLOUD_MODELS_URL),
  ]);

  const observedAt = new Date().toISOString();
  const summaryBuckets = summaryData ? parseQuotaSummaryBuckets(summaryData, 'cloud-pa') : [];
  const modelBuckets = modelsData ? parseAvailableModelsBuckets(modelsData, 'cloud-pa') : [];
  const merged = mergeBucketLists(summaryBuckets, modelBuckets).map((b) => ({
    ...b,
    observed_at: observedAt,
  }));
  return merged.length > 0 ? merged : null;
}

/**
 * 4-tier passive-first witness quota fetcher (aligned with agy-powertools #231 & P1 #10):
 * Merges missing pools across passive local sources before falling back to direct cloud API.
 */
export async function fetchPoolQuota(homeDir = os.homedir()) {
  let combined = [];
  let primarySource = null;

  let fromLs = null;
  try {
    fromLs = await fetchFromLocalLanguageServer(homeDir);
  } catch {
    fromLs = null;
  }
  if (fromLs) {
    combined = mergeBucketLists(fromLs, combined);
    primarySource = primarySource || 'local-ls';
  }

  const fromPt = fetchFromPowertoolsCache(homeDir);
  if (fromPt) {
    combined = mergeBucketLists(combined, fromPt);
    primarySource = primarySource || 'powertools-cache';
  }

  const fromHud = fetchFromHudCache(homeDir);
  if (fromHud) {
    combined = mergeBucketLists(combined, fromHud);
    primarySource = primarySource || 'hud-cache';
  }

  if (combined.length > 0) {
    return { ok: true, source: primarySource, buckets: combined };
  }

  const fromCloud = await fetchFromCloudApi(homeDir);
  if (fromCloud) return { ok: true, source: 'cloud-pa', buckets: fromCloud };

  return { ok: false, source: 'unavailable', buckets: [] };
}
