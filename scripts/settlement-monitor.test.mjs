import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
async function source(path) { return readFile(new URL(path, root), "utf8"); }

test("settlement monitor migration isolates user state and atomically claims bounded work", async () => {
  const sql = await source("supabase/scorecaster_settlement_monitor.sql");
  assert.match(sql, /create table if not exists public\.paper_settlement_monitor_state/i);
  assert.match(sql, /references auth\.users\(id\) on delete cascade/i);
  assert.match(sql, /after insert or update or delete on public\.bets/i);
  assert.match(sql, /where user_id = v_user_id and status = 'open'/i);
  assert.match(sql, /for update skip locked/i);
  assert.match(sql, /lease_expires_at = now\(\) \+ interval '10 minutes'/i);
  assert.match(sql, /next_check_at = now\(\) \+ interval '60 minutes'/i);
  assert.match(sql, /force row level security/i);
  assert.match(sql, /auth\.uid\(\) = user_id/i);
  assert.match(sql, /grant execute on function public\.claim_paper_settlement_monitor_users\(integer\) to service_role/i);
  assert.match(sql, /grant execute on function public\.complete_paper_settlement_monitor_user/i);
});

test("worker shares bounded sport results and only updates still-open H2H paper bets", async () => {
  const worker = await source("lib/settlement-monitor.js");
  assert.match(worker, /MAX_USERS_PER_RUN = 20/);
  assert.match(worker, /MAX_OPEN_BETS_PER_USER = 100/);
  assert.match(worker, /MAX_SPORTS_PER_RUN = 12/);
  assert.match(worker, /MAX_SETTLEMENTS_PER_RUN = 200/);
  assert.match(worker, /chooseEntriesWithinSportBudget/);
  assert.match(worker, /loadScoreEventBatch\(budget\.sports/);
  assert.match(worker, /\.eq\("updated_at", bet\.updated_at\)/);
  assert.match(worker, /findScoreEventForBet/);
  assert.match(worker, /settlePaperBetFromScore/);
  assert.match(worker, /String\(bet\?\.market \|\| "h2h"\)\.toLowerCase\(\) === "h2h"/);
  assert.match(worker, /\.eq\("status", "open"\)/);
  assert.match(worker, /settlementMonitorVersion: "settlement-monitor-v1"/);
  assert.doesNotMatch(worker, /placeBet|bookmaker credential|withdrawal/i);
});

test("manual and background settlement use the same bounded score provider", async () => {
  const provider = await source("lib/paper-score-provider.js");
  const manualRoute = await source("app/api/cloud/bets/settle/route.js");
  assert.match(provider, /SCORE_TIMEOUT_MS = 6_000/);
  assert.match(provider, /SCORE_LOOKBACK_DAYS = 3/);
  assert.match(provider, /process\.env\.ODDS_API_KEY/);
  assert.match(provider, /https:\/\/api\.the-odds-api\.com\/v4\/sports/);
  assert.match(provider, /cache: "no-store"/);
  assert.match(manualRoute, /import \{ loadScoreEventBatch \} from/);
  assert.match(manualRoute, /loadScoreEventBatch\(nextSports\)/);
  assert.match(manualRoute, /scoreSourceUpdatedAt: settlement\.scoreSourceUpdatedAt/);
  assert.doesNotMatch(manualRoute, /api\.the-odds-api\.com|URLSearchParams\(\{\s*apiKey/i);
});

test("internal settlement route is secret protected and fail closed", async () => {
  const route = await source("app/api/internal/settlement-monitor/route.js");
  const config = await source("lib/settlement-monitor-config.js");
  assert.match(config, /SCORECASTER_SETTLEMENT_MONITOR_DISABLED === "true"/);
  assert.match(config, /SCORECASTER_SETTLEMENT_MONITOR_ENABLED === "false"/);
  assert.match(config, /cronSecret\.length >= 16/);
  assert.match(config, /scoresProviderConfigured/);
  assert.match(config, /request\.headers\.get\("authorization"\) === `Bearer \$\{secret\}`/);
  assert.match(route, /settlementMonitorAuthorizationValid\(request\)/);
  assert.match(route, /Settlement Monitor is disabled/);
  assert.match(route, /getSupabaseAdminClient\(\)/);
  assert.match(route, /maxDuration = 60/);
  assert.doesNotMatch(route, /ODDS_API_KEY|SUPABASE_SERVICE_ROLE_KEY|CRON_SECRET\s*:/);
});

test("scheduler runs settlement before autonomous paper decisions and Shadow Learning", async () => {
  const workflow = await source(".github/workflows/notification-delivery.yml");
  const settleStart = workflow.indexOf("  settle:");
  const autonomousStart = workflow.indexOf("  autonomous:");
  const shadowStart = workflow.indexOf("  shadow-learning:");
  const deliverStart = workflow.indexOf("  deliver:");
  assert.ok(settleStart >= 0 && autonomousStart > settleStart && shadowStart > autonomousStart && deliverStart > shadowStart);
  const settleBlock = workflow.slice(settleStart, autonomousStart);
  const autonomousBlock = workflow.slice(autonomousStart, shadowStart);
  const shadowBlock = workflow.slice(shadowStart, deliverStart);
  assert.match(settleBlock, /Run Settlement Monitor cycle/);
  assert.match(settleBlock, /\/api\/internal\/settlement-monitor/);
  assert.doesNotMatch(settleBlock, /needs:/);
  assert.doesNotMatch(settleBlock, /SCORECASTER_SETTLEMENT_MONITOR_ENABLED/);
  assert.match(settleBlock, /secrets\.CRON_SECRET/);
  assert.match(autonomousBlock, /needs: settle/);
  assert.match(shadowBlock, /needs: settle/);
  assert.match(shadowBlock, /SCORECASTER_SHADOW_LEARNING_ENABLED/);
  assert.match(shadowBlock, /\/api\/internal\/shadow-learning/);
  assert.match(workflow, /Authorization: Bearer \$\{CRON_SECRET\}/);
});

test("authenticated status, native UI, export and deletion cover monitor metadata", async () => {
  const statusRoute = await source("app/api/cloud/settlement-monitor/route.js");
  const mobile = await source("mobile/src/screens/PaperBetsScreen.tsx");
  const exportRoute = await source("app/api/account/export/route.js");
  const accountRoute = await source("app/api/account/route.js");
  assert.match(statusRoute, /getAuthenticatedContext\(request\)/);
  assert.match(statusRoute, /paper_settlement_monitor_state/);
  assert.match(statusRoute, /monitorActive: configuration\.monitorActive/);
  assert.doesNotMatch(statusRoute, /ODDS_API_KEY|SUPABASE_SERVICE_ROLE_KEY|CRON_SECRET/);
  assert.match(mobile, /\/api\/cloud\/settlement-monitor/);
  assert.match(mobile, /Automatic result monitoring/);
  assert.match(exportRoute, /settlementMonitor:/);
  assert.match(exportRoute, /paper_settlement_monitor_state/);
  assert.ok(accountRoute.indexOf('"paper_settlement_monitor_state"') < accountRoute.indexOf('"bets"'));
  assert.match(accountRoute, /automatic settlement monitor state/);
});

test("Liiga final-score-only provider stays off without consuming a request", async () => {
  const { loadScoreEvents } = await import("../lib/paper-score-provider.js");
  for (const sport of ["icehockey_finland_liiga", "icehockey_liiga"]) {
    const result = await loadScoreEvents(sport, {fetchImpl: () => assert.fail("must not use provider")});
    assert.equal(result.status, 422);
    assert.deepEqual(result.events, []);
    assert.match(result.warning, /verified market scope/);
  }
});

const revision = "2026-07-14T19:00:00.123456+00:00";
const kickoff = "2026-07-15T18:00:00Z";
const nba = "basketball_nba", nhl = "icehockey_nhl", liiga = "icehockey_finland_liiga";
const now = new Date("2026-07-15T21:00:00Z");
function betFixture(id, sport, updated_at = revision) {
  return { id, user_id: "paper-user", market: "h2h", sport, updated_at, status: "open",
    label: "Home", home_team: "Home", away_team: "Away", odds: 2, stake: 5,
    raw_pick: { eventId: sport + "-" + id, commenceTime: kickoff, closingAudit: "old-" + id } };
}
function scoreFixture(bet) {
  return { id: bet.raw_pick.eventId, sport_key: bet.sport, home_team: "Home", away_team: "Away",
    commence_time: kickoff, completed: true, last_update: now.toISOString(),
    scores: [{name:"Home",score:5},{name:"Away",score:3}] };
}
function adminFixture(bets) {
  const snapshot = structuredClone(bets);
  const items = new Map(bets.map(bet => [bet.id, structuredClone(bet)]));
  const attempts = [], completed = [];
  return { items, attempts, completed,
    async rpc(name, data) {
      if (name.startsWith("claim_")) return {data:[{user_id:"paper-user"}]};
      completed.push(data);
      return {data:null};
    },
    from(entity) {
      assert.equal(entity,"bets");
      const filters = new Map();
      let update = null;
      const query = {
        eq(key,value) { filters.set(key,value); return query; },
        select() { return query; },
        update(value) { update=value; return query; },
        order() { return query; },
        async limit() { return {data:structuredClone(snapshot)}; },
        async maybeSingle() {
          attempts.push(Object.fromEntries(filters));
          const current = items.get(filters.get("id"));
          if (![...filters].every(([key,value]) => current?.[key] === value)) return {data:null};
          Object.assign(current,update);
          return {data:{id:current.id,status:current.status}};
        }
      };
      return query;
    }
  };
}
async function withFakeKey(fn) {
  const previous = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "test-only-never-use-network";
  try { return await fn(); }
  finally { if (previous === undefined) delete process.env.ODDS_API_KEY; else process.env.ODDS_API_KEY=previous; }
}

test("worker reads one quota response at a time and does not overwrite a newer paper audit", async () => withFakeKey(async () => {
  const { runSettlementMonitor } = await import("../lib/settlement-monitor.js");
  const a=betFixture("a",nba), b=betFixture("b",nba), c=betFixture("c",nhl), d=betFixture("d",liiga), e=betFixture("e","soccer_epl","");
  const admin=adminFixture([a,b,c,d,e]);
  const calls=[];
  const result=await runSettlementMonitor({admin,now,fetchImpl:async url=>{
    calls.push(new URL(url).pathname);
    admin.items.get("a").updated_at="2026-07-15T20:50:00.113355+00:00";
    admin.items.get("a").raw_pick.closingAudit="new-evidence";
    return Response.json([scoreFixture(a),scoreFixture(b)],{headers:{"x-requests-remaining":"1"}});
  }});
  assert.deepEqual(calls,["/v4/sports/basketball_nba/scores/"]);
  assert.deepEqual(result.skippedSports,[nhl]);
  assert.equal(admin.attempts.length,2);
  assert.ok(admin.attempts.every(attempt => attempt.updated_at===revision && attempt.user_id==="paper-user" && attempt.status==="open"));
  assert.equal(admin.items.get("a").status,"open");
  assert.equal(admin.items.get("a").raw_pick.closingAudit,"new-evidence");
  assert.equal(admin.items.get("b").status,"won");
  assert.equal(admin.items.get("b").raw_pick.closingAudit,"old-b");
  assert.equal(admin.items.get("b").raw_pick.scoreSourceUpdatedAt,now.toISOString());
  assert.equal(admin.items.get("b").raw_pick.completedAt,null);
  assert.equal(result.settledBets,1);
  assert.equal(result.notUpdated,1);
  assert.equal(result.updateFailures,0);
  assert.equal(result.pendingBets,4);
  assert.equal(result.paperOnly,true);
}));

test("bounded provider batch skips later calls when time or remaining quota is unknown", async () => withFakeKey(async () => {
  const { loadScoreEventBatch } = await import("../lib/paper-score-provider.js");
  for (const reason of ["deadline","unknown","402"]) {
    let calls=0, t=0;
    const batch = await loadScoreEventBatch([nba,nhl,liiga], {
      clock:()=>t, maxBatchMs:24_000, requireRemainingQuota:true,
      fetchImpl:async (_url,{signal})=>{
        assert.equal(signal.aborted,false);
        calls++;
        if(reason==="deadline") t=24_001;
        if(reason==="402") return Response.json({error_code:"OUT_OF_USAGE_CREDITS"},{status:402});
        return Response.json([],{headers:reason==="deadline"?{"x-requests-remaining":"20"}:{}});
      }
    });
    assert.equal(calls,1,reason);
    assert.deepEqual(batch.skippedSports,[nhl]);
    assert.match(batch.scoreResponses[1].warning,reason==="deadline"?/time limit/:/pause/);
    assert.match(batch.scoreResponses[2].warning,/verified market scope/);
  }
}));
