import { needsLiigaMarketEvidence } from "./paper-settlement-engine.mjs";
import { LIIGA_MARKET_PENDING, SCORE_PROVIDER_PAUSED } from "./paper-score-check-feedback.mjs";

const SCORE_TIMEOUT_MS = 6_000;
// The v4 scores API bills two usage credits when daysFrom is present.
const SCORE_REQUEST_CREDITS = 2;
const PAUSE_CODES = new Set(["OUT_OF_USAGE_CREDITS", "EXCEEDED_FREQ_LIMIT", "MISSING_KEY", "INVALID_KEY", "DEACTIVATED_KEY"]);
const SCORE_LOOKBACK_DAYS = 3;

export async function loadScoreEvents(sport, { fetchImpl = fetch } = {}) {
  if (needsLiigaMarketEvidence(sport)) {
    return { sport, events: [], warning: "Liiga paper picks need verified market scope and a matching score", code: LIIGA_MARKET_PENDING, status: 422 };
  }
  const apiKey = String(process.env.ODDS_API_KEY || "");
  if (!apiKey) {
    return { sport, events: [], warning: "Scores provider is not configured", status: 503, halt: true, code: SCORE_PROVIDER_PAUSED };
  }

  const params = new URLSearchParams({
    apiKey,
    daysFrom: String(SCORE_LOOKBACK_DAYS),
    dateFormat: "iso"
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SCORE_TIMEOUT_MS);

  try {
    const response = await fetchImpl(
      `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(sport)}/scores/?${params.toString()}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal
      }
    );

    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }

    if (!response.ok) {
      const halt = PAUSE_CODES.has(payload?.error_code) || [401, 402, 403, 429].includes(response.status) || response.status >= 500;
      return {
        sport,
        events: [],
        warning: halt ? "Scores provider unavailable; later score requests were paused"
          : response.status === 422 ? "Scores are not available for this sport" : "Scores provider request failed",
        status: response.status,
        halt,
        ...(halt ? { code: SCORE_PROVIDER_PAUSED } : {})
      };
    }

    if (!Array.isArray(payload)) {
      return { sport, events: [], warning: "Scores provider returned an invalid response", status: 502,
        halt: true, code: SCORE_PROVIDER_PAUSED };
    }

    const remaining = response.headers.get("x-requests-remaining")?.trim() ?? "";
    return { sport, events: payload, warning: null, status: response.status,
      halt: /^\d+$/.test(remaining) && Number(remaining) < SCORE_REQUEST_CREDITS };
  } catch (error) {
    return {
      sport,
      events: [],
      warning: error?.name === "AbortError" ? "Scores provider timed out" : "Scores provider request failed",
      status: 503,
      halt: true,
      code: SCORE_PROVIDER_PAUSED
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const PAPER_SCORE_LOOKBACK_DAYS = SCORE_LOOKBACK_DAYS;

export async function loadScoreEventBatch(sports, options = {}) {
  const scoreResponses = [];
  const checkedSports = [];
  const skippedSports = [];
  let paused = false;
  for (const sport of new Set(sports)) {
    // Liiga never calls the unqualified score provider and has its own notice,
    // even if another league has exhausted the shared account quota.
    if (paused && !needsLiigaMarketEvidence(sport)) {
      skippedSports.push(sport);
      scoreResponses.push({ sport, events: [], warning: "Score request skipped after provider pause",
        code: SCORE_PROVIDER_PAUSED });
      continue;
    }
    const result = await loadScoreEvents(sport, options);
    checkedSports.push(sport);
    scoreResponses.push(result);
    paused ||= result.halt === true;
  }
  return { scoreResponses, checkedSports, skippedSports };
}
