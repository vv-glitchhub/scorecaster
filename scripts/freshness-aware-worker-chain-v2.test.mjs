import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  evaluateUnifiedCaptureFreshness,
  UNIFIED_CAPTURE_FRESHNESS_MINUTES,
  UNIFIED_CAPTURE_FRESHNESS_POLICY
} from "../lib/unified-capture-freshness-v1.mjs";

const NOW = Date.parse("2026-08-15T04:30:00Z");
const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("15-minute policy skips 14.9-minute capture and requires worker exactly at 15 minutes", () => {
  const fresh = evaluateUnifiedCaptureFreshness({
    latestCapturedAt: new Date(NOW - 14.9 * 60_000).toISOString(),
    now: NOW
  });
  const boundary = evaluateUnifiedCaptureFreshness({
    latestCapturedAt: new Date(NOW - 15 * 60_000).toISOString(),
    now: NOW
  });
  assert.equal(UNIFIED_CAPTURE_FRESHNESS_MINUTES, 15);
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.protectedWorkerRequired, false);
  assert.equal(boundary.fresh, false);
  assert.equal(boundary.protectedWorkerRequired, true);
});

test("missing capture fails toward acquisition, never toward a false fresh state", () => {
  const missing = evaluateUnifiedCaptureFreshness({ latestCapturedAt: null, now: NOW });
  assert.equal(missing.fresh, false);
  assert.equal(missing.protectedWorkerRequired, true);
  assert.equal(missing.latestCapturedAt, null);
  assert.equal(UNIFIED_CAPTURE_FRESHNESS_POLICY.missingLatestCaptureMeansStale, true);
  assert.equal(UNIFIED_CAPTURE_FRESHNESS_POLICY.paperOnly, true);
});

test("public freshness endpoint returns only bounded capture-age metadata", async () => {
  const route = await source("app/api/unified-data/freshness/route.js");
  assert.match(route, /\.from\("unified_data_snapshots"\)/);
  assert.match(route, /\.select\("captured_at"\)/);
  assert.match(route, /protectedWorkerRequired/);
  assert.match(route, /paperOnly: true/);
  assert.match(route, /no-store, max-age=0/);
  assert.doesNotMatch(route, /event_id|selection|home_team|away_team|provider_key|raw_pick|user_id/);
  assert.doesNotMatch(route, /CRON_SECRET|SUPABASE_SERVICE_ROLE_KEY|authorization/i);
});

test("protected Unified Data worker contract remains unchanged", async () => {
  const route = await source("app/api/internal/unified-data/route.js");
  assert.match(route, /if \(!authorized\(request\)\)/);
  assert.match(route, /version:\s*"unified-sports-data-worker-v3(?:\.\d+)?"/);
  assert.doesNotMatch(route, /unified-capture-freshness-v1|protectedWorkerRequired|skipIfFreshMinutes/);
});

test("Collector and fallback serialize acquisition and consult freshness before protected capture", async () => {
  const collector = await source(".github/workflows/collector.yml");
  const fallback = await source(".github/workflows/unified-data-capture.yml");

  for (const workflow of [collector, fallback]) {
    assert.match(workflow, /group: scorecaster-data-pipeline/);
    assert.match(workflow, /\/api\/unified-data\/freshness/);
    assert.match(workflow, /required=true/);
    assert.match(workflow, /\.protectedWorkerRequired == false/);
    assert.match(workflow, /if: steps\.freshness\.outputs\.required == 'true'/);
    assert.match(workflow, /\/api\/internal\/unified-data/);
    assert.match(workflow, /\/api\/internal\/sports-analytics/);
    assert.match(workflow, /-o \/tmp\/unified\.json/);
    assert.doesNotMatch(workflow, /cat \/tmp\/(collector|unified|sports-analytics|freshness)\.json/);
  }

  const collectIndex = collector.indexOf("/api/internal/collector");
  const freshnessIndex = collector.indexOf("/api/unified-data/freshness");
  const unifiedIndex = collector.indexOf("/api/internal/unified-data");
  const analyticsIndex = collector.indexOf("/api/internal/sports-analytics");
  assert.ok(collectIndex >= 0 && freshnessIndex > collectIndex && unifiedIndex > freshnessIndex && analyticsIndex > unifiedIndex);
  assert.match(fallback, /cron: "17,47 \* \* \* \*"/);
});

test("freshness probe failure defaults to capture except explicit datastore unavailability", async () => {
  const collector = await source(".github/workflows/collector.yml");
  const fallback = await source(".github/workflows/unified-data-capture.yml");

  const collectorDefault = collector.indexOf("required=true");
  const collectorSuccess = collector.indexOf('if [ "$status" = "200" ]');
  assert.ok(collectorDefault >= 0 && collectorSuccess > collectorDefault);

  const fallbackDefault = fallback.indexOf("required=true");
  const unavailableCheck = fallback.indexOf(".dataStoreUnavailable == true");
  const fallbackSuccess = fallback.indexOf('elif [ "$status" = "200" ]');
  assert.ok(fallbackDefault >= 0 && unavailableCheck > fallbackDefault && fallbackSuccess > unavailableCheck);
  assert.match(fallback, /blocked=true/);
  assert.match(fallback, /required=false/);
  assert.match(fallback, /provider fanout is suppressed/);
});

const exec = promisify(execFile);

async function runFreshnessStep(workflowPath, status, body, curlExit = 0) {
  const workflow = await source(workflowPath);
  const step = workflow.match(/id: freshness\n        shell: bash\n        run: \|\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(step, "freshness shell step is present");
  const dir = await mkdtemp(join(tmpdir(), "freshness-check-"));
  const output = join(dir, "output");
  try {
    await writeFile(join(dir, "curl"), `#!/bin/bash
while (( $# )); do
  if [[ "$1" == -o ]]; then printf '%s' "$MOCK_BODY" > "$2"; shift; fi
  shift
done
printf '%s' "$MOCK_STATUS"
exit "$MOCK_EXIT"
`, { mode: 0o700 });
    await exec("bash", ["-e", "-o", "pipefail", "-c", step], {
      env: {
        PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, TMPDIR: dir,
        SCORECASTER_URL: "https://fixture.invalid",
        MOCK_BODY: body, MOCK_STATUS: status, MOCK_EXIT: String(curlExit)
      }
    });
    return Object.fromEntries((await readFile(output, "utf8")).trim().split("\n").map(line => line.split("=")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const name of ["collector", "unified-data-capture"]) {
  const workflowPath = `.github/workflows/${name}.yml`;
  test(`${name} recognizes only a successful, explicit JSON boolean for skipping`, async () => {
    const fixtures = [
      ["200", '{"ok":true,"protectedWorkerRequired":false}', 0, "false"],
      ["200", '{"ok":true,"protectedWorkerRequired":true}', 0, "true"],
      ["200", '{"ok":true}', 0, "true"],
      ["200", '{"ok":true,"protectedWorkerRequired":"false"}', 0, "true"],
      ["200", '{"ok":"true","protectedWorkerRequired":false}', 0, "true"],
      ["503", '{"ok":true,"protectedWorkerRequired":false}', 0, "true"],
      ["200", '{"ok":true,"protectedWorkerRequired":false}', 28, "true"],
      ["200", '{"ok":true,"protectedWorkerRequired":false} {}', 0, "true"],
      ["200", '{"ok":true,"protectedWorkerRequired":false', 0, "true"]
    ];
    for (const [status, body, curlExit, expected] of fixtures) {
      const row = await runFreshnessStep(workflowPath, status, body, curlExit);
      assert.equal(row.required, expected, JSON.stringify({ status, body, curlExit }));
    }
  });
}

test("fallback distinguishes an explicit datastore block from malformed truthy data", async () => {
  const path = ".github/workflows/unified-data-capture.yml";
  assert.deepEqual(await runFreshnessStep(path, "503", '{"dataStoreUnavailable":true}'), { required: "false", blocked: "true" });
  assert.deepEqual(await runFreshnessStep(path, "503", '{"dataStoreUnavailable":"true"}'), { required: "true", blocked: "false" });
});
