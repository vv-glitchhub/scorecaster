import { scopeLeagueFixtures } from "./live-market-availability.mjs";

// Keep the app's saved/public key stable. The Odds API documents a different
// request path and sport_key for Liiga: https://the-odds-api.com/sports/liiga-odds.html
export function oddsProviderSport(sport) {
  return sport === "icehockey_finland_liiga" ? "icehockey_liiga" : sport;
}

export function scopePrimaryOdds(games, sport) {
  const providerSport = oddsProviderSport(sport);
  const scope = scopeLeagueFixtures(games, providerSport);
  return {
    ...scope,
    fixtures: providerSport === sport
      ? scope.fixtures
      : scope.fixtures.map(game => ({ ...game, sport_key: sport })),
    providerGames: games.length
  };
}
