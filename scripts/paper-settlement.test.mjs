import test from "node:test";
import assert from "node:assert/strict";
import {
  findScoreEventForBet,
  settlePaperBetFromScore
} from "../lib/paper-settlement-engine.mjs";

function completedEvent(overrides = {}) {
  return {
    id: "0123456789abcdef0123456789abcdef",
    sport_key: "icehockey_nhl",
    completed: true,
    commence_time: "2026-07-15T18:00:00Z",
    home_team: "Tampere Lynx",
    away_team: "Helsinki Bears",
    scores: [
      { name: "Tampere Lynx", score: "4" },
      { name: "Helsinki Bears", score: "2" }
    ],
    last_update: "2026-07-15T21:00:00Z",
    ...overrides
  };
}

function paperBet(overrides = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    client_ref: "0123456789abcdef0123456789abcdef-h2h-Tampere Lynx",
    label: "Tampere Lynx",
    match: "Tampere Lynx vs Helsinki Bears",
    home_team: "Tampere Lynx",
    away_team: "Helsinki Bears",
    odds: 2.1,
    stake: 10,
    raw_pick: {
      eventId: "0123456789abcdef0123456789abcdef",
      modelProbability: 0.52
    },
    ...overrides
  };
}

test("finds the exact scores event from the stored odds event id", () => {
  const target = completedEvent();
  const other = completedEvent({ id: "ffffffffffffffffffffffffffffffff" });
  assert.equal(findScoreEventForBet(paperBet(), [other, target]), target);
});

test("falls back only to a unique legacy match with the same sport, teams, and kickoff", () => {
  const event = completedEvent({
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    home_team: "Tampere-Lynx",
    away_team: "Helsinki Bears"
  });
  const bet = paperBet({
    client_ref: "old-client-ref",
    raw_pick: { commenceTime: event.commence_time },
    sport: event.sport_key,
    home_team: null,
    away_team: null,
    match: "Tampere Lynx – Helsinki Bears"
  });

  assert.equal(findScoreEventForBet(bet, [event]), event);
  assert.equal(findScoreEventForBet({ ...bet, raw_pick: {} }, [event]), null);
  const later = { ...event, commence_time: "2026-07-16T18:00:00Z", id:"later" };
  assert.equal(findScoreEventForBet(bet, [later]), null);
  assert.equal(findScoreEventForBet(bet, [later, event]), event);
  assert.equal(findScoreEventForBet(bet, [event, {...event,id:"duplicate"}]), null);
});

test("settles a winning home selection and calculates paper profit", () => {
  const result = settlePaperBetFromScore(paperBet(), completedEvent());
  assert.ok(result);
  assert.equal(result.status, "won");
  assert.equal(result.profit, 11);
  assert.equal(result.result, "Tampere Lynx 4-2 Helsinki Bears");
  assert.equal(result.settlementSource, "odds-api-scores");
});

test("settles the opposing selection as a loss", () => {
  const result = settlePaperBetFromScore(
    paperBet({ label: "Helsinki Bears", odds: 1.8, stake: 25 }),
    completedEvent()
  );
  assert.ok(result);
  assert.equal(result.status, "lost");
  assert.equal(result.profit, -25);
});

test("settles an explicit draw selection correctly", () => {
  const result = settlePaperBetFromScore(
    paperBet({ label: "Draw" }),
    completedEvent({
      scores: [
        { name: "Tampere Lynx", score: "2" },
        { name: "Helsinki Bears", score: "2" }
      ]
    })
  );
  assert.ok(result);
  assert.equal(result.status, "won");
});

test("does not invent a result for incomplete, malformed or unsupported selections", () => {
  assert.equal(
    settlePaperBetFromScore(paperBet(), completedEvent({ completed: false })),
    null
  );
  assert.equal(
    settlePaperBetFromScore(paperBet(), completedEvent({ scores: null })),
    null
  );
  assert.equal(
    settlePaperBetFromScore(paperBet({ label: "Over 5.5" }), completedEvent()),
    null
  );
});

test("an explicit event never falls back to another match between the same teams", () => {
  const rematch = completedEvent({ id: "another-fixture" });
  assert.equal(findScoreEventForBet(paperBet(), [rematch]), null);
  assert.equal(settlePaperBetFromScore(paperBet(), rematch), null);
  assert.equal(findScoreEventForBet(paperBet(), [completedEvent(), completedEvent()]), null);
});

test("unknown event identity fails closed across sports or conflicting team names", () => {
  const nhlBet = paperBet({ sport: "icehockey_nhl" });
  const unrelated = [
    completedEvent({ sport_key: "soccer_epl" }),
    completedEvent({ home_team: "Wrong Home" })
  ];
  for (const event of unrelated) {
    assert.equal(findScoreEventForBet(nhlBet, [event]), null);
    assert.equal(settlePaperBetFromScore(nhlBet, event), null);
  }
  const bet = paperBet({ client_ref: "legacy", raw_pick: {} });
  assert.equal(findScoreEventForBet(bet, [completedEvent(), completedEvent({ id: "rematch" })]), null);
});

test("missing and partial scores are not automatically treated as zero", () => {
  for (const score of [null, "", " ", false, "-1", "1.5"]) {
    assert.equal(settlePaperBetFromScore(paperBet(), completedEvent({
      scores: [{ name: "Tampere Lynx", score }, { name: "Helsinki Bears", score: "2" }]
    })), null);
  }
  assert.equal(settlePaperBetFromScore(paperBet(), completedEvent({ completed: "false" })), null);
  assert.equal(settlePaperBetFromScore(paperBet({label:"Draw"}), completedEvent({
    scores:[{name:"Tampere Lynx",score:0},{name:"Helsinki Bears",score:"0"}]
  }))?.status, "won");
});

test("Liiga paper entries stay pending when only overtime-inclusive scores are available", () => {
  for (const sport of ["icehockey_finland_liiga", "icehockey_liiga"]) {
    const event=completedEvent({ sport_key: "icehockey_liiga" });
    for (const label of ["Tampere Lynx", "Helsinki Bears", "Draw"]) {
      assert.equal(settlePaperBetFromScore(paperBet({ sport, label }), event), null);
    }
  }
  assert.equal(settlePaperBetFromScore(paperBet(), completedEvent({ sport_key:"icehockey_liiga" })), null);
});

test("an unchanged event ID cannot grade a paper pick tied to a different kickoff", () => {
  const event = completedEvent();
  const base = paperBet();
  const same = { ...base, raw_pick: { ...base.raw_pick, commenceTime: "2026-07-15T21:00:00+03:00" } };
  assert.equal(findScoreEventForBet(same, [event]), event);
  assert.equal(settlePaperBetFromScore(same, event)?.status, "won");
  const rescheduled = completedEvent({ commence_time: "2026-07-16T18:00:00Z" });
  assert.equal(findScoreEventForBet(same, [rescheduled]), null);
  assert.equal(settlePaperBetFromScore(same, rescheduled), null);
  assert.equal(findScoreEventForBet(same, [rescheduled, event]), null);
});

test("kickoff-dependent score matching rejects missing, ambiguous or conflicting times", () => {
  const event = completedEvent();
  const base = paperBet();
  for (const commenceTime of ["2026-07-15T18:00:00", "2026-07-15", "2026-02-31T18:00:00Z", "not a time"]) {
    assert.equal(findScoreEventForBet({ ...base, raw_pick: { ...base.raw_pick, commenceTime } }, [event]), null);
  }
  const timed = paperBet({ commence_time: event.commence_time });
  assert.equal(findScoreEventForBet(timed, [event]), event);
  assert.equal(findScoreEventForBet(timed, [completedEvent({ commence_time: null })]), null);
  assert.equal(findScoreEventForBet({ ...timed, raw_pick: {
    ...base.raw_pick, commenceTime: "2026-07-16T18:00:00Z"
  } }, [event]), null);
  // A legacy pick with a definite event ID did not record a kickoff.
  assert.equal(findScoreEventForBet(base, [event]), event);
});

test("uses a canonical post-kickoff score update, never a guessed completion time", () => {
  const event = completedEvent({ last_update: "2026-07-16T00:00:00+03:00" });
  const result = settlePaperBetFromScore(paperBet(), event, { checkedAt: Date.parse("2026-07-15T21:00:00Z") });
  assert.equal(result?.scoreSourceUpdatedAt, "2026-07-15T21:00:00.000Z");
  assert.equal(result?.completedAt, null);
  const checkedAt = Date.parse("2026-07-15T21:00:00Z");
  for (const last_update of [null, "", "2026-07-15T21:00:00", "2026-07-15T18:00:00Z",
    "2026-07-15T17:59:59Z", "2026-07-15T21:00:01Z", "2026-02-31T21:00:00Z"]) {
    assert.equal(settlePaperBetFromScore(paperBet(), completedEvent({ last_update }), { checkedAt }), null);
  }
  assert.equal(settlePaperBetFromScore(paperBet(), completedEvent({ commence_time: null })), null);
});

test("a completed tie does not assign a generic team selection a loss or a push", () => {
  const event = completedEvent({ sport_key:"soccer_epl",
    scores: [{name:"Tampere Lynx",score:2},{name:"Helsinki Bears",score:2}] });
  for (const label of ["Tampere Lynx","Helsinki Bears"]) {
    assert.equal(settlePaperBetFromScore(paperBet({label,sport:"soccer_epl",market:"h2h"}),event),null);
  }
  assert.equal(settlePaperBetFromScore(paperBet({label:"Draw",sport:"soccer_epl",market:"h2h"}),event)?.status,"won");
});

test("conflicting saved event IDs or extra score rows do not qualify for settlement", () => {
  const event=completedEvent();
  for (const bet of [
    paperBet({event_id:"wrong-event"}),
    paperBet({eventId:"wrong-event"}),
    paperBet({raw_pick:{eventId:123}}),
    paperBet({client_ref:"ffffffffffffffffffffffffffffffff-h2h-Tampere Lynx"}),
  ]) {
    assert.equal(findScoreEventForBet(bet,[event]),null);
    assert.equal(settlePaperBetFromScore(bet,event),null);
  }
  assert.equal(settlePaperBetFromScore(paperBet(),completedEvent({scores:[...event.scores,{name:"Unknown Team",score:0}]})),null);
});

test("blank, coerced, malformed and overflowing paper amounts do not become settlements", () => {
  for (const stake of [null, "", " ", false, [], "0x10", "1e2"]) {
    assert.equal(settlePaperBetFromScore(paperBet({stake}),completedEvent()),null);
  }
  assert.equal(settlePaperBetFromScore(paperBet({odds:"0x10"}),completedEvent()),null);
  assert.equal(settlePaperBetFromScore(paperBet({odds:Number.MAX_VALUE,stake:10}),completedEvent()),null);
  assert.equal(settlePaperBetFromScore(paperBet({odds:"2.10",stake:"10.5"}),completedEvent())?.profit,11.55);
  assert.equal(settlePaperBetFromScore(paperBet({stake:0}),completedEvent())?.profit,0);
});
