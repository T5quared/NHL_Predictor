#!/usr/bin/env node
// Daily run: grade yesterday's picks, predict today's games, post to Discord, save to data/tracker.json
//   DISCORD_WEBHOOK_URL  — where to post (if missing, the message is only printed)
//   DRY_RUN=1            — print and write data/last-run.json, but don't post or touch the tracker
//   FORCE=1              — post even if today's picks were already sent
//   DATE=YYYY-MM-DD      — run for a specific date (testing)
const fs = require('fs');
const path = require('path');
const model = require('./model');
const nhl = require('./nhl');
const { autoInjuries, loadInjuryFeed, fetchRoster, norm } = require('./injuries');
const goalieLib = require('./goalies');

const DATA_DIR = path.join(__dirname, '..', 'data');
const TRACKER_FILE = path.join(DATA_DIR, 'tracker.json');
const LAST_RUN_FILE = path.join(DATA_DIR, 'last-run.json');
const FORCE = process.env.FORCE === '1' || process.env.FORCE === 'true';
const WEBHOOK = (process.env.DISCORD_WEBHOOK_URL || '').trim();
const ASKED_DRY = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
// No webhook = nothing can be posted, so behave like a dry run (and fail the run so it's noticed)
const DRY_RUN = ASKED_DRY || !WEBHOOK;

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, data) => fs.writeFileSync(f, JSON.stringify(data, null, 2) + '\n');

// ── Grade earlier picks that have no result yet ──────────────────────
async function gradePending(tracker, today) {
  const pending = tracker.filter(e => !e.saved && e.date < today);
  const graded = [];
  for (const date of [...new Set(pending.map(e => e.date))]) {
    let games;
    try { games = await nhl.fetchGamesOn(date); } catch { continue; }
    for (const e of pending.filter(p => p.date === date)) {
      const g = games.find(x => x.id === e.gameId);
      if (!g || !['OFF', 'FINAL'].includes(g.gameState)) continue;
      const ag = g.awayTeam?.score, hg = g.homeTeam?.score;
      if (ag == null || hg == null || ag === hg) continue;
      e.actualGoalsAway = ag;
      e.actualGoalsHome = hg;
      e.actualWinner = ag > hg ? e.away : e.home;
      e.hit = e.predWinner === e.actualWinner;
      e.mae = (Math.abs(e.predGoalsAway - ag) + Math.abs(e.predGoalsHome - hg)) / 2;
      e.saved = true;
      graded.push(e);
      await logActualGoalies(e);
    }
  }
  return graded;
}

// v8.3: record who actually started in goal, and whether the model's goalie was right
async function logActualGoalies(e) {
  try {
    const s = await nhl.fetchStartingGoalies(e.gameId);
    for (const side of ['Away', 'Home']) {
      const actual = s[side.toLowerCase()];
      if (!actual) continue;
      e['actualGoalie' + side] = actual.name;
      if (e['goalie' + side]) e['goalieOk' + side] = nhl.sameGoalieName(e['goalie' + side], actual.name);
    }
  } catch (err) {
    console.log(`Could not read starting goalies for game ${e.gameId}: ${err.message}`);
  }
}

// Season tally of the model's goalie calls (v8.3+ picks only)
function goalieRecord(tracker) {
  let ok = 0, n = 0;
  for (const e of tracker) for (const side of ['Away', 'Home']) {
    if (typeof e['goalieOk' + side] !== 'boolean') continue;
    n++; if (e['goalieOk' + side]) ok++;
  }
  return { ok, n };
}

// ── Discord ──────────────────────────────────────────────────────────
const TIER_ICON = { 'HIGH CONFIDENCE': '🟢', 'MEDIUM CONFIDENCE': '🟡', 'LOW CONFIDENCE': '⚪' };
const TIER_SHORT = { 'HIGH CONFIDENCE': 'HIGH', 'MEDIUM CONFIDENCE': 'MED', 'LOW CONFIDENCE': 'LOW' };

const lastName = n => String(n || '').split(' ').slice(1).join(' ') || n || '?';
function goalieLine(picks) {
  const parts = [];
  for (const p of picks) for (const [abbrev, g] of [[p.away, p.goalieAway], [p.home, p.goalieHome]]) {
    if (g) parts.push(`${abbrev} ${lastName(g.name)} ${goalieLib.goalieMark(g)}`);
  }
  return parts.length ? `-# 🥅 ${parts.join(' · ')}  (✅ confirmed ☑️ likely ❔ projected)` : null;
}

function buildMessage(today, picks, injuries, graded, tracker, updates = []) {
  const lines = [];
  if (picks.length) {
    const dateStr = new Date(today + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    lines.push(`🏒 **NHL Picks — ${dateStr}** (${picks.length} game${picks.length === 1 ? '' : 's'})`);
    for (const p of picks) {
      const inj = [p.injAway && p.away, p.injHome && p.home].filter(Boolean);
      lines.push(`${TIER_ICON[p.confidence] || '⚪'} ${p.away} @ ${p.home} → **${p.pick}** ${p.pct}% · ${TIER_SHORT[p.confidence] || p.confidence}`
        + (inj.length ? ` · 🏥 ${inj.join(', ')}` : '')
        + (p.time ? ` · ${p.time}` : ''));
    }
    // Who triggered each injury toggle
    const who = [];
    for (const [abbrev, r] of Object.entries(injuries.byTeam)) {
      if (r.active) who.push(`${abbrev}: ${r.players.map(x => `${x.name.split(' ').slice(1).join(' ') || x.name} (${x.role})`).join(', ')}`);
    }
    if (who.length) lines.push(`-# 🏥 ${who.join(' · ')}`);
    const gl = goalieLine(picks);
    if (gl) lines.push(gl);
    if (injuries.warning) lines.push(`-# ⚠️ ${injuries.warning}`);
    if (injuries.goalieWarning) lines.push(`-# ⚠️ ${injuries.goalieWarning}`);
  }
  // Later runs: a confirmed goalie differs from the one the morning pick used
  for (const u of updates) {
    lines.push(`🔄 **Goalie change** ${u.away} @ ${u.home}: ${u.changes.join(', ')} → **${u.pick}** ${u.pct}%`
      + (u.pick !== u.oldPick ? ` (was ${u.oldPick} ${u.oldPct}%)` : ` (was ${u.oldPct}%)`));
  }
  if (graded.length) {
    const hits = graded.filter(e => e.hit).length;
    const all = tracker.filter(e => e.saved && e.auto);
    const allHits = all.filter(e => e.hit).length;
    const gr = goalieRecord(tracker);
    lines.push(`-# 📊 Last results: ${hits}/${graded.length} · Auto-run record: ${allHits}/${all.length} (${Math.round(100 * allHits / all.length)}%)`
      + (gr.n ? ` · Goalie calls: ${gr.ok}/${gr.n} right` : ''));
  }
  return lines.join('\n');
}

async function postToDiscord(content) {
  // Discord caps a message at 2000 characters — split on line breaks if needed
  const chunks = [];
  let cur = '';
  for (const line of content.split('\n')) {
    if ((cur + '\n' + line).length > 1900) { chunks.push(cur); cur = line; }
    else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) chunks.push(cur);
  for (const chunk of chunks) {
    const res = await fetch(WEBHOOK + (WEBHOOK.includes('?') ? '&' : '?') + 'wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: chunk }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Discord returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

// ── Main ─────────────────────────────────────────────────────────────
async function main() {
  const today = process.env.DATE || nhl.etDate();
  const { season, prior } = nhl.seasonFor(today);
  console.log(`NHL predictor ${model.MODEL_VERSION} — ${today} (season ${season})${DRY_RUN ? ' [DRY RUN]' : ''}`);

  const tracker = readJson(TRACKER_FILE, []);
  const graded = await gradePending(tracker, today);
  console.log(`Graded ${graded.length} earlier pick(s)`);

  const alreadySent = tracker.some(e => e.date === today && e.auto);
  let games = (await nhl.fetchGamesOn(today)).filter(g => !['PPD', 'CNCL'].includes(g.gameScheduleState));
  // GitHub runs this late some days — never post a pick for a game that has already started
  if (!process.env.DATE) {
    const started = games.filter(g => !['FUT', 'PRE'].includes(g.gameState) || Date.parse(g.startTimeUTC) <= Date.now());
    if (started.length) console.log(`Skipping ${started.length} game(s) already started: ${started.map(g => `${g.awayTeam.abbrev}@${g.homeTeam.abbrev}`).join(', ')}`);
    games = games.filter(g => !started.includes(g));
  }
  // v8.3: once today's picks are out, later runs only look for goalie changes on games not yet started
  const updateMode = alreadySent && !FORCE;
  if (updateMode) {
    games = games.filter(g => tracker.some(e => e.gameId === g.id && e.auto && e.date === today));
    console.log(`Picks for today were already sent — checking ${games.length} game(s) for goalie changes (set FORCE=1 to resend)`);
  }

  const picks = [];
  let injuries = { byTeam: {}, warning: null };
  const debug = { date: today, modelVer: model.MODEL_VERSION, weights: model.W, games: [] };

  if (games.length) {
    const [teamStats, goalieStats, recentGames] = await Promise.all([
      nhl.fetchTeamStats(season), nhl.fetchGoalieStats(season, prior), nhl.fetchRecentGames(today),
    ]);
    const form = nhl.recentFormFrom(recentGames);
    for (const [abbrev, t] of Object.entries(teamStats)) {
      t.recentGF = form[abbrev]?.gfPG ?? null;
      t.recentN = form[abbrev]?.n ?? 0;
    }
    const yesterday = nhl.addDays(today, -1);
    const playedYesterday = nhl.teamsPlayedOn(recentGames, yesterday);
    const teams = [...new Set(games.flatMap(g => [g.awayTeam?.abbrev, g.homeTeam?.abbrev]).filter(Boolean))];

    // v8.3: tonight's goalie for each team
    const nameToAbbrev = {};
    for (const [abbrev, t] of Object.entries(teamStats)) if (t.name) nameToAbbrev[norm(t.name)] = abbrev;
    const [feedResult, report] = await Promise.all([loadInjuryFeed(teamStats), goalieLib.fetchDailyFaceoff(today, nameToAbbrev)]);
    const goalies = {};
    for (const abbrev of teams) {
      let rosterGoalies = null, lastNight = null;
      try { rosterGoalies = (await fetchRoster(abbrev)).filter(p => p.pos === 'G'); } catch { /* use season stats */ }
      if (playedYesterday.has(abbrev)) {
        const g = recentGames.find(x => x.date === yesterday && [x.awayTeam?.abbrev, x.homeTeam?.abbrev].includes(abbrev));
        try { if (g) { const st = await nhl.fetchStartingGoalies(g.id); lastNight = g.homeTeam?.abbrev === abbrev ? st.home : st.away; } } catch { /* unknown */ }
      }
      goalies[abbrev] = goalieLib.chooseStarter(abbrev, {
        stats: goalieStats, rosterGoalies, report: report.byTeam[abbrev] || null,
        injured: feedResult.feed?.byTeam?.[abbrev] || [], lastNight,
      });
    }
    debug.goalieReport = report;
    injuries = await autoInjuries(teams, { season, prior, teamStats, goalies, feedResult });
    if (report.error) injuries.goalieWarning = `starting-goalie report unavailable (${report.error}) — using each team's healthy goalie with the most starts`;
    debug.injuries = injuries;

    games.sort((a, b) => String(a.startTimeUTC).localeCompare(String(b.startTimeUTC)));
    for (const g of games) {
      const away = g.awayTeam?.abbrev, home = g.homeTeam?.abbrev;
      const game = { ...g, awayB2B: playedYesterday.has(away), homeB2B: playedYesterday.has(home) };
      const inj = { away: !!injuries.byTeam[away]?.active, home: !!injuries.byTeam[home]?.active };
      const pred = model.buildPrediction(game, teamStats, goalies, inj);
      const conf = model.confidenceLabel(pred.winPctAway);
      const pick = pred.winPctAway > pred.winPctHome ? away : home;
      picks.push({
        gameId: g.id, away, home, pick,
        pct: Math.round(Math.max(pred.winPctAway, pred.winPctHome) * 100),
        confidence: conf.label, confidenceCls: conf.cls, pred,
        injAway: inj.away, injHome: inj.home, awayB2B: game.awayB2B, homeB2B: game.homeB2B,
        gpAway: teamStats[away]?.gp ?? null, gpHome: teamStats[home]?.gp ?? null,
        goalieAway: goalies[away] || null, goalieHome: goalies[home] || null,
        time: g.startTimeUTC ? new Date(g.startTimeUTC).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: nhl.TZ }) : '',
      });
      debug.games.push({
        gameId: g.id, away, home, pick, winPctAway: pred.winPctAway, winPctHome: pred.winPctHome,
        lambdaAway: pred.lambdaAway, lambdaHome: pred.lambdaHome, confidence: conf.label,
        awayB2B: game.awayB2B, homeB2B: game.homeB2B, injAway: inj.away, injHome: inj.home,
        awayStats: teamStats[away], homeStats: teamStats[home], awayGoalie: pred.awayGoalie, homeGoalie: pred.homeGoalie,
      });
    }
  }

  // Tracker entries use the same fields as the dashboard's tracker, plus the auto-injury and goalie details
  const gfield = g => g ? { name: g.name, source: g.source, status: g.status, savePct: Math.round(g.savePct * 1000) / 1000 } : null;
  const updates = [];
  if (updateMode) {
    for (const p of picks) {
      const e = tracker.find(x => x.gameId === p.gameId && x.auto);
      if (!e) continue;
      // Only a CONFIRMED goalie who differs from the one the pick used triggers an update
      const changes = [];
      for (const [side, abbrev, g] of [['Away', p.away, p.goalieAway], ['Home', p.home, p.goalieHome]]) {
        const used = e['goalie' + side];
        if (g && used && g.source === 'report' && norm(g.status) === 'confirmed' && !nhl.sameGoalieName(g.name, used))
          changes.push(`${abbrev} ${lastName(g.name)} in for ${lastName(used)}`);
      }
      if (!changes.length) continue;
      updates.push({ away: p.away, home: p.home, changes, pick: p.pick, pct: p.pct, oldPick: e.predWinner, oldPct: Math.max(e.winPctAway, e.winPctHome) });
      if (!DRY_RUN) {
        e.origPredWinner ??= e.predWinner; e.origWinPctAway ??= e.winPctAway; e.origWinPctHome ??= e.winPctHome;
        Object.assign(e, {
          predWinner: p.pick, predGoalsAway: p.pred.predGoalsAway, predGoalsHome: p.pred.predGoalsHome,
          winPctAway: Math.round(p.pred.winPctAway * 100), winPctHome: Math.round(p.pred.winPctHome * 100),
          confidence: p.confidence, confidenceCls: p.confidenceCls, injAway: p.injAway, injHome: p.injHome,
          goalieAway: p.goalieAway?.name ?? e.goalieAway, goalieHome: p.goalieHome?.name ?? e.goalieHome,
          goalieInfoAway: gfield(p.goalieAway), goalieInfoHome: gfield(p.goalieHome), goalieUpdatedAt: new Date().toISOString(),
        });
      }
    }
    console.log(`${updates.length} goalie change(s)`);
  } else if (!DRY_RUN) {
    for (const p of picks) {
      if (tracker.some(e => e.gameId === p.gameId)) continue;
      tracker.push({
        gameId: p.gameId, date: today, away: p.away, home: p.home, predWinner: p.pick,
        predGoalsAway: p.pred.predGoalsAway, predGoalsHome: p.pred.predGoalsHome,
        winPctAway: Math.round(p.pred.winPctAway * 100), winPctHome: Math.round(p.pred.winPctHome * 100),
        confidence: p.confidence, confidenceCls: p.confidenceCls, modelVer: model.MODEL_VERSION,
        gpAway: p.gpAway, gpHome: p.gpHome, injAway: p.injAway, injHome: p.injHome,
        auto: true, injuryMode: 'auto', awayB2B: p.awayB2B, homeB2B: p.homeB2B,
        injPlayersAway: injuries.byTeam[p.away]?.players || [], injPlayersHome: injuries.byTeam[p.home]?.players || [],
        injSkippedAway: injuries.byTeam[p.away]?.skipped || [], injSkippedHome: injuries.byTeam[p.home]?.skipped || [],
        goalieAway: p.goalieAway?.name ?? null, goalieHome: p.goalieHome?.name ?? null,
        goalieInfoAway: gfield(p.goalieAway), goalieInfoHome: gfield(p.goalieHome),
        actualGoalsAway: null, actualGoalsHome: null, actualWinner: null, hit: null, mae: null, saved: false,
      });
    }
  }

  const message = buildMessage(today, updateMode ? [] : picks, injuries, graded, tracker, updates);
  debug.message = message;
  console.log('\n' + (message || '(nothing to post — no games today and no new results)') + '\n');

  if (message && !DRY_RUN) { await postToDiscord(message); console.log('Posted to Discord'); }
  if (!DRY_RUN) writeJson(TRACKER_FILE, tracker);
  if (updateMode) {
    // Keep the morning file (the moneyline comparison reads it); swap in the changed games
    if (updates.length && !DRY_RUN) {
      const last = readJson(LAST_RUN_FILE, null);
      if (last?.date === today) {
        for (const g of debug.games) {
          if (!updates.some(u => u.away === g.away && u.home === g.home)) continue;
          const i = last.games.findIndex(x => x.gameId === g.gameId);
          if (i >= 0) last.games[i] = g;
        }
        writeJson(LAST_RUN_FILE, last);
      }
    }
  } else if (picks.length || DRY_RUN) writeJson(LAST_RUN_FILE, debug);
  if (!ASKED_DRY && !WEBHOOK) {
    console.error('DISCORD_WEBHOOK_URL secret is not set — nothing was posted or saved. Add it under Settings > Secrets and variables > Actions.');
    process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { buildMessage, gradePending, goalieRecord };
