// Run timing and the pre-game line check (Review 1, Dec 12 2026).
//  - tooEarly: a run before RUN_AFTER_ET may not make the day's picks (overnight lines are opening lines).
//  - closing check: later runs re-read the price of logged picks shortly before their games start.
const nhl = require('../nhl');
const sgo = require('./sgo');
const moneyline = require('./moneyline');
const { quickResolve } = require('./nfl');
const { RUN_AFTER_ET, CLOSE } = require('./config');

// Minutes after midnight, Eastern time
function etMinutes(now) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: nhl.TZ, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(now));
  const get = t => Number(parts.find(p => p.type === t)?.value || 0);
  return get('hour') * 60 + get('minute');
}
function tooEarly(sport, now) {
  const at = RUN_AFTER_ET[sport];
  if (!at) return false;
  const [h, m] = at.split(':').map(Number);
  return etMinutes(now) < h * 60 + m;
}

// Logged picks of this tracker sport ('NHL', 'NFL', 'NHL_ML') whose game starts within the window
function pendingSoon(tracker, trackerSport, now) {
  return tracker.filter(p => (p.sport || 'NHL') === trackerSport && p.result == null && p.startsAt
    && Date.parse(p.startsAt) > now && Date.parse(p.startsAt) - now <= CLOSE.WITHIN_HOURS * 3600e3);
}

// May this run do a line check for `sport`? state.close[sport] = { date, n, at }
function closeDue(state, sport, today, now) {
  const c = state.close?.[sport];
  if (!c || c.date !== today) return true;
  return c.n < CLOSE.MAX_PER_DAY && now - Date.parse(c.at) >= CLOSE.MIN_GAP_MINUTES * 60e3;
}
function markClose(state, sport, today, now) {
  const c = state.close?.[sport];
  (state.close ||= {})[sport] = { date: today, n: (c?.date === today ? c.n : 0) + 1, at: new Date(now).toISOString() };
}

const r4 = x => x == null ? null : Math.round(x * 10000) / 10000;

// Save the current price on each pending prop pick. rows = sgo.parseProps output.
// Same event, player, market and side; the same line if it is still offered, else the nearest line.
function applyPropCloses(picks, rows, now) {
  let n = 0;
  for (const p of picks) {
    const cands = rows.filter(r => r.eventId === p.eventId && r.playerName === p.playerName && r.market === p.market && r.side === p.side);
    if (!cands.length) continue;
    const r = cands.find(c => c.line === p.line) || cands.sort((a, b) => Math.abs(a.line - p.line) - Math.abs(b.line - p.line))[0];
    Object.assign(p, { closeLine: r.line, closeOdds: r.bookOdds, closeImplied: r4(r.implied), closeAt: new Date(now).toISOString() });
    n++;
  }
  return n;
}
// Same for moneyline picks. lines = moneyline.parseMoneylines output.
function applyMlCloses(picks, lines, now) {
  let n = 0;
  for (const p of picks) {
    const l = lines.find(x => x.eventId === p.eventId) || lines.find(x => x.home === p.team || x.away === p.team);
    if (!l || ![l.home, l.away].includes(p.team)) continue;
    const home = l.home === p.team;
    Object.assign(p, { closeOdds: home ? l.homeOdds : l.awayOdds, closeImplied: r4(home ? l.pHome : 1 - l.pHome), closeAt: new Date(now).toISOString() });
    n++;
  }
  return n;
}

// One line check for a sport. Returns { checked, saved, events, games } or null when nothing is due.
async function check({ sport, tracker, sgoKey, today, now }) {
  const props = pendingSoon(tracker, sport, now);
  const mlSport = { NHL: 'NHL_ML', NFL: 'NFL_ML' }[sport];
  const mlPicks = mlSport ? pendingSoon(tracker, mlSport, now) : [];
  if (!props.length && !mlPicks.length) return null;
  const last = Math.max(...[...props, ...mlPicks].map(p => Date.parse(p.startsAt)));
  const events = await sgo.fetchEvents({ apiKey: sgoKey, leagueID: sport,
    startsAfter: new Date(now).toISOString(), startsBefore: new Date(last + 60e3).toISOString() });
  // Team names don't matter here (picks are matched by event and player name), so any non-empty value will do
  const rows = sgo.parseProps(events, sport, t => t?.names?.short || t?.teamID || '?', now);
  let saved = applyPropCloses(props, rows, now);
  const games = sport === 'NHL' ? await nhl.fetchGamesOn(today).catch(() => []) : [];
  if (mlPicks.length) saved += applyMlCloses(mlPicks, moneyline.parseMoneylines(events, sport === 'NFL' ? quickResolve : games, now), now);
  return { checked: props.length + mlPicks.length, saved, events, games };
}

module.exports = { etMinutes, tooEarly, pendingSoon, closeDue, markClose, applyPropCloses, applyMlCloses, check };
