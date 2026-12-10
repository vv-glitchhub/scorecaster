import { getSupabaseAdmin } from "../../../../lib/supabase-admin";
import {
  evaluateUnifiedCaptureFreshness,
  UNIFIED_CAPTURE_FRESHNESS_MINUTES
} from "../../../../lib/unified-capture-freshness-v1.mjs";

export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff"
};

function response(payload, status = 200) {
  return Response.json(payload, { status, headers: HEADERS });
}

const FRESHNESS_STORE_TIMEOUT_MS = 5_000;

function storeUnavailable() {
  return response({
    ok: false,
    status: "data-store-unavailable",
    error: "Unified Data freshness is unavailable",
    dataStoreUnavailable: true,
    retryable: true,
    paperOnly: true
  }, 503);
}

export async function GET() {
  try {
    const admin = getSupabaseAdmin();
    if (!admin) return storeUnavailable();
    const { data, error } = await admin
      .from("unified_data_snapshots")
      .select("captured_at")
      .order("captured_at", { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(FRESHNESS_STORE_TIMEOUT_MS))
      .maybeSingle();
    if (error) throw error;

    const freshness = evaluateUnifiedCaptureFreshness({
      latestCapturedAt: data?.captured_at || null,
      now: Date.now(),
      thresholdMinutes: UNIFIED_CAPTURE_FRESHNESS_MINUTES
    });

    return response({
      ok: true,
      version: freshness.version,
      fresh: freshness.fresh,
      latestCapturedAt: freshness.latestCapturedAt,
      ageMinutes: freshness.ageMinutes,
      thresholdMinutes: freshness.thresholdMinutes,
      protectedWorkerRequired: freshness.protectedWorkerRequired,
      paperOnly: true
    });
  } catch {
    return storeUnavailable();
  }
}
