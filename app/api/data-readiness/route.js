import { getSupabaseAdmin } from "../../../lib/supabase-admin";
import { resolveMarketMicrostructureActivation } from "../../../lib/market-microstructure-activation.mjs";
import { liveMonitorProviderConfiguration } from "../../../lib/live-monitor-json-provider";
import { buildProviderAcquisitionPlan } from "../../../lib/provider-acquisition-v1.mjs";
import { buildDataReadiness } from "../../../lib/data-readiness-v1.mjs";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff"
};

function safe(result) {
  return result?.error ? null : result?.data ?? null;
}

function count(result) {
  return result?.error ? 0 : result?.count || 0;
}

export async function GET() {
  const admin = getSupabaseAdmin();
  const provider = liveMonitorProviderConfiguration();
  const activation = resolveMarketMicrostructureActivation();
  const acquisition = buildProviderAcquisitionPlan();

  if (!admin) {
    return Response.json({
      ok: false,
      status: "database-unconfigured",
      data: buildDataReadiness({
        acquisition,
        marketCapture: { workerEnabled: activation.enabled, sourceAvailable: false },
        liveMonitor: { provider, sourceAvailable: false },
        shadowLearning: { sourceAvailable: false }
      }),
      paperOnly: true
    }, { status: 503, headers: HEADERS });
  }

  const since = new Date(Date.now() - 24 * 3600000).toISOString();
  const reads = await Promise.allSettled([
    admin.from("market_capture_runs_v2")
      .select("id,status,source_id,league_count,event_count,record_count,rejected_count,duplicate_count,started_at,completed_at")
      .order("started_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("market_provider_snapshots_v2").select("id", { count: "exact", head: true }),
    admin.from("live_monitor_runs_v1")
      .select("status,event_count,received_count,accepted_count,rejected_count,alert_count,started_at,completed_at")
      .order("started_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("live_event_snapshots_v1").select("id", { count: "exact", head: true }).gte("captured_at", since),
    admin.from("live_event_snapshots_v1")
      .select("provider_id,source_id,status,provider_updated_at,captured_at")
      .order("captured_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("shadow_learning_samples").select("id", { count: "exact", head: true }).eq("settlement_status", "settled"),
    admin.from("shadow_learning_samples").select("id", { count: "exact", head: true }).eq("settlement_status", "settled").not("clv", "is", null),
    admin.from("shadow_learning_state").select("user_id", { count: "exact", head: true }).eq("review_ready", true),
    admin.from("shadow_learning_cycles")
      .select("status,sample_size,clv_sample,created_at")
      .order("created_at", { ascending: false }).limit(1).maybeSingle()
  ]);

  const countReads = new Set([1, 3, 5, 6, 7]);
  const results = reads.map((item, index) => {
    const value = item.status === "fulfilled" ? item.value : null;
    if (!value || (!value.error && (countReads.has(index)
      ? !Number.isSafeInteger(value.count) || value.count < 0
      : !Object.hasOwn(value, "data")))) return { error: { code: "read-failed" } };
    return value;
  });
  const [captureRun, captureSnapshots, liveRun, liveSnapshots, liveLatest,
    shadowSettled, shadowClv, shadowReady, shadowCycle] = results;
  const unavailableSourceCount = results.filter((result) => result.error).length;
  const allUnavailable = unavailableSourceCount === results.length;
  const available = (...group) => group.every((result) => !result.error);
  const data = buildDataReadiness({
    acquisition,
    marketCapture: {
      workerEnabled: activation.enabled,
      sourceAvailable: available(captureRun, captureSnapshots),
      latestRun: safe(captureRun),
      snapshotCount: count(captureSnapshots)
    },
    liveMonitor: {
      provider,
      sourceAvailable: available(liveRun, liveSnapshots, liveLatest),
      latestRun: safe(liveRun),
      snapshots24h: count(liveSnapshots),
      latestSnapshot: safe(liveLatest)
    },
    shadowLearning: {
      sourceAvailable: available(shadowSettled, shadowClv, shadowReady, shadowCycle),
      settledCount: count(shadowSettled),
      clvCount: count(shadowClv),
      reviewReadyCount: count(shadowReady),
      latestCycle: safe(shadowCycle)
    }
  });

  return Response.json({
    ok: !allUnavailable,
    status: allUnavailable ? "database-unavailable" : unavailableSourceCount ? "partial" : "ready",
    data,
    unavailableSourceCount,
    personalDataReturned: false,
    secretsReturned: false,
    paperOnly: true
  }, { status: allUnavailable ? 503 : 200, headers: HEADERS });
}
