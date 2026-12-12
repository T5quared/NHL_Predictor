// v8.3 starting-goalie choice. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const { goalieStatsFrom, startersFromBoxscore, sameGoalieName } = require('../src/nhl');
const { parseDailyFaceoff, chooseStarter, goalieMark } = require('../src/goalies');
const { buildMessage, goalieRecord } = require('../src/run');

const row = (id, name, team, gs, sv) => ({ playerId: id, goalieFullName: name, teamAbbrevs: team, gamesStarted: gs, savePct: sv });
const stats = goalieStatsFrom(
  [row(1, 'Linus Ullmark', 'OTT', 20, 0.945), row(2, 'Leevi Merilainen', 'OTT', 8, 0.890), row(3, 'Jake Oettinger', 'DAL', 25, 0.910),
   row(4, 'Casey DeSmith', 'DAL', 6, 0.900)],
  [row(1, 'Linus Ullmark', 'OTT', 40, 0.910), row(9, 'Callup Kid', 'OTT', 12, 0.880)],
);
const ottRoster = [{ id: 1, name: 'Linus Ullmark' }, { id: 2, name: 'Leevi Merilainen' }];

test('Daily Faceoff page is read from its embedded data', () => {
  const data = { props: { pageProps: { data: [
    { homeTeamAbbreviation: 'TB', awayTeamAbbreviation: 'OTT', homeTeamName: 'Tampa Bay Lightning', awayTeamName: 'Ottawa Senators',
      homeGoalieName: 'Andrei Vasilevskiy', homeNewsStrengthName: 'Confirmed', awayGoalieName: 'Leevi Merilainen', awayNewsStrengthName: 'Likely' },
  ] } } };
  const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`;
  const r = parseDailyFaceoff(html);
  assert.deepStrictEqual(r.TBL, { name: 'Andrei Vasilevskiy', status: 'Confirmed' });
  assert.deepStrictEqual(r.OTT, { name: 'Leevi Merilainen', status: 'Likely' });
  assert.throws(() => parseDailyFaceoff('<html>nothing</html>'));
});

test('report goalie is used, with his own save %', () => {
  const g = chooseStarter('OTT', { stats, rosterGoalies: ottRoster, report: { name: 'Leevi Merilainen', status: 'Confirmed' } });
  assert.strictEqual(g.name, 'Leevi Merilainen');
  assert.strictEqual(g.source, 'report');
  assert.ok(g.savePct < 0.9, 'backup save %, not the starter\'s');
  assert.strictEqual(goalieMark(g), '✅');
});

test('injured goalie is never used, even if a report names him', () => {
  const injured = [{ name: 'Linus Ullmark', pos: 'G', status: 'Injured Reserve' }];
  assert.strictEqual(chooseStarter('OTT', { stats, rosterGoalies: ottRoster, injured }).name, 'Leevi Merilainen');
  assert.strictEqual(chooseStarter('OTT', { stats, rosterGoalies: ottRoster, injured, report: { name: 'Linus Ullmark', status: 'Likely' } }).name, 'Leevi Merilainen');
  assert.strictEqual(chooseStarter('OTT', { stats, rosterGoalies: ottRoster, injured: [{ name: 'Linus Ullmark', pos: 'G', status: 'Day-To-Day' }] }).name, 'Linus Ullmark', 'day-to-day still plays');
});

test('no report: most starts, but rest last night\'s starter on a back-to-back', () => {
  assert.strictEqual(chooseStarter('DAL', { stats }).source, 'most starts');
  assert.strictEqual(chooseStarter('DAL', { stats }).name, 'Jake Oettinger');
  const b2b = chooseStarter('DAL', { stats, lastNight: { id: 3, name: 'Jake Oettinger' } });
  assert.strictEqual(b2b.name, 'Casey DeSmith');
  assert.strictEqual(b2b.source, 'back-to-back');
  assert.strictEqual(chooseStarter('DAL', { stats, lastNight: { id: 4, name: 'Casey DeSmith' } }).name, 'Jake Oettinger', 'backup played last night');
});

test('call-up with no games this season gets last season\'s numbers', () => {
  const g = chooseStarter('OTT', { stats, rosterGoalies: [...ottRoster, { id: 9, name: 'Callup Kid' }], report: { name: 'Callup Kid', status: 'Confirmed' } });
  assert.strictEqual(g.name, 'Callup Kid');
  assert.strictEqual(g.savePct, 0.880);
  const unknown = chooseStarter('OTT', { stats, rosterGoalies: ottRoster, report: { name: 'Totally New', status: 'Confirmed' } });
  assert.strictEqual(unknown.savePct, 0.901, 'league average when we know nothing');
});

test('actual starters come from the boxscore', () => {
  const box = { playerByGameStats: {
    awayTeam: { goalies: [{ playerId: 1, name: { default: 'L. Ullmark' }, starter: false }, { playerId: 2, name: { default: 'L. Merilainen' }, starter: true }] },
    homeTeam: { goalies: [{ playerId: 3, name: { default: 'J. Oettinger' }, starter: true }] } } };
  const s = startersFromBoxscore(box);
  assert.strictEqual(s.away.id, 2);
  assert.ok(sameGoalieName('Leevi Merilainen', s.away.name), 'boxscore short name matches full name');
  assert.ok(!sameGoalieName('Linus Ullmark', s.away.name));
  assert.deepStrictEqual(startersFromBoxscore({}), { away: null, home: null });
});

test('Discord shows goalies and the goalie-call record', () => {
  const picks = [{ away: 'OTT', home: 'DAL', pick: 'DAL', pct: 60, confidence: 'MEDIUM CONFIDENCE', time: '8:00 PM',
    goalieAway: { name: 'Leevi Merilainen', source: 'report', status: 'Confirmed' }, goalieHome: { name: 'Jake Oettinger', source: 'most starts' } }];
  const msg = buildMessage('2026-12-12', picks, { byTeam: {}, warning: null }, [], []).split('\n');
  assert.strictEqual(msg[2], '-# 🥅 OTT Merilainen ✅ · DAL Oettinger ❔  (✅ confirmed ☑️ likely ❔ projected)');
  const tracker = [{ saved: true, auto: true, hit: true, goalieOkAway: true, goalieOkHome: false }];
  assert.deepStrictEqual(goalieRecord(tracker), { ok: 1, n: 2 });
  const upd = buildMessage('2026-12-12', [], { byTeam: {} }, [], tracker,
    [{ away: 'OTT', home: 'DAL', changes: ['OTT Ullmark in for Merilainen'], pick: 'OTT', pct: 52, oldPick: 'DAL', oldPct: 60 }]);
  assert.strictEqual(upd, '🔄 **Goalie change** OTT @ DAL: OTT Ullmark in for Merilainen → **OTT** 52% (was DAL 60%)');
});
