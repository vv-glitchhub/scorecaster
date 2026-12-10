import { canonicalScheduledKickoff } from "./canonical-kickoff.mjs";
import { withinUpcomingWindow } from "./fixture-integrity.mjs";
import { oddsProviderSport } from "./odds-provider-league.mjs";

export const LIIGA_DIRECTORY_LEAGUE = "icehockey_finland_liiga";
const PROVIDER_LEAGUE = oddsProviderSport(LIIGA_DIRECTORY_LEAGUE);
const PROVIDER_URL = `https://api.the-odds-api.com/v4/sports/${PROVIDER_LEAGUE}/events?dateFormat=iso`;
const DIRECTORY_TIMEOUT_MS = 6_000;

function unavailable(errorCode, httpStatus = null) {
  return { ok: false, errorCode, httpStatus, fixtures: [], providerGames: 0 };
}

function teamName(value) {
  return typeof value === "string" && value.trim().length <= 180 ? value.trim() : "";
}

export function normalizeLiigaDirectory(rows, { now, hours, leagueTitle }) {
  if (!Array.isArray(rows)) return unavailable("invalid-provider-response");
  const scoped = rows.filter(row => row?.sport_key === PROVIDER_LEAGUE);
  if (!scoped.length && rows.length) return unavailable("invalid-provider-league");

  const ids = new Map();
  for (const { id } of scoped) {
    if (typeof id === "string") ids.set(id, (ids.get(id) || 0) + 1);
  }
  let valid = 0;
  const fixtures = [];
  for (const row of scoped) {
    const { id } = row;
    const homeTeam = teamName(row.home_team), awayTeam = teamName(row.away_team);
    const kickoff = canonicalScheduledKickoff(row.commence_time);
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,180}$/.test(id) || ids.get(id) !== 1 ||
        !homeTeam || !awayTeam || homeTeam.toLowerCase() === awayTeam.toLowerCase() || !kickoff) continue;

    valid++;
    if (!withinUpcomingWindow(kickoff.iso, hours, now)) continue;
    fixtures.push({
      id, homeTeam, awayTeam, commenceTime: kickoff.iso, sportKey: LIIGA_DIRECTORY_LEAGUE, league: leagueTitle,
      fixtureVerifiedByProvider: true, fixtureSource: "provider-event-schedule", scheduleOnly: true,
      bookmakerCount: null, priceCoverage: "unknown"
    });
  }
  if (rows.length && !valid) return unavailable("invalid-provider-fixtures");
  return { ok: true, fixtures, providerGames: rows.length, dataQualityPartial: valid < rows.length };
}

export async function fetchLiigaDirectory({ apiKey, now, hours, leagueTitle, fetchImpl = fetch }) {
  // Deliberately separate from ODDS_API_KEY. Enable only after verifying a
  // dedicated schedule credential and approved use. Never fall back to odds.
  if (!apiKey?.trim()) return unavailable("schedule-not-configured");
  try {
    const response = await fetchImpl(PROVIDER_URL, {
      headers: { Accept: "application/json", "x-api-key": apiKey.trim() },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(DIRECTORY_TIMEOUT_MS)
    });
    if (!response.ok) return unavailable("provider-unavailable", response.status);
    const rows = await response.json().catch((error) => {
      if (["AbortError", "TimeoutError"].includes(error?.name)) throw error;
      return null;
    });
    return normalizeLiigaDirectory(rows, { now, hours, leagueTitle });
  } catch (error) {
    return unavailable(["AbortError", "TimeoutError"].includes(error?.name) ? "timeout" : "provider-unavailable");
  }
}
