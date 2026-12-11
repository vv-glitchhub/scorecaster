import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Today keeps verified event identity and routes paper actions through audited detail/tracking surfaces", async () => {
  const [route, today, events] = await Promise.all([
    read("app/api/scorecaster-app/route.js"),
    read("app/components/TodayPageV3.jsx"),
    read("app/events/EventsClient.jsx")
  ]);

  assert.match(route, /function enrichDailyCards/);
  assert.match(route, /selection: cleanText/);
  assert.match(route, /actionableSelection: Boolean/);
  assert.match(today, /item\?\.decision === "PLAY"/);
  assert.match(today, /function eventHref\(item\)/);
  assert.match(today, /encodeURIComponent\(item\.eventId \|\| item\.id\)/);
  assert.match(today, /href="\/tracking"/);
  assert.doesNotMatch(today, /\/api\/cloud\/watchlist|scorecaster-today-saved|\/events\?eventId|savePaperPick/);
  assert.match(events, /Avaa ottelu ja analyysi/);
  assert.match(events, /<Link href=\{href\} className="sc-button-primary/);
  assert.doesNotMatch(events, /addTrackedBet|scorecaster-events|savePaperPick/);
});

test("AI Feed deep-links each observation to its verified event selection", async () => {
  const feed = await read("app/feed/FeedClient.jsx");
  assert.match(feed, /function eventHref\(post\)/);
  assert.match(feed, /query\.set\("selection", post\.selection\)/);
  assert.match(feed, /<Link href=\{eventHref\(post\)\}/);
  assert.match(feed, /Näytä evidenssin yhteenveto/);
  assert.match(feed, /Show evidence summary/);
  assert.match(feed, /Tarkista ja seuraa/);
  assert.match(feed, /Review and track/);
  assert.doesNotMatch(feed, /\/events\?eventId/);
});

test("My picks is cloud-first with authenticated settlement and a local fallback", async () => {
  const [tracking, cloudRoute] = await Promise.all([
    read("app/tracking/page.jsx"),
    read("app/api/cloud/bets/route.js")
  ]);
  assert.match(tracking, /fetch\("\/api\/cloud\/bets", \{ cache: "no-store", signal:/);
  assert.match(tracking, /betsResponse\.status === 401/);
  assert.match(tracking, /setStorageMode\(local\.status === "ready" \? "local" : "local-protected"\)/);
  assert.match(tracking, /method: "PATCH"/);
  assert.match(tracking, /method: "DELETE"/);
  assert.match(tracking, /\/api\/cloud\/bets\/settle/);
  assert.match(tracking, /local-tracking-migration-v1/);
  assert.match(tracking, /protected user account/);
  assert.match(tracking, /modelProbability: marketOnly \? null/);
  assert.match(tracking, /marketOnly \? raw\.modelProbability : null/);
  assert.match(tracking, /getSafeLocalBets/);
  assert.match(tracking, /betting-consensus\|market-universe-v1\|agent-v11-model-lab\|events/);
  assert.match(cloudRoute, /bet\?\.marketProbability/);
  assert.match(cloudRoute, /modelMode: cleanText/);
});

test("cloud-history outage gives a separate, read-only browser view on explicit request", async () => {
  const tracking = await read("app/tracking/page.jsx");
  assert.match(tracking, /setStorageMode\("unavailable"\); setMonitor\(null\);[\s\S]*?setBets\(\[\]\); setClosingDrafts\(\{\}\)/);
  assert.match(tracking, /const visibleBets = showingOffline \? offlineBets : bets/);
  assert.match(tracking, /onClick=\{openOfflineHistory\}/);
  assert.match(tracking, /Only this browser’s paper picks are shown/);
  assert.match(tracking, /!showingOffline \? <div className="mt-5 flex flex-col gap-2/);
  assert.match(tracking, /if \(storageMode !== "cloud" \|\| loading \|\| busy\) return/);
});

test("paper coupons group existing paper picks without adding a new server or real-money surface", async () => {
  const [layout, coupons] = await Promise.all([
    read("app/tracking/layout.jsx"),
    read("app/tracking/coupons/page.jsx")
  ]);

  assert.match(layout, /href: "\/tracking\/coupons"/);
  assert.match(coupons, /scorecaster_paper_coupons_v1/);
  assert.match(coupons, /fetch\("\/api\/cloud\/bets", \{ cache: "no-store" \}\)/);
  assert.match(coupons, /getTrackedBets/);
  assert.match(coupons, /Oikein/);
  assert.match(coupons, /Ei osunut/);
  assert.match(coupons, /PAPER ONLY/);
  assert.match(coupons, /Yhdelle ottelulle voi olla kupongissa vain yksi valinta/);
  assert.match(coupons, /localStorage\.setItem\(COUPON_STORAGE_KEY/);
  assert.match(coupons, /deriveCouponStatus/);
  assert.match(coupons, /sourceBetId/);
  assert.doesNotMatch(coupons, /placeBet|deposit|withdraw|bookmakerLogin|\/api\/cloud\/slips/i);
});

test("audited and legacy paper saves never relabel market consensus as an independent model", async () => {
  const [route, detail, mobileDetail, mobilePicks, betting, universe, agent] = await Promise.all([
    read("app/api/cloud/bets/audited/route.js"),
    read("app/event/[eventId]/EventDetailClient.jsx"),
    read("mobile/src/screens/EventDetailScreen.tsx"),
    read("mobile/src/screens/PicksScreen.tsx"),
    read("app/betting/BettingClient.jsx"),
    read("app/market-universe/MarketUniverseClient.jsx"),
    read("app/agent/AgentClient.jsx")
  ]);

  assert.match(route, /function independentModelProbability/);
  assert.match(route, /marketOnly \? null/);
  assert.match(route, /function serverVerifiedBet/);
  assert.match(route, /A current SKIP selection cannot be saved/);
  assert.match(route, /scorecaster-server-verified-v2/);
  assert.ok(route.indexOf("pick.consensusProbability") < route.indexOf("pick.marketProbability", route.indexOf("entryMarketProbability")));
  assert.match(detail, /eventId: detail\.eventId, selection: selected\.selection, sport: detail\.sportKey, stake: paperStake/);
  assert.doesNotMatch(detail, /body: JSON\.stringify\([^\n]*modelProbability/);
  assert.match(detail, /data\?\.ok === false/);
  assert.match(detail, /setSuccessHref\("\/tracking"\)/);
  assert.doesNotMatch(mobileDetail, /modelProbability: null/);
  assert.doesNotMatch(mobilePicks, /modelProbability: null/);
  assert.match(mobilePicks, /\/api\/cloud\/bets\/audited/);
  assert.match(mobilePicks, /eventId: pick\.gameId \|\| pick\.eventId, selection, sport: pick\.sportKey, stake/);
  assert.match(betting, /modelProbability: null,[\s\S]*marketProbability: selection\.consensusProbability \?\? selection\.marketProbability/);
  assert.match(universe, /modelProbability: null,[\s\S]*marketProbability: selection\.consensusProbability \?\? selection\.marketProbability/);
  assert.match(agent, /modelProbability: pick\.independentModelProbability \?\? null/);
  assert.match(agent, /market-consensus-agent-stress/);
});

test("runtime dependencies are pinned and reproducible", async () => {
  const [manifestText, lockText] = await Promise.all([
    read("package.json"),
    read("package-lock.json")
  ]);
  const manifest = JSON.parse(manifestText);
  const lock = JSON.parse(lockText);
  const versions = { ...manifest.dependencies, ...manifest.devDependencies };

  assert.ok(Object.values(versions).every((version) => version !== "latest"));
  assert.equal(lock.packages[""].dependencies["@supabase/supabase-js"], manifest.dependencies["@supabase/supabase-js"]);
  assert.equal(lock.packages[""].dependencies.react, manifest.dependencies.react);
});
