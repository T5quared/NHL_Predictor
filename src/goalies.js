// ════════════════════════════════════════════════════════════════════
//  STARTING GOALIE (v8.3)
//  Until v8.2 the model used each team's season leader in starts every night,
//  even when he was injured or resting on a back-to-back. It now picks
//  tonight's goalie automatically, in this order:
//    1. Daily Faceoff's starting-goalie report (Confirmed, Likely or their
//       projection), unless that goalie is listed out on the injury feed.
//    2. Otherwise the team's healthy goalie with the most starts this season;
//       on the 2nd night of a back-to-back, the healthy goalie who did NOT
//       start last night, if the team has one.
//  The chosen goalie's own save % then goes into the model, so an injured
//  starter no longer counts (and no longer triggers the team's injury toggle).
// ════════════════════════════════════════════════════════════════════
const { sameGoalieName } = require('./nhl');

const DF_URL = 'https://www.dailyfaceoff.com/starting-goalies';
// Daily Faceoff abbreviations that differ from the NHL's
const DF_TO_NHL = { NJ: 'NJD', TB: 'TBL', LA: 'LAK', SJ: 'SJS', UTAH: 'UTA', MON: 'MTL', WAS: 'WSH', VEG: 'VGK', CLB: 'CBJ', NAS: 'NSH', WIN: 'WPG', CAL: 'CGY', FLO: 'FLA' };
const OUT_STATUSES = ['out', 'injured reserve', 'long-term injured reserve', 'suspension'];
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();

// ── Daily Faceoff: the page embeds its data as Next.js JSON ─────────
// Returns { NHL abbrev: { name, status } }. Never throws: an unreadable page gives {} plus an error.
async function fetchDailyFaceoff(dateStr, teamNameToAbbrev = {}) {
  try {
    const res = await fetch(`${DF_URL}/${dateStr}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'text/html' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { byTeam: parseDailyFaceoff(await res.text(), teamNameToAbbrev), error: null };
  } catch (e) {
    return { byTeam: {}, error: e.message };
  }
}

function parseDailyFaceoff(html, teamNameToAbbrev = {}) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(String(html || ''));
  if (!m) throw new Error('no starter data on the page');
  const data = JSON.parse(m[1]);
  const abbrevOf = (abbr, name) => {
    const a = String(abbr || '').toUpperCase();
    return teamNameToAbbrev[norm(name)] || DF_TO_NHL[a] || a || null;
  };
  const out = {};
  const walk = x => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.homeGoalieName && x.awayGoalieName && (x.homeTeamAbbreviation || x.homeTeamName)) {
      const h = abbrevOf(x.homeTeamAbbreviation, x.homeTeamName), a = abbrevOf(x.awayTeamAbbreviation, x.awayTeamName);
      if (h) out[h] = { name: x.homeGoalieName, status: x.homeNewsStrengthName || 'Unconfirmed' };
      if (a) out[a] = { name: x.awayGoalieName, status: x.awayNewsStrengthName || 'Unconfirmed' };
      return;
    }
    Object.values(x).forEach(walk);
  };
  walk(data);
  if (!Object.keys(out).length) throw new Error('no games found in the starter data');
  return out;
}

// ── Choose one team's goalie. Pure function (no network) so it can be tested. ──
//   abbrev        — team
//   stats         — result of nhl.goalieStatsFrom / fetchGoalieStats
//   rosterGoalies — [{id, name}] on the current roster, or null if unknown
//   report        — Daily Faceoff entry {name, status} or null
//   injured       — that team's injury-feed entries [{name, pos, status}]
//   lastNight     — {id, name} of last night's starter if the team played yesterday, else null
// Returns the goalie object the model uses: { id, name, savePct, ..., source, status }
function chooseStarter(abbrev, { stats, rosterGoalies = null, report = null, injured = [], lastNight = null }) {
  const isOut = name => (injured || []).some(i => OUT_STATUSES.includes(norm(i.status)) && sameGoalieName(i.name, name));
  const teamList = stats.byTeam[abbrev] || [];
  // Candidates: the current roster if we have it (catches call-ups and trades), else this season's stats
  let pool = rosterGoalies?.length
    ? rosterGoalies.map(g => stats.byId[g.id] ? { ...stats.byId[g.id], team: abbrev } : stats.statsFor(g.id, g.name, abbrev))
    : teamList.map(g => ({ ...g }));
  pool.sort((a, b) => (b.gs - a.gs) || ((b.priorGs || 0) - (a.priorGs || 0)));
  const healthy = pool.filter(g => !isOut(g.name));
  const pack = (g, source, status = null) => ({
    id: g.id ?? null, name: g.name, savePct: g.savePct, rawSavePct: g.rawSavePct ?? null, priorWt: g.priorWt ?? 1, gs: g.gs || 0,
    source, status,
  });

  // 1. Daily Faceoff report
  if (report?.name && !isOut(report.name)) {
    const g = pool.find(x => sameGoalieName(x.name, report.name));
    if (g) return pack(g, 'report', report.status);
    const any = stats.byName(report.name);   // not on our roster list (e.g. just called up)
    if (any) return pack(stats.byId[any.id] || stats.statsFor(any.id, any.name, abbrev), 'report', report.status);
    return pack(stats.statsFor(null, report.name, abbrev), 'report', report.status);
  }

  // 2. Fallback: healthy goalie with the most starts; rest last night's starter on a back-to-back
  if (healthy.length) {
    const playedLastNight = g => lastNight && ((g.id != null && g.id === lastNight.id) || sameGoalieName(g.name, lastNight.name));
    if (healthy.length > 1 && playedLastNight(healthy[0])) return pack(healthy[1], 'back-to-back');
    return pack(healthy[0], 'most starts');
  }
  // Nobody healthy that we know of: the v8.2 season leader (or league average if none)
  const leader = stats.leaders[abbrev];
  return leader ? pack(leader, 'most starts') : null;
}

// Short label for Discord: ✅ confirmed, ☑️ likely, ❔ projected/fallback
function goalieMark(g) {
  if (!g) return '';
  if (g.source === 'report' && norm(g.status) === 'confirmed') return '✅';
  if (g.source === 'report' && norm(g.status) === 'likely') return '☑️';
  return '❔';
}

module.exports = { DF_URL, fetchDailyFaceoff, parseDailyFaceoff, chooseStarter, goalieMark, OUT_STATUSES };
