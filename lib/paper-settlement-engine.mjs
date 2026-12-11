import { canonicalScheduledKickoff } from "./canonical-kickoff.mjs";
import { oddsProviderSport } from "./odds-provider-league.mjs";

function normalizeName(value = "") {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function numericScore(event, teamName) {
  const target = normalizeName(teamName);
  const matches = event.scores.filter(item => normalizeName(item?.name) === target);
  if (!target || matches.length !== 1) return null;
  const score = matches[0].score;
  if (typeof score !== "number" && (typeof score !== "string" || !/^\d+$/.test(score))) return null;
  const number = Number(score);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function explicitEventId(bet = {}) {
  const values = [bet?.raw_pick?.eventId, bet?.event_id, bet?.eventId]
    .filter(value => value !== null && value !== undefined && value !== "");
  if (values.some(value => typeof value !== "string" || !value.trim())) return null;
  const clientRef = String(bet?.client_ref || "");
  const embedded = clientRef.match(/^([a-f0-9]{32})(?:-|$)/i)?.[1];
  const ids = new Set([...values.map(value => value.trim()), ...(embedded ? [embedded] : [])]);
  return ids.size > 1 ? null : ids.values().next().value ?? "";
}

function numericPaperAmount(value) {
  if (typeof value !== "number" &&
      (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseMatchTeams(match = "") {
  const parts = String(match).split(/\s+(?:vs\.?|v|–|—|-)\s+/i);
  if (parts.length !== 2) return { home: "", away: "" };
  return { home: parts[0].trim(), away: parts[1].trim() };
}

function betTeams(bet = {}) {
  const parsed = parseMatchTeams(bet.match);
  return {
    home: bet.home_team || bet.homeTeam || parsed.home,
    away: bet.away_team || bet.awayTeam || parsed.away
  };
}

export function needsLiigaMarketEvidence(sport) {
  return oddsProviderSport(sport) === "icehockey_liiga";
}

function matchesFixture(bet, event) {
  const sport = String(bet?.sport || "");
  if (sport && oddsProviderSport(event?.sport_key) !== oddsProviderSport(sport)) return false;
  const id = explicitEventId(bet);
  if (id === null) return false;
  if (id && String(event?.id || "") !== id) return false;
  const savedKickoffs = [bet?.raw_pick?.commenceTime, bet?.commenceTime, bet?.commence_time]
    .filter(value => value !== null && value !== undefined && value !== "");
  if (!id && (!sport || !savedKickoffs.length)) return false;
  if (savedKickoffs.length) {
    // A rescheduled match can keep its event ID. Never apply the new result to
    // an entry tied to the old start time, or silently pick between timestamps.
    const scoreKickoff = canonicalScheduledKickoff(event?.commence_time);
    if (!scoreKickoff || savedKickoffs.some(value =>
      canonicalScheduledKickoff(value)?.time !== scoreKickoff.time)) return false;
  }
  const teams = betTeams(bet);
  const home = normalizeName(teams.home);
  const away = normalizeName(teams.away);
  const eventHome = normalizeName(event?.home_team);
  const eventAway = normalizeName(event?.away_team);
  return Boolean(eventHome && eventAway && eventHome !== eventAway &&
    ((home && away) ? home === eventHome && away === eventAway : id && !home && !away));
}

export function findScoreEventForBet(bet, events = []) {
  const id = explicitEventId(bet);
  if (id === null) return null;
  const sport = oddsProviderSport(String(bet?.sport || ""));
  if (id && events.filter(event =>
    String(event?.id || "") === id && (!sport || oddsProviderSport(event?.sport_key) === sport)
  ).length !== 1) return null;
  const matches = events.filter(event => matchesFixture(bet, event));
  return matches.length === 1 ? matches[0] : null;
}

export function settlePaperBetFromScore(bet, event, { checkedAt = Date.now() } = {}) {
  if (!bet || event?.completed !== true || !Array.isArray(event.scores) ||
      event.scores.length !== 2 || !matchesFixture(bet, event)) return null;
  // This feed has no verified market period. Liiga H2H may mean 60 minutes
  // or match winner, so even a final score cannot grade such a paper entry.
  if (needsLiigaMarketEvidence(bet.sport) || needsLiigaMarketEvidence(event.sport_key)) return null;

  // The provider exposes a score observation timestamp, not the final whistle.
  // Never substitute processing time for absent or implausible evidence.
  const kickoff = canonicalScheduledKickoff(event.commence_time);
  const scoreUpdate = canonicalScheduledKickoff(event.last_update);
  if (!kickoff || !scoreUpdate || !Number.isFinite(checkedAt) ||
      scoreUpdate.time <= kickoff.time || scoreUpdate.time > checkedAt) return null;

  const homeScore = numericScore(event, event.home_team);
  const awayScore = numericScore(event, event.away_team);
  if (homeScore === null || awayScore === null) return null;

  const selection = normalizeName(bet.label || bet.selection);
  const home = normalizeName(event.home_team);
  const away = normalizeName(event.away_team);
  const drawSelections = new Set(["draw", "tie", "tasapeli", "x"]);

  // A generic H2H label does not prove whether a tied team selection is
  // a loss or a push. Retain the paper entry for manual evidence instead.
  if (homeScore === awayScore && !drawSelections.has(selection)) return null;

  let selectedResult = null;
  if (drawSelections.has(selection)) {
    selectedResult = homeScore === awayScore ? "won" : "lost";
  } else if (selection === home) {
    selectedResult = homeScore > awayScore ? "won" : "lost";
  } else if (selection === away) {
    selectedResult = awayScore > homeScore ? "won" : "lost";
  }

  if (!selectedResult) return null;

  const odds = numericPaperAmount(bet.odds);
  const stake = numericPaperAmount(bet.stake);
  if (odds === null || odds <= 1 || stake === null || stake < 0) return null;

  const profit = selectedResult === "won"
    ? stake * (odds - 1)
    : -stake;
  if (!Number.isFinite(profit)) return null;
  const scoreText = `${event.home_team} ${homeScore}-${awayScore} ${event.away_team}`.slice(0, 80);

  return {
    status: selectedResult,
    result: scoreText,
    profit: Number(profit.toFixed(4)),
    eventId: String(event.id || ""),
    finalScore: {
      homeTeam: event.home_team,
      awayTeam: event.away_team,
      homeScore,
      awayScore
    },
    completedAt: null,
    scoreSourceUpdatedAt: scoreUpdate.iso,
    settlementSource: "odds-api-scores"
  };
}
