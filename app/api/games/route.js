import { NextResponse } from "next/server";
import { supabase } from "../../../lib/supabase";
import { oddsProviderSport, scopePrimaryOdds } from "../../../lib/odds-provider-league.mjs";

const CACHE = new Map();
const CACHE_MS = 5 * 60 * 1000;

function cleanLeagueName(name = "") {
  return name
    .replace(/^Soccer - /i, "")
    .replace(/^Ice Hockey - /i, "")
    .replace(/^Basketball - /i, "")
    .replace(/^American Football - /i, "")
    .replace(/^Baseball - /i, "")
    .replace(/^Mixed Martial Arts - /i, "");
}

function toFinlandDate(dateLike) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Helsinki",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  })
    .formatToParts(new Date(dateLike))
    .reduce((acc, p) => {
      if (p.type !== "literal") acc[p.type] = p.value;
      return acc;
    }, {});

  return new Date(
    `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
  );
}

function getFinlandNow() {
  return toFinlandDate(new Date());
}

function getDayLabel(commenceTime) {
  const game = toFinlandDate(commenceTime);
  const now = getFinlandNow();

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(todayStart.getDate() + 1);

  const dayAfterTomorrowStart = new Date(todayStart);
  dayAfterTomorrowStart.setDate(todayStart.getDate() + 2);

  const thirdDayStart = new Date(todayStart);
  thirdDayStart.setDate(todayStart.getDate() + 3);

  if (game >= todayStart && game < tomorrowStart) return "Tänään";
  if (game >= tomorrowStart && game < dayAfterTomorrowStart) return "Huomenna";
  if (game >= dayAfterTomorrowStart && game < thirdDayStart) return "Ylihuomenna";
  return "Myöhemmin";
}

function isWithin3DaysInFinland(commenceTime) {
  const game = toFinlandDate(commenceTime);
  const now = getFinlandNow();

  const start = new Date(now);
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 3);

  return game >= start && game < end;
}

function normalizeBookmakers(bookmakers = []) {
  return bookmakers
    .map((b) => ({
      ...b,
      markets: (b.markets || []).filter((m) => m.key === "h2h")
    }))
    .filter((b) => (b.markets || []).length > 0);
}

function formatApiGame(g, scheduleOnly) {
  return {
    id: g.id,
    home: g.home_team,
    away: g.away_team,
    league: cleanLeagueName(g.sport_title),
    time: new Date(g.commence_time).toLocaleTimeString("fi-FI", {
      timeZone: "Europe/Helsinki",
      hour: "2-digit",
      minute: "2-digit"
    }),
    commence_time: g.commence_time,
    dayLabel: getDayLabel(g.commence_time),
    bookmakers: scheduleOnly ? [] : normalizeBookmakers(g.bookmakers || [])
  };
}

async function persistGames(sportKey, games) {
  let savedMatches = 0;
  let savedOdds = 0;

  const matchRows = games.map((game) => ({
    id: game.id,
    sport_key: sportKey,
    league: game.league,
    home_team: game.home,
    away_team: game.away,
    commence_time: game.commence_time,
    day_label: game.dayLabel,
    updated_at: new Date().toISOString()
  }));

  if (matchRows.length > 0) {
    const { error: matchError } = await supabase
      .from("matches")
      .upsert(matchRows, { onConflict: "id" });

    if (matchError) {
      throw new Error(`Supabase matches upsert error: ${matchError.message}`);
    }

    savedMatches = matchRows.length;
  }

  const oddsRows = [];

  for (const game of games) {
    for (const bookmaker of game.bookmakers || []) {
      for (const market of bookmaker.markets || []) {
        for (const outcome of market.outcomes || []) {
          oddsRows.push({
            match_id: game.id,
            bookmaker: bookmaker.title,
            market_key: market.key,
            outcome_name: outcome.name,
            odds: outcome.price
          });
        }
      }
    }
  }

  if (oddsRows.length > 0) {
    const { error: oddsError } = await supabase
      .from("odds_snapshots")
      .insert(oddsRows);

    if (oddsError) {
      throw new Error(`Supabase odds insert error: ${oddsError.message}`);
    }

    savedOdds = oddsRows.length;
  }

  return { savedMatches, savedOdds };
}

function formatDbGame(match) {
  return {
    id: match.id,
    home: match.home_team,
    away: match.away_team,
    league: cleanLeagueName(match.league || ""),
    time: new Date(match.commence_time).toLocaleTimeString("fi-FI", {
      timeZone: "Europe/Helsinki",
      hour: "2-digit",
      minute: "2-digit"
    }),
    commence_time: match.commence_time,
    dayLabel: getDayLabel(match.commence_time),
    bookmakers: []
  };
}

async function loadGamesFromSupabase(sportKey) {
  let query = supabase
    .from("matches")
    .select("*")
    .order("commence_time", { ascending: true })
    .limit(50);

  if (sportKey && sportKey !== "all") {
    query = query.eq("sport_key", sportKey);
  }

  const { data: matches, error: matchError } = await query;

  if (matchError) {
    throw new Error(`Supabase matches fetch error: ${matchError.message}`);
  }

  const filteredMatches = (matches || []).filter((m) =>
    isWithin3DaysInFinland(m.commence_time)
  );

  // The legacy snapshot query cannot attest the original price timestamp
  // or that several outcomes came from one bookmaker and observation.
  return filteredMatches.map(formatDbGame);
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const sportKey = searchParams.get("sportKey");

    if (!sportKey) {
      return NextResponse.json(
        { games: [], error: "Missing sportKey parameter" },
        { status: 400 }
      );
    }

    const cached = CACHE.get(sportKey);
    if (cached && Date.now() - cached.timestamp < CACHE_MS) {
      return NextResponse.json({
        games: cached.games,
        cached: true,
        lastUpdate: cached.lastUpdate,
        source: cached.source || "cache",
        oddsStatus: cached.oddsStatus,
        partialUpstream: cached.partialUpstream,
        fallback: cached.source === "supabase_fallback"
      });
    }

    const apiKey = process.env.ODDS_API_KEY;
    const hasSupabase =
      !!process.env.NEXT_PUBLIC_SUPABASE_URL &&
      !!process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!apiKey && !hasSupabase) {
      return NextResponse.json(
        { games: [], error: "ODDS_API_KEY ja Supabase envit puuttuvat" },
        { status: 500 }
      );
    }

    if (apiKey) {
      try {
        const providerSport = oddsProviderSport(sportKey);
        // This legacy route requests only ordinary H2H, not Liiga regulation 1X2.
        const scheduleOnly = providerSport === "icehockey_liiga";
        const url =
          `https://api.the-odds-api.com/v4/sports/${providerSport}/odds/` +
          `?apiKey=${apiKey}&regions=eu&markets=h2h&oddsFormat=decimal`;

        const res = await fetch(url, {
          next: { revalidate: 300 }
        });

        const data = await res.json();

        if (!res.ok) {
          throw new Error(data?.message || `Odds API error for sportKey: ${sportKey}`);
        }

        if (!Array.isArray(data)) {
          throw new Error(`Unexpected API response for sportKey: ${sportKey}`);
        }

        const scope = scopePrimaryOdds(data, sportKey);
        if (scope.wrongLeagueOnly) throw new Error("Odds provider returned only out-of-scope games");
        const filtered = scope.fixtures.filter((g) =>
          typeof g.id === "string" && g.id && typeof g.home_team === "string" && typeof g.away_team === "string" &&
          Number.isFinite(Date.parse(g.commence_time)) && isWithin3DaysInFinland(g.commence_time)
        );
        const partialUpstream = scope.dataQualityPartial || scope.fixtures.some(
          g => !g.id || typeof g.id !== "string" || typeof g.home_team !== "string" ||
            typeof g.away_team !== "string" || !Number.isFinite(Date.parse(g.commence_time))
        );
        const oddsStatus = scheduleOnly ? "regulation_market_unavailable" : "legacy_h2h";

        const games = filtered
          .sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time))
          .slice(0, 50)
          .map(game => formatApiGame(game, scheduleOnly));

        let savedMatches = 0;
        let savedOdds = 0;

        if (hasSupabase && !scheduleOnly) {
          const persisted = await persistGames(sportKey, games);
          savedMatches = persisted.savedMatches;
          savedOdds = persisted.savedOdds;
        }

        const now = Date.now();

        CACHE.set(sportKey, {
          timestamp: now,
          games,
          source: "api",
          lastUpdate: scheduleOnly ? null : now,
          oddsStatus,
          partialUpstream
        });

        return NextResponse.json({
          games,
          cached: false,
          lastUpdate: scheduleOnly ? null : now,
          savedMatches,
          savedOdds,
          source: "api",
          oddsStatus,
          partialUpstream
        });
      } catch (apiError) {
        console.error("Primary Odds API failed, trying Supabase fallback:", apiError);
      }
    }

    if (!hasSupabase) {
      return NextResponse.json(
        {
          games: [],
          error: "Odds API epäonnistui eikä Supabase fallback ole käytössä"
        },
        { status: 500 }
      );
    }

    const fallbackGames = await loadGamesFromSupabase(sportKey);
    const now = Date.now();

    CACHE.set(sportKey, {
      timestamp: now,
      games: fallbackGames,
      source: "supabase_fallback",
      lastUpdate: null,
      oddsStatus: "cached_schedule_only",
      partialUpstream: true
    });

    return NextResponse.json({
      games: fallbackGames,
      cached: false,
      lastUpdate: null,
      savedMatches: 0,
      savedOdds: 0,
      source: "supabase_fallback",
      fallback: true,
      oddsStatus: "cached_schedule_only",
      partialUpstream: true
    });
  } catch (error) {
    console.error("games route error:", error);

    return NextResponse.json(
      {
        games: [],
        error: error.message || "Pelien haku epäonnistui"
      },
      { status: 500 }
    );
  }
}
