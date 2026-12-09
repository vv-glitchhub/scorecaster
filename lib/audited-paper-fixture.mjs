const KEY = /^[a-zA-Z0-9_-]{1,180}$/;
const SPORT = /^[a-z0-9_]{1,120}$/;
const MARKETS = new Set(["h2h", "spreads", "totals"]);

function value(text) { return typeof text === "string" ? text.trim() : ""; }

export function requestedPaperFixture(bet = {}) {
  const fixtures = new Set([bet.eventId, bet.event_id, bet.gameId].map(value).filter(Boolean));
  const sports = new Set([bet.sport, bet.sportKey].map(value).filter(Boolean));
  const legacySport = sports.size ? "" : value(bet.league);
  const event = fixtures.size === 1 ? [...fixtures][0] : "";
  const sport = sports.size === 1 ? [...sports][0] : sports.size ? "" : legacySport;
  return KEY.test(event) && SPORT.test(sport) ? { event, sport } : null;
}

function canonicalScheduledKickoff(pick = {}) {
  const input = value(pick.commenceTime ?? pick.commence_time);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input)) return null;
  const wall = input.slice(0,19) + "Z";
  const wallMs = Date.parse(wall), time = Date.parse(input);
  if (!Number.isFinite(wallMs) || !Number.isFinite(time) || new Date(wallMs).toISOString().slice(0,19) !== wall.slice(0,19)) return null;
  return { time, iso: new Date(time).toISOString() };
}

const selection = row => value(row?.selection || row?.label).replace(/\s+/g," ").toLowerCase();

// Bind to the complete current server fixture, never search by team name or
// choose the first of multiple markets sharing the same selection label.
export function matchAuditedPaperFixture(picks, bet, now = Date.now()) {
  const requested = requestedPaperFixture(bet);
  const name = selection(bet);
  if (!requested || !name || !Number.isFinite(now)) return null;
  const candidates = picks.filter(pick =>
    value(pick.eventId || pick.gameId) === requested.event &&
    value(pick.sportKey) === requested.sport &&
    selection(pick) === name
  );
  if (candidates.length !== 1) return null;
  const pick = candidates[0];
  const kickoff = canonicalScheduledKickoff(pick);
  const market = value(pick.marketKey);
  if (pick.fixtureVerifiedByProvider !== true || !kickoff || kickoff.time <= now || !MARKETS.has(market)) return null;
  return { pick, kickoff: kickoff.iso, market };
}
