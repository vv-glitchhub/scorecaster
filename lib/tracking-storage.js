export const TRACKING_STORAGE_KEY = "scorecaster_tracking";

function validRows(rows) {
  if (!Array.isArray(rows)) return false;
  const ids = new Set();
  for (const bet of rows) {
    if (!bet || typeof bet !== "object" || Array.isArray(bet) ||
        typeof bet.id !== "string" || !bet.id.trim() || ids.has(bet.id)) return false;
    ids.add(bet.id);
  }
  return true;
}

export function readTrackedHistory() {
  if (typeof window === "undefined") return { status: "unavailable", bets: [], original: null };
  let original;
  try {
    original = localStorage.getItem(TRACKING_STORAGE_KEY);
  } catch {
    return { status: "unavailable", bets: [], original: null };
  }
  if (original === null) return { status: "ready", bets: [], original };
  try {
    const bets = JSON.parse(original);
    if (validRows(bets)) return { status: "ready", bets, original };
  } catch {
    // Preserve malformed text exactly as stored; it may still be recoverable.
  }
  return { status: "incomplete", bets: [], original };
}

export function getTrackedBets() {
  return readTrackedHistory().bets;
}

function writableSnapshot() {
  const snapshot = readTrackedHistory();
  if (snapshot.status !== "ready") {
    const error = new Error("Local paper history could not be read; nothing was changed.");
    error.code = "LOCAL_HISTORY_PROTECTED";
    throw error;
  }
  return snapshot;
}

function assertUnchanged(snapshot) {
  if (localStorage.getItem(TRACKING_STORAGE_KEY) !== snapshot.original) {
    const error = new Error("Local paper history changed; refresh before saving.");
    error.code = "LOCAL_HISTORY_CHANGED";
    throw error;
  }
}

function writeSnapshot(snapshot, bets) {
  if (!validRows(bets)) throw new Error("Refusing to store invalid local paper history.");
  const text = JSON.stringify(bets);
  assertUnchanged(snapshot);
  localStorage.setItem(TRACKING_STORAGE_KEY, text);
  return bets;
}

export function saveTrackedBets(bets) {
  if (typeof window === "undefined") return;
  return writeSnapshot(writableSnapshot(), bets);
}

export function addTrackedBet(bet) {
  const snapshot = writableSnapshot();
  return writeSnapshot(snapshot, [
    {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: "open",
      result: "pending",
      closingOdds: "",
      ...bet
    },
    ...snapshot.bets
  ]);
}

export function settleTrackedBet(id, result, options = {}) {
  const snapshot = writableSnapshot();
  const updated = snapshot.bets.map((bet) =>
    bet.id === id
      ? {
          ...bet,
          status: result === "pending" ? "open" : "settled",
          result,
          ...(Object.hasOwn(options, "closingOdds") ? { closingOdds: options.closingOdds } : {})
        }
      : bet
  );
  return writeSnapshot(snapshot, updated);
}

export function updateClosingOdds(id, closingOdds) {
  const snapshot = writableSnapshot();
  return writeSnapshot(snapshot, snapshot.bets.map((bet) =>
    bet.id === id ? { ...bet, closingOdds } : bet
  ));
}

export function deleteTrackedBet(id) {
  const snapshot = writableSnapshot();
  return writeSnapshot(snapshot, snapshot.bets.filter((bet) => bet.id !== id));
}

export function clearTrackedBets(expectedOriginal) {
  if (typeof window === "undefined") return;
  const snapshot = writableSnapshot();
  assertUnchanged(expectedOriginal === undefined ? snapshot : { original: expectedOriginal });
  localStorage.removeItem(TRACKING_STORAGE_KEY);
}
