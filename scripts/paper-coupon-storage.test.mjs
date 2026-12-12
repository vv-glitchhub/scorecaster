import test from "node:test";
import assert from "node:assert/strict";
import { addSavedCoupon, COUPON_STORAGE_KEY, readCouponBackup, readCouponStorage, writeCouponStorage } from "../lib/paper-coupon-storage.mjs";

const coupon = id => ({ id, stake: 5, totalOdds: 2, potentialReturn: 10, legs: [{ sourceBetId: "pick", status: "open", odds: 2 }], existingField: true });

function fake(initial = null) {
  let raw = initial, writes = 0;
  return { storage: {
    getItem: key => { assert.equal(key, COUPON_STORAGE_KEY); return raw; },
    setItem: (key, value) => { assert.equal(key, COUPON_STORAGE_KEY); raw = value; writes++; }
  }, raw: () => raw, writes: () => writes, elsewhere: next => { raw = next; } };
}

test("unreadable, malformed, mixed, and duplicate-id histories are never overwritten", () => {
  for (const raw of ["", "{bad", "{}", "[null]", '[{"id":"a","legs":[null]}]', JSON.stringify([coupon("x"), coupon("x")]), JSON.stringify([{ ...coupon("x"), legs: [{ ...coupon("x").legs[0], status: "unknown" }] }])]) {
    const f = fake(raw);
    const snap = readCouponStorage(f.storage);
    assert.deepEqual(snap, { status: "protected", raw, coupons: [] });
    assert.throws(() => addSavedCoupon(f.storage, snap, coupon("new")), { code: "COUPON_STORAGE_PROTECTED" });
    assert.throws(() => writeCouponStorage(f.storage, snap, []), { code: "COUPON_STORAGE_PROTECTED" });
    assert.equal(f.writes(),0);
    assert.equal(f.raw(),raw);
  }
  assert.equal(readCouponStorage({getItem(){throw Error("denied");}}).status,"unavailable");
});

test("writes reject a revision changed since this history was read", () => {
  const f = fake(JSON.stringify([coupon("old")]));
  const snap = readCouponStorage(f.storage);
  const external = JSON.stringify([coupon("new in another tab"), coupon("old")]);
  f.elsewhere(external);
  assert.throws(() => addSavedCoupon(f.storage, snap, coupon("new")), { code: "COUPON_STORAGE_CHANGED" });
  assert.throws(() => writeCouponStorage(f.storage, snap, []), { code: "COUPON_STORAGE_CHANGED" });
  assert.equal(f.writes(),0);
  assert.equal(f.raw(),external);
});

test("capacity is explicit and retains every saved row", () => {
  const raw = JSON.stringify(Array.from({ length: 100 }, (_, i) => coupon(String(i))));
  const f = fake(raw);
  assert.throws(() => addSavedCoupon(f.storage, readCouponStorage(f.storage), coupon("101")), { code: "COUPON_STORAGE_FULL" });
  assert.equal(f.writes(),0);
  assert.equal(f.raw(),raw);
});

test("one write succeeds after recovery; quota failure never claims success", () => {
  const f = fake();
  const first = addSavedCoupon(f.storage, readCouponStorage(f.storage), coupon("old"));
  const old = first.raw;
  const limited = { ...f.storage, setItem(){ throw Error("quota"); } };
  assert.throws(() => addSavedCoupon(limited, first, coupon("new")), /quota/);
  assert.equal(f.raw(),old);
  const second = addSavedCoupon(f.storage, first, coupon("new"));
  assert.deepEqual(second.coupons.map(c => c.id),["new","old"]);
  assert.ok(second.coupons.every(c => c.existingField));
  assert.equal(f.writes(),2);
});

test("backup preserves current raw text exactly, even for damaged or empty text", () => {
  const f = fake();
  assert.equal(readCouponBackup(f.storage), null);
  const original = JSON.stringify([coupon("säilyvä")], null, 2) + "\r\n";
  f.elsewhere(original);
  assert.deepEqual(readCouponBackup(f.storage), {
    text: original, filename: "scorecaster-paper-coupons.json", type: "application/json;charset=utf-8"
  });
  for (const damaged of ["", "rikkäinen ä\r\n", '[null]']) {
    f.elsewhere(damaged);
    assert.deepEqual(readCouponBackup(f.storage), {
      text: damaged, filename: "scorecaster-paper-coupons-original.txt", type: "text/plain;charset=utf-8"
    });
  }
  assert.equal(readCouponBackup({getItem(){throw Error("denied");}}),null);
  assert.equal(f.writes(),0);
});
