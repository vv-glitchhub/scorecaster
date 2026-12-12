import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifyCollectorReceipt } from "../lib/collector-health-receipt.mjs";

const now = Date.parse("2026-12-12T01:36:00Z");
const before = (mins) => new Date(now - mins * 60_000).toISOString();
const run = { id:"new",status:"success", started_at:before(5),completed_at:before(1),publishable_count:1 };
const right = {run_id:"new",observed_at:before(4),collected_at:before(3)};

test("collector receipt verifies latest success and an observed, persisted row tied to that run", () => {
  assert.deepEqual(verifyCollectorReceipt(run,[right],now),{
    verified:true,code:"persisted-observation",newestObservedAt:right.observed_at
  });
  for (const [changed,rows,code] of [
    [{status:"running"},[right],"latest-run-not-successful"],
    [{status:"partial"},[right],"latest-run-not-successful"],
    [{completed_at:null},[right],"latest-run-timing-invalid"],
    [{completed_at:before(-1)},[right],"latest-run-timing-invalid"],
    [{started_at:before(120),completed_at:before(91)},[right],"latest-completion-stale"],
    [{publishable_count:0},[right],"no-published-count"],
    [{},[{...right,run_id:"old"}],"no-current-observation-for-latest-run"],
    [{},[{...right,observed_at:before(91)}],"no-current-observation-for-latest-run"],
    [{},[{...right,observed_at:before(2)}],"no-current-observation-for-latest-run"],
    [{},[{...right,collected_at:before(-1)}],"no-current-observation-for-latest-run"],
  ]) assert.deepEqual(verifyCollectorReceipt({...run,...changed},rows,now),{verified:false,code});
});

const source=(await readFile(new URL("../app/api/collector/health/route.js",import.meta.url),"utf8"))
  .replace(/^import.*\n/gm,"").replace("export const dynamic","const dynamic").replace("export async function GET","async function GET");

function route(latestStatus, records, broken = false) {
  const age = new Date(Date.now()-60_000).toISOString();
  const actual = { ...run, status: latestStatus, started_at: age, completed_at: new Date().toISOString(),
    source_status:[{raw:"private provider string"}], errors:[{message:"private error details"}] };
  let i=0;
  const rows=records.map(record=>({...record,observed_at: age,collected_at: age}));
  const queryResults=[{data:actual},{data:[actual]},{count:1},{count:rows.length},{count:rows.length},{data:rows}];
  const admin={from() {
    const index=i++;
    const q={then(resolve,reject) { return Promise.resolve(broken ? {error:{message:"private service error"}} : queryResults[index]).then(resolve,reject); }};
    for (const name of ["select","order","limit","maybeSingle","gte","eq"]) q[name]=()=>q;
    return q;
  }};
  const dep={
    getSupabaseAdmin:()=>admin, collectorRegistrySummary:()=>({total:1}),
    buildCollectorCoverage:()=>({totals:{}}),buildCollectorSourceQuality:()=>[],detectCollectorIncidents:()=>[],verifyCollectorReceipt
  };
  return new Function(...Object.keys(dep),source+"\nreturn GET")(...Object.values(dep));
}

test("actual route is 503 for partial or unmatched runs, and strips opaque error and source details",async()=>{
  for (const [status,record,expected] of [
    ["success",{run_id:"old"},503],["partial",{run_id:"new"},503],["success",{run_id:"new"},200]
  ]) {
    const result=await route(status,[record])();
    assert.equal(result.status,expected);
    assert.equal(result.headers.get("Cache-Control"),"no-store");
    const payload=await result.json();
    assert.equal(payload.receipt.verified,expected===200);
    assert.equal(payload.lastRun.errorCount,1);
    assert.doesNotMatch(JSON.stringify(payload),/private/);
  }
  const result=await route("success",[],true)();
  assert.equal(result.status,503);
  const failureText = await result.text();
  assert.doesNotMatch(failureText,/private/);
  assert.equal(JSON.parse(failureText).migrationActive,null);
});
