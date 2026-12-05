/**
 * Open, deterministic pool classification and official API-price weighting,
 * aligned with `agy-powertools/lib/pricing.mjs` & `lib/account-helpers.mjs`.
 *
 * IMPORTANT: These weights NEVER invent total quota consumed.
 * Total quota drop is ALWAYS fixed to Google's authoritative shared-pool delta.
 * Weights are ONLY used to:
 *   1. Split concurrent overlapping windows proportionally (strictly conserving ΔQ_given).
 *   2. Compute per-member empirical burn rate (ΔQ / weighted_usd_units) on solo windows
 *      to catch under-reporting cheats.
 *
 * Unpriced / newly released models are NEVER dropped (agy-powertools #182):
 * they fall back cleanly to neutral baseline rates while flagging `unpriced: true`.
 */

export const PRICING_BASELINE_DATE = '2026-11-19';

// Official Standard API prices (USD per 1,000,000 tokens; output includes thinking).
// Mirrors agy-powertools/lib/pricing.mjs baseline + standard fallbacks.
export const OFFICIAL_PRICING_TABLE = [
  { model: 'gemini-4-carbon', input: 2.0, cache: 0.1, output: 10.0, until: '2026-12-01', next: { input: 4.0, cache: 0.2, output: 20.0 } },
  { model: 'gemini-4-argon', input: 2.0, cache: 0.1, output: 10.0, until: '2026-12-01', next: { input: 4.0, cache: 0.2, output: 20.0 } },
  { model: 'gemini-4-neon', input: 3.0, cache: 0.15, output: 15.0 },
  { model: 'gemini-4-hydrogen', input: 1.5, cache: 0.075, output: 7.5 },
  { model: 'gemini-3.5-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3.8-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3.1-pro', input: 2.0, cache: 0.2, output: 12.0 },
  { model: 'gemini-3-pro', input: 2.0, cache: 0.2, output: 12.0 },
  { model: 'gemini-2.5-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'claude-opus-5-5', input: 4.0, cache: 0.2, output: 20.0 },
  { model: 'claude-sonnet-5-5', input: 2.0, cache: 0.1, output: 10.0 },
  { model: 'claude-opus-4-6', input: 5.0, cache: 0.5, output: 25.0 },
  { model: 'claude-sonnet-4-6', input: 3.0, cache: 0.3, output: 15.0 },
  { model: 'claude-haiku', input: 0.8, cache: 0.08, output: 4.0 },
  { model: 'gpt-oss', input: 1.0, cache: 0.1, output: 4.0 },
];

export const FALLBACK_UNPRICED_RATE = {
  input: 2.0,
  cache: 0.1,
  output: 10.0,
};

export const DEFAULT_WEIGHT_CONFIG = {
  pricing_mode: 'promo', // 'promo' | 'standard' (matches agy-powertools)
  rates: OFFICIAL_PRICING_TABLE,
  fallback_rate: FALLBACK_UNPRICED_RATE,
};

/**
 * Normalizes display names & slugs (e.g. "Claude Opus 5.5 (High)" -> "claude-opus-5-5").
 * Aligned with agy-powertools/lib/pricing.mjs `modelKey` & `pricingKey`.
 */
export function normalizeModelKey(label, role = '') {
  const raw = String(label || '').trim();
  if (!raw) return '';
  if (/orchestrator/i.test(raw)) {
    if (role === 'execution' && /^orchestrator\b/i.test(raw)) return 'gemini-4-hydrogen';
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    const gFlash = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash/i);
    if (gFlash) return `gemini-${gFlash[1]}-flash`;
    if (/hydrogen/i.test(raw)) return 'gemini-4-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-4-neon';
    if (/argon/i.test(raw)) return 'gemini-4-argon';
    if (/carbon/i.test(raw)) return 'gemini-4-carbon';
    if (role === 'execution') return 'gemini-4-hydrogen';
    return 'gemini-4-carbon';
  }
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
}

/**
 * Maps an Antigravity model slug or display name to its shared quota pool:
 *   google | claude | argon
 * Matches agy-powertools/lib/account-helpers.mjs `resolveModelQuotaGroup`.
 */
export function resolvePoolFromModel(modelId, { hasArgonPool = true } = {}) {
  let raw = String(modelId || '').trim();
  if (!raw) return 'google';
  if (/^orchestrator\b/i.test(raw)) {
    const inner = raw.match(/\(([^)]+)\)/);
    if (inner?.[1]) raw = inner[1].trim();
  }
  if (hasArgonPool && /argon/i.test(raw)) return 'argon';
  if (/claude|opus|sonnet|haiku|gpt|openai|\b3p\b/i.test(raw)) return 'claude';
  return 'google';
}

/**
 * Resolves the active USD-per-1M-tokens rate for an event on its date.
 * Returns `{ rate, priced }`; unknown/new models safely fall back without being dropped.
 */
export function resolveActiveModelRate(event, weightConfig = DEFAULT_WEIGHT_CONFIG) {
  const rates = Array.isArray(weightConfig?.rates) && weightConfig.rates.length
    ? weightConfig.rates
    : OFFICIAL_PRICING_TABLE;
  const fallback = weightConfig?.fallback_rate || FALLBACK_UNPRICED_RATE;
  const pricingMode = weightConfig?.pricing_mode === 'standard' ? 'standard' : 'promo';

  const key = normalizeModelKey(event?.model || '', event?.role || '');
  let matched = rates.find((c) => key === c.model);
  if (!matched && key) {
    for (const candidate of rates) {
      if (
        (key.startsWith(`${candidate.model}-`) || key.startsWith(candidate.model)) &&
        (!matched || candidate.model.length > matched.model.length)
      ) {
        matched = candidate;
      }
    }
  }

  if (!matched) {
    return { rate: fallback, priced: false };
  }

  const day = event?.ts ? new Date(event.ts).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  const hasScheduled = Boolean(matched.until && matched.next);
  const active =
    pricingMode === 'standard'
      ? (hasScheduled ? matched.next : matched)
      : (hasScheduled && day >= matched.until ? matched.next : matched);

  return {
    rate: {
      input: Number(active.input ?? fallback.input),
      cache: Number(active.cache ?? fallback.cache),
      output: Number(active.output ?? fallback.output),
    },
    priced: true,
  };
}

/**
 * Computes transparent official-API-equivalent cost units (in USD) for an event.
 * Pure function of sanitized token counts + official model rate.
 */
export function computeWeightedUnits(event, weightConfig = DEFAULT_WEIGHT_CONFIG) {
  const { rate } = resolveActiveModelRate(event, weightConfig);
  const input = Math.max(0, Number(event?.input_tokens || 0));
  const cacheRead = Math.max(0, Number(event?.cache_read_tokens || 0));
  const output = Math.max(0, Number(event?.output_tokens || 0));

  const usd = (input * rate.input + cacheRead * rate.cache + output * rate.output) / 1e6;
  return Number.isFinite(usd) && usd >= 0 ? usd : 0;
}
