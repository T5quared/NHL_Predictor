// NFL moneyline: the NFL game model's win % (T5quared/nfl-predictions, data/predictions_current_week.csv,
// written Tuesday and re-checked Saturday) vs the no-vig consensus moneyline. The odds come from the same
// SportsGameOdds events the NFL props run already downloads, so this costs no extra credits.
const { parseMoneylines } = require('./moneyline');
const { probToAmerican } = require('./scoring');
const { parseCsv } = require('./nfl');
const { FILTERS, NFL_ML } = require('./config');

const etDate = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// The NFL repo is private: read the file through the GitHub API with a read-only token
async function loadPredictions(token) {
  const url = `https://api.github.com/repos/${NFL_ML.PREDICTIONS_REPO}/contents/${NFL_ML.PREDICTIONS_PATH}`;
  const headers = { Accept: 'application/vnd.github.raw', 'User-Agent': 'nhl-predictor', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) {
    if (!token && [401, 403, 404].includes(res.status)) throw new Error('needs the NFL_PREDICTIONS_TOKEN secret to read the NFL model (its repo is private)');
    throw new Error(`could not read the NFL model's picks (GitHub HTTP ${res.status})`);
  }
  return parsePredictions(await res.text());
}

function parsePredictions(text) {
  return parseCsv(text).map(r => ({
    season: num(r.season), week: num(r.week), date: r.game_date, home: r.home_team, away: r.away_team,
    pHome: num(r.predicted_home_win_prob), pAway: num(r.predicted_away_win_prob), margin: num(r.predicted_margin),
    homeQb: r.home_qb || '', awayQb: r.away_qb || '',
  })).filter(g => g.home && g.away && g.pHome != null && g.pAway != null);
}

// events: SGO NFL events · resolve: SGO team -> nflverse abbreviation · predictions: parsePredictions output
function build({ events, resolve, predictions, error = null, logos = {}, now = Date.now() }) {
  const section = { sport: 'NFL_ML', mode: 'odds', warning: null, objects: 0, games: 0, props: [] };
  if (!predictions) { section.warning = `NFL moneyline ${error || 'has no model picks to compare'}`; return section; }
  const lines = parseMoneylines(events, resolve, now);
  let unpicked = 0;
  for (const l of lines) {
    const day = etDate(l.startsAt);
    const g = predictions.find(x => x.home === l.home && x.away === l.away && x.date === day);
    if (!g) { unpicked++; continue; }
    section.games++;
    const pick = g.pHome >= g.pAway ? g.home : g.away;
    for (const [team, opp, home, modelProb, odds, implied, qb, oppQb] of [
      [g.home, g.away, true, g.pHome, l.homeOdds, l.pHome, g.homeQb, g.awayQb],
      [g.away, g.home, false, g.pAway, l.awayOdds, 1 - l.pHome, g.awayQb, g.homeQb],
    ]) {
      const edge = modelProb - implied;
      const failed = [];
      if (l.books < FILTERS.MIN_BOOKS) failed.push('books');
      if (edge < NFL_ML.MIN_EDGE) failed.push('edge');
      if (edge > FILTERS.MAX_EDGE) failed.push('too-good');
      if (odds < NFL_ML.MIN_ODDS || odds > NFL_ML.MAX_ODDS) failed.push('odds');
      if (!NFL_ML.ALLOW_UNDERDOGS && odds > 0) failed.push('underdog');
      section.props.push({
        eventId: l.eventId, gameId: `${g.season}-${g.week}-${g.away}@${g.home}`, startsAt: l.startsAt, gameDate: day,
        season: g.season, week: g.week,
        playerName: team, playerId: team, team, opp, home, logo: logos[team] || null,
        market: 'moneyline', stat: 'win', line: null, side: 'win',
        bookOdds: odds, implied, books: l.books, modelProb, finalProb: modelProb, hitShrunk: null, edge,
        fairOdds: probToAmerican(modelProb), confidence: null, modelPick: pick === team,
        note: qb && oppQb ? `${qb} vs ${oppQb}` : null,
        rates: {}, gp: null, consistent: false, topPick: failed.length === 0, failed,
      });
    }
  }
  section.props.sort((a, b) => (b.topPick - a.topPick) || Date.parse(a.startsAt) - Date.parse(b.startsAt) || (b.edge - a.edge));
  if (!lines.length) section.warning = 'No NFL moneyline odds posted yet';
  else if (!section.games) section.warning = 'The NFL model hasn’t picked these games yet (new picks come out Tuesday morning)';
  else if (unpicked) section.warning = `${unpicked} game(s) with odds aren’t in the NFL model’s current week yet`;
  return section;
}

// Grade logged picks from final scores (nflverse schedule rows: season, week, home_team, away_team, home_score, away_score)
function grade(tracker, schedule, now = Date.now()) {
  const pending = tracker.filter(p => p.sport === 'NFL_ML' && p.result == null && p.startsAt && Date.parse(p.startsAt) < now - 4 * 3600e3);
  let graded = 0;
  for (const p of pending) {
    const g = schedule.find(x => Number(x.season) === p.season && Number(x.week) === p.week && [x.home_team, x.away_team].includes(p.team));
    const daysAgo = (now - Date.parse(p.startsAt)) / 864e5;
    if (!g || g.home_score === '' || g.home_score == null) { if (daysAgo > 10) { p.result = 'void'; graded++; } continue; }
    const home = g.home_team === p.team;
    const mine = Number(home ? g.home_score : g.away_score), theirs = Number(home ? g.away_score : g.home_score);
    p.actual = `${mine}-${theirs}`;
    p.result = mine === theirs ? 'push' : mine > theirs ? 'hit' : 'miss';
    graded++;
  }
  return graded;
}

module.exports = { loadPredictions, parsePredictions, build, grade };
