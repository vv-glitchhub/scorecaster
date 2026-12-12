import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDataReadiness } from "../lib/data-readiness-v1.mjs";

const source = (await readFile(new URL("../app/api/data-readiness/route.js", import.meta.url), "utf8"))
  .replace(/^import.*\n/gm, "").replace("export const dynamic", "const dynamic").replace("export async function GET", "async function GET");

const scope = ["market_capture_runs_v2", "market_provider_snapshots_v2", "live_monitor_runs_v1",
  "live_event_snapshots_v1", "live_event_snapshots_v1", "shadow_learning_samples", "shadow_learning_samples",
  "shadow_learning_state", "shadow_learning_cycles"];
const counts = new Set([1, 3, 5, 6, 7]);
function harness(answer, configured = true) {
  const calls = [];
  const admin = { from(table) {
    const index = calls.push(table) - 1;
    const query = { then(resolve, reject) { return Promise.resolve().then(() => answer(index)).then(resolve, reject); } };
    for (const name of ["select", "order", "limit", "maybeSingle", "gte", "eq", "not"]) query[name] = () => query;
    return query;
  }};
  const bindings = {
    getSupabaseAdmin: () => configured ? admin : null,
    resolveMarketMicrostructureActivation: () => ({ enabled: true }),
    liveMonitorProviderConfiguration: () => ({ configured: true, contractReady: true }),
    buildProviderAcquisitionPlan: () => ({providerGapCount: 1}),
    buildDataReadiness,
  };
  return {
    GET: new Function(...Object.keys(bindings), source + "\nreturn GET")(...Object.values(bindings)), calls
  };
}

test("complete datastore failure yields 503 and unknown, not zero", async () => {
  const {GET,calls} = harness(() => ({error:{code:"quota",message:"internal"}}));
  const result = await GET();
  const body = await result.json();
  assert.equal(result.status,503);
  assert.match(result.headers.get("Cache-Control"), /no-store/);
  assert.equal(body.status,"database-unavailable");
  assert.equal(body.ok,false);
  assert.equal(body.unavailableSourceCount,9);
  assert.deepEqual(calls,scope);
  assert.equal(body.data.marketCapture.status,"source-unavailable");
  assert.equal(body.data.marketCapture.snapshotCount,null);
  assert.equal(body.data.verifiedLiveMonitor.snapshots24h,null);
  assert.equal(body.data.shadowLearning.settled,null);
  assert.equal(body.data.summary.shadowReviewReady,null);
  assert.doesNotMatch(JSON.stringify(body),/internal|quota/);
});

test("partial group failure and rejected promises do not discard verifiable empty groups", async () => {
  const {GET} = harness(i => {
    if (i === 0) throw new Error("transport");
    if (i === 1) return {count:null};
    return counts.has(i) ? {count:0} : {data:null};
  });
  const result = await GET();
  const body = await result.json();
  assert.equal(result.status,200);
  assert.equal(body.status,"partial");
  assert.equal(body.unavailableSourceCount,2);
  assert.equal(body.data.marketCapture.snapshotCount,null);
  assert.equal(body.data.verifiedLiveMonitor.snapshots24h,0);
  assert.equal(body.data.shadowLearning.settled.current,0);
});

test("unconfigured status has no counts and issues no queries", async () => {
  const {GET,calls} = harness(() => { throw new Error("must not query"); }, false);
  const result = await GET();
  const body = await result.json();
  assert.equal(result.status,503);
  assert.equal(body.status,"database-unconfigured");
  assert.equal(body.data.marketCapture.snapshotCount,null);
  assert.deepEqual(calls,[]);
});
