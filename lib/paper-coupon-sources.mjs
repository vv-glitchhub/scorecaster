// Never reclassify a failed cloud read as a signed-out browser session.
export async function readCouponPickSource(fetchPicks, readLocal) {
  try {
    const response = await fetchPicks();
    if (response.status === 401) {
      const local = readLocal();
      if (local.status === "ready") return { mode: "local", rows: local.bets };
    } else if (response.ok) {
      const payload = await response.json();
      if (payload?.ok === true && Array.isArray(payload.data) && payload.data.every(row => row && typeof row === "object")) {
        return { mode: "cloud", rows: payload.data };
      }
    }
  } catch {
    // Includes network and malformed response failures.
  }
  return { mode: "unavailable", rows: [] };
}

export function refreshCouponLegs(coupons, bets, mode) {
  if (mode !== "local" && mode !== "cloud") return coupons;
  const byId = new Map(bets.map(bet => [bet.id, bet]));
  let changed = false;
  const refreshed = coupons.map(coupon => {
    // A legacy coupon has no proof of which store its IDs came from.
    if (coupon.pickSource !== mode) return coupon;
    let couponChanged = false;
    const legs = (coupon.legs || []).map(leg => {
      const current = byId.get(leg.sourceBetId);
      if (!current || current.match !== leg.match || current.selection !== leg.selection ||
          current.market !== leg.market || current.odds !== leg.odds) return leg;
      const updated = {
        ...leg,
        status: current.status,
        edge: current.edge,
        ev: current.ev,
        confidence: current.confidence,
        commenceTime: current.commenceTime || leg.commenceTime || null
      };
      if (JSON.stringify(updated) === JSON.stringify(leg)) return leg;
      changed = true;
      couponChanged = true;
      return updated;
    });
    return couponChanged ? { ...coupon, legs } : coupon;
  });
  return changed ? refreshed : coupons;
}
