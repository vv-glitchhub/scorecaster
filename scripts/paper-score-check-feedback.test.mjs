import test from "node:test";
import assert from "node:assert/strict";
import { LIIGA_MARKET_PENDING, SCORE_PROVIDER_PAUSED, readPaperScoreCheck } from "../lib/paper-score-check-feedback.mjs";
const liiga = { sport: "icehockey_finland_liiga", code: LIIGA_MARKET_PENDING };
const valid = { checked: 3, settled: 1, pending: 2, ok: true, updateFailures: 0 };

test("only typed Liiga evidence notices receive the visible Liiga explanation", () => {
  const result = readPaperScoreCheck(200, {
    ...valid,
    providerWarnings: [liiga, { ...liiga, sport: "icehockey_liiga" }, { ...liiga, sport: "icehockey_nhl" }, { error: "provider detail" }]
  });
  assert.deepEqual(result, { checked: 3, settled: 1, pending: 2, updateFailures: 0, notUpdated: 0, liigaPending: true, providerPaused: false, otherWarnings: 2 });
  assert.equal(readPaperScoreCheck(200, { ...valid, providerWarnings: [{ sport: liiga.sport, error: LIIGA_MARKET_PENDING }] }).liigaPending, false);
  assert.equal(readPaperScoreCheck(200, { ...valid, checked: 1, pending: 0, providerWarnings: [liiga] }).liigaPending, false);
});

test("partial save preserves actual counts but malformed responses and failed requests are never shown as success", () => {
  const partial={...valid, ok:false, updateFailures:1, providerWarnings:[liiga]};
  assert.deepEqual(readPaperScoreCheck(207,partial), {checked:3, settled:1, pending:2, updateFailures:1, notUpdated:0, liigaPending:true,providerPaused:false,otherWarnings:0});
  assert.equal(readPaperScoreCheck(200,partial),null);
  assert.equal(readPaperScoreCheck(503,valid),null);
  assert.equal(readPaperScoreCheck(207,{...partial,updateFailures:3}),null);
  assert.equal(readPaperScoreCheck(207,{...partial,pending:3}),null);
  assert.equal(readPaperScoreCheck(207,{...partial,settled:"1"}),null);
  assert.equal(readPaperScoreCheck(200,null),null);
});

test("the paper-score provider supplies the exact UI reason without making a Liiga request", async () => {
  const { loadScoreEvents } = await import("../lib/paper-score-provider.js");
  const unavailable = await loadScoreEvents(liiga.sport, {fetchImpl: () => assert.fail("Liiga must not call the final-score provider")});
  assert.equal(unavailable.code, LIIGA_MARKET_PENDING);
  assert.equal(readPaperScoreCheck(200,{...valid,providerWarnings:[{sport:unavailable.sport,code:unavailable.code}]}).liigaPending,true);
});

test("a concurrent row change is neither a provider warning nor a write error", () => {
  const race = readPaperScoreCheck(200,{...valid, notUpdated:1});
  assert.equal(race.notUpdated,1);
  assert.equal(race.updateFailures,0);
  assert.equal(race.otherWarnings,0);
  assert.equal(readPaperScoreCheck(207,{...valid,ok:false,updateFailures:1,notUpdated:1}).notUpdated,1);
  assert.equal(readPaperScoreCheck(207,{...valid,ok:false,updateFailures:1,notUpdated:2}),null);
  for (const notUpdated of [3,-1,1.5,"1",null]) {
    assert.equal(readPaperScoreCheck(200,{...valid,notUpdated}),null);
  }
});

test("score batches keep completed evidence but stop at quota and still explain Liiga", async () => {
  const prior = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-only";
  const { loadScoreEventBatch } = await import("../lib/paper-score-provider.js");
  const sports = ["soccer_epl","basketball_nba",liiga.sport,"icehockey_nhl"];
  try {
    for (const result of [
      () => Response.json([{ id:"final" }], { headers:{ "x-requests-remaining":"1" } }),
      () => Response.json({ error_code:"OUT_OF_USAGE_CREDITS", message:"must never be echoed" }, { status:400 }),
      () => new Response(null,{status:429}),
      () => Response.json({ notice:"not an array" })
    ]) {
      const calls=[];
      const batch=await loadScoreEventBatch(sports,{fetchImpl:async url=>{
        calls.push(new URL(url).pathname.split("/")[3]); return result();
      }});
      assert.deepEqual(calls,["soccer_epl"]);
      assert.deepEqual(batch.checkedSports,["soccer_epl",liiga.sport]);
      assert.deepEqual(batch.skippedSports,["basketball_nba","icehockey_nhl"]);
      assert.equal(batch.scoreResponses[2].code,LIIGA_MARKET_PENDING);
      assert.equal(batch.scoreResponses[1].code,SCORE_PROVIDER_PAUSED);
      assert.doesNotMatch(JSON.stringify(batch), /must never be echoed/);
      const feedback=readPaperScoreCheck(200,{...valid,providerWarnings:batch.scoreResponses.filter(x=>x.warning)});
      assert.equal(feedback.providerPaused,true);
      assert.equal(feedback.liigaPending,true);
    }
    const calls=[];
    const batch=await loadScoreEventBatch(sports.slice(0,2),{fetchImpl:async url=>{
      calls.push(new URL(url).pathname.split("/")[3]);
      return Response.json([{id:"usable"}],{headers:{"x-requests-remaining":"2"}});
    }});
    assert.deepEqual(calls,["soccer_epl","basketball_nba"]);
    assert.deepEqual(batch.scoreResponses[0].events,[{id:"usable"}]);
    assert.deepEqual(batch.skippedSports,[]);
    const ordinary=await loadScoreEventBatch(sports.slice(0,2),{fetchImpl:async url=>
      url.includes("soccer_epl") ? Response.json({}, {status:422}) : Response.json([{id:"later"}])
    });
    assert.deepEqual(ordinary.scoreResponses[1].events,[{id:"later"}]);
    delete process.env.ODDS_API_KEY;
    const unconfigured=await loadScoreEventBatch(sports,{fetchImpl:()=>assert.fail("no key or Liiga must not call provider")});
    assert.equal(unconfigured.scoreResponses[0].code,SCORE_PROVIDER_PAUSED);
    assert.equal(unconfigured.scoreResponses[2].code,LIIGA_MARKET_PENDING);
  } finally {
    if (prior === undefined) delete process.env.ODDS_API_KEY;
    else process.env.ODDS_API_KEY = prior;
  }
});
