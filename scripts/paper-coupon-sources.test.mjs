import test from "node:test";
import assert from "node:assert/strict";
import { readCouponPickSource, refreshCouponLegs } from "../lib/paper-coupon-sources.mjs";

test("cloud quota, network, invalid JSON, and invalid success never read browser picks", async () => {
  let localReads = 0;
  const local = () => { localReads++; return { status: "ready", bets: [{ id: "mislabeled" }] }; };
  for (const fetchPicks of [
    () => Response.json({ ok: false }, { status: 402 }),
    () => Response.json({ ok: false }, { status: 403 }),
    () => Response.json({ ok: false }, { status: 503 }),
    () => new Response("<html>", { status: 200 }),
    () => Response.json({ ok: true, data: [null] }),
    () => Response.json({ ok: true }),
    () => { throw new Error("offline"); }
  ]) assert.deepEqual(await readCouponPickSource(fetchPicks, local), { mode: "unavailable", rows: [] });
  assert.equal(localReads, 0);
});

test("only explicit signed-out response and intact browser data use local picks", async () => {
  const guest = () => new Response(null, { status: 401 });
  const rows = [{ id: "one" }];
  assert.deepEqual(await readCouponPickSource(guest, () => ({ status: "ready", bets: rows })), { mode: "local", rows });
  assert.deepEqual(await readCouponPickSource(guest, () => ({ status: "incomplete", bets: [] })), { mode: "unavailable", rows: [] });
});

test("valid empty signed-in list remains distinct from missing data", async () => {
  assert.deepEqual(await readCouponPickSource(() => Response.json({ ok: true, data: [] }), () => {
    assert.fail("must not read browser");
  }), { mode: "cloud", rows: [] });
});

test("coupon hydration needs known matching source and matching saved pick, not just ID", () => {
  const leg = { sourceBetId: "same", status: "open", match: "A–B", selection: "A", market: "h2h", odds: 2 };
  const bets = [{ ...leg, id: "same", status: "lost" }];
  const rows = [{ id: "old", legs: [leg] }, { id: "cloud", pickSource: "cloud", legs: [leg] }, { id: "local", pickSource: "local", legs: [leg] }];
  assert.equal(refreshCouponLegs(rows, bets, "unavailable"), rows);
  assert.equal(refreshCouponLegs(rows, [{ ...bets[0], selection: "B" }], "local"), rows);
  const local = refreshCouponLegs(rows, bets, "local");
  assert.equal(local[0], rows[0]);
  assert.equal(local[1], rows[1]);
  assert.equal(local[2].legs[0].status, "lost");
  assert.equal(rows[2].legs[0].status, "open");
  const cloud = refreshCouponLegs(rows, bets, "cloud");
  assert.equal(cloud[0], rows[0]);
  assert.equal(cloud[2], rows[2]);
  assert.equal(cloud[1].legs[0].status, "lost");
});
