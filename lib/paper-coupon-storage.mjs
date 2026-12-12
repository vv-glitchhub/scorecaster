export const COUPON_STORAGE_KEY = "scorecaster_paper_coupons_v1";
export const MAX_SAVED_COUPONS = 100;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const legStatuses = new Set(["open", "won", "lost", "push"]);

function validLeg(leg) {
  return object(leg) && typeof leg.sourceBetId === "string" && leg.sourceBetId.length > 0 &&
    typeof leg.status === "string" && legStatuses.has(leg.status) && Number.isFinite(leg.odds) && leg.odds > 1;
}

function validCoupons(rows) {
  if (!Array.isArray(rows)) return false;
  const ids = new Set();
  for (const row of rows) {
    if (!object(row) || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
        !Number.isFinite(row.stake) || row.stake < 0.1 || !Number.isFinite(row.totalOdds) || row.totalOdds <= 1 ||
        !Number.isFinite(row.potentialReturn) || !Array.isArray(row.legs) || !row.legs.length || !row.legs.every(validLeg)) return false;
    ids.add(row.id);
  }
  return true;
}

export function readCouponStorage(storage) {
  let raw;
  try {
    raw = storage.getItem(COUPON_STORAGE_KEY);
  } catch {
    return { status: "unavailable", raw: null, coupons: [] };
  }
  if (raw === null) return { status: "ready", raw, coupons: [] };
  try {
    const coupons = JSON.parse(raw);
    if (validCoupons(coupons)) return { status: "ready", raw, coupons };
  } catch {
    // The original bytes may still be recoverable.
  }
  return { status: "protected", raw, coupons: [] };
}

function storageError(code) {
  return Object.assign(new Error(code), { code });
}

export function writeCouponStorage(storage, snapshot, coupons) {
  const latest = readCouponStorage(storage);
  if (snapshot.status !== "ready" || latest.status !== "ready") throw storageError("COUPON_STORAGE_PROTECTED");
  if (snapshot.raw !== latest.raw) throw storageError("COUPON_STORAGE_CHANGED");
  if (!validCoupons(coupons)) throw storageError("COUPON_STORAGE_PROTECTED");
  const raw = JSON.stringify(coupons);
  storage.setItem(COUPON_STORAGE_KEY, raw);
  return { status: "ready", raw, coupons };
}

export function addSavedCoupon(storage, snapshot, coupon) {
  if (snapshot.coupons.length >= MAX_SAVED_COUPONS) throw storageError("COUPON_STORAGE_FULL");
  return writeCouponStorage(storage, snapshot, [coupon, ...snapshot.coupons]);
}

// Read at click time and export without parsing, reformatting, or writing.
export function readCouponBackup(storage) {
  const snapshot = readCouponStorage(storage);
  if (typeof snapshot.raw !== "string") return null;
  return {
    text: snapshot.raw,
    filename: snapshot.status === "ready" ? "scorecaster-paper-coupons.json" : "scorecaster-paper-coupons-original.txt",
    type: snapshot.status === "ready" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8"
  };
}
