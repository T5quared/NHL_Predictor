// NHL stats API query shape + club-stats backup (no network: fetch is mocked).
const test = require('node:test');
const assert = require('node:assert');
const nhl = require('../src/nhl');

test('stats API query uses the shape NHL.com sends', () => {
  const u = new URL(nhl.statsUrl('goalie', '20262027', { sort: 'gamesStarted' }));
  assert.strictEqual(u.searchParams.get('cayenneExp'), 'gameTypeId=2 and seasonId<=20262027 and seasonId>=20262027');
  assert.deepStrictEqual(JSON.parse(u.searchParams.get('sort')),
    [{ property: 'gamesStarted', direction: 'DESC' }, { property: 'playerId', direction: 'ASC' }]);
  assert.strictEqual(u.searchParams.get('limit'), '100');
  const t = new URL(nhl.statsUrl('team', '20262027', { sort: 'teamId' }));
  assert.deepStrictEqual(JSON.parse(t.searchParams.get('sort')), [{ property: 'teamId', direction: 'DESC' }]);
});

test('goalie stats fall back to club stats when the stats API refuses', async () => {
  const real = global.fetch, warn = console.warn;
  console.warn = () => {};
  const json = body => ({ ok: true, status: 200, json: async () => body });
  global.fetch = async url => {
    url = String(url);
    if (url.includes('api.nhle.com/stats')) return { ok: false, status: 400, json: async () => ({}) };
    if (url.endsWith('/standings/now')) return json({ standings: [{ teamAbbrev: { default: 'BOS' } }, { teamAbbrev: { default: 'TOR' } }] });
    const team = url.match(/club-stats\/(\w+)\//)[1];
    return json({ skaters: [], goalies: [
      { playerId: team === 'BOS' ? 1 : 3, firstName: { default: 'Ann' }, lastName: { default: team + 'starter' }, gamesStarted: 20, gamesPlayed: 21, savePercentage: 0.915, shotsAgainst: 600 },
      { playerId: team === 'BOS' ? 2 : 4, firstName: { default: 'Bo' }, lastName: { default: team + 'backup' }, gamesStarted: 8, gamesPlayed: 9, savePercentage: 0.9, shotsAgainst: 240 },
    ] });
  };
  try {
    const s = await nhl.fetchGoalieStats('20262027', '20252026');
    assert.strictEqual(s.leaders.BOS.name, 'Ann BOSstarter');
    assert.strictEqual(s.byTeam.TOR.length, 2);
    assert.strictEqual(s.byId[3].rawSavePct, 0.915);
  } finally { global.fetch = real; console.warn = warn; }
});
