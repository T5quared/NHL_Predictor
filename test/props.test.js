// Props maths and odds parsing. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const sc = require('../src/props/scoring');
const { parseProps, teamAbbrev } = require('../src/props/sgo');
const { playerRate } = require('../src/props/rate');
const { buildMatcher } = require('../src/props/nhlPlayers');

const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test('odds conversions', () => {
  near(sc.americanToProb(-174), 0.635, 1e-3);
  near(sc.americanToProb(150), 0.4);
  assert.equal(sc.probToAmerican(0.7), -233);
  near(sc.devig(-110, -110), 0.5);
});

test('poisson side probabilities add to 1 on half lines', () => {
  for (const l of [0.5, 1.5, 2.5]) near(sc.poissonSideProb(1.3, l, 'over') + sc.poissonSideProb(1.3, l, 'under'), 1, 1e-9);
  near(sc.poissonSideProb(1, 0.5, 'over'), 1 - Math.exp(-1), 1e-9);
});

test('hit windows: newest first, pushes skipped', () => {
  const v = [1, 0, 2, 1, 1, 0, 3];
  const r = sc.hitRates(v, 0.5, 'over');
  assert.deepEqual([r.l5.hits, r.l5.n], [4, 5]);
  assert.deepEqual([r.season.hits, r.season.n], [5, 7]);
  const push = sc.hitWindow([2, 2, 3], 2, 'over', null);
  assert.deepEqual([push.hits, push.n], [1, 1]);
});

test('small samples are pulled toward the market price', () => {
  const tiny = sc.hitRates([1], 0.5, 'over');               // 1/1 = 100%
  const b = sc.blendedHitRate(tiny, 0.55);
  assert.equal(b.raw, 1);
  near(b.shrunk, (1 * 1 + 0.55 * 8) / 9);                    // ~60%, not 100%
});

test('worked example: consistent badge, but its 8%+ edge is no longer a top pick', () => {
  // Hughes-style: 9/10 L10, 19/22 season, -174 (≈61% no-vig)
  const log = [1,1,1,1,1,1,1,1,0,1, 1,1,0,1,1,1,1,1,1,0, 1,1];
  const rates = sc.hitRates(log, 0.5, 'over');
  const s = sc.scoreProp({ modelProb: 0.68, rates, implied: 0.61, bookOdds: -174, gamesPlayed: log.length });
  assert.deepEqual(s.failed, ['too-good']);                 // the only reason (NHL maxEdge, Review 2)
  assert.ok(s.consistent);
  assert.ok(s.edge > 0.08 && s.edge < 0.16, 'edge ' + s.edge);
});

test('filters reject short samples and long prices', () => {
  const rates = sc.hitRates([1, 1, 1], 0.5, 'over');
  const s = sc.scoreProp({ modelProb: 0.9, rates, implied: 0.75, bookOdds: -300, gamesPlayed: 3 });
  assert.ok(!s.topPick);
  assert.ok(s.failed.includes('games') && s.failed.includes('odds'));
});

test('player rate blends season, last season and L10', () => {
  const log = Array.from({ length: 10 }, () => ({ points: 1 }));
  const r = playerRate({ log, stat: 'points', pos: 'F', prior: { gp: 82, points: 41 } });
  // base = (10 + 10*0.5)/20 = 0.75, recent = 1 → 0.7*0.75 + 0.3*1 = 0.825
  near(r, 0.825);
});

test('SportsGameOdds events parse into props, with team aliases and devig', () => {
  const games = [{ awayTeam: { abbrev: 'LAK', commonName: { default: 'Kings' } }, homeTeam: { abbrev: 'BOS', commonName: { default: 'Bruins' } } }];
  const ev = {
    eventID: 'E1', status: { startsAt: '2026-11-19T00:00:00Z' },
    teams: { home: { teamID: 'BOSTON_BRUINS_NHL', names: { short: 'BOS', long: 'Boston Bruins' } },
             away: { teamID: 'LOS_ANGELES_KINGS_NHL', names: { short: 'LA', long: 'Los Angeles Kings' } } },
    players: { KEVIN_FIALA_1_NHL: { playerID: 'KEVIN_FIALA_1_NHL', teamID: 'LOS_ANGELES_KINGS_NHL', name: 'Kevin Fiala' } },
    odds: {
      'shots_onGoal-KEVIN_FIALA_1_NHL-game-ou-under': { oddID: 'shots_onGoal-KEVIN_FIALA_1_NHL-game-ou-under', statID: 'shots_onGoal', statEntityID: 'KEVIN_FIALA_1_NHL', playerID: 'KEVIN_FIALA_1_NHL', periodID: 'game', betTypeID: 'ou', sideID: 'under', bookOdds: '-125', bookOverUnder: '2.5', fairOddsAvailable: false, byBookmaker: { a: {}, b: {} } },
      'shots_onGoal-KEVIN_FIALA_1_NHL-game-ou-over':  { oddID: 'shots_onGoal-KEVIN_FIALA_1_NHL-game-ou-over',  statID: 'shots_onGoal', statEntityID: 'KEVIN_FIALA_1_NHL', playerID: 'KEVIN_FIALA_1_NHL', periodID: 'game', betTypeID: 'ou', sideID: 'over',  bookOdds: '-105', bookOverUnder: '2.5', fairOddsAvailable: false, byBookmaker: { a: {}, c: {} } },
      'points-KEVIN_FIALA_1_NHL-game-ou-over': { oddID: 'points-KEVIN_FIALA_1_NHL-game-ou-over', statID: 'points', statEntityID: 'KEVIN_FIALA_1_NHL', playerID: 'KEVIN_FIALA_1_NHL', periodID: 'game', betTypeID: 'ou', sideID: 'over', bookOdds: '-155', bookOverUnder: '5.5', byBookmaker: { a: { available: false } } },
      'points-home-game-ml-home': { oddID: 'points-home-game-ml-home', statID: 'points', statEntityID: 'home', periodID: 'game', betTypeID: 'ml', sideID: 'home', bookOdds: '-150' },
    },
  };
  assert.equal(teamAbbrev(ev.teams.away, games), 'LAK');
  const rows = parseProps([ev], 'NHL', t => teamAbbrev(t, games), 0);
  assert.equal(rows.length, 2);                              // stale line with no open book is dropped
  const u = rows.find(r => r.side === 'under');
  assert.equal(u.team, 'LAK'); assert.equal(u.opp, 'BOS'); assert.equal(u.market, 'shots'); assert.equal(u.line, 2.5);
  near(u.implied + rows.find(r => r.side === 'over').implied, 1, 1e-9);
  assert.equal(u.books, 2);
});

test('player name matching handles accents and initials', () => {
  const m = buildMatcher([
    { id: 1, name: 'Tim Stützle', team: 'OTT' }, { id: 2, name: 'J.T. Miller', team: 'NYR' }, { id: 3, name: 'Sebastian Aho', team: 'CAR' }, { id: 4, name: 'Sebastian Aho', team: 'NYI' },
  ]);
  assert.equal(m('Tim Stutzle', 'OTT').id, 1);
  assert.equal(m('JT Miller', 'NYR').id, 2);
  assert.equal(m('Sebastian Aho', 'NYI').id, 4);
});

// ── NFL ──────────────────────────────────────────────────────────────
const nfl = require('../src/props/nfl');
const { logPicks } = require('../src/props/run-props');

test('NFL: csv parser handles quotes and old/new column names', () => {
  const rows = nfl.normalizeStats(nfl.parseCsv('player_id,player_display_name,position_group,recent_team,opponent_team,season,week,season_type,receiving_yards,receptions,rushing_tds,receiving_tds\n'
    + '00-1,"Ja\'Marr Chase, Jr.",WR,CIN,BAL,2026,3,REG,112,9,0,2\r\n'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Ja'Marr Chase, Jr."); assert.equal(rows[0].team, 'CIN'); assert.equal(rows[0].td, 2); assert.equal(rows[0].receptions, 9);
});

test('NFL: yardage model centres on the shrunk average and respects the line', () => {
  const values = [80, 95, 70, 110, 60, 90, 85, 75];
  const over = nfl.playerModel({ values, priorValues: Array(12).fill(80), stat: 'receiving_yards', pos: 'WR', factor: 1, dist: 'normal', line: 64.5, side: 'over' });
  assert.ok(over.mean > 78 && over.mean < 90, 'mean ' + over.mean);
  assert.ok(over.prob > 0.7 && over.prob < 0.95, 'prob ' + over.prob);
  const under = nfl.playerModel({ values, priorValues: Array(12).fill(80), stat: 'receiving_yards', pos: 'WR', factor: 1, dist: 'normal', line: 64.5, side: 'under' });
  near(over.prob + under.prob, 1, 1e-9);
  const td = nfl.playerModel({ values: [1, 0, 0, 1, 0, 0], priorValues: [], stat: 'td', pos: 'RB', factor: 1, dist: 'poisson', line: 0.5, side: 'over' });
  assert.ok(td.prob > 0.25 && td.prob < 0.45, 'td ' + td.prob);
});

test('NFL: anytime TD yes/no parses as over/under 0.5 and devigs', () => {
  const ev = { eventID: 'N1', status: { startsAt: '2026-11-22T18:00:00Z' },
    teams: { home: { teamID: 'KC', names: { short: 'KC' } }, away: { teamID: 'LAR', names: { short: 'LAR' } } },
    players: { P: { playerID: 'P', teamID: 'KC', name: 'Isiah Pacheco' } },
    odds: {
      'touchdowns-P-game-yn-yes': { oddID: 'touchdowns-P-game-yn-yes', statID: 'touchdowns', playerID: 'P', periodID: 'game', betTypeID: 'yn', sideID: 'yes', bookOdds: '+110', byBookmaker: { a: {}, b: {} } },
      'touchdowns-P-game-yn-no':  { oddID: 'touchdowns-P-game-yn-no',  statID: 'touchdowns', playerID: 'P', periodID: 'game', betTypeID: 'yn', sideID: 'no',  bookOdds: '-150', byBookmaker: { a: {} } },
    } };
  const resolve = nfl.teamResolver([], new Set(['KC', 'LA']));
  const rows = parseProps([ev], 'NFL', resolve, 0);
  const yes = rows.find(r => r.side === 'over');
  assert.equal(rows.length, 2); assert.equal(yes.market, 'anytime_td'); assert.equal(yes.line, 0.5); assert.equal(yes.opp, 'LA');
  near(yes.implied + rows.find(r => r.side === 'under').implied, 1, 1e-9);
});

test('NFL: the last run before kickoff replaces earlier ungraded picks', () => {
  const now = Date.parse('2026-11-21T18:00:00Z');
  const mk = (id, line) => ({ eventId: 'E', startsAt: '2026-11-22T18:00:00Z', playerId: id, market: 'receiving_yards', stat: 'receiving_yards', line, side: 'over', topPick: true, rates: {} });
  let t = [{ sport: 'NFL', eventId: 'E', playerId: 'old', result: null }, { sport: 'NFL', eventId: 'E', playerId: 'done', result: 'hit' }];
  t = logPicks(t, { sport: 'NFL', mode: 'odds', props: [mk('a', 60.5), mk('b', 45.5)] }, '2026-11-21', now);
  assert.deepEqual(t.map(x => x.playerId).sort(), ['a', 'b', 'done']);
  const far = logPicks([], { sport: 'NFL', mode: 'odds', props: [{ ...mk('c', 50.5), startsAt: '2026-11-27T18:00:00Z' }] }, '2026-11-21', now);
  assert.equal(far.length, 0, 'games more than 48h out are not logged yet');
});

test('NFL: grading finds the week row, voids inactive players', () => {
  const stats = [{ id: 'a', season: 2026, week: 12, receiving_yards: 71 }, { id: 'z', season: 2026, week: 12, receiving_yards: 5 }];
  const t = [
    { sport: 'NFL', playerId: 'a', season: 2026, week: 12, stat: 'receiving_yards', line: 60.5, side: 'over', startsAt: '2026-11-22T18:00:00Z', result: null },
    { sport: 'NFL', playerId: 'b', season: 2026, week: 12, stat: 'receiving_yards', line: 40.5, side: 'over', startsAt: '2026-11-22T18:00:00Z', result: null },
  ];
  nfl.grade(t, stats, Date.parse('2026-11-25T12:00:00Z'));
  assert.equal(t[0].result, 'hit'); assert.equal(t[0].actual, 71); assert.equal(t[1].result, 'void');
});

test('guards: huge edges and lines far from history are never top picks', () => {
  const rates = sc.hitRates([0, 0, 1, 0, 0, 0, 1, 0], 1.5, 'under', 'NFL');
  const s = sc.scoreProp({ modelProb: 0.97, rates, implied: 0.55, bookOdds: -130, gamesPlayed: 8, books: 5, sport: 'NFL', projection: 0.3, line: 1.5 });
  assert.ok(!s.topPick); assert.ok(s.failed.includes('too-good'));
  const r = sc.scoreProp({ modelProb: 0.62, rates: sc.hitRates([30, 20, 25, 35, 40], 23.5, 'under', 'NFL'), implied: 0.55, bookOdds: -120, gamesPlayed: 5, books: 4, sport: 'NFL', projection: 9, line: 23.5 });
  assert.ok(r.failed.includes('role'));
});

test('games that have started are dropped (no live-odds props)', () => {
  const ev = { eventID: 'L', status: { startsAt: '2026-11-19T00:30:00Z', started: true },
    teams: { home: { teamID: 'H', names: { short: 'BOS' } }, away: { teamID: 'A', names: { short: 'LAK' } } }, players: {}, odds: {} };
  const games = [{ awayTeam: { abbrev: 'LAK' }, homeTeam: { abbrev: 'BOS' } }];
  const resolve = t => teamAbbrev(t, games);
  // started flag, or start time already passed
  assert.equal(parseProps([ev], 'NHL', resolve, 0).length, 0);
  const ev2 = { ...ev, status: { startsAt: '2026-11-19T00:30:00Z' } };
  const p = { ...ev2, players: { X: { playerID: 'X', teamID: 'H', name: 'X Y' } }, odds: { 'shots_onGoal-X-game-ou-over': { oddID: 'shots_onGoal-X-game-ou-over', statID: 'shots_onGoal', playerID: 'X', periodID: 'game', betTypeID: 'ou', sideID: 'over', bookOdds: '-110', bookOverUnder: '2.5', byBookmaker: { a: {}, b: {} } } } };
  assert.equal(parseProps([p], 'NHL', resolve, Date.parse('2026-11-19T00:00:00Z')).length, 1);
  assert.equal(parseProps([p], 'NHL', resolve, Date.parse('2026-11-19T00:34:00Z')).length, 0);
});

// ── NHL moneyline ────────────────────────────────────────────────────
const ml = require('../src/props/moneyline');
const mlEvent = (homeOdds, awayOdds, extra = {}) => ({
  eventID: 'G1', status: { startsAt: '2026-11-24T00:00:00Z' },
  teams: { home: { teamID: 'BOS_T', names: { short: 'BOS' } }, away: { teamID: 'LA_T', names: { short: 'LA' } } },
  odds: {
    'points-home-game-ml-home': { oddID: 'points-home-game-ml-home', statID: 'points', statEntityID: 'home', periodID: 'game', betTypeID: 'ml', sideID: 'home', bookOdds: homeOdds, byBookmaker: { a: {}, b: {}, c: {} }, ...extra },
    'points-away-game-ml-away': { oddID: 'points-away-game-ml-away', statID: 'points', statEntityID: 'away', periodID: 'game', betTypeID: 'ml', sideID: 'away', bookOdds: awayOdds, byBookmaker: { a: {}, b: {}, c: {} }, ...extra },
  } });
const mlGames = [{ awayTeam: { abbrev: 'LAK' }, homeTeam: { abbrev: 'BOS' } }];

test('moneyline: no-vig price and value side; underdogs are paused as value picks', () => {
  const lines = ml.parseMoneylines([mlEvent('-150', '+130')], mlGames, 0);
  assert.equal(lines.length, 1);
  near(lines[0].pHome, sc.devig(-150, 130));
  // Model likes BOS to win (53%) but the market has BOS at ~58% → the edge is on the LAK underdog
  const lastRun = { date: '2026-11-23', games: [{ gameId: 7, away: 'LAK', home: 'BOS', pick: 'BOS', winPctHome: 0.53, winPctAway: 0.47, confidence: 'LOW CONFIDENCE' }] };
  const sec = ml.build({ events: [mlEvent('-150', '+130')], games: mlGames, lastRun, today: '2026-11-23', now: 0 });
  assert.equal(sec.props.length, 2);
  const lak = sec.props.find(p => p.team === 'LAK'), bos = sec.props.find(p => p.team === 'BOS');
  assert.ok(lak.edge > 0.03 && !lak.modelPick, 'LAK has the edge');
  assert.ok(!lak.topPick && lak.failed.includes('underdog'), 'underdogs are not value picks (ML.ALLOW_UNDERDOGS false)');
  assert.ok(!bos.topPick && bos.modelPick && bos.confidence === 'LOW CONFIDENCE');
  near(lak.edge + bos.edge, 0, 1e-9);
  // A favourite with the edge is still a value pick
  const fav = ml.build({ events: [mlEvent('-150', '+130')], games: mlGames, lastRun: { ...lastRun, games: [{ ...lastRun.games[0], winPctHome: 0.66, winPctAway: 0.34 }] }, today: '2026-11-23', now: 0 });
  assert.ok(fav.props.find(p => p.team === 'BOS').topPick);
});

test('moneyline: waits for today’s game picks, skips started games', () => {
  const stale = ml.build({ events: [mlEvent('-150', '+130')], games: mlGames, lastRun: { date: '2026-11-22', games: [] }, today: '2026-11-23', now: 0 });
  assert.equal(stale.props.length, 0); assert.ok(/Waiting/.test(stale.warning));
  assert.equal(ml.parseMoneylines([mlEvent('-150', '+130')], mlGames, Date.parse('2026-11-24T00:05:00Z')).length, 0);
});

// ── Run timing + pre-game line check ────────────────────────────────
const closing = require('../src/props/closing');

test('run timing: overnight runs are too early, afternoon runs are not (Eastern, DST-aware)', () => {
  assert.equal(closing.etMinutes(Date.parse('2026-12-12T07:45:00Z')), 2 * 60 + 45);   // 2:45 AM EST
  assert.ok(closing.tooEarly('NHL', Date.parse('2026-12-12T07:45:00Z')));
  assert.ok(closing.tooEarly('NHL', Date.parse('2026-12-12T15:59:00Z')));            // 10:59 AM
  assert.ok(!closing.tooEarly('NHL', Date.parse('2026-12-12T18:07:00Z')));           // 1:07 PM
  assert.ok(!closing.tooEarly('NHL', Date.parse('2026-10-15T15:30:00Z')));           // 11:30 AM EDT
  assert.ok(!closing.tooEarly('NFL', Date.parse('2026-12-13T12:07:00Z')));           // Sunday 7:07 AM
  assert.ok(!closing.tooEarly('NHL_ML', 0));
});

test('line check: limited per day and spaced out', () => {
  const state = {}, t0 = Date.parse('2026-12-12T22:00:00Z');
  assert.ok(closing.closeDue(state, 'NHL', '2026-12-12', t0));
  closing.markClose(state, 'NHL', '2026-12-12', t0);
  assert.ok(!closing.closeDue(state, 'NHL', '2026-12-12', t0 + 30 * 60e3), 'too soon');
  assert.ok(closing.closeDue(state, 'NHL', '2026-12-12', t0 + 100 * 60e3));
  closing.markClose(state, 'NHL', '2026-12-12', t0 + 100 * 60e3);
  assert.ok(!closing.closeDue(state, 'NHL', '2026-12-12', t0 + 300 * 60e3), 'max per day');
  assert.ok(closing.closeDue(state, 'NHL', '2026-12-13', t0 + 1440 * 60e3), 'new day');
});

test('line check: only pending picks starting soon; prices saved on the same line, else the nearest', () => {
  const now = Date.parse('2026-12-12T22:00:00Z');
  const pick = (extra) => ({ sport: 'NHL', eventId: 'E1', playerName: 'A B', market: 'shots', side: 'over', line: 2.5, result: null, startsAt: '2026-12-13T00:00:00Z', ...extra });
  const tracker = [pick(), pick({ result: 'hit' }), pick({ startsAt: '2026-12-13T05:00:00Z' }), pick({ startsAt: '2026-12-12T21:00:00Z' }), pick({ playerName: 'C D' })];
  const soon = closing.pendingSoon(tracker, 'NHL', now);
  assert.equal(soon.length, 2);
  const rows = [
    { eventId: 'E1', playerName: 'A B', market: 'shots', side: 'over', line: 2.5, bookOdds: -140, implied: 0.571234 },
    { eventId: 'E1', playerName: 'A B', market: 'shots', side: 'under', line: 2.5, bookOdds: 110, implied: 0.43 },
    { eventId: 'E1', playerName: 'C D', market: 'shots', side: 'over', line: 3.5, bookOdds: 105, implied: 0.48 },
    { eventId: 'E1', playerName: 'C D', market: 'shots', side: 'over', line: 1.5, bookOdds: -300, implied: 0.74 },
  ];
  assert.equal(closing.applyPropCloses(soon, rows, now), 2);
  assert.equal(soon[0].closeOdds, -140); assert.equal(soon[0].closeImplied, 0.5712); assert.equal(soon[0].closeLine, 2.5);
  assert.ok([1.5, 3.5].includes(soon[1].closeLine), 'line moved: nearest line kept');
  assert.equal(tracker[1].closeOdds, undefined, 'graded picks untouched');
});

test('line check: moneyline picks get the closing price of their side', () => {
  const lines = [{ eventId: 'G1', home: 'BOS', away: 'LAK', homeOdds: -160, awayOdds: 140, pHome: 0.6 }];
  const picks = [{ eventId: 'G1', team: 'LAK' }, { eventId: 'X', team: 'BOS' }, { eventId: 'Y', team: 'TOR' }];
  assert.equal(closing.applyMlCloses(picks, lines, 0), 2);
  assert.equal(picks[0].closeOdds, 140); assert.equal(picks[0].closeImplied, 0.4);
  assert.equal(picks[1].closeOdds, -160);
  assert.equal(picks[2].closeOdds, undefined);
});

// ── NFL moneyline ────────────────────────────────────────────────────
const nml = require('../src/props/nflMoneyline');
const { quickResolve } = require('../src/props/nfl');
const nflEvent = (homeOdds, awayOdds) => ({ ...mlEvent(homeOdds, awayOdds), eventID: 'N1', status: { startsAt: '2026-12-20T18:00:00Z' },
  teams: { home: { teamID: 'CAR_T', names: { short: 'CAR' } }, away: { teamID: 'CIN_T', names: { short: 'CIN' } } } });
const predCsv = 'season,week,game_date,home_team,away_team,predicted_home_win_prob,predicted_away_win_prob,predicted_margin,home_qb,away_qb,updated\n'
  + '2026,15,2026-12-20,CAR,CIN,0.4245,0.5755,-2.53,Bryce Young,Joe Burrow,0\n';

test('NFL moneyline: model win % from the NFL repo vs the no-vig price', () => {
  const preds = nml.parsePredictions(predCsv);
  assert.equal(preds.length, 1); near(preds[0].pAway, 0.5755);
  const now = Date.parse('2026-12-20T15:00:00Z');
  // Market has CIN ~52% (-115/-105 style) → CIN favourite with ~+5% edge, a value side
  const sec = nml.build({ events: [nflEvent('-105', '-115')], resolve: quickResolve, predictions: preds, logos: { CIN: 'x.png' }, now });
  assert.equal(sec.games, 1); assert.equal(sec.props.length, 2); assert.equal(sec.warning, null);
  const cin = sec.props.find(p => p.team === 'CIN'), car = sec.props.find(p => p.team === 'CAR');
  assert.ok(cin.topPick && cin.modelPick && cin.edge > 0.03, 'CIN is a value side');
  assert.equal(cin.season, 2026); assert.equal(cin.week, 15); assert.equal(cin.gameDate, '2026-12-20');
  assert.equal(cin.note, 'Joe Burrow vs Bryce Young'); assert.equal(cin.logo, 'x.png');
  assert.ok(!car.topPick); near(cin.edge + car.edge, 0, 1e-9);
  // Underdogs with an edge are not value picks (NFL_ML.ALLOW_UNDERDOGS false)
  const dog = nml.build({ events: [nflEvent('-150', '+130')], resolve: quickResolve, predictions: preds, now });
  assert.ok(dog.props.find(p => p.team === 'CIN').failed.includes('underdog'));
});

test('NFL moneyline: warns when the model has no picks or no token; games on another date are not matched', () => {
  const now = Date.parse('2026-12-20T15:00:00Z');
  const noTok = nml.build({ events: [nflEvent('-105', '-115')], resolve: quickResolve, predictions: null, error: 'needs the NFL_PREDICTIONS_TOKEN secret', now });
  assert.equal(noTok.props.length, 0); assert.ok(/NFL_PREDICTIONS_TOKEN/.test(noTok.warning));
  const other = nml.parsePredictions(predCsv.replace('2026-12-20,CAR', '2026-10-04,CAR'));
  const sec = nml.build({ events: [nflEvent('-105', '-115')], resolve: quickResolve, predictions: other, now });
  assert.equal(sec.games, 0); assert.ok(/hasn’t picked/.test(sec.warning));
});

test('NFL moneyline: graded from final scores; ties push; missing games void after 10 days', () => {
  const t = [
    { sport: 'NFL_ML', team: 'CIN', season: 2026, week: 15, startsAt: '2026-12-20T18:00:00Z', result: null },
    { sport: 'NFL_ML', team: 'CAR', season: 2026, week: 15, startsAt: '2026-12-20T18:00:00Z', result: null },
    { sport: 'NFL_ML', team: 'KC', season: 2026, week: 15, startsAt: '2026-12-20T18:00:00Z', result: null },
    { sport: 'NFL_ML', team: 'DAL', season: 2026, week: 14, startsAt: '2026-12-01T18:00:00Z', result: null },
  ];
  const sched = [
    { season: '2026', week: '15', home_team: 'CAR', away_team: 'CIN', home_score: '17', away_score: '24' },
    { season: '2026', week: '15', home_team: 'KC', away_team: 'NE', home_score: '20', away_score: '20' },
  ];
  assert.equal(nml.grade(t, sched, Date.parse('2026-12-21T12:00:00Z')), 4);
  assert.deepEqual(t.map(p => p.result), ['hit', 'miss', 'push', 'void']);
  assert.equal(t[0].actual, '24-17');
});

test('NFL moneyline: Discord lists value sides for games within 30h', () => {
  const { buildMessage } = require('../src/props/run-props');
  const now = Date.parse('2026-12-20T15:00:00Z');
  const p = { team: 'CIN', opp: 'CAR', home: false, bookOdds: -115, modelProb: 0.5755, implied: 0.52, edge: 0.0555, modelPick: true, topPick: true, startsAt: '2026-12-20T18:00:00Z' };
  const later = { ...p, team: 'KC', startsAt: '2026-12-25T18:00:00Z' };
  const msg = buildMessage('2026-12-20', { NFL: { sport: 'NFL', props: [], record: { n: 0 } }, NFL_ML: { props: [p, later], record: { hits: 3, n: 5 } } }, now);
  assert.ok(msg.startsWith('💰 **NFL Moneyline value** (1)'), msg);
  assert.ok(/CIN\*\* -115 @ CAR/.test(msg) && !/KC/.test(msg));
  assert.ok(/NFL moneyline record: 3\/5/.test(msg));
});

// ── Review 2 (Dec 21 2026) ───────────────────────────────────────────
test('NHL edge cap is 8%; NFL keeps the general cap', () => {
  const flat = { l5: { pct: null }, l10: { pct: null }, l25: { pct: null }, l3: { pct: null }, season: { pct: null, n: 0 } };
  const pick = (sport, modelProb) => sc.scoreProp({ modelProb, rates: flat, implied: 0.55, bookOdds: -130, gamesPlayed: 30, books: 5, sport, projection: 3, line: 2.5 });
  // no hit-rate data: final = 60% model + 40% price, so model .65 = +6% and .70 = +9%
  assert.ok(pick('NHL', 0.65).topPick);
  assert.deepEqual(pick('NHL', 0.70).failed, ['too-good']);
  assert.ok(pick('NFL', 0.70).topPick);
});

test('NFL rushing and passing yards are scored but never top picks', () => {
  const rates = sc.hitRates([60, 70, 20, 65, 30, 75], 50.5, 'over', 'NFL');
  const s = market => sc.scoreProp({ modelProb: 0.66, rates, implied: 0.52, bookOdds: -112, gamesPlayed: 6, books: 5, sport: 'NFL', projection: 58, line: 50.5, market });
  assert.ok(s('receiving_yards').topPick);
  for (const m of ['rushing_yards', 'passing_yards']) assert.deepEqual(s(m).failed, ['market-off']);
});

test("NHL: feed 'points' is goals, 'goals+assists' is points", () => {
  const odd = (statID, bookOdds) => ({ oddID: `${statID}-X-game-ou-over`, statID, playerID: 'X', periodID: 'game', betTypeID: 'ou', sideID: 'over', bookOdds, bookOverUnder: '0.5', byBookmaker: { a: {} } });
  const ev = { eventID: 'G', status: { startsAt: '2026-12-22T00:00:00Z' }, teams: { home: { teamID: 'H' }, away: { teamID: 'A' } },
    players: { X: { playerID: 'X', teamID: 'H', name: 'X Y' } }, odds: { a: odd('points', '+120'), b: odd('goals+assists', '-300') } };
  const rows = parseProps([ev], 'NHL', t => t.teamID, 0);
  assert.equal(rows.find(r => r.market === 'goals').bookOdds, 120);
  assert.equal(rows.find(r => r.market === 'points').bookOdds, -300);
  assert.equal(rows.find(r => r.market === 'points').stat, 'points');
});
