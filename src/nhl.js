// NHL API fetchers. Same endpoints and field mapping as the dashboard, minus the proxy/cache.
const { W, priorShare } = require('./model');

const API_WEB = 'https://api-web.nhle.com/v1';
const API_STATS = 'https://api.nhle.com/stats/rest/en';
const TZ = 'America/New_York';

// ── Dates (all "today"/"yesterday" logic is in Eastern time) ─────────
const etDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function seasonFor(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const start = m >= 9 ? y : y - 1;
  return { startYear: start, season: `${start}${start + 1}`, prior: `${start - 1}${start}` };
}

async function fetchJson(url, { tries = 3, timeoutMs = 20000 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'nhl-predictor (github actions)', Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw new Error(`${url} -> ${lastErr.message}`);
}

const isRealGame = g => g.gameType === 2 || g.gameType === 3;

// ── Today's games ────────────────────────────────────────────────────
async function fetchGamesOn(dateStr) {
  const data = await fetchJson(`${API_WEB}/schedule/${dateStr}`);
  const day = (data.gameWeek || []).find(e => e.date === dateStr);
  return (day?.games || []).filter(isRealGame);
}

// ── Standings ────────────────────────────────────────────────────────
async function fetchTeamStats(season) {
  const data = await fetchJson(`${API_WEB}/standings/now`);
  const lookup = {};
  for (const t of data.standings || []) {
    const abbrev = t.teamAbbrev?.default || '';
    if (!abbrev) continue;
    const curGP = (t.seasonId != null && String(t.seasonId) !== season) ? 0 : (t.gamesPlayed || 0);
    const live = curGP > 0;
    lookup[abbrev] = {
      name: t.teamName?.default || '',
      gfPG: t.goalFor / (t.gamesPlayed || 1),
      gaPG: t.goalAgainst / (t.gamesPlayed || 1),
      gf: live ? (t.goalFor || 0) : 0,
      ga: live ? (t.goalAgainst || 0) : 0,
      gp: curGP,
      ppPct: (t.powerPlayPct || 0) / 100,
      pkPct: (t.penaltyKillPct || 0) / 100,
      recentGF: null,
    };
  }
  return lookup;
}

// ── Stats REST API (api.nhle.com/stats) ─────────────────────────────
// Since about Dec 17 2026 this API answers HTTP 400 ("Unsupported request") unless the query has
// the exact shape NHL.com's own stats pages send: gameTypeId first, then seasonId<= then seasonId>=,
// and a JSON sort list. Short forms like `cayenneExp=seasonId=X` and `limit=-1` are refused.
function statsUrl(report, season, { sort, dir = 'DESC', start = 0, limit = 100 } = {}) {
  const q = new URLSearchParams({
    isAggregate: 'false', isGame: 'false',
    sort: JSON.stringify([{ property: sort, direction: dir }, ...(report === 'team' ? [] : [{ property: 'playerId', direction: 'ASC' }])]
      .filter((x, i, a) => a.findIndex(y => y.property === x.property) === i)),
    start: String(start), limit: String(limit),
    factCayenneExp: 'gamesPlayed>=1',
    cayenneExp: `gameTypeId=2 and seasonId<=${season} and seasonId>=${season}`,
  });
  return `${API_STATS}/${report}/summary?${q}`;
}
// Every row of a skater/goalie/team summary report for one regular season, 100 rows per call.
async function fetchStatsReport(report, season, sort) {
  const rows = [];
  for (let start = 0; start < 3000; ) {
    const data = await fetchJson(statsUrl(report, season, { sort, start }));
    const page = data.data || [];
    rows.push(...page);
    start += page.length;
    if (!page.length || page.length < 100 || (data.total != null && start >= data.total)) break;
  }
  return rows;
}

// ── Club stats (api-web.nhle.com) — backup when the stats API is down ─
// One call per team. Rows are reshaped to look like stats-API summary rows so callers don't care.
// A player traded mid-season appears once per team with that team's numbers only.
async function fetchTeamAbbrevs() {
  const data = await fetchJson(`${API_WEB}/standings/now`);
  return (data.standings || []).map(t => t.teamAbbrev?.default).filter(Boolean);
}
async function fetchClubStats(season) {
  const teams = await fetchTeamAbbrevs();
  const out = await Promise.all(teams.map(abbrev =>
    fetchJson(`${API_WEB}/club-stats/${abbrev}/${season}/2`, { tries: 2 }).then(d => ({ abbrev, d })).catch(() => null)));
  const ok = out.filter(Boolean);
  if (!ok.length) throw new Error(`club-stats unavailable for ${season}`);
  const full = p => `${p.firstName?.default || ''} ${p.lastName?.default || ''}`.trim();
  const skaters = [], goalies = [];
  for (const { abbrev, d } of ok) {
    for (const p of d.skaters || []) skaters.push({
      playerId: p.playerId, skaterFullName: full(p), teamAbbrevs: abbrev, positionCode: p.positionCode,
      gamesPlayed: p.gamesPlayed || 0, goals: p.goals || 0, assists: p.assists || 0, points: p.points || 0,
      shots: p.shots || 0, timeOnIcePerGame: p.avgTimeOnIcePerGame || 0,
    });
    for (const g of d.goalies || []) goalies.push({
      playerId: g.playerId, firstName: g.firstName, lastName: g.lastName, goalieFullName: full(g), teamAbbrevs: abbrev,
      gamesPlayed: g.gamesPlayed || 0, gamesStarted: g.gamesStarted || 0, savePct: g.savePercentage ?? null,
      shotsAgainst: g.shotsAgainst || 0,
    });
  }
  return { skaters, goalies, teams: ok.length };
}
const clubCache = new Map();
function clubStats(season) {
  if (!clubCache.has(season)) clubCache.set(season, fetchClubStats(season).catch(e => { clubCache.delete(season); throw e; }));
  return clubCache.get(season);
}

// Skater or goalie summary rows: stats API first, club stats if that fails.
async function fetchPlayerRows(kind, season) {
  try {
    return await fetchStatsReport(kind, season, kind === 'goalie' ? 'gamesStarted' : 'playerId');
  } catch (e) {
    console.warn(`[stats] ${kind} ${season}: ${e.message} — using club stats instead`);
    const c = await clubStats(season);
    return kind === 'goalie' ? c.goalies : c.skaters;
  }
}

// ── Goalies ──────────────────────────────────────────────────────────
// Season goalie stats for every goalie, keyed by team and by player id. SV% is blended with
// last season over a goalie's first PRIOR_GOALIE_FADE_STARTS starts (same rule as v8.2).
async function fetchGoalieStats(season, prior) {
  const [cur, pri] = await Promise.all([
    fetchPlayerRows('goalie', season).catch(() => null),
    fetchPlayerRows('goalie', prior).catch(() => null),
  ]);
  if (!cur && !pri) throw new Error('goalie stats unavailable');
  if (!cur) console.warn('[stats] this season\'s goalie stats unavailable — using last season only');
  return goalieStatsFrom(cur || [], pri || []);
}

// Pure part of fetchGoalieStats (testable): rows are the stats API's goalie/summary rows.
function goalieStatsFrom(curRows, priRows) {
  const nameStr = val => (val && typeof val === 'object') ? (val.default || '') : (val || '');
  const teamOf = g => {
    const raw = nameStr(g.teamAbbrevs) || g.teamAbbrevs || '';
    return raw.includes(',') ? raw.split(',').pop().trim() : raw.trim();
  };
  const fullName = g => {
    const first = nameStr(g.firstName) || nameStr(g.goalieFullName || g.skaterFullName || '').split(' ')[0] || '';
    const last  = nameStr(g.lastName)  || nameStr(g.goalieFullName || g.skaterFullName || '').split(' ').slice(1).join(' ') || '';
    return `${first} ${last}`.trim() || 'Unknown Goalie';
  };
  const MIN_PRIOR_STARTS = 10;
  const priorById = {}, priorStarter = {};
  priRows.forEach(g => {
    const gs = g.gamesStarted || 0;
    if (g.playerId != null) priorById[g.playerId] = { savePct: g.savePct, gs, name: fullName(g), team: teamOf(g) };
    const abbrev = teamOf(g);
    if (abbrev && (!priorStarter[abbrev] || gs > priorStarter[abbrev].gs)) priorStarter[abbrev] = { g, gs };
  });
  const priorSvOf = id => {
    const p = priorById[id];
    return (p && p.gs >= MIN_PRIOR_STARTS && p.savePct) ? p.savePct : W.LEAGUE_AVG_SAVE_PCT;
  };
  const byId = {}, byTeam = {};
  curRows.forEach(g => {
    const abbrev = teamOf(g);
    const gs = g.gamesStarted || 0;
    const rawSv = g.savePct || W.LEAGUE_AVG_SAVE_PCT;
    const w = priorShare(gs, W.PRIOR_GOALIE_FADE_STARTS);
    const row = { id: g.playerId, name: fullName(g), team: abbrev, savePct: w * priorSvOf(g.playerId) + (1 - w) * rawSv,
      rawSavePct: rawSv, priorWt: w, gs, priorGs: priorById[g.playerId]?.gs || 0 };
    if (g.playerId != null) byId[g.playerId] = row;
    if (abbrev) (byTeam[abbrev] ||= []).push(row);
  });
  for (const list of Object.values(byTeam)) list.sort((a, b) => (b.gs - a.gs) || (b.priorGs - a.priorGs));
  // A goalie with no games yet this season: last season's numbers (or league average)
  const statsFor = (id, name, team) => byId[id] || { id, name, team, savePct: priorSvOf(id), rawSavePct: null, priorWt: 1, gs: 0, priorGs: priorById[id]?.gs || 0 };
  // Old v8.2 rule, kept as the last-resort fallback: most starts this season, else last season's leader
  const leaders = {};
  for (const [abbrev, list] of Object.entries(byTeam)) leaders[abbrev] = list[0];
  if (W.PRIOR_GOALIE_FADE_STARTS > 0) {
    Object.entries(priorStarter).forEach(([abbrev, { g }]) => {
      if (!leaders[abbrev]) leaders[abbrev] = statsFor(g.playerId, fullName(g), abbrev);
    });
  }
  const byName = name => Object.values(byId).find(r => sameGoalieName(r.name, name))
    || Object.entries(priorById).map(([id, p]) => ({ id: Number(id), ...p })).find(p => sameGoalieName(p.name, name)) || null;
  return { byId, byTeam, leaders, statsFor, byName };
}

const normName = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
// Same goalie: full names match, or same last name and first initial ("Sam Montembeault" / "Samuel Montembeault")
function sameGoalieName(a, b) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return false;
  if (x.replace(/ /g, '') === y.replace(/ /g, '')) return true;
  const px = x.split(' '), py = y.split(' ');
  return px.length > 1 && py.length > 1 && px.slice(1).join('') === py.slice(1).join('') && px[0][0] === py[0][0];
}

// v8.2 behaviour (season leader per team), still used by the dashboard parity tests and as a fallback
async function fetchGoalies(season, prior) {
  const stats = await fetchGoalieStats(season, prior);
  const lookup = {};
  for (const [abbrev, g] of Object.entries(stats.leaders)) lookup[abbrev] = { name: g.name, savePct: g.savePct, rawSavePct: g.rawSavePct, priorWt: g.priorWt, gs: g.gs };
  return lookup;
}

// Who started in goal, from the NHL boxscore (filled in once the game has begun).
// Returns { away: {id, name} | null, home: {id, name} | null }.
async function fetchStartingGoalies(gameId) {
  const data = await fetchJson(`${API_WEB}/gamecenter/${gameId}/boxscore`);
  return startersFromBoxscore(data);
}
function startersFromBoxscore(data) {
  const pick = side => {
    const list = data?.playerByGameStats?.[side]?.goalies || [];
    const g = list.find(x => x.starter === true) || null;
    return g ? { id: g.playerId, name: g.name?.default || '' } : null;
  };
  return { away: pick('awayTeam'), home: pick('homeTeam') };
}

// ── Completed games for the 45 days before `today` (newest first) ────
// One schedule call returns a full week, so this is 7 calls rather than 45.
async function fetchRecentGames(today, days = 45) {
  const first = addDays(today, -days), last = addDays(today, -1);
  const byId = new Map();
  for (let start = first; start <= last; start = addDays(start, 7)) {
    let data;
    try { data = await fetchJson(`${API_WEB}/schedule/${start}`); } catch { continue; }
    for (const day of data.gameWeek || []) {
      if (day.date < first || day.date > last) continue;
      for (const g of day.games || []) {
        if (!isRealGame(g) || g.homeTeam?.score == null || g.awayTeam?.score == null) continue;
        byId.set(g.id, { ...g, date: day.date });
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.date.localeCompare(a.date));
}

// L10 goals-for per game, from completed (state OFF) games — same rule as the dashboard.
function recentFormFrom(games) {
  const goals = {};
  for (const g of games) {
    if (g.gameState !== 'OFF') continue;
    for (const side of [g.awayTeam, g.homeTeam]) {
      const a = side?.abbrev;
      if (!a) continue;
      (goals[a] ||= []);
      if (goals[a].length < 10) goals[a].push(side.score);
    }
  }
  const out = {};
  for (const [a, arr] of Object.entries(goals)) {
    if (arr.length) out[a] = { gfPG: arr.reduce((s, x) => s + x, 0) / arr.length, n: arr.length };
  }
  return out;
}

// Teams that played yesterday.
function teamsPlayedOn(games, dateStr) {
  const s = new Set();
  for (const g of games) {
    if (g.date !== dateStr) continue;
    if (g.awayTeam?.abbrev) s.add(g.awayTeam.abbrev);
    if (g.homeTeam?.abbrev) s.add(g.homeTeam.abbrev);
  }
  return s;
}

module.exports = {
  API_WEB, API_STATS, TZ, etDate, addDays, seasonFor, fetchJson,
  statsUrl, fetchStatsReport, fetchPlayerRows, clubStats,
  fetchGamesOn, fetchTeamStats, fetchGoalies, fetchGoalieStats, goalieStatsFrom, sameGoalieName, fetchStartingGoalies, startersFromBoxscore,
  fetchRecentGames, recentFormFrom, teamsPlayedOn,
};
