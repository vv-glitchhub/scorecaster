import test from "node:test";
import assert from "node:assert/strict";
import { LIIGA_MARKET_PENDING, readPaperScoreCheck } from "../lib/paper-score-check-feedback.mjs";
const liiga = { sport: "icehockey_finland_liiga", code: LIIGA_MARKET_PENDING };
const valid = { checked: 3, settled: 1, pending: 2, ok: true, updateFailures: 0 };

test("only typed Liiga evidence notices receive the visible Liiga explanation", () => {
  const result = readPaperScoreCheck(200, {
    ...valid,
    providerWarnings: [liiga, { ...liiga, sport: "icehockey_liiga" }, { ...liiga, sport: "icehockey_nhl" }, { error: "provider detail" }]
  });
  assert.deepEqual(result, { checked: 3, settled: 1, pending: 2, updateFailures: 0, notUpdated: 0, liigaPending: true, otherWarnings: 2 });
  assert.equal(readPaperScoreCheck(200, { ...valid, providerWarnings: [{ sport: liiga.sport, error: LIIGA_MARKET_PENDING }] }).liigaPending, false);
  assert.equal(readPaperScoreCheck(200, { ...valid, checked: 1, pending: 0, providerWarnings: [liiga] }).liigaPending, false);
});

test("partial save preserves actual counts but malformed responses and failed requests are never shown as success", () => {
  const partial={...valid, ok:false, updateFailures:1, providerWarnings:[liiga]};
  assert.deepEqual(readPaperScoreCheck(207,partial), {checked:3, settled:1, pending:2, updateFailures:1, notUpdated:0, liigaPending:true,otherWarnings:0});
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
