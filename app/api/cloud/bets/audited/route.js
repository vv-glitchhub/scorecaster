import {
  cleanText,
  enforceRateLimit,
  getAuthenticatedContext,
  getRequestId,
  jsonResponse,
  mutationOriginAllowed,
  publicError,
  readJsonBody
} from "../../../../../lib/api-security";
import { compactFormRestFeatureSnapshot } from "../../../../../lib/form-rest-shadow-model.mjs";
import { matchAuditedPaperFixture, requestedPaperFixture } from "../../../../../lib/audited-paper-fixture.mjs";
import { POST as savePaperBets } from "../route.js";
import { GET as getTopPicks } from "../../../top-picks/route.js";

export const dynamic = "force-dynamic";

const MAX_AUDITED_BETS = 10;

function finiteProbability(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number < 1 ? number : null;
}

function iso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function eventId(value = {}) {
  return cleanText(value.eventId || value.event_id || value.gameId || value.id, 180);
}

function selection(value = {}) {
  return cleanText(value.selection || value.label, 160);
}

function evidenceModelMode(pick = {}, current = {}) {
  return cleanText(pick.modelMode || current.modelMode, 120).toLowerCase();
}

function independentModelProbability(pick = {}, current = {}) {
  const explicit = finiteProbability(
    pick.independentModelProbability ??
    pick.independent_model_probability ??
    pick.predictedProbability ??
    pick.predicted_probability
  );
  if (explicit !== null) return explicit;

  const mode = evidenceModelMode(pick, current);
  const marketOnly = mode.includes("market") && (
    mode.includes("consensus") || mode.includes("benchmark") || mode.includes("implied")
  );
  return marketOnly ? null : finiteProbability(pick.modelProbability ?? pick.probability);
}

function clientRef(value = {}, index = 0) {
  const match = cleanText(value.match, 240);
  const label = selection(value);
  const odds = Number(value.odds || 0);
  return cleanText(value.id || value.client_ref || `${match}-${label}-${odds}-${index}`, 240);
}

async function loadCurrentPicks(request, fixtures) {
  const sports = [...new Set(fixtures.map((fixture) => fixture.sport))].sort().slice(0, 6);
  const target = new URL("/api/top-picks", request.url);
  if (sports.length) target.searchParams.set("sports", sports.join(","));
  const eventIds = [...new Set(fixtures.map((fixture) => fixture.event))];
  if (sports.length === 1 && eventIds.length === 1) target.searchParams.set("eventId", eventIds[0]);
  const response = await getTopPicks(new Request(target, { method: "GET" }));
  const payload = await response.json();
  if (!response.ok) {
    return { ok: false, status: response.status, error: payload?.error || "Current analysis could not be loaded" };
  }
  return {
    ok: true,
    generatedAt: iso(payload?.generatedAt) || new Date().toISOString(),
    agentVersion: cleanText(payload?.agentVersion, 120),
    modelMode: cleanText(payload?.modelMode, 120),
    picks: Array.isArray(payload.data) ? payload.data : []
  };
}

function forwardedRequest(request, bets) {
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("content-length");
  const target = new URL("/api/cloud/bets", request.url);
  return new Request(target, {
    method: "POST",
    headers,
    body: JSON.stringify({ bets })
  });
}

function serverVerifiedBet(item, current) {
  const pick = item.pick || {};
  const requested = item.bet || {};
  const marketProbability = finiteProbability(
    pick.marketConsensusProbability ??
    pick.consensusProbability ??
    pick.marketProbability ??
    pick.impliedProbability ??
    pick.modelProbability
  );

  return {
    id: item.clientRef,
    eventId: eventId(pick),
    match: cleanText(pick.match || [pick.homeTeam, pick.awayTeam].filter(Boolean).join(" vs "), 240),
    homeTeam: cleanText(pick.homeTeam, 160),
    awayTeam: cleanText(pick.awayTeam, 160),
    selection: selection(pick),
    market: item.market,
    odds: Number(pick.odds),
    stake: requested.stake,
    edge: Number.isFinite(Number(pick.edge)) ? Number(pick.edge) : null,
    ev: Number.isFinite(Number(pick.ev)) ? Number(pick.ev) : null,
    confidence: Number.isFinite(Number(pick.confidence)) ? Number(pick.confidence) : null,
    league: cleanText(pick.leagueTitle || pick.league, 120),
    sport: cleanText(pick.sportKey || pick.sport || pick.league, 120),
    bookmaker: cleanText(pick.bookmaker, 120),
    decision: cleanText(pick.productDecision || pick.decision, 30).toUpperCase(),
    qualityGrade: cleanText(pick.qualityGrade, 8),
    qualityScore: Number.isFinite(Number(pick.trustScore ?? pick.qualityScore))
      ? Number(pick.trustScore ?? pick.qualityScore)
      : null,
    modelProbability: independentModelProbability(pick, current),
    impliedProbability: marketProbability,
    modelMode: cleanText(pick.modelMode || current.modelMode, 120),
    source: "scorecaster-server-verified-v2"
  };
}

function decisionEvidence(item, current) {
  const pick = item.pick || {};
  const modelMode = cleanText(pick.modelMode || current.modelMode, 120) || null;
  const modelProbability = independentModelProbability(pick, current);
  const entryMarketProbability = finiteProbability(
    pick.marketConsensusProbability ??
    pick.consensusProbability ??
    pick.marketProbability ??
    pick.impliedProbability ??
    (modelProbability === null ? pick.modelProbability : null)
  );
  return {
    auditVersion: "scorecaster-paper-decision-audit-v1",
    eventId: eventId(pick),
    selection: selection(pick),
    modelProbability,
    entryMarketProbability,
    impliedProbability: entryMarketProbability,
    modelVersion: cleanText(
      pick.modelVersion || pick.agentVersion || current.agentVersion || current.modelMode || "unknown",
      120
    ) || "unknown",
    modelMode,
    decision: cleanText(pick.productDecision || pick.decision, 30).toUpperCase() || null,
    analysisGeneratedAt: current.generatedAt,
    commenceTime: item.kickoff,
    marketKey: item.market,
    fixtureSource: cleanText(pick.fixtureSource, 120) || null,
    bookmakerCount: Number.isFinite(Number(pick.bookmakerCount)) ? Number(pick.bookmakerCount) : null,
    closingEvidencePolicy: "final-eligible-prestart-market-microstructure-consensus-only",
    manuallyEnteredClosingAcceptedForCalibration: false,
    currentOddsFallbackAcceptedForCalibration: false,
    simulatedClosingAcceptedForCalibration: false,
    automaticModelPromotion: false
  };
}

export async function POST(request) {
  const requestId = getRequestId(request);
  if (!mutationOriginAllowed(request)) {
    return jsonResponse({ ok: false, error: "Invalid request origin" }, 403, requestId);
  }

  const auth = await getAuthenticatedContext(request);
  if (!auth.ok) {
    return jsonResponse({ ok: false, error: auth.error }, auth.status, requestId);
  }

  const limited = await enforceRateLimit(auth, requestId, {
    bucket: "cloud_bets_audited_create",
    limit: 20,
    windowSeconds: 60
  });
  if (limited) return limited;

  const parsed = await readJsonBody(request, 96 * 1024);
  if (!parsed.ok) {
    return jsonResponse({ ok: false, error: parsed.error }, parsed.status, requestId);
  }

  const bets = Array.isArray(parsed.data?.bets)
    ? parsed.data.bets.slice(0, MAX_AUDITED_BETS)
    : [];
  if (!bets.length) {
    return jsonResponse({ ok: false, error: "No paper picks supplied" }, 400, requestId);
  }

  const fixtures = bets.map((bet) => requestedPaperFixture(bet || {}));
  if (fixtures.some(fixture => !fixture)) {
    return jsonResponse({ ok: false, error: "Every paper pick needs one exact event and sport" }, 400, requestId);
  }
  const current = await loadCurrentPicks(request, fixtures);
  if (!current.ok) {
    return jsonResponse({ ok: false, error: current.error }, current.status, requestId);
  }

  const now = Date.now();
  const verified = bets.map((bet, index) => {
    const currentFixture = matchAuditedPaperFixture(current.picks, bet, now);
    return currentFixture ? { bet, ...currentFixture, clientRef: clientRef(bet, index) } : null;
  });
  if (verified.some((item) => !item)) {
    return jsonResponse(
      { ok: false, error: "Could not verify an unambiguous paper pick before the scheduled start" },
      409,
      requestId
    );
  }

  const blocked = verified.find((item) => {
    const decision = cleanText(item.pick?.productDecision || item.pick?.decision, 30).toUpperCase();
    return decision === "SKIP" || decision === "PASS";
  });
  if (blocked) {
    return jsonResponse(
      { ok: false, error: "A current SKIP selection cannot be saved to paper tracking" },
      409,
      requestId
    );
  }

  if (new Set(verified.map(item => item.clientRef)).size !== verified.length) {
    return jsonResponse({ ok: false, error: "Duplicate references in the same paper request" }, 400, requestId);
  }
  const canonicalBets = verified.map((item) => serverVerifiedBet(item, current));
  const baseResponse = await savePaperBets(forwardedRequest(request, canonicalBets));
  const basePayload = await baseResponse.json();
  if (!baseResponse.ok) {
    return jsonResponse(basePayload, baseResponse.status, requestId);
  }

  const savedRows = Array.isArray(basePayload.data) ? basePayload.data : [];
  const skipped = new Set(Array.isArray(basePayload.skippedClientRefs) ? basePayload.skippedClientRefs : []);
  const updates = await Promise.all(verified.filter(item => !skipped.has(item.clientRef)).map(async (item) => {
    const row = savedRows.find((candidate) => candidate.client_ref === item.clientRef);
    if (!row || row.status !== "open" || !row.updated_at) {
      return { ok: false, clientRef: item.clientRef, error: "New paper row could not be verified" };
    }

    const currentRaw = row.raw_pick && typeof row.raw_pick === "object" ? row.raw_pick : {};
    const featureSnapshot = compactFormRestFeatureSnapshot(
      item.pick.formRestShadow || item.pick.featureSnapshot || {}
    );
    const storedAt = new Date().toISOString();
    const nextRaw = {
      ...currentRaw,
      ...decisionEvidence(item, current),
      featureSnapshot,
      featureSnapshotSource: "server-top-picks",
      featureSnapshotStoredAt: storedAt,
      decisionAuditStoredAt: storedAt
    };
    const { data, error } = await auth.supabase
      .from("bets")
      .update({ raw_pick: nextRaw })
      .eq("id", row.id)
      .eq("user_id", auth.user.id)
      .eq("status", "open")
      .eq("updated_at", row.updated_at)
      .select("id,client_ref,label,match,market,bookmaker,sport,league,home_team,away_team,odds,stake,edge,ev,confidence,status,result,profit,closing_odds,clv,raw_pick,created_at,updated_at")
      .single();

    return error || !data
      ? { ok: false, clientRef: item.clientRef, error: publicError(error, "Decision audit could not be attached") }
      : { ok: true, clientRef: item.clientRef, data };
  }));

  const failures = updates.filter((item) => !item.ok);
  return jsonResponse(
    {
      ok: failures.length === 0,
      synced: updates.length - failures.length,
      skipped: skipped.size,
      auditFailures: failures.map((item) => ({ clientRef: item.clientRef, error: item.error })),
      data: updates.filter((item) => item.ok).map((item) => item.data),
      featureSnapshotSource: "server-top-picks",
      decisionAuditVersion: "scorecaster-paper-decision-audit-v1",
      closingEvidencePolicy: "final-eligible-prestart-market-microstructure-consensus-only",
      manuallyEnteredClosingAcceptedForCalibration: false,
      currentOddsFallbackAcceptedForCalibration: false,
      simulatedClosingAcceptedForCalibration: false,
      independentProbabilityApplied: false,
      automaticModelPromotion: false
    },
    failures.length ? 207 : 200,
    requestId
  );
}
