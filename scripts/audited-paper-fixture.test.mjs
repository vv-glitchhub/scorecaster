import test from "node:test";
import assert from "node:assert/strict";
import { matchAuditedPaperFixture, requestedPaperFixture } from "../lib/audited-paper-fixture.mjs";
const now = Date.parse("2026-12-09T15:00:00Z");
const sport="icehockey_finland_liiga";
const pick={gameId:"sample-1",sportKey:sport,selection:"Synthetic Home",marketKey:"h2h",
  fixtureVerifiedByProvider:true,commenceTime:"2026-12-09T18:00:00+02:00"};
const bet={eventId:pick.gameId,sport,selection:pick.selection,commenceTime:"2026-12-30T00:00:00Z",market:"totals"};

test("audit uses exactly the server event, sport, market and scheduled timestamp",()=>{
  assert.deepEqual(matchAuditedPaperFixture([pick],bet,now),{pick,kickoff:"2026-12-09T16:00:00.000Z",market:"h2h"});
  assert.equal(matchAuditedPaperFixture([pick],{...bet,sport:"icehockey_nhl"},now),null);
  assert.equal(matchAuditedPaperFixture([pick],{...bet,eventId:"sample-2"},now),null);
  assert.equal(matchAuditedPaperFixture([pick],{...bet,sportKey:"icehockey_nhl"},now),null);
  assert.equal(requestedPaperFixture({...bet,event_id:"wrong"}),null);
  assert.equal(requestedPaperFixture({id:"row-1",sport}),null);
});

test("unknown, started and ambiguous fixture quotes stay out of tracking",()=>{
  for (const bad of [null,"2026-02-31T02:00:00Z","2026-12-09T16:00:00","2026-12-09T15:00:00Z","2026-12-09T14:59:59Z"]) {
    assert.equal(matchAuditedPaperFixture([{...pick,commenceTime:bad}],bet,now),null);
  }
  assert.equal(matchAuditedPaperFixture([{...pick,fixtureVerifiedByProvider:false}],bet,now),null);
  assert.equal(matchAuditedPaperFixture([pick,{...pick,marketKey:"spreads"}],bet,now),null);
});

test("non-winner markets retain the server market instead of defaulting to H2H",()=>{
  const spread={...pick,marketKey:"spreads"};
  assert.equal(matchAuditedPaperFixture([spread],bet,now)?.market,"spreads");
});
