import test from "node:test";
import assert from "node:assert/strict";
import { fetchLiigaDirectory, normalizeLiigaDirectory, LIIGA_DIRECTORY_LEAGUE } from "../lib/liiga-fixture-directory.mjs";
import { buildGameCenterEvents } from "../lib/game-center-v1.mjs";

const now = Date.parse("2026-12-10T12:00:00Z");
const config = { now, hours: 168, leagueTitle: "Liiga" };
const fixture = { id: "fixture-0", sport_key: "icehockey_liiga", commence_time: "2026-12-11T18:30:00+02:00", home_team: "Ilves", away_team: "Tappara" };

test("schedule fixture needs no bookmaker and never carries provider price fields", () => {
  const result = normalizeLiigaDirectory([{ ...fixture, bookmakers: [{ key: "ignored" }], price: 2 }], config);
  assert.deepEqual(result, { ok: true, providerGames: 1, dataQualityPartial: false, fixtures: [{
    id: fixture.id, sportKey: LIIGA_DIRECTORY_LEAGUE, league: "Liiga", commenceTime: "2026-12-11T16:30:00.000Z",
    homeTeam: "Ilves", awayTeam: "Tappara", fixtureVerifiedByProvider: true, fixtureSource: "provider-event-schedule",
    scheduleOnly: true, bookmakerCount: null, priceCoverage: "unknown"
  }] });
  const [event] = buildGameCenterEvents([], result.fixtures);
  assert.equal(event.primarySelection, null);
  assert.equal(event.decision, "UNREVIEWED");
});

test("confirmed empty and valid out-of-window fixtures are separate from bad responses", () => {
  assert.deepEqual(normalizeLiigaDirectory([], config), { ok: true, fixtures: [], providerGames: 0, dataQualityPartial: false });
  for (const commence_time of ["2026-12-10T11:44:00Z", "2026-12-17T12:00:01Z"]) {
    assert.equal(normalizeLiigaDirectory([{ ...fixture, commence_time }], config).ok, true);
    assert.deepEqual(normalizeLiigaDirectory([{ ...fixture, commence_time }], config).fixtures, []);
  }
  for (const bad of [null, {}, { data: [] }]) assert.equal(normalizeLiigaDirectory(bad, config).ok, false);
});

test("wrong-league and mixed data never verify the wrong sport, including internal key aliases", () => {
  for (const row of [null, { ...fixture, sport_key: LIIGA_DIRECTORY_LEAGUE }, { ...fixture, sport_key: "icehockey_nhl" }]) {
    assert.equal(normalizeLiigaDirectory([row], config).errorCode, "invalid-provider-league");
    const result = normalizeLiigaDirectory([row, fixture], config);
    assert.equal(result.dataQualityPartial, true);
    assert.equal(result.fixtures.length, 1);
  }
});

test("invalid identity, kickoff, and duplicate IDs cannot fill a directory slot", () => {
  for (const bad of [
    { ...fixture, commence_time: "2026-12-11T18:30:00" }, { ...fixture, commence_time: "2026-11-31T12:00:00Z" },
    { ...fixture, id: "a/b" }, { ...fixture, id: 8 }, { ...fixture, away_team: " ilves " },
    { ...fixture, home_team: {} }
  ]) assert.equal(normalizeLiigaDirectory([bad], config).errorCode, "invalid-provider-fixtures");
  const duplicate = { ...fixture, away_team: "Other" };
  assert.equal(normalizeLiigaDirectory([fixture, duplicate], config).errorCode, "invalid-provider-fixtures");
  const result = normalizeLiigaDirectory([fixture, duplicate, { ...fixture, id: "unique" }], config);
  assert.equal(result.dataQualityPartial, true);
  assert.deepEqual(result.fixtures.map(row => row.id), ["unique"]);
});

test("one documented events request, key in header, no redirects and no odds fallback", async () => {
  let calls = 0;
  const result = await fetchLiigaDirectory({
    ...config, apiKey: "test-key",
    fetchImpl: async (target, options) => {
      calls++;
      const url = new URL(target);
      assert.equal(url.origin, "https://api.the-odds-api.com");
      assert.equal(url.pathname, "/v4/sports/icehockey_liiga/events");
      assert.equal(url.search, "?dateFormat=iso");
      assert.equal(options.headers["x-api-key"], "test-key");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json([fixture]);
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.ok, true);
});

test("missing credential, unsuccessful status and timeout do not retry or report an empty schedule", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return Response.json([], { status: 429 }); };
  assert.equal((await fetchLiigaDirectory({ ...config, apiKey: " ", fetchImpl })).errorCode, "schedule-not-configured");
  assert.equal(calls, 0);
  assert.equal((await fetchLiigaDirectory({ ...config, apiKey: "test", fetchImpl })).httpStatus, 429);
  assert.equal(calls, 1);
  assert.equal((await fetchLiigaDirectory({ ...config, apiKey: "test", fetchImpl: async () => new Response("<html>") })).errorCode, "invalid-provider-response");
  assert.equal((await fetchLiigaDirectory({ ...config, apiKey: "test", fetchImpl: async () => { throw new DOMException("Test", "TimeoutError"); } })).errorCode, "timeout");
});
