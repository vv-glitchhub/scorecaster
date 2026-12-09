import test from 'node:test';
import assert from 'node:assert/strict';
import { oddsProviderSport, scopePrimaryOdds } from "../lib/odds-provider-league.mjs";
import fs from 'node:fs';
import { oddsFailureReason, shouldRetryWinnerMarket } from '../lib/odds-provider-retry.mjs';
import { marketCoverage, scopeLeagueFixtures } from '../lib/live-market-availability.mjs';

const recommendations = fs.readFileSync(new URL('../app/api/recommendations/route.js', import.meta.url), 'utf8');
const topPicks = fs.readFileSync(new URL('../app/api/top-picks/route.js', import.meta.url), 'utf8');
const odds = fs.readFileSync(new URL('../app/api/odds/route.js', import.meta.url), 'utf8');

test('recommendations reuse the validated Top Picks route without nested same-origin HTTP', () => {
  assert.match(recommendations, /import \{ GET as getTopPicksRoute \} from/);
  assert.match(recommendations, /getTopPicksRoute\(new Request\(/);
  assert.doesNotMatch(recommendations, /await fetch\(target/);
  assert.match(recommendations, /if \(!response\.ok \|\| payload\?\.ok !== true\)/);
  assert.match(recommendations, /if \(!successful\.length\)/);
  assert.match(recommendations, /partialUpstream:/);
  assert.match(recommendations, /Paper-only decision support/);
});

test('Top Picks reuse the protected odds parser and preserve verified fixture gates', () => {
  assert.match(topPicks, /import \{ GET as getOddsRoute \} from/);
  assert.match(topPicks, /getOddsRoute\(new Request\(/);
  assert.doesNotMatch(topPicks, /await fetch\(\s*`\$\{origin\}\/api\/odds/);
  assert.match(topPicks, /data\?\.source !== "live" \|\| data\?\.ok !== true/);
  assert.match(topPicks, /isUsableLiveFixture\(/);
  assert.match(topPicks, /fixtureVerifiedByProvider: true/);
  assert.match(odds, /export async function GET\(/);
});


test('Top Picks distinguish wrong-league, mixed and verified-empty provider responses', () => {
  const sportKey = 'icehockey_liiga';
  const right = { id: 'correct', sport_key: sportKey };
  const wrong = { id: 'wrong', sport_key: 'icehockey_nhl' };
  const mixed = scopeLeagueFixtures([wrong, null, right], sportKey);
  assert.deepEqual(mixed.fixtures, [right]);
  assert.equal(mixed.wrongLeagueOnly, false);
  assert.equal(marketCoverage([{ ok: true, sportKey, ...mixed }]).partialUpstream, true);
  assert.deepEqual(scopeLeagueFixtures([wrong, {}], sportKey), {
    fixtures: [], wrongLeagueOnly: true, dataQualityPartial: false
  });
  assert.deepEqual(scopeLeagueFixtures([], sportKey), {
    fixtures: [], wrongLeagueOnly: false, dataQualityPartial: false
  });
  assert.match(topPicks, /scopeLeagueFixtures\(providerGames, league\)/);
  assert.match(topPicks, /if \(scoped\.wrongLeagueOnly\) return unavailable\("invalid-provider-league"/);
});


test('odds requests retry only a documented market error and never reflect provider messages', () => {
  const markets = 'h2h,spreads,totals';
  const upstream = (status, error_code, other = {}) => ({
    ok: false, status, data: { error_code, message: 'private upstream detail' }, ...other
  });
  for (const status of [400, 422]) {
    assert.equal(shouldRetryWinnerMarket(upstream(status, 'INVALID_MARKET'), markets), true);
  }
  for (const [status, code] of [[401,'DEACTIVATED_KEY'],[402,'OUT_OF_USAGE_CREDITS'],[429,'EXCEEDED_FREQ_LIMIT'],
    [403,'INVALID_MARKET'],[500,'INVALID_MARKET'],[400,'INVALID_REGION'],[422,null],[200,'INVALID_MARKET'],[null,null]]) {
    const response = upstream(status,code);
    assert.equal(shouldRetryWinnerMarket(response, markets),false);
    assert.doesNotMatch(oddsFailureReason(response), /private upstream detail/);
  }
  assert.equal(shouldRetryWinnerMarket(upstream(400,'INVALID_MARKET',{timedOut:true}),markets),false);
  assert.equal(shouldRetryWinnerMarket(upstream(400,'INVALID_MARKET'),'h2h'),false);
  assert.equal(shouldRetryWinnerMarket(upstream(400,'INVALID_MARKET'),'spreads,totals'),false);
  assert.equal(oddsFailureReason(upstream(402,'OUT_OF_USAGE_CREDITS')),'Live odds provider quota unavailable');
  assert.match(odds, /if \(shouldRetryWinnerMarket\(primary, requestedMarkets\)\)/);
  assert.match(odds, /oddsFailureReason\(failure\)/);
});

test("provider Liiga alias is validated before translation and does not change market evidence", () => {
  const app = "icehockey_finland_liiga";
  const provider = "icehockey_liiga";
  const nhl = "icehockey_nhl";
  const bookmakers = [{ markets: [{ key: "h2h", outcomes: [{ name: "Home", price: 2 }] }] }];
  const official = { id: "valid", sport_key: provider, bookmakers };
  const n = { id: "nhl", sport_key: nhl };
  const mistaken = { ...official, sport_key: app };
  assert.equal(oddsProviderSport(app), provider);
  assert.equal(oddsProviderSport(nhl), nhl);
  assert.deepEqual(scopePrimaryOdds([official, mistaken, n], app), {
    fixtures: [{ ...official, sport_key: app }], wrongLeagueOnly: false, dataQualityPartial: true, providerGames: 3
  });
  assert.equal(official.sport_key, provider);
  assert.equal(scopePrimaryOdds([official], app).fixtures[0].bookmakers, bookmakers);
  assert.deepEqual(scopePrimaryOdds([mistaken, n], app), {
    fixtures: [], wrongLeagueOnly: true, dataQualityPartial: false, providerGames: 2
  });
  assert.deepEqual(scopePrimaryOdds([], app), {
    fixtures: [], wrongLeagueOnly: false, dataQualityPartial: false, providerGames: 0
  });
  assert.equal(scopePrimaryOdds([n], nhl).fixtures[0], n);
  assert.match(topPicks, /data\.dataQualityPartial === true \|\| scoped\.dataQualityPartial/);
});
