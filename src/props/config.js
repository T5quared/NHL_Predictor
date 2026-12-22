// ════════════════════════════════════════════════════════════════════
//  Player props — settings. Tune here; nothing else needs editing.
//  Starting values (Nov 2026). Review after ~2 weeks of graded picks.
// ════════════════════════════════════════════════════════════════════

// How the final probability is built (both sports)
const BLEND = {
  MODEL_WEIGHT: 0.60,        // final = 60% model + 40% blended hit rate
  HIT_WEIGHT: 0.40,
};

// Hit-rate windows per sport. Small samples are pulled toward the market price by SHRINK_GAMES.
const SPORTS = {
  NHL: {
    windows: [5, 10, 25],
    weights: { l5: 0.15, l10: 0.30, l25: 0.30, season: 0.25 },
    consistent: ['l10', 'l25', 'season'],   // all must beat the price for the ✓ badge
    shrinkGames: 8,
    minGames: 8,
    // Review 2 (Dec 21 2026): picks with an edge of 8%+ went 50-58 (-22.7 units), smaller edges 80-40 (+11.1).
    maxEdge: 0.08,            // replaces FILTERS.MAX_EDGE for NHL props
    marketWeight: 0,          // share of Final % taken straight from the no-vig market price
  },
  NHL_ML: { windows: [], weights: {}, consistent: [], shrinkGames: 0, minGames: 0, marketWeight: 0 },
  NFL_ML: { windows: [], weights: {}, consistent: [], shrinkGames: 0, minGames: 0, marketWeight: 0 },
  NFL: {
    windows: [3, 5, 10],
    weights: { l3: 0.15, l5: 0.30, l10: 0.30, season: 0.25 },
    consistent: ['l5', 'l10', 'season'],
    shrinkGames: 4,
    minGames: 4,
    // New model, no track record yet and it disagrees with the books too often → anchor halfway to the market.
    // Lower toward 0 if the graded results show the model beating the market price.
    marketWeight: 0.5,
    // Review 2 (Dec 21 2026): 18-22 as picks, and the model's own numbers were worse than a coin flip here.
    // Still listed under All props, never a Top pick.
    noTopPicks: ['rushing_yards', 'passing_yards'],
  },
};

// A prop must pass all of these to be a "Top pick"
const FILTERS = {
  MIN_FINAL_PROB: 0.55,
  MIN_EDGE: 0.03,            // +3% over the no-vig market price
  MIN_ODDS: -250,            // consensus price range
  MAX_ODDS: 150,
  MIN_BOOKS: 2,              // books currently offering the line (odds-feed mode only)
  // "Too good to be true" guards — when we disagree this much with the books, they usually know
  // something the stats don't (injury, depth-chart or role change). Shown in All props, never a Top pick.
  MAX_EDGE: 0.15,            // measured before the market anchor; a sport's own maxEdge (SPORTS) wins
  ROLE_RATIO_MIN: 0.60,      // our projection below 60% of the line, or
  ROLE_RATIO_MAX: 1.60,      // above 160% of it (lines over 1.5 only)
};

// NHL moneyline (value side = your game model's win % beats the no-vig price by MIN_EDGE)
const ML = {
  MIN_EDGE: 0.03,
  MIN_ODDS: -250,
  MAX_ODDS: 200,             // underdogs up to +200
  // Review 1 (Dec 12 2026): underdog value sides went 6-21 (-12.6 units) while favourites went 20-9.
  // The game model rates underdogs well above the market and the market has been right, so underdogs
  // are shown on the dashboard but are never value picks until this is re-checked with v8.3 goalie data.
  ALLOW_UNDERDOGS: false,
};

// NFL moneyline (Dec 20 2026): the NFL game model's win % (repo T5quared/nfl-predictions, written Tuesday and
// re-checked Saturday) vs the no-vig consensus moneyline. That repo is private, so the props workflow reads the
// file with the NFL_PREDICTIONS_TOKEN secret (a read-only GitHub token). Same value rules as NHL to start.
const NFL_ML = {
  MIN_EDGE: 0.03,
  MIN_ODDS: -250,
  MAX_ODDS: 200,
  // No NFL track record yet. Underdogs stay off as value picks, like NHL, until graded results say otherwise.
  ALLOW_UNDERDOGS: false,
  PREDICTIONS_REPO: 'T5quared/nfl-predictions',
  PREDICTIONS_PATH: 'data/predictions_current_week.csv',
};

// When a run may make the day's picks (Eastern time). GitHub's scheduler has been starting runs 10-16 hours
// late, i.e. overnight, when lines are opening lines set before lineups, scratches and starting goalies.
// A run before these times exits without using odds credits; the first run after it makes the picks.
// Manual runs with Force ignore this.
const RUN_AFTER_ET = { NHL: '11:00', NFL: '07:00' };   // NFL: Sunday-morning runs stay allowed

// Pre-game line check: a later run the same day re-reads the price of each logged pick whose game starts
// within WITHIN_HOURS, and saves it on the pick (closeOdds / closeImplied / closeLine / closeAt) so reviews
// can see whether lines moved toward or away from our picks. Each check costs one odds object per game,
// so it is limited to MAX_PER_DAY checks per sport, at least MIN_GAP_MINUTES apart.
const CLOSE = { WITHIN_HOURS: 5, MAX_PER_DAY: 2, MIN_GAP_MINUTES: 90 };

const TOP_N_DISCORD = 5;     // picks listed per sport in the Discord post
const MAX_TOP_PICKS = 20;    // per sport per run — the best N by edge that pass every filter

// NHL player rate model (per-game Poisson)
const RATE = {
  PRIOR_GAMES: 10,           // season rate shrunk toward last season (or position default) by this many games
  RECENT_WEIGHT: 0.30,       // L10 rate share once a player has 5+ games
  TEAM_FACTOR_MIN: 0.80, TEAM_FACTOR_MAX: 1.25,   // tonight's team goal projection vs season average
  SHOTS_FACTOR_MIN: 0.88, SHOTS_FACTOR_MAX: 1.12, // opponent shots-against vs league average
  POSITION_DEFAULTS: {       // used when a player has no usable last season (rookies)
    F: { points: 0.50, assists: 0.30, goals: 0.20, shots: 2.0 },
    D: { points: 0.35, assists: 0.27, goals: 0.07, shots: 1.5 },
  },
};

// NFL player model: yardage = normal distribution, receptions/TDs = Poisson
const NFL_RATE = {
  PRIOR_GAMES: 4,            // season average shrunk toward last season by this many games
  RECENT_WEIGHT: 0.25,       // L3 share once a player has 4+ games
  DEFENSE_MIN: 0.85, DEFENSE_MAX: 1.15,           // opponent allowed vs league average, same position group
  TD_DEFENSE_MIN: 0.80, TD_DEFENSE_MAX: 1.25,
  // Typical game-to-game spread as a share of the average (blended with the player's own spread)
  YARDS_CV: { passing_yards: 0.28, rushing_yards: 0.50, receiving_yards: 0.55 },
  POSITION_DEFAULTS: {       // per game, for rookies with little data
    QB: { passing_yards: 210, rushing_yards: 15, receiving_yards: 0, receptions: 0, td: 0.12 },
    RB: { passing_yards: 0, rushing_yards: 45, receiving_yards: 18, receptions: 2.2, td: 0.32 },
    WR: { passing_yards: 0, rushing_yards: 2, receiving_yards: 45, receptions: 3.6, td: 0.28 },
    TE: { passing_yards: 0, rushing_yards: 0, receiving_yards: 30, receptions: 3.0, td: 0.20 },
  },
  LOG_WITHIN_HOURS: 48,      // picks are logged for grading only for games this close (last run before kickoff wins)
  DISCORD_WITHIN_HOURS: 30,  // NFL picks listed in Discord only for games this close
};

// Markets per sport. `match` tests a SportsGameOdds statID; `stat` is the game-log field.
const MARKETS = {
  // In this feed's hockey data statID 'points' means GOALS; hockey points are 'goals+assists'
  // (https://sportsgameodds.com/docs/data-types/stats). Until Dec 21 2026 Points props used goal odds.
  NHL: [
    { key: 'points',  label: 'Points',        short: 'PTS', stat: 'points',  match: s => s === 'goals+assists', scoring: true },
    { key: 'assists', label: 'Assists',       short: 'AST', stat: 'assists', match: s => s === 'assists', scoring: true },
    { key: 'goals',   label: 'Goals',         short: 'G',   stat: 'goals',   match: s => s === 'points',  scoring: true },
    { key: 'shots',   label: 'Shots on Goal', short: 'SOG', stat: 'shots',   match: s => /^shots_?on_?goal$/i.test(s), scoring: false },
  ],
  NFL: [
    { key: 'passing_yards',   label: 'Passing Yards',   short: 'PASS YDS', stat: 'passing_yards',   match: s => s === 'passing_yards',   dist: 'normal' },
    { key: 'rushing_yards',   label: 'Rushing Yards',   short: 'RUSH YDS', stat: 'rushing_yards',   match: s => s === 'rushing_yards',   dist: 'normal' },
    { key: 'receiving_yards', label: 'Receiving Yards', short: 'REC YDS',  stat: 'receiving_yards', match: s => s === 'receiving_yards', dist: 'normal' },
    { key: 'receptions',      label: 'Receptions',      short: 'REC',      stat: 'receptions',      match: s => s === 'receiving_receptions', dist: 'poisson' },
    { key: 'anytime_td',      label: 'Anytime TD',      short: 'ATD',      stat: 'td',              match: s => s === 'touchdowns', dist: 'poisson', yn: true },
  ],
};

// When there's no SportsGameOdds key, NHL still runs on standard lines (no edge, ranked by probability).
// NFL lines are player-specific, so NFL needs the key.
const FALLBACK = {
  SKATERS_PER_TEAM: 8,       // top skaters by ice time
  LINES: { points: [0.5], assists: [0.5], goals: [0.5], shots: [1.5, 2.5, 3.5] },
};

module.exports = { RUN_AFTER_ET, CLOSE, ML, NFL_ML, BLEND, SPORTS, FILTERS, TOP_N_DISCORD, MAX_TOP_PICKS, RATE, NFL_RATE, MARKETS, FALLBACK };
