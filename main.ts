// Undervisited Radar — rank the next Roblox breakout.
//
// Reads one snapshot of Roblox game records and writes a ranked shortlist of
// the eligible games (visits < 25,000) most likely to reach 100,000 visits
// within the following 30 days.
//
// I/O: the grader mounts the snapshot at $MAKEFUN_INPUT_DIR/<id>.in and
// expects the answer at $MAKEFUN_OUTPUT_DIR/<id>.out. When those variables
// are absent (local use), the program reads the snapshot JSON from stdin and
// prints {"ranked": [...]} to stdout.
//
// Model: a logistic score fitted on the 12 public practice snapshots.
// Per-game features: spike-capped recent level, recent growth (only when
// prior-week history exists), log-linear daily growth (only with >= 7 days
// of history), sustained growth, favorites share, session length, age,
// a 30-day projection under the fitted growth rate vs the visits still
// needed to reach 100k, spike/recency penalties for one-day spikes that
// fade, and new-launch terms whose value depends on the week. Week-level
// features (platform drift, median per-game growth ratio) shift every
// game's score: in a dead week nothing breaks out, so the program outputs
// an empty list instead of guessing. The number of picks also follows the
// week: ~2 in a quiet week, ~6 in a normal week, 10 in a viral week —
// extra picks past the breakout count dilute the nDCG-style score, so
// fewer, surer picks beat a full list of ten.
//
// Deterministic: pure arithmetic, no randomness, no network, no reads
// outside the snapshot. Runs in milliseconds.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Fitted weights (logistic regression on the 12 public practice snapshots).
// Feature order, standardisation (mu, sd) and weights are parallel arrays.
// ---------------------------------------------------------------------------
const FEATS = [
  "logR3", "g3", "slope14", "slope7", "sustain", "logfav", "logsess",
  "logdays", "logproj", "spike", "ups", "nlaunch", "logvisits",
  "launch_logR3", "launch_logfav", "launch_logsess", "recency",
  "drift_all", "drift_inelig", "drift_elig", "medRatio",
  "medSlopeInelig", "fracSlope", "launch_x_medRatio",
] as const;

const MU = [
  2.011725, 0.06504, 0.01741, 0.021086, 0.184162, -2.989456, 2.459892,
  3.572775, -2.011606, 1.887692, 2.607742, 0.095484, 3.50054, 0.22316,
  -0.285928, 0.232351, 0.682875, 0.236141, 0.085661, 0.938896, 1.029858,
  -0.001076, 0.195657, 0.001688,
];

const SD = [
  0.637169, 0.376626, 0.072972, 0.100834, 0.621169, 0.526292, 0.620091,
  1.581743, 1.582997, 1.696254, 1.138242, 0.293882, 0.571093, 0.704017,
  0.896703, 0.742922, 0.227915, 0.212167, 0.160719, 0.450664, 0.143902,
  0.01875, 0.102913, 0.04112,
];

const W = [
  0.264906, 0.133402, 0.1789, 0.034408, 0.145938, 0.185688, 0.139802,
  -0.136966, 0.23669, -0.169724, 0.173456, 0.045481, 0.085815, 0.052737,
  -0.011928, 0.095662, 0.088427, 0.047762, 0.036329, 0.089725, 0.106049,
  0.116816, 0.107048, 0.108155,
];

const BIAS = -4.074512;

// ---------------------------------------------------------------------------
// Small helpers (mirroring the reference implementation used to fit).
// ---------------------------------------------------------------------------
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Log-linear slope of log(daily visits) over days [lo, hi); returns [slope, nPoints]. */
function loglinSlope(d: number[], lo: number, hi: number): [number, number] {
  const pts: [number, number][] = [];
  for (let i = lo; i < hi && i < d.length; i++) {
    if (d[i] > 0) pts.push([i, Math.log(d[i])]);
  }
  if (pts.length < 3) return [0, pts.length];
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= pts.length;
  my /= pts.length;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) {
    num += (x - mx) * (y - my);
    den += (x - mx) * (x - mx);
  }
  return [den === 0 ? 0 : num / den, pts.length];
}

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

interface WeekFeats {
  drift_all: number;
  drift_inelig: number;
  drift_elig: number;
  medRatio: number;
  medSlopeInelig: number;
  fracSlope: number;
}

function driftOf(games: Game[]): number {
  let a = 0;
  let b = 0;
  for (const g of games) {
    const d = g.daily_visits;
    for (let i = Math.max(0, d.length - 7); i < d.length; i++) a += d[i];
    for (let i = Math.max(0, d.length - 14); i < Math.max(0, d.length - 7); i++) b += d[i];
  }
  return b > 0 ? (a - b) / b : 0;
}

function weekFeats(games: Game[]): WeekFeats {
  const elig = games.filter((g) => g.visits < 25000);
  const inelig = games.filter((g) => g.visits >= 25000);
  const ratios: number[] = [];
  for (const g of games) {
    const d = g.daily_visits;
    let a = 0;
    let b = 0;
    for (let i = Math.max(0, d.length - 7); i < d.length; i++) a += d[i];
    for (let i = Math.max(0, d.length - 14); i < Math.max(0, d.length - 7); i++) b += d[i];
    if (b > 0) ratios.push(a / b);
  }
  const ineligSlopes: number[] = [];
  for (const g of inelig) {
    const [s, n] = loglinSlope(g.daily_visits, 0, 14);
    if (n >= 4) ineligSlopes.push(s);
  }
  let eligSlopeCount = 0;
  let eligSlopeStrong = 0;
  for (const g of elig) {
    const [s, n] = loglinSlope(g.daily_visits, 0, 14);
    if (n >= 4) {
      eligSlopeCount++;
      if (s > 0.08) eligSlopeStrong++;
    }
  }
  return {
    drift_all: driftOf(games),
    drift_inelig: driftOf(inelig),
    drift_elig: driftOf(elig),
    medRatio: ratios.length > 0 ? median(ratios) : 1,
    medSlopeInelig: ineligSlopes.length > 0 ? median(ineligSlopes) : 0,
    fracSlope: eligSlopeCount > 0 ? eligSlopeStrong / eligSlopeCount : 0,
  };
}

function gameFeatures(g: Game, wf: WeekFeats): number[] {
  const d = g.daily_visits;
  const nz = d.filter((v) => v > 0);
  const npts = nz.length;
  const med14 = median(nz);
  const cap = med14 > 0 ? 3 * med14 : Infinity;
  const last3 = d.slice(-3).map((v) => Math.min(v, cap));
  const r3 = last3.reduce((a, b) => a + b, 0) / 3;
  const prior3 = d.slice(-6, -3).map((v) => Math.min(v, cap));
  const p3 = prior3.reduce((a, b) => a + b, 0) / 3;
  // Recent growth only when prior-week history exists; launches get 0.
  const g3 = p3 > 0 ? Math.log((r3 + 1) / (p3 + 1)) : 0;
  let [slope14] = loglinSlope(d, 0, 14);
  let [slope7, n7] = loglinSlope(d, 7, 14);
  if (npts < 7) {
    slope14 = 0;
    slope7 = 0;
  }
  const early = d.slice(0, 7).map((v) => Math.min(v, cap));
  const earlyMean = early.reduce((a, b) => a + b, 0) / 7;
  const sustain = npts >= 7 ? Math.log((r3 + 1) / (earlyMean + 1)) : 0;
  const last7 = d.slice(-7);
  const med7 = median(last7);
  const spike = med7 > 0 ? Math.max(...last7) / med7 : 1;
  const mx7 = last7.length > 0 ? Math.max(...last7) : 0;
  const recency = mx7 > 0 ? r3 / mx7 : 0;
  let ups = 0;
  for (let i = 1; i < last7.length; i++) if (last7[i] > last7[i - 1]) ups++;
  const fav = g.visits > 0 ? g.favorites / g.visits : 0;
  const sess = g.avg_session_min;
  const days = g.days_since_release;
  const need = 100000 - g.visits;
  const r = clamp(n7 >= 4 ? slope7 : slope14, 0, 0.3);
  const proj = r > 0.005 ? (r3 * (Math.pow(1 + r, 30) - 1)) / r : r3 * 30;
  const logproj = Math.log(Math.max(proj, 1) / Math.max(need, 1));
  const nlaunch = npts <= 3 ? 1 : 0;
  const logR3 = Math.log10(r3 + 1);
  const logfav = Math.log(fav + 0.005);
  const logsess = Math.log(sess);

  const vals: Record<(typeof FEATS)[number], number> = {
    logR3,
    g3: clamp(g3, -2, 2),
    slope14: clamp(slope14, -0.1, 0.35),
    slope7: clamp(slope7, -0.1, 0.35),
    sustain: clamp(sustain, -2, 2),
    logfav,
    logsess,
    logdays: Math.log(days),
    logproj: clamp(logproj, -3, 3),
    spike: Math.min(spike, 8),
    ups,
    nlaunch,
    logvisits: Math.log10(g.visits + 1),
    launch_logR3: nlaunch * logR3,
    launch_logfav: nlaunch * logfav,
    launch_logsess: nlaunch * logsess,
    recency,
    drift_all: wf.drift_all,
    drift_inelig: wf.drift_inelig,
    drift_elig: wf.drift_elig,
    medRatio: wf.medRatio,
    medSlopeInelig: wf.medSlopeInelig,
    fracSlope: wf.fracSlope,
    launch_x_medRatio: nlaunch * (wf.medRatio - 1),
  };
  return FEATS.map((f) => vals[f]);
}

function logitOf(g: Game, wf: WeekFeats): number {
  const xs = gameFeatures(g, wf);
  let z = BIAS;
  for (let i = 0; i < FEATS.length; i++) {
    z += W[i] * ((xs[i] - MU[i]) / SD[i]);
  }
  return z;
}

/** Dead week? In the practice snapshots nothing-weeks sit at medRatio
 *  0.86-0.89 while the weakest breakout week is 0.946. */
function isDeadWeek(wf: WeekFeats): boolean {
  return wf.medRatio < 0.9 || (wf.medRatio < 0.93 && wf.drift_all < 0.08);
}

/** How many picks this week merits: quiet ~2, normal ~6, viral 10.
 *  With only 2-4 breakouts in a quiet week, a third pick dilutes the
 *  nDCG-style score more than it can add (LOSO on the practice snapshots:
 *  quiet K=2 beats K=3, mean 0.671 vs 0.647). */
function pickCount(wf: WeekFeats): number {
  if (wf.medRatio < 1.0) return 2;
  if (wf.medRatio < 1.15) return 6;
  return 10;
}

function rank(snapshot: { games: Game[] }): string[] {
  const all = snapshot.games.filter(
    (g) => g && typeof g.id === "string" && Array.isArray(g.daily_visits),
  );
  const games = all.filter((g) => Number(g.visits) < 25000);
  if (games.length === 0) return [];
  // Week features use the whole platform (all games), not just eligibles.
  const wf = weekFeats(all);
  if (isDeadWeek(wf)) return [];
  const scored = games.map((g) => ({ id: g.id, z: logitOf(g, wf) }));
  scored.sort((a, b) => (b.z - a.z) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored.slice(0, pickCount(wf)).map((s) => s.id);
}

// ---------------------------------------------------------------------------
// I/O: file mode under the grader ($MAKEFUN_INPUT_DIR / $MAKEFUN_OUTPUT_DIR),
// stdin/stdout otherwise.
// ---------------------------------------------------------------------------
function readStdin(): string {
  return readFileSync(0, "utf8");
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR;
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR;
  let text: string | null = null;
  let stem: string | null = null;

  if (inputDir) {
    try {
      const names = readdirSync(inputDir)
        .filter((n) => n.endsWith(".in"))
        .sort();
      if (names.length > 0) {
        stem = names[0].slice(0, -3);
        text = readFileSync(join(inputDir, names[0]), "utf8");
      }
    } catch {
      text = null;
    }
  }
  if (text === null) {
    text = readStdin();
  }

  let ranked: string[] = [];
  try {
    const snapshot = JSON.parse(text) as { games: Game[] };
    if (snapshot && Array.isArray(snapshot.games)) {
      ranked = rank(snapshot);
    }
  } catch {
    ranked = [];
  }

  const out = `${JSON.stringify({ ranked })}\n`;
  if (stem !== null && outputDir) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, `${stem}.out`), out, "utf8");
  } else {
    process.stdout.write(out);
  }
}

main();
