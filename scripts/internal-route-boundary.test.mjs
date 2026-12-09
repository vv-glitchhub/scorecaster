import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
